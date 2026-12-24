/** Test-only settings. The encryption key below is a fixed fixture for tests, never used anywhere else. */
export const TEST_DATABASE_URL = process.env.RELAYBOX_TEST_DATABASE_URL || "postgres://postgres@127.0.0.1:5432/relaybox_next_test";
// Parallel workers (or agents) can isolate themselves with RELAYBOX_TEST_SCHEMA=relaybox_test_<name>.
export const TEST_SCHEMA = process.env.RELAYBOX_TEST_SCHEMA || "relaybox_test";

export const TEST_ENV: Record<string, string> = {
  DATABASE_URL: TEST_DATABASE_URL,
  RELAYBOX_DB_SCHEMA: TEST_SCHEMA,
  RELAYBOX_ENV: "test",
  RELAYBOX_ENCRYPTION_KEY: "dGVzdC1vbmx5LWtleS1ub3QtZm9yLXByb2QtdXNlISE=",
  RELAYBOX_CRON_SECRET: "test-cron-secret-0123456789abcdef0123456789",
  RELAYBOX_APP_URL: "http://localhost:3101",
  RELAYBOX_TRUST_PROXY: "true",
  RELAYBOX_ALLOW_HTTP: "false",
  RELAYBOX_SSRF_ALLOW_PRIVATE: "false",
  RELAYBOX_DB_POOL_MAX: "5",
};
