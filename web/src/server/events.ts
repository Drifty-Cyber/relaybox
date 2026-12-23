import "server-only";
import type { User } from "./auth";
import { db, t } from "./db";
import { deliveryColumns, deliveryResource, type DeliveryRow } from "./deliveries";
import { HttpError, UUID_RE, ValidationError } from "./http";
import { decodeCursor, pageOf } from "./pagination";
import { iso } from "./sources";

type EventRow = {
  id: string;
  source_id: string;
  source_name: string;
  provider: string;
  provider_event_id: string;
  event_type: string;
  received_at: Date;
  pending: number;
  in_flight: number;
  delivered: number;
  dead: number;
};

const counts = () => db()`
  left join lateral (
    select
      count(*) filter (where d.status = 'pending')::int as pending,
      count(*) filter (where d.status = 'in_flight')::int as in_flight,
      count(*) filter (where d.status = 'delivered')::int as delivered,
      count(*) filter (where d.status = 'dead')::int as dead
    from ${t("deliveries")} d where d.event_id = e.id
  ) c on true`;

function summary(row: EventRow) {
  return {
    id: row.id,
    source_id: row.source_id,
    source_name: row.source_name,
    provider: row.provider,
    provider_event_id: row.provider_event_id,
    event_type: row.event_type,
    received_at: iso(new Date(row.received_at)),
    deliveries: { pending: row.pending, in_flight: row.in_flight, delivered: row.delivered, dead: row.dead },
  };
}

export async function listEvents(
  user: User,
  query: { source?: string | null; type?: string | null; status?: string | null; cursor?: string | null },
) {
  const errors: Record<string, string[]> = {};
  const source = query.source || null;
  const type = query.type || null;
  const status = query.status || null;
  if (source !== null && !UUID_RE.test(source)) errors.source = ["The source field must be a valid UUID."];
  if (type !== null && type.length > 200) errors.type = ["The type field must not be greater than 200 characters."];
  if (status !== null && !["pending", "delivered", "dead"].includes(status)) errors.status = ["The selected status is invalid."];
  if (Object.keys(errors).length) {
    throw new ValidationError(errors);
  }
  const cursor = decodeCursor(query.cursor);
  const states = status === "pending" ? ["pending", "in_flight"] : status ? [status] : [];
  const sql = db();

  const rows = await sql<(EventRow & { cursor_at: string })[]>`
    select e.id, e.source_id, s.name as source_name, e.provider, e.provider_event_id, e.event_type, e.received_at,
           c.pending, c.in_flight, c.delivered, c.dead, e.received_at::text as cursor_at
    from ${t("webhook_events")} e
    join ${t("sources")} s on s.id = e.source_id
    ${counts()}
    where s.user_id = ${user.id}
    ${source ? sql`and e.source_id = ${source}` : sql``}
    ${type ? sql`and e.event_type = ${type}` : sql``}
    ${states.length ? sql`and exists (select 1 from ${t("deliveries")} d where d.event_id = e.id and d.status in ${sql(states)})` : sql``}
    ${cursor?.dir === "next" ? sql`and (e.received_at, e.id) < (${cursor.at}::timestamptz, ${cursor.id}::uuid)` : sql``}
    ${cursor?.dir === "prev" ? sql`and (e.received_at, e.id) > (${cursor.at}::timestamptz, ${cursor.id}::uuid)` : sql``}
    order by ${cursor?.dir === "prev" ? sql`e.received_at asc, e.id asc` : sql`e.received_at desc, e.id desc`}
    limit 26`;

  const { page, meta } = pageOf(rows, cursor);
  return { data: page.map(summary), meta };
}

/** Load an event the user owns: 404 if missing, 403 if someone else's. */
export async function ownedEvent(user: User, id: string) {
  const [row] = await db()<(EventRow & { owner_id: number; headers: Record<string, string>; payload: string })[]>`
    select e.id, e.source_id, s.name as source_name, s.user_id as owner_id, e.provider, e.provider_event_id,
           e.event_type, e.received_at, e.headers, e.payload, c.pending, c.in_flight, c.delivered, c.dead
    from ${t("webhook_events")} e
    join ${t("sources")} s on s.id = e.source_id
    ${counts()}
    where e.id = ${id}`;
  if (!row) throw new HttpError(404, "Not found.");
  if (Number(row.owner_id) !== user.id) throw new HttpError(403, "This action is unauthorized.");
  return row;
}

export async function showEvent(user: User, id: string) {
  const row = await ownedEvent(user, id);
  const deliveries = await db()<DeliveryRow[]>`
    select ${deliveryColumns()}
    from ${t("deliveries")} d join ${t("destinations")} dest on dest.id = d.destination_id
    where d.event_id = ${id}
    order by d.created_at, d.id`;

  return {
    ...summary(row),
    headers: row.headers ?? {},
    payload: row.payload,
    deliveries_list: deliveries.map(deliveryResource),
  };
}
