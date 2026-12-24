import "server-only";
import { config } from "./config";
import { encryptSecret, randomHex } from "./crypto";
import { db, t } from "./db";
import { CIRCUIT_OPEN } from "./delivery/circuit";
import { scheduleAttempts } from "./delivery/dispatch";
import { BlockedDestination, checkUrl } from "./delivery/url-guard";
import { HttpError, ValidationError } from "./http";
import { iso, ownedSource, rejectNul } from "./sources";
import { Validator } from "./validation";

export const MAX_DESTINATIONS_PER_SOURCE = 20;
/** Deliveries tried right after a circuit reset; the pump sends the rest at its usual pace. */
const RESET_ATTEMPTS = 10;
const MAX_EVENT_TYPES = 50;
const EVENT_TYPE_RE = /^[A-Za-z0-9_.*-]{1,100}$/;

type DestinationRow = {
  id: string;
  source_id: string;
  name: string;
  url: string;
  event_types: string[] | null;
  enabled: boolean;
  max_attempts: number;
  rate_limit_per_minute: number;
  timeout_seconds: number;
  circuit_state: "closed" | "open" | "half_open";
  consecutive_failures: number;
  circuit_opened_until: Date | null;
  created_at: Date;
};

/** Event-type filter: null or empty means every event; otherwise exact, "*" or "prefix.*". */
export function acceptsEventType(eventTypes: string[] | null, type: string): boolean {
  if (!eventTypes || eventTypes.length === 0) return true;
  return eventTypes.some(
    (pattern) => pattern === "*" || pattern === type || (pattern.endsWith(".*") && type.startsWith(pattern.slice(0, -1))),
  );
}

/** Built field by field so the signing secret can never leak through. */
function destinationResource(row: DestinationRow) {
  return {
    id: row.id,
    source_id: row.source_id,
    name: row.name,
    url: row.url,
    event_types: row.event_types,
    enabled: row.enabled,
    max_attempts: row.max_attempts,
    rate_limit_per_minute: row.rate_limit_per_minute,
    timeout_seconds: row.timeout_seconds,
    circuit_state: row.circuit_state,
    consecutive_failures: row.consecutive_failures,
    circuit_opened_until: iso(row.circuit_opened_until),
    created_at: iso(row.created_at),
  };
}

/** 32 bytes from the CSPRNG. */
const newSigningSecret = () => `rbx_${randomHex(32)}`;

/** 404 if it does not exist, 403 if its source belongs to someone else. */
async function ownedDestination(userId: number, id: string): Promise<DestinationRow> {
  const [row] = await db()<(DestinationRow & { user_id: string })[]>`
    select d.*, s.user_id from ${t("destinations")} d
    join ${t("sources")} s on s.id = d.source_id
    where d.id = ${id}`;
  if (!row) throw new HttpError(404, "Not found.");
  if (Number(row.user_id) !== userId) throw new HttpError(403, "This action is unauthorized.");
  return row;
}

function parse(input: Record<string, unknown>, creating: boolean) {
  const v = new Validator(input);
  const sent = (field: string) => v.has(field);

  const name = creating || sent("name") ? v.string("name", { required: true, max: 100 }) : undefined;
  const url = creating || sent("url") ? v.string("url", { required: true, max: 2048 }) : undefined;
  rejectNul(v, "name", name);

  let eventTypes: string[] | null | undefined;
  if (sent("event_types")) {
    const raw = input.event_types;
    if (raw === null || raw === "") eventTypes = null;
    else if (!Array.isArray(raw)) v.fail("event_types", "The event types field must be an array.");
    else if (raw.length > MAX_EVENT_TYPES) v.fail("event_types", `The event types field must not have more than ${MAX_EVENT_TYPES} items.`);
    else {
      raw.forEach((item, i) => {
        if (typeof item !== "string" || !EVENT_TYPE_RE.test(item)) v.fail(`event_types.${i}`, `The event_types.${i} field format is invalid.`);
      });
      eventTypes = raw as string[];
    }
  }

  const enabled = v.bool("enabled");
  const int = (field: string, min: number, max: number) =>
    sent(field) ? v.int(field, { required: true, min, max }) : undefined;
  const maxAttempts = int("max_attempts", 1, 20);
  const rateLimit = int("rate_limit_per_minute", 1, 6000);
  const timeout = int("timeout_seconds", 1, 30);
  v.validate();

  return { name, url, eventTypes, enabled, maxAttempts, rateLimit, timeout };
}

async function assertSafeUrl(url: string): Promise<void> {
  try {
    await checkUrl(url);
  } catch (error) {
    if (!(error instanceof BlockedDestination)) throw error;
    throw ValidationError.field("url", `Destination URL is not allowed: ${error.message}`);
  }
}

