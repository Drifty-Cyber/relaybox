import "server-only";

/** Server configuration, read from the environment on every call so tests can override it. */

function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number.parseInt(raw, 10);
  return Number.isFinite(value) ? value : fallback;
}

function bool(name: string, fallback = false): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  return raw === "true" || raw === "1";
}

export const isProduction = () => process.env.NODE_ENV === "production" && process.env.RELAYBOX_ENV !== "test";

export function schemaName(): string {
  const name = process.env.RELAYBOX_DB_SCHEMA || "relaybox";
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(name) || name === "public" || name.startsWith("pg_")) {
    throw new Error("RELAYBOX_DB_SCHEMA must be a lower-case identifier other than public");
  }
  return name;
}

export const config = {
  appUrl: () => (process.env.RELAYBOX_APP_URL || "http://localhost:3101").replace(/\/+$/, ""),
  trustProxy: () => bool("RELAYBOX_TRUST_PROXY"),
  /** From 1 day to 1 year: a typo must not lock everyone out or keep them signed in for good. */
  sessionDays: () => Math.min(365, Math.max(1, int("RELAYBOX_SESSION_DAYS", 7))),
  ingest: {
    maxBodyBytes: () => int("RELAYBOX_INGEST_MAX_BYTES", 1024 * 1024),
    perTokenPerMinute: () => int("RELAYBOX_INGEST_PER_TOKEN", 600),
    perIpPerMinute: () => int("RELAYBOX_INGEST_PER_IP", 1200),
    stripeToleranceSeconds: () => int("RELAYBOX_STRIPE_TOLERANCE", 300),
  },
  delivery: {
    defaultMaxAttempts: 8,
    defaultTimeoutSeconds: 10,
    defaultRateLimitPerMinute: 120,
    backoffBaseSeconds: 10,
    backoffCapSeconds: 3600,
    leaseGraceSeconds: 30,
    responseExcerptBytes: 2048,
    maxResponseBytes: 1024 * 1024,
    pumpBatch: () => int("RELAYBOX_PUMP_BATCH", 50),
    pumpBudgetMs: () => int("RELAYBOX_PUMP_BUDGET_MS", 240_000),
  },
  circuit: {
    failureThreshold: 5,
    baseCooldownSeconds: 30,
    maxCooldownSeconds: 1800,
  },
  ssrf: {
    // Production is https-only with no private targets, whatever the env says.
    allowHttp: () => bool("RELAYBOX_ALLOW_HTTP") && !isProduction(),
    allowPrivate: () => bool("RELAYBOX_SSRF_ALLOW_PRIVATE") && !isProduction(),
    allowedPorts: () =>
      (process.env.RELAYBOX_ALLOWED_PORTS || "80,443,8080,8443")
        .split(",")
        .map((p) => Number.parseInt(p.trim(), 10))
        .filter((p) => Number.isInteger(p) && p > 0 && p < 65536),
  },
  cronSecret: () => process.env.RELAYBOX_CRON_SECRET || "",
};
