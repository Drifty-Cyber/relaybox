import "server-only";
import { isUtf8 } from "node:buffer";
import { decryptSecret, sha256Hex } from "../crypto";
import { db, t, type Sql } from "../db";
import { scheduleAttempts } from "../delivery/dispatch";
import { HttpError } from "../http";
import { planInitial } from "./planner";
import { InvalidSignature, verifiers, type Provider, type VerifiedEvent } from "./verifiers";

/**
 * Verify, store, then acknowledge (ADR 0002). Dedupe is enforced by the unique
 * index, not by a read before the write, so concurrent duplicates collapse to
 * one row. Responses never say which verification step failed.
 */

/** Headers worth keeping for audit and debugging. */
export const STORED_HEADERS = [
  "content-type",
  "user-agent",
  "stripe-signature",
  "x-paystack-signature",
  "x-github-event",
  "x-github-delivery",
  "x-github-hook-id",
  "x-hub-signature-256",
];

export type IngestSource = { id: string; provider: Provider; signing_secret: string };
export type IngestResult = { eventId: string; duplicate: boolean; deliveryIds: string[] };

export async function findSource(token: string): Promise<IngestSource | null> {
  const [source] = await db()<IngestSource[]>`
    select id, provider, signing_secret from ${t("sources")} where ingest_token = ${token}`;
  return source ?? null;
}

async function store(
  source: IngestSource,
  verified: VerifiedEvent,
  body: Buffer,
  headers: Record<string, string>,
): Promise<IngestResult> {
  const now = new Date();
  const bodyHash = sha256Hex(body);
  const stored: Record<string, string> = {};
  for (const name of STORED_HEADERS) {
    if (Object.hasOwn(headers, name)) stored[name] = headers[name];
  }

  return db().begin(async (tx) => {
    // A transaction is callable like the pool; the library types drop that signature.
    const sql = tx as unknown as Sql;

    // A redelivery of an event stored before the key format changed is still a duplicate.
    if (verified.legacyEventId !== undefined) {
      const [legacy] = await sql<{ id: string }[]>`
        select id from ${t("webhook_events")}
        where source_id = ${source.id} and provider_event_id = ${verified.legacyEventId} and payload_sha256 = ${bodyHash}`;
      if (legacy) return { eventId: legacy.id, duplicate: true, deliveryIds: [] };
    }

    const [inserted] = await sql<{ id: string }[]>`
      insert into ${t("webhook_events")}
        (source_id, provider, provider_event_id, event_type, headers, payload, payload_sha256, received_at)
      values (${source.id}, ${source.provider}, ${verified.providerEventId}, ${verified.eventType},
              ${db().json(stored)}, ${body.toString("utf8")}, ${bodyHash}, ${now})
      on conflict (source_id, provider_event_id) do nothing
      returning id`;

    if (!inserted) {
      const [existing] = await sql<{ id: string }[]>`
        select id from ${t("webhook_events")}
        where source_id = ${source.id} and provider_event_id = ${verified.providerEventId}`;
      return { eventId: existing.id, duplicate: true, deliveryIds: [] };
    }

    await sql`
      update ${t("sources")} set events_received = events_received + 1, last_event_at = ${now}
      where id = ${source.id}`;

    const deliveryIds = await planInitial(sql, source.id, inserted.id, verified.eventType);

    return { eventId: inserted.id, duplicate: false, deliveryIds };
  });
}

export async function receive(source: IngestSource, body: Buffer, headers: Record<string, string>): Promise<IngestResult> {
  const secret = decryptSecret(source.signing_secret);

  let verified: VerifiedEvent;
  try {
    verified = verifiers[source.provider](body, headers, secret);
  } catch (error) {
    if (!(error instanceof InvalidSignature)) throw error;
    // Count only: rejected bodies are attacker-controlled and are never stored.
    await db()`update ${t("sources")} set signatures_rejected = signatures_rejected + 1 where id = ${source.id}`;
    console.info("ingest.rejected", { source: source.id, reason: error.message });
    throw new HttpError(401, "Invalid signature.");
  }

  // The payload column is text. Refuse what it cannot hold byte for byte rather than alter it.
  if (!isUtf8(body) || body.includes(0)) {
    throw new HttpError(422, "Payload must be UTF-8 text.");
  }

  const result = await store(source, verified, body, headers);

  // Committed: the provider can be acknowledged. Scheduling is only a nudge,
  // and the pump picks up anything it misses (ADR 0003).
  try {
    scheduleAttempts(result.deliveryIds);
  } catch (error) {
    console.warn("ingest.schedule_failed", error instanceof Error ? error.message : error);
  }

  return result;
}
