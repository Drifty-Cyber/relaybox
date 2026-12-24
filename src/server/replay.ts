import "server-only";
import { createHash } from "node:crypto";
import type { User } from "./auth";
import { db, t } from "./db";
import { deliveriesByIds, deliveryResource } from "./deliveries";
import { scheduleAttempts } from "./delivery/dispatch";
import { acceptsEventType } from "./destinations";
import { ownedEvent } from "./events";
import { UUID_RE, ValidationError } from "./http";
import { insertDeliveries } from "./ingest/planner";
import { enforce } from "./rate-limit";

const KEY_RE = /^[A-Za-z0-9_-]{8,128}$/;

type ReplayResponse = { deliveries: ReturnType<typeof deliveryResource>[] };

/**
 * Idempotent replay (ADR 0006). The idempotency record and the new delivery
 * rows commit together. Same key and same request returns the stored
 * response; same key with a different request is a 422.
 */
export async function replayEvent(
  user: User,
  eventId: string,
  idempotencyKey: string | null,
  body: Record<string, unknown>,
  now = new Date(),
): Promise<{ response: ReplayResponse; replayed: boolean }> {
  const event = await ownedEvent(user, eventId);
  await enforce([{ key: `replay:user:${user.id}`, max: 30, windowSeconds: 60 }], now);

  if (!idempotencyKey) throw ValidationError.field("idempotency_key", "An Idempotency-Key header is required.");
  if (!KEY_RE.test(idempotencyKey)) throw ValidationError.field("idempotency_key", "The idempotency key field format is invalid.");

  const ids = parseDestinationIds(body.destination_ids);
  const hash = createHash("sha256").update(JSON.stringify([event.id, ids ?? "all"])).digest("hex");

  const existing = await stored(user, idempotencyKey, hash);
  if (existing) return { response: existing, replayed: true };

  const destinations = await chooseDestinations(event.source_id, event.event_type, ids);

  const result = await db().begin(async (tx) => {
    // A concurrent request with the same key waits here on the unique index, then inserts nothing.
    const [row] = await tx<{ id: number }[]>`
      insert into ${t("replay_requests")} (user_id, idempotency_key, event_id, request_hash, response, created_at)
      values (${user.id}, ${idempotencyKey}, ${event.id}, ${hash}, ${tx.json({})}, ${now})
      on conflict (user_id, idempotency_key) do nothing
      returning id`;
    if (!row) return null;

    const deliveryIds = await insertDeliveries(tx, event.id, destinations, "replay");
    // Stored in the same transaction, so a waiting duplicate never sees a placeholder.
    const response: ReplayResponse = { deliveries: (await deliveriesByIds(deliveryIds, tx)).map(deliveryResource) };
    await tx`update ${t("replay_requests")} set response = ${tx.json(response)} where id = ${row.id}`;
    return { response, deliveryIds };
  });

  if (!result) {
    const winner = await stored(user, idempotencyKey, hash);
    return { response: winner ?? { deliveries: [] }, replayed: true };
  }

  scheduleAttempts(result.deliveryIds);
  return { response: result.response, replayed: false };
}

function parseDestinationIds(raw: unknown): string[] | null {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 20) {
    throw ValidationError.field("destination_ids", "The destination ids field must be a list of 1 to 20 ids.");
  }
  const ids = new Set<string>();
  for (const value of raw) {
    if (typeof value !== "string" || !UUID_RE.test(value)) {
      throw ValidationError.field("destination_ids", "Every destination id must be a valid UUID.");
    }
    ids.add(value.toLowerCase());
  }
  return [...ids].sort();
}

async function stored(user: User, key: string, hash: string): Promise<ReplayResponse | null> {
  const [row] = await db()<{ request_hash: string; response: ReplayResponse }[]>`
    select request_hash, response from ${t("replay_requests")} where user_id = ${user.id} and idempotency_key = ${key}`;
  if (!row) return null;
  if (row.request_hash !== hash) {
    throw ValidationError.field("idempotency_key", "This Idempotency-Key was already used for a different request.");
  }
  return row.response;
}

async function chooseDestinations(sourceId: string, eventType: string, ids: string[] | null) {
  if (ids === null) {
    const rows = await db()<{ id: string; max_attempts: number; event_types: string[] | null }[]>`
      select id, max_attempts, event_types from ${t("destinations")} where source_id = ${sourceId} and enabled = true`;
    return rows.filter((d) => acceptsEventType(d.event_types, eventType));
  }

  const rows = await db()<{ id: string; max_attempts: number }[]>`
    select id, max_attempts from ${t("destinations")} where source_id = ${sourceId} and id in ${db()(ids)}`;
  if (rows.length !== ids.length) {
    // Unknown ids or another source's destinations: never fan out across sources.
    throw ValidationError.field("destination_ids", "Every destination must belong to this event's source.");
  }
  return rows;
}
