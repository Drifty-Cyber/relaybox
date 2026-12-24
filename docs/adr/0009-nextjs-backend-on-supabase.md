# ADR 0009: Move the backend into the Next.js app, Postgres on Supabase

Status: accepted (migration M0); scheduling and database host amended by ADR 0010 (own Neon database, pump on GitHub Actions)

## Context

Relaybox runs as two deployables: a Laravel API (with a queue worker and scheduler) and a Next.js dashboard. Free hosting for a long-running PHP container plus Redis is awkward (ADR 0008: one sleeping Render container). The goal is one Next.js deployable on Vercel holding frontend and backend, with Postgres on Supabase, while keeping behaviour, security guarantees and API semantics equivalent. The Supabase free plan allows two active projects shared by four apps, so Relaybox must live in its own schema and must not be reachable through Supabase's data API. `api/` stays in place until the user decides to remove it.

## Decisions

**Data access.** `postgres` (postgres.js 3.4.x) with tagged-template SQL. Every value is a bound parameter; identifiers (the schema name) are validated against `^[a-z_][a-z0-9_]{0,62}$` and passed through the driver's identifier escaping. Raw SQL keeps the guarantees the Laravel code relied on: `INSERT ... ON CONFLICT DO NOTHING RETURNING`, conditional `UPDATE ... RETURNING` for leases and circuit transitions, and one transaction per ingest. No ORM: the queries are few and the concurrency semantics matter more than convenience. Version 3.4.x rather than 4.x because 4.0 is a new major released in October 2026; revisit later.

**Pooling.** Production uses Supabase's Supavisor transaction pooler (port 6543) with `prepare: false`, a small pool per function instance (`max: 3`) and short idle timeouts. Transaction mode cannot carry session state, so every table reference is schema-qualified (`relaybox.sources`) instead of relying on `search_path`. Transactions (`sql.begin`) are fine in transaction mode because they hold one server connection for their duration.

**Migrations.** Plain SQL files in `web/db/migrations/`, applied in order by `web/scripts/migrate.mjs` and recorded in `<schema>.schema_migrations`. The schema name is a placeholder replaced after validation. Forward-only; nothing drops data. The first migration also locks the schema down for Supabase: `REVOKE ALL` on the schema, its tables and sequences from `anon` and `authenticated` (when those roles exist), default privileges revoked for future tables, and row level security enabled on every table with no policies. The app connects as the database owner, which bypasses RLS; any role that is not the owner sees nothing. The schema must also stay out of the "Exposed schemas" list in the Supabase API settings.

**Auth.** Email and password, hashed with Node's built-in `scrypt` (N=2^15, r=8, p=1, 16-byte salt, timing-safe compare; no native dependency). Sessions are random 32-byte tokens; only their SHA-256 is stored, with a 7 day expiry. The dashboard keeps the token in an httpOnly, SameSite=Lax, Secure cookie; the JSON API under `/api/v1` accepts it as `Authorization: Bearer` (same semantics as the Sanctum tokens). Server Actions get Next's built-in Origin check against CSRF; `/api/v1` ignores cookies entirely.

**Secrets at rest.** AES-256-GCM with a 32-byte key from `RELAYBOX_ENCRYPTION_KEY` (base64, so Vercel or any generator can produce it). Ciphertexts carry a key id, so `RELAYBOX_PREVIOUS_ENCRYPTION_KEYS` lets old values decrypt during rotation and a re-encrypt script rewrites them. Replaces Laravel's `APP_KEY`-based `encrypted` cast; existing Laravel ciphertexts are not portable, so data is not migrated (there is no production data yet).

**Rate limits across serverless instances.** Fixed-window counters in a Postgres table, incremented with one `INSERT ... ON CONFLICT DO UPDATE ... RETURNING count`, so every instance shares them and the increment is atomic. Used for login (per account and per IP), registration, ingest (per token and per IP), replay, and per-destination delivery limits. Expired windows are pruned by the pump. Redis is no longer needed.

**Scheduling and delivery.** The queue worker and `relay:pump` become:
- an immediate attempt after ingest and replay, run with Next's `after()` so the provider gets its 200 first;
- `POST /api/internal/pump`, protected by `Authorization: Bearer <RELAYBOX_CRON_SECRET>` (constant-time compare), which claims due deliveries and expired leases and processes them within a time budget;
- Supabase Cron (`pg_cron` + `pg_net`) calling that endpoint every minute, with the secret kept in Supabase Vault. Vercel Hobby cron runs at most daily, so it is not used for this.
The lease, fencing, backoff, dead-letter, rate-limit and circuit-breaker rules are unchanged from ADRs 0003 and 0005.

**SSRF.** The guard is unchanged in substance. Outbound requests use Node's `http`/`https` with a custom `lookup` that returns only the address the guard checked, so TLS SNI and `Host` keep the hostname but no second DNS lookup happens. Redirects are never followed, response bodies are capped, and environment proxies are ignored. Production forces https-only and no private targets.

**Client IP.** On Vercel, `x-forwarded-for` and `x-real-ip` are set by the platform. They are only used when `RELAYBOX_TRUST_PROXY=true`; otherwise per-IP limits key on a fixed bucket and per-account limits still apply.

## Risks

- **Pump frequency.** Retries are only as timely as the cron (one minute) plus `after()`. If Supabase cron or `pg_net` is unavailable, deliveries wait until the next ingest or replay triggers an attempt; nothing is lost because the rows are the source of truth.
- **Function time limits.** One pump call processes what fits in its time budget; the rest waits for the next minute.
- **Cold database.** The Supabase free plan pauses inactive projects; the first request after a pause fails until it is resumed from the dashboard.
- **Rate-limit table growth.** Windows are pruned by the pump; heavy abuse could still grow it between runs.
- **Shared database.** Another app's owner role on the same project can read Relaybox tables; isolation is by schema and grants, not by project.

## Changes after the security review (N4)

- **Unknown IPs skip per-IP limits.** With `RELAYBOX_TRUST_PROXY=false` the client IP is unknown, and per-IP limits are skipped instead of putting every caller in one shared bucket that one flooder could exhaust. Per-token, per-account and per-user limits still apply; registration falls back to a global cap of 100 per hour.
- **Login limits** are checked IP first, then 5 per minute per account and IP, then 30 per minute and 200 per hour per account. A guesser on one IP is stopped quickly, a botnet spraying one account is capped, and locking the owner out takes far more traffic than before.
- **Pump fairness.** Disabled destinations and circuits still cooling down are not selected, and one destination contributes at most 10 rows per run.
- **DNS deadline** of 3 s inside the SSRF guard, so a silent nameserver cannot hold a worker past its lease.
- **Errors before sending** (for example an undecryptable secret) spend an attempt, so a poison delivery ends in the dead letters.
- **`/session/expired`** only clears the cookie when the session is actually invalid, so a cross-site link cannot log a user out.
- **scrypt** raised to N=2^16, r=8, p=2; old hashes verify from their stored parameters. GCM tags must be 16 bytes.
