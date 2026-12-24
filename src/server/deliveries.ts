import "server-only";
import type { User } from "./auth";
import { db, t, type Db } from "./db";
import { scheduleAttempts } from "./delivery/dispatch";
import { iso as isoTime } from "./sources";
import { HttpError } from "./http";
import { decodeCursor, pageOf } from "./pagination";
import { enforce } from "./rate-limit";

export const DELIVERY_STATUSES = ["pending", "in_flight", "delivered", "dead"] as const;

export type DeliveryRow = {
  id: string;
  event_id: string;
  destination_id: string;
  destination_name: string;
  kind: string;
  status: string;
  attempts: number;
  max_attempts: number;
  next_attempt_at: Date | null;
  last_status_code: number | null;
  last_error: string | null;
  delivered_at: Date | null;
  dead_at: Date | null;
  created_at: Date;
};

const iso = (d: Date | null) => isoTime(d ? new Date(d) : null);

/** The Delivery shape from docs/api.md. */
export function deliveryResource(row: DeliveryRow) {
  return {
    id: row.id,
    event_id: row.event_id,
    destination_id: row.destination_id,
    destination_name: row.destination_name,
    kind: row.kind,
    status: row.status,
    attempts: Number(row.attempts),
    max_attempts: Number(row.max_attempts),
    next_attempt_at: iso(row.next_attempt_at),
    last_status_code: row.last_status_code === null ? null : Number(row.last_status_code),
    last_error: row.last_error,
    delivered_at: iso(row.delivered_at),
    dead_at: iso(row.dead_at),
    created_at: iso(row.created_at),
  };
}

/** Select list for DeliveryRow; the caller joins destinations as `dest`. */
export const deliveryColumns = () => db()`
  d.id, d.event_id, d.destination_id, dest.name as destination_name, d.kind, d.status, d.attempts, d.max_attempts,
  d.next_attempt_at, d.last_status_code, d.last_error, d.delivered_at, d.dead_at, d.created_at`;

type CircuitRow = DeliveryRow & { source_id: string; circuit_open_until: Date | null };

/** Extra columns for CircuitRow: set only while the destination's circuit holds deliveries back. */
const circuitColumns = (now: Date) => db()`
  dest.source_id,
  case when dest.circuit_state <> 'closed' and dest.circuit_opened_until > ${now} then dest.circuit_opened_until end as circuit_open_until`;

/** A Delivery plus what the owner needs to know about a wait. Not used in stored replay responses, where it would go stale. */
const withCircuit = (row: CircuitRow) => ({
  ...deliveryResource(row),
  source_id: row.source_id,
  circuit_open_until: iso(row.circuit_open_until),
});

export async function deliveriesByIds(ids: string[], sql: Db = db()): Promise<DeliveryRow[]> {
  if (ids.length === 0) return [];
  return sql<DeliveryRow[]>`
    select ${deliveryColumns()}
    from ${t("deliveries")} d join ${t("destinations")} dest on dest.id = d.destination_id
    where d.id in ${sql(ids)}
    order by d.created_at, d.id`;
}

export async function listDeliveries(user: User, query: { status?: string | null; cursor?: string | null }) {
  const status = query.status || null;
  if (status !== null && !(DELIVERY_STATUSES as readonly string[]).includes(status)) {
    throw new HttpError(422, "The selected status is invalid.");
  }
  const cursor = decodeCursor(query.cursor);
  const sql = db();

  const rows = await sql<(CircuitRow & { cursor_at: string })[]>`
    select ${deliveryColumns()}, ${circuitColumns(new Date())}, d.created_at::text as cursor_at
    from ${t("deliveries")} d
    join ${t("destinations")} dest on dest.id = d.destination_id
    join ${t("sources")} s on s.id = dest.source_id
    where s.user_id = ${user.id}
    ${status ? sql`and d.status = ${status}` : sql``}
    ${cursor?.dir === "next" ? sql`and (d.created_at, d.id) < (${cursor.at}::timestamptz, ${cursor.id}::uuid)` : sql``}
    ${cursor?.dir === "prev" ? sql`and (d.created_at, d.id) > (${cursor.at}::timestamptz, ${cursor.id}::uuid)` : sql``}
    order by ${cursor?.dir === "prev" ? sql`d.created_at asc, d.id asc` : sql`d.created_at desc, d.id desc`}
    limit 26`;

  const { page, meta } = pageOf(rows, cursor);
  return { data: page.map(withCircuit), meta };
}

/** Load a delivery the user owns: 404 if missing, 403 if someone else's. */
async function ownedDelivery(user: User, id: string, now = new Date()): Promise<CircuitRow> {
  const [row] = await db()<(CircuitRow & { owner_id: number })[]>`
    select ${deliveryColumns()}, ${circuitColumns(now)}, s.user_id as owner_id
    from ${t("deliveries")} d
    join ${t("destinations")} dest on dest.id = d.destination_id
    join ${t("sources")} s on s.id = dest.source_id
    where d.id = ${id}`;
  if (!row) throw new HttpError(404, "Not found.");
  if (Number(row.owner_id) !== user.id) throw new HttpError(403, "This action is unauthorized.");
  return row;
}

export async function showDelivery(user: User, id: string) {
  const row = await ownedDelivery(user, id);
  const attempts = await db()<
    {
      id: string;
      attempt_number: number;
      started_at: Date;
      duration_ms: number;
      status_code: number | null;
      outcome: string;
      error: string | null;
      response_excerpt: string | null;
    }[]
  >`
    select id, attempt_number, started_at, duration_ms, status_code, outcome, error, response_excerpt
    from ${t("delivery_attempts")} where delivery_id = ${id}
    order by attempt_number, created_at`;

  return {
    ...withCircuit(row),
    attempts_list: attempts.map((a) => ({
      id: a.id,
      attempt_number: Number(a.attempt_number),
      started_at: iso(a.started_at),
      duration_ms: Number(a.duration_ms),
      status_code: a.status_code === null ? null : Number(a.status_code),
      outcome: a.outcome,
      error: a.error,
      response_excerpt: a.response_excerpt,
    })),
  };
}

/** Requeue a dead delivery with a fresh attempt budget. Conditional on `dead`, so repeats are a 409. */
export async function retryDelivery(user: User, id: string, now = new Date()) {
  await ownedDelivery(user, id);
  await enforce([{ key: `replay:user:${user.id}`, max: 30, windowSeconds: 60 }], now);

  const updated = await db()`
    update ${t("deliveries")} d set
      status = 'pending', next_attempt_at = ${now}, dead_at = null, updated_at = ${now},
      max_attempts = d.attempts + dest.max_attempts
    from ${t("destinations")} dest
    where d.id = ${id} and d.status = 'dead' and dest.id = d.destination_id`;
  if (updated.count !== 1) throw new HttpError(409, "Only dead deliveries can be retried.");

  scheduleAttempts([id]);
  return withCircuit(await ownedDelivery(user, id, now));
}
