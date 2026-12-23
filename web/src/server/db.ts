import "server-only";
import postgres from "postgres";
import { schemaName } from "./config";

export type Sql = postgres.Sql<Record<string, never>>;
export type Tx = postgres.TransactionSql<Record<string, never>>;
/** Either the pool or a transaction; services accept both so callers can compose them. */
export type Db = Sql | Tx;

const globalForDb = globalThis as unknown as { __relayboxSql?: Sql };

/**
 * One small pool per server instance. Supabase's transaction pooler cannot keep
 * prepared statements, so they are off, and every table is schema-qualified
 * (see t()) because search_path does not survive transaction pooling.
 */
export function db(): Sql {
  if (!globalForDb.__relayboxSql) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    const options: postgres.Options<Record<string, never>> & { max_pipeline?: number } = {
      max: Number.parseInt(process.env.RELAYBOX_DB_POOL_MAX || "3", 10),
      prepare: false,
      // Older Supavisor versions can hang on pipelined queries (postgres.js README, "Connection poolers").
      max_pipeline: 1,
      idle_timeout: 20,
      connect_timeout: 10,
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
