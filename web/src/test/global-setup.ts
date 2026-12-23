import postgres from "postgres";
// @ts-expect-error plain ESM script without types
import { migrate } from "../../scripts/migrate.mjs";
import { TEST_DATABASE_URL, TEST_SCHEMA } from "./env";

/**
 * Creates the dedicated test database if needed and rebuilds the test schema
 * from the migrations. Only ever touches relaybox_next_test (or the database
 * named in RELAYBOX_TEST_DATABASE_URL, which must end in _test).
 */
export default async function setup() {
  const url = new URL(TEST_DATABASE_URL);
  const dbName = url.pathname.slice(1);
  if (!/^[a-z0-9_]+_test$/.test(dbName)) {
    throw new Error(`Refusing to run tests against "${dbName}": the test database name must end in _test.`);
  }

  const admin = new URL(TEST_DATABASE_URL);
  admin.pathname = "/postgres";
  const root = postgres(admin.toString(), { max: 1, onnotice: () => {} });
  try {
    const [exists] = await root`select 1 from pg_database where datname = ${dbName}`;
    if (!exists) await root.unsafe(`create database "${dbName}"`);
  } finally {
    await root.end();
  }

  const sql = postgres(TEST_DATABASE_URL, { max: 1, onnotice: () => {} });
  try {
    await sql.unsafe(`drop schema if exists "${TEST_SCHEMA}" cascade`);
  } finally {
    await sql.end();
  }
  await migrate({ url: TEST_DATABASE_URL, schema: TEST_SCHEMA, log: () => {} });
}
