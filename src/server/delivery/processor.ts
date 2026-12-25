import "server-only";
import { config } from "../config";
import { decryptSecret, randomHex } from "../crypto";
import { db, t } from "../db";
import { UUID_RE } from "../http";
import { Backoff } from "./backoff";
import * as circuit from "./circuit";
import { acquireSlot } from "./dest-rate-limit";
import { send, type SendResult } from "./sender";
import { signatureHeader } from "./signer";
import { BlockedDestination, checkUrl } from "./url-guard";

/** Claims a delivery with a lease, sends one attempt and records the outcome fenced by the lease token (ADR 0003). */

export type ClaimedDelivery = {
  id: string;
  event_id: string;
  destination_id: string;
  kind: "initial" | "replay";
  attempts: number;
  max_attempts: number;
  url: string;
  signing_secret: string;
  enabled: boolean;
  timeout_seconds: number;
  rate_limit_per_minute: number;
  provider: string;
  event_type: string;
  headers: Record<string, unknown> | null;
  payload: string;
};

const DISABLED_HOLD_SECONDS = 300;
const DEFAULT_CONCURRENCY = 4;

/** A fixed instant when one is injected (tests), otherwise the real time at each call. */
const clockFor = (now?: Date) => () => now ?? new Date();

/**
 * Atomically take ownership of a due delivery, or of one whose previous owner's
 * lease expired. Returns the lease token, or null if it is not ours.
 */
export async function claim(deliveryId: string, now = new Date()): Promise<string | null> {
  if (!UUID_RE.test(deliveryId)) return null;
  const token = randomHex(16);
  const rows = await db()`
    update ${t("deliveries")} d set
      status = 'in_flight',
      lease_token = ${token},
      lease_expires_at = ${now}::timestamptz
        + make_interval(secs => x.timeout_seconds + ${config.delivery.leaseGraceSeconds}::int),
      updated_at = ${now}
    from ${t("destinations")} x
    where d.id = ${deliveryId} and x.id = d.destination_id
      and ((d.status = 'pending' and d.next_attempt_at <= ${now})
        or (d.status = 'in_flight' and d.lease_expires_at < ${now}))
    returning d.id`;
  return rows.length === 1 ? token : null;
}

export async function loadDelivery(deliveryId: string): Promise<ClaimedDelivery | null> {
  const [row] = await db()<ClaimedDelivery[]>`
    select d.id, d.event_id, d.destination_id, d.kind, d.attempts, d.max_attempts,
           x.url, x.signing_secret, x.enabled, x.timeout_seconds, x.rate_limit_per_minute,
           e.provider, e.event_type, e.headers, e.payload
    from ${t("deliveries")} d
    join ${t("destinations")} x on x.id = d.destination_id
    join ${t("webhook_events")} e on e.id = d.event_id
    where d.id = ${deliveryId}`;
  return row ?? null;
}

/** Claim and process one delivery. Returns false when there was nothing for this worker to do. */
export async function processDelivery(deliveryId: string, now?: Date): Promise<boolean> {
  const clock = clockFor(now);
  const token = await claim(deliveryId, clock());
  if (token === null) return false;

  const delivery = await loadDelivery(deliveryId);
  if (!delivery) return false;

  if (!delivery.enabled) {
    // Paused: hold without spending an attempt.
    const until = new Date(clock().getTime() + DISABLED_HOLD_SECONDS * 1000);
    await release(delivery, token, until, "Destination disabled", clock());
    return true;
  }

  // Back-pressure before any network I/O; deferrals spend no attempt (ADR 0005).
  const decision = await circuit.decide(delivery.destination_id, clock());
  if (!decision.allowed) {
    await release(delivery, token, decision.deferUntil, circuit.CIRCUIT_OPEN, clock());
    return true;
  }

  const wait = await acquireSlot({ id: delivery.destination_id, rateLimitPerMinute: delivery.rate_limit_per_minute }, clock());
  if (wait !== null) {
    if (decision.probe) await circuit.releaseProbe(delivery.destination_id, clock());
    await release(delivery, token, new Date(clock().getTime() + wait * 1000), "Rate limited", clock());
    return true;
  }

  const result = await attempt(delivery, token, now);

  if (result.outcome === "success") await circuit.recordSuccess(delivery.destination_id, clock());
  else if (result.outcome !== "blocked") await circuit.recordFailure(delivery.destination_id, decision.probe, clock());
  else if (decision.probe) await circuit.releaseProbe(delivery.destination_id, clock());
  return true;
}

/**
 * Process several deliveries with bounded concurrency. One failure does not stop
 * the others: its lease expires and the pump picks it up again.
 */
export async function processMany(ids: string[], now?: Date, concurrency = DEFAULT_CONCURRENCY): Promise<number> {
  const queue = [...new Set(ids)];
  let processed = 0;
  const worker = async () => {
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
      try {
        if (await processDelivery(id, now)) processed++;
      } catch (error) {
        console.error("delivery.process_failed", id, error instanceof Error ? error.message : error);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, queue.length)) }, worker));
  return processed;
}

