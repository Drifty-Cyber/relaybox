"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { type ActionState, describeApiError } from "@/lib/action-state";
import { ApiError, deliveries, destinations, events, sources } from "@/lib/api";
import { formString, parseEventTypes, parseOptionalInt } from "@/lib/forms";
import { secretNoticeFrom } from "@/lib/secret";
import { requireToken, sessionExpired } from "@/lib/session";
import { PROVIDERS, type Provider } from "@/lib/types";
import { isIdempotencyKey, isUuid } from "@/lib/validate";

async function run(fn: (token: string) => Promise<ActionState>): Promise<ActionState> {
  const token = await requireToken();
  try {
    const result = await fn(token);
    if (result.ok) revalidatePath("/", "layout");
    return result;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) sessionExpired();
    return describeApiError(error);
  }
}

function uuidField(data: FormData, name: string): string | null {
  const value = data.get(name);
  return isUuid(value) ? value : null;
}

const BAD_ID: ActionState = { error: "Invalid identifier." };

export async function createSource(_prev: ActionState, data: FormData): Promise<ActionState> {
  const name = formString(data, "name", 120);
  const provider = formString(data, "provider", 20);
  const signingSecret = String(data.get("signing_secret") ?? "").slice(0, 500);
  const values = { name, provider };

  if (!name || !signingSecret) return { error: "Name and signing secret are required.", values };
  if (!PROVIDERS.includes(provider as Provider)) return { error: "Choose a provider.", values };

  const result = await run(async (token) => {
    await sources.create(token, { name, provider: provider as Provider, signing_secret: signingSecret });
    return { ok: true, message: `Source "${name}" created.` };
  });
  return result.ok ? result : { ...result, values };
}

export async function rotateSourceToken(_prev: ActionState, data: FormData): Promise<ActionState> {
  const id = uuidField(data, "id");
  if (!id) return BAD_ID;
  return run(async (token) => {
    await sources.rotateToken(token, id);
    return { ok: true, message: "Ingest URL rotated. Update the URL in your provider." };
  });
}

export async function deleteSource(_prev: ActionState, data: FormData): Promise<ActionState> {
  const id = uuidField(data, "id");
  if (!id) return BAD_ID;
  const result = await run(async (token) => {
    await sources.remove(token, id);
    return { ok: true };
  });
  if (result.ok) redirect("/sources");
  return result;
}

export async function createDestination(_prev: ActionState, data: FormData): Promise<ActionState> {
  const sourceId = uuidField(data, "source_id");
  if (!sourceId) return BAD_ID;

  const name = formString(data, "name", 120);
  const url = formString(data, "url", 2000);
  const eventTypes = formString(data, "event_types", 2000);
  const values = {
    name,
    url,
    event_types: eventTypes,
    max_attempts: formString(data, "max_attempts", 10),
    rate_limit_per_minute: formString(data, "rate_limit_per_minute", 10),
    timeout_seconds: formString(data, "timeout_seconds", 10),
  };

  if (!name || !url) return { error: "Name and URL are required.", values };

  const attempts = parseOptionalInt(data.get("max_attempts"), "Max attempts", 1, 20);
  const rate = parseOptionalInt(data.get("rate_limit_per_minute"), "Rate limit", 1, 6000);
  const timeout = parseOptionalInt(data.get("timeout_seconds"), "Timeout", 1, 30);
  const problem = attempts.error ?? rate.error ?? timeout.error;
  if (problem) return { error: problem, values };

  const body: Record<string, unknown> = { name, url, event_types: parseEventTypes(eventTypes) };
  if (attempts.value !== undefined) body.max_attempts = attempts.value;
  if (rate.value !== undefined) body.rate_limit_per_minute = rate.value;
  if (timeout.value !== undefined) body.timeout_seconds = timeout.value;

  const result = await run(async (token) => {
    const created = await destinations.create(token, sourceId, body);
    return {
      ok: true,
      message: `Destination "${name}" created.`,
      secret: secretNoticeFrom(created, `Signing secret for ${name}`) ?? undefined,
    };
  });
  return result.ok ? result : { ...result, values };
}

export async function rotateDestinationSecret(_prev: ActionState, data: FormData): Promise<ActionState> {
  const id = uuidField(data, "id");
  if (!id) return BAD_ID;
  return run(async (token) => {
    const rotated = await destinations.rotateSecret(token, id);
    return {
      ok: true,
      message: "Secret rotated.",
      secret: secretNoticeFrom(rotated, `New signing secret for ${rotated.data?.name ?? "destination"}`) ?? undefined,
    };
  });
}

export async function resetCircuit(_prev: ActionState, data: FormData): Promise<ActionState> {
  const id = uuidField(data, "id");
  if (!id) return BAD_ID;
  return run(async (token) => {
    await destinations.resetCircuit(token, id);
    return { ok: true, message: "Circuit reset. Waiting deliveries are due now." };
  });
}

export async function setDestinationEnabled(_prev: ActionState, data: FormData): Promise<ActionState> {
  const id = uuidField(data, "id");
  if (!id) return BAD_ID;
  const enabled = data.get("enabled") === "true";
  return run(async (token) => {
    await destinations.update(token, id, { enabled });
    return { ok: true };
  });
}

export async function deleteDestination(_prev: ActionState, data: FormData): Promise<ActionState> {
  const id = uuidField(data, "id");
  if (!id) return BAD_ID;
  return run(async (token) => {
    await destinations.remove(token, id);
    return { ok: true };
  });
}

export async function retryDelivery(_prev: ActionState, data: FormData): Promise<ActionState> {
  const id = uuidField(data, "id");
  if (!id) return BAD_ID;
  let waiting = false;
  const result = await run(async (token) => {
    waiting = (await deliveries.retry(token, id)).circuit_open_until !== null;
    return { ok: true, message: "Queued for retry." };
  });
  // The row leaves the dead letters, so go where the open circuit is explained.
  if (waiting) redirect(`/deliveries/${id}`);
  return result;
}

export async function replayEvent(_prev: ActionState, data: FormData): Promise<ActionState> {
  const id = uuidField(data, "event_id");
  if (!id) return BAD_ID;

  const key = data.get("idempotency_key");
  if (!isIdempotencyKey(key)) return { error: "Reload the page and try again." };

  const ids = data.getAll("destination_ids");
  if (ids.length === 0) return { error: "Select at least one destination." };
  if (ids.length > 100 || !ids.every(isUuid)) return BAD_ID;

  return run(async (token) => {
    const result = await events.replay(token, id, key, ids as string[]);
    const count = result.deliveries.length;
    return {
      ok: true,
      replayed: result.replayed,
      message: result.replayed
        ? "Idempotent repeat: this replay was already accepted, nothing new was queued."
        : `Replay queued: ${count} ${count === 1 ? "delivery" : "deliveries"} created.`,
    };
  });
}
