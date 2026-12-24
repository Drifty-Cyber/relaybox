# ADR 0010: Own Neon database, pump scheduled by GitHub Actions

Status: accepted (amends ADR 0009)

## Context

ADR 0009 put Relaybox on a Supabase project shared with other apps and scheduled the delivery pump with Supabase Cron every minute. The user chose one free database per app instead of sharing a Supabase project. Relaybox gets its own Neon Free database.

Neon Free suspends a compute after 5 idle minutes and allows 100 compute-unit hours a month (about 400 running hours at 0.25 CU). A job every minute would keep the compute awake around the clock and spend that allowance. `pg_cron` on Neon only runs while the compute is awake, so it cannot wake the app on a schedule either.

## Decision

- **Database:** one Neon Free project for Relaybox. The app connects through Neon's pooled endpoint (PgBouncer in transaction mode); migrations use the direct endpoint. The schema stays `relaybox` and the migration's `anon` and `authenticated` revokes are skipped automatically when those roles do not exist (they only exist on Neon if its Data API is enabled); RLS stays enabled.
- **TLS:** every remote connection verifies the server certificate and hostname (`ssl: "verify-full"`). postgres.js treats `sslmode=require` as "encrypt without verifying", so the URL's `sslmode` is not trusted, and TLS cannot be disabled for a remote host. Neon's `channel_binding=require` parameter is removed from the URL, because postgres.js would send it to the server as a startup setting, which Postgres rejects. Shared in `web/db/connection.mjs`.
- **Nothing keeps the database awake:** no polling or timers in the app; pool connections close after 20 s idle (max lifetime 5 minutes), well under the 5 minute suspend; `connect_timeout` is 15 s so the first query after a suspend waits for the compute to wake instead of failing. Over the pooled connection nothing uses session state (no LISTEN, SET, session advisory locks or named prepared statements; `prepare: false`).
- **Scheduler:** `.github/workflows/pump.yml` calls `POST /api/internal/pump` every 15 minutes and on manual dispatch, with the bearer secret from a repository secret and the app URL from a repository variable. It skips when either is unset, requires https, does not follow redirects, never prints the secret, has a timeout, and runs with no token permissions. No third-party actions.
- **Pump for a 15-minute gap:** a run now works in rounds (select a fair batch, process it, select again) until nothing new is due or the 240 s budget is spent, and never selects the same row twice in one run. The route's `maxDuration` is 300 s (the Hobby maximum with Fluid compute).
- **Unchanged:** the immediate attempt right after ingest, replay and dead-letter retry (Next's `after()`), leases, fencing, backoff, dead letters, rate limits and circuit breaker.
- Supabase stays documented as an alternative (`docs/deploy-vercel-supabase.md`, `web/db/supabase/cron.sql`).

## Consequences

- Retries, recovered leases and circuit probes run when the workflow runs: up to about 15 minutes after they are due, later when GitHub delays scheduled runs (common at busy times). Backoff delays shorter than that effectively become "next run", so a delivery that keeps failing reaches the dead letters after about 2 hours (8 attempts at least 15 minutes apart) instead of within about half an hour.
- Scheduled workflows only run from the default branch, so the pump starts once this lands on `main`. GitHub disables scheduled workflows in public repositories after 60 days without repository activity; re-enable them from the Actions tab.
- Each run wakes the Neon compute for a few seconds plus its 5 minute suspend delay: 96 wake-ups a day, about 8.5 running hours a day when otherwise idle, or roughly 60 of the 100 monthly CU-hours at 0.25 CU. That fits the free allowance with room for real traffic, but it is the main consumer; lengthen the schedule (for example to every 30 minutes) if the allowance runs short.
- If the workflow is off, nothing is lost: rows are the source of truth, and deliveries go out on the next run or the next ingest.