/** Send one attempt for a claimed delivery and record it. */
export async function attempt(delivery: ClaimedDelivery, token: string, now?: Date): Promise<SendResult> {
  const clock = clockFor(now);
  const attemptNumber = delivery.attempts + 1;
  const startedAt = clock();
  const t0 = performance.now();

  let result: SendResult;
  try {
    const target = await checkUrl(delivery.url);
    result = await send(target, {
      body: delivery.payload,
      headers: outboundHeaders(delivery, attemptNumber, clock()),
      contentType: contentType(delivery.headers?.["content-type"]),
      timeoutSeconds: delivery.timeout_seconds,
    });
  } catch (error) {
    if (error instanceof BlockedDestination) {
      result = { outcome: "blocked", statusCode: null, error: `Blocked: ${error.message}`, responseExcerpt: null };
    } else {
      // Anything else (for example a secret that no longer decrypts) spends an attempt, so a
      // delivery that can never be prepared ends in the dead letters instead of looping forever.
      console.error("delivery.prepare_failed", delivery.id, error instanceof Error ? error.message : error);
      result = { outcome: "network_error", statusCode: null, error: "Internal error before sending", responseExcerpt: null };
    }
  }

  const durationMs = Math.round(performance.now() - t0);
  await record(delivery, token, attemptNumber, startedAt, durationMs, result, clock());
  return result;
}

/** Put a claimed delivery back to pending without spending an attempt (rate limit, open circuit, paused destination). */
export async function release(
  delivery: { id: string },
  token: string,
  until: Date,
  reason: string | null = null,
  now = new Date(),
): Promise<boolean> {
  const rows = await db()`
    update ${t("deliveries")}
    set status = 'pending', next_attempt_at = ${until}, lease_token = null, lease_expires_at = null,
        last_error = ${reason}, updated_at = ${now}
    where id = ${delivery.id} and lease_token = ${token} and status = 'in_flight'
    returning id`;
  return rows.length === 1;
}

/** Event fields come from the provider, so keep header values to printable ASCII. */
const headerSafe = (value: string) => value.replace(/[^\x20-\x7e]/g, "?").slice(0, 512);

function outboundHeaders(delivery: ClaimedDelivery, attemptNumber: number, now: Date): Record<string, string> {
  return {
    "Relaybox-Signature": signatureHeader(decryptSecret(delivery.signing_secret), Math.floor(now.getTime() / 1000), delivery.payload),
    "Relaybox-Event-Id": delivery.event_id,
    "Idempotency-Key": delivery.event_id,
    "Relaybox-Delivery-Id": delivery.id,
    "Relaybox-Attempt": String(attemptNumber),
    "Relaybox-Delivery-Kind": delivery.kind,
    "Relaybox-Event-Type": headerSafe(delivery.event_type),
    "Relaybox-Provider": headerSafe(delivery.provider),
  };
}

function contentType(value: unknown): string {
  if (typeof value === "string" && value.length <= 200 && /^[\w.+-]+\/[\w.+-]+(;[ \t]*charset=[\w-]+)?$/i.test(value)) {
    return value;
  }
  return "application/json";
}

async function record(
  delivery: ClaimedDelivery,
  token: string,
  attemptNumber: number,
  startedAt: Date,
  durationMs: number,
  result: SendResult,
  now: Date,
): Promise<void> {
  let status: "delivered" | "dead" | "pending";
  let nextAttemptAt: Date | null = null;
  if (result.outcome === "success") status = "delivered";
  else if (attemptNumber >= delivery.max_attempts) status = "dead";
  else {
    status = "pending";
    const backoff = new Backoff(config.delivery.backoffBaseSeconds, config.delivery.backoffCapSeconds);
    nextAttemptAt = new Date(now.getTime() + backoff.delay(attemptNumber) * 1000);
  }

  const applied = await db().begin(async (tx) => {
    // Fencing: only the current lease holder may record an outcome.
    const updated = await tx`
      update ${t("deliveries")} set
        status = ${status}, next_attempt_at = ${nextAttemptAt},
        delivered_at = ${status === "delivered" ? now : null}, dead_at = ${status === "dead" ? now : null},
        attempts = ${attemptNumber}, last_status_code = ${result.statusCode}, last_error = ${result.error},
        lease_token = null, lease_expires_at = null, updated_at = ${now}
      where id = ${delivery.id} and lease_token = ${token} and status = 'in_flight'
      returning id`;
    const won = updated.length === 1;
    const error = won ? result.error : `${result.error ?? ""} (lease lost; result not applied)`.trim().slice(0, 500);

    // "insert ... select" so a delivery deleted mid-flight does not raise a foreign key error.
    await tx`
      insert into ${t("delivery_attempts")}
        (delivery_id, attempt_number, started_at, duration_ms, status_code, outcome, error, response_excerpt, created_at)
      select d.id, ${attemptNumber}::smallint, ${startedAt}::timestamptz, ${durationMs}::int,
             ${result.statusCode}::smallint, ${result.outcome}::text, ${error}::text, ${result.responseExcerpt}::text,
             ${now}::timestamptz
      from ${t("deliveries")} d where d.id = ${delivery.id}`;
    return won;
  });

  // The retry needs no queued job: the row is due at next_attempt_at and the pump finds it.
  if (!applied) console.warn("delivery.stale_lease", delivery.id);
}