export async function listDestinations(userId: number, sourceId: string) {
  await ownedSource(userId, sourceId);
  const rows = await db()<DestinationRow[]>`
    select * from ${t("destinations")} where source_id = ${sourceId} order by created_at, id`;
  return rows.map(destinationResource);
}

/** The signing secret is returned here and on rotation only. */
export async function createDestination(userId: number, sourceId: string, input: Record<string, unknown>) {
  await ownedSource(userId, sourceId);
  const data = parse(input, true);
  await assertSafeUrl(data.url!);

  const secret = newSigningSecret();
  const row = await db().begin(async (tx) => {
    // Locks the source so parallel creates cannot pass the limit together.
    const [source] = await tx`select id from ${t("sources")} where id = ${sourceId} and user_id = ${userId} for no key update`;
    if (!source) throw new HttpError(404, "Not found.");
    const [{ count }] = await tx<{ count: number }[]>`
      select count(*)::int as count from ${t("destinations")} where source_id = ${sourceId}`;
    if (count >= MAX_DESTINATIONS_PER_SOURCE) {
      throw ValidationError.field("url", "This source already has the maximum number of destinations.");
    }

    const [created] = await tx<DestinationRow[]>`
      insert into ${t("destinations")}
        (source_id, name, url, event_types, signing_secret, enabled, max_attempts, rate_limit_per_minute, timeout_seconds)
      values (${sourceId}, ${data.name!}, ${data.url!}, ${data.eventTypes ? tx.json(data.eventTypes) : null},
              ${encryptSecret(secret)}, ${data.enabled ?? true},
              ${data.maxAttempts ?? config.delivery.defaultMaxAttempts},
              ${data.rateLimit ?? config.delivery.defaultRateLimitPerMinute},
              ${data.timeout ?? config.delivery.defaultTimeoutSeconds})
      returning *`;
    return created;
  });
  return { data: destinationResource(row), signing_secret: secret };
}

export async function getDestination(userId: number, id: string) {
  return destinationResource(await ownedDestination(userId, id));
}

export async function updateDestination(userId: number, id: string, input: Record<string, unknown>) {
  const current = await ownedDestination(userId, id);
  const data = parse(input, false);
  if (data.url !== undefined) await assertSafeUrl(data.url);

  const changes = Object.fromEntries(
    Object.entries({
      name: data.name,
      url: data.url,
      event_types: data.eventTypes && db().json(data.eventTypes),
      enabled: data.enabled,
      max_attempts: data.maxAttempts,
      rate_limit_per_minute: data.rateLimit,
      timeout_seconds: data.timeout,
    }).filter(([, value]) => value !== undefined),
  );
  if (Object.keys(changes).length === 0) return destinationResource(current);

  const [row] = await db()<DestinationRow[]>`
    update ${t("destinations")} set ${db()(changes as Record<string, never>)}, updated_at = now()
    where id = ${id}
    returning *`;
  if (!row) throw new HttpError(404, "Not found.");
  return destinationResource(row);
}

export async function deleteDestination(userId: number, id: string): Promise<void> {
  await ownedDestination(userId, id);
  await db()`delete from ${t("destinations")} where id = ${id}`;
}

export async function rotateSecret(userId: number, id: string) {
  await ownedDestination(userId, id);
  const secret = newSigningSecret();
  const [row] = await db()<DestinationRow[]>`
    update ${t("destinations")} set signing_secret = ${encryptSecret(secret)}, updated_at = now()
    where id = ${id}
    returning *`;
  if (!row) throw new HttpError(404, "Not found.");
  return { data: destinationResource(row), signing_secret: secret };
}

/**
 * Close the circuit and release the deliveries it was holding back. Without the second
 * step they would keep waiting for the old cooldown (up to 30 minutes) after the reset.
 */
export async function resetCircuit(userId: number, id: string, now = new Date()) {
  await ownedDestination(userId, id);
  const { row, released } = await db().begin(async (tx) => {
    const [row] = await tx<DestinationRow[]>`
      update ${t("destinations")} set
        circuit_state = 'closed', consecutive_failures = 0, circuit_open_count = 0,
        circuit_opened_until = null, updated_at = ${now}
      where id = ${id}
      returning *`;
    const released = await tx<{ id: string }[]>`
      update ${t("deliveries")} set next_attempt_at = ${now}, updated_at = ${now}
      where destination_id = ${id} and status = 'pending' and last_error = ${CIRCUIT_OPEN} and next_attempt_at > ${now}
      returning id`;
    return { row, released };
  });
  if (!row) throw new HttpError(404, "Not found.");
  scheduleAttempts(released.slice(0, RESET_ATTEMPTS).map((d) => d.id));
  return destinationResource(row);
}
