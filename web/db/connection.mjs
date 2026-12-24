// Connection settings shared by the app (src/server/db.ts) and scripts/migrate.mjs.
//
// - Remote hosts always use TLS with the certificate and hostname verified. postgres.js
//   treats sslmode=require as "encrypt but do not verify", so the URL's sslmode is not
//   trusted; an explicit ssl option is passed instead.
// - Neon connection strings carry channel_binding=require. postgres.js would forward that
//   unknown parameter to the server as a startup setting, which Postgres rejects, so it is
//   removed (postgres.js authenticates with SCRAM-SHA-256 over the verified TLS session).
// - Local hosts default to plain TCP for development and tests.

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/**
 * @param {string} rawUrl
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ url: string, ssl: false | "verify-full", local: boolean }}
 */
export function connectionConfig(rawUrl, env = process.env) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("The database URL is not a valid URL.");
  }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
    throw new Error("The database URL must start with postgres:// or postgresql://.");
  }

  const local = LOCAL_HOSTS.has(url.hostname);
  const requested = (env.RELAYBOX_DB_SSL || url.searchParams.get("sslmode") || "").toLowerCase();
  for (const param of ["sslmode", "channel_binding", "sslrootcert", "sslnegotiation"]) url.searchParams.delete(param);

  let ssl;
  if (requested === "disable") {
    if (!local) throw new Error("TLS cannot be disabled for a remote database host.");
    ssl = false;
  } else if (local && (requested === "" || requested === "prefer" || requested === "allow")) {
    ssl = false;
  } else {
    ssl = "verify-full";
  }

  return { url: url.toString(), ssl, local };
}
