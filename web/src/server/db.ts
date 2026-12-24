import "server-only";
import postgres from "postgres";
import { connectionConfig } from "../../db/connection.mjs";
import { schemaName } from "./config";

export type Sql = postgres.Sql<Record<string, never>>;
export type Tx = postgres.TransactionSql<Record<string, never>>;
/** Either the pool or a transaction; services accept both so callers can compose them. */
export type Db = Sql | Tx;

const globalForDb = globalThis as unknown as { __relayboxSql?: Sql };

/**
 * One small pool per server instance, connected through a transaction-mode pooler
 * (Neon's pooled endpoint, or Supabase's Supavisor). Such poolers cannot keep session
 * state: prepared statements are off, every table is schema-qualified (see t()) instead
 * of relying on search_path, and nothing uses LISTEN, SET or session advisory locks.
 */
export function db(): Sql {
  if (!globalForDb.__relayboxSql) {
    const raw = process.env.DATABASE_URL;
    if (!raw) throw new Error("DATABASE_URL is not set");
    const { url, ssl } = connectionConfig(raw);
    const options: postgres.Options<Record<string, never>> & { max_pipeline?: number } = {
      max: Number.parseInt(process.env.RELAYBOX_DB_POOL_MAX || "3", 10),
      ssl,
      prepare: false,
      // Some transaction poolers hang on pipelined queries (postgres.js README, "Connection poolers").
      max_pipeline: 1,
      // Idle connections close after 20 s, far below Neon's 5 minute auto-suspend, so the pool
      // never keeps the database awake. A suspended compute wakes in about a second; 15 s
      // leaves room for that on the first query.
      idle_timeout: 20,
      max_lifetime: 60 * 5,
      connect_timeout: 15,
      onnotice: () => {},
      transform: { undefined: null },
    };
    globalForDb.__relayboxSql = postgres(url, options) as unknown as Sql;
  }
  return globalForDb.__relayboxSql;
}

export async function closeDb(): Promise<void> {
  const sql = globalForDb.__relayboxSql;
  globalForDb.__relayboxSql = undefined;
  if (sql) await sql.end({ timeout: 5 });
}

/** A schema-qualified, escaped table identifier, e.g. t("sources") for "relaybox"."sources". */
export function t(table: string) {
  if (!/^[a-z_][a-z0-9_]*$/.test(table)) throw new Error("bad table name");
  return db()(`${schemaName()}.${table}`);
}
