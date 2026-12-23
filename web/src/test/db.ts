import { afterAll, beforeEach } from "vitest";
import { closeDb, db, t } from "@/server/db";

const TABLES = [
  "delivery_attempts",
  "deliveries",
  "replay_requests",
  "webhook_events",
  "destinations",
  "sources",
  "sessions",
  "users",
  "rate_limits",
];

/** Call at the top of a DB-backed test file: wipes every table before each test and closes the pool after. */
export function useDatabase() {
  beforeEach(async () => {
    await db()`truncate ${db()(TABLES.map((name) => `${process.env.RELAYBOX_DB_SCHEMA}.${name}`))} restart identity cascade`;
  });
  afterAll(async () => {
    await closeDb();
  });
}

export { db, t };
