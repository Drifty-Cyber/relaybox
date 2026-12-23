import "server-only";
import { t, type Db, type Sql } from "../db";

/**
 * Creates pending delivery rows (the outbox). Always called inside the
 * transaction that stores the event or the replay request.
 */

type Target = { id: string; max_attempts: number };

export async function insertDeliveries(
  tx: Db,
  eventId: string,
  destinations: Target[],
  kind: "initial" | "replay",
): Promise<string[]> {
  if (destinations.length === 0) return [];

  const now = new Date();
  const rows = destinations.map((destination) => ({
    event_id: eventId,
    destination_id: destination.id,
    kind,
    status: "pending",
    attempts: 0,
    max_attempts: destination.max_attempts,
    next_attempt_at: now,
    created_at: now,
    updated_at: now,
  }));
  // A transaction is callable like the pool; the library types drop that signature.
  const sql = tx as Sql;
  const inserted = await sql<{ id: string }[]>`insert into ${t("deliveries")} ${sql(rows)} returning id`;

  return inserted.map((row) => row.id);
}

/** Event-type filter: null or empty means every event; otherwise exact, `*`, or `prefix.*`. */
function accepts(patterns: string[] | null, eventType: string): boolean {
  if (!patterns || patterns.length === 0) return true;
  return patterns.some(
    (pattern) =>
      pattern === "*" || pattern === eventType || (pattern.endsWith(".*") && eventType.startsWith(pattern.slice(0, -1))),
  );
}

export async function planInitial(tx: Db, sourceId: string, eventId: string, eventType: string): Promise<string[]> {
  // A transaction is callable like the pool; the library types drop that signature.
  const sql = tx as Sql;
  const destinations = await sql<(Target & { event_types: string[] | null })[]>`
    select id, max_attempts, event_types from ${t("destinations")}
    where source_id = ${sourceId} and enabled
    order by created_at, id`;

  return insertDeliveries(
    tx,
    eventId,
    destinations.filter((destination) => accepts(destination.event_types, eventType)),
    "initial",
  );
}
