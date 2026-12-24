#!/usr/bin/env node
// Applies web/db/migrations/*.sql in order to DATABASE_URL, inside the schema
// named by RELAYBOX_DB_SCHEMA (default "relaybox"). Forward-only; each file runs
// in one transaction and is recorded in <schema>.schema_migrations.
//
//   node scripts/migrate.mjs            (reads .env.local if present)
//   node scripts/migrate.mjs --status
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { connectionConfig } from "../db/connection.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export function loadEnvFile(file) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || process.env[m[1]] !== undefined) continue;
    process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
}

export function validSchema(name) {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(name) || name === "public" || name.startsWith("pg_")) {
    throw new Error(`Invalid schema name "${name}": use a lower-case identifier other than public.`);
  }
  return name;
}

export async function migrate({ url: rawUrl, schema, log = console.log }) {
  validSchema(schema);
  const { url, ssl } = connectionConfig(rawUrl);
  const sql = postgres(url, { max: 1, ssl, prepare: false, connect_timeout: 15, onnotice: () => {} });
  try {
    await sql.unsafe(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
    await sql.unsafe(
      `CREATE TABLE IF NOT EXISTS "${schema}".schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`,
    );
    await sql.unsafe(`ALTER TABLE "${schema}".schema_migrations ENABLE ROW LEVEL SECURITY`);

    const dir = join(root, "db", "migrations");
    const files = readdirSync(dir).filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f)).sort();
    const applied = new Set((await sql.unsafe(`SELECT name FROM "${schema}".schema_migrations`)).map((r) => r.name));

    for (const file of files) {
      if (applied.has(file)) continue;
      const body = readFileSync(join(dir, file), "utf8").replaceAll("__SCHEMA__", schema);
      await sql.begin(async (tx) => {
        await tx.unsafe(body);
        await tx.unsafe(`INSERT INTO "${schema}".schema_migrations (name) VALUES ($1)`, [file]);
      });
      log(`applied ${file}`);
    }
    return files;
  } finally {
    await sql.end({ timeout: 5 });
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  loadEnvFile(join(root, ".env.local"));
  const url = process.env.DATABASE_URL_MIGRATIONS || process.env.DATABASE_URL;
  if (!url) {
    console.error("Set DATABASE_URL_MIGRATIONS (Neon: the direct, non-pooled connection string) or DATABASE_URL.");
    process.exit(1);
  }
  const schema = process.env.RELAYBOX_DB_SCHEMA || "relaybox";
  migrate({ url, schema })
    .then(() => console.log(`schema "${schema}" is up to date`))
    .catch((error) => {
      console.error(error.message);
      process.exit(1);
    });
}
