# Alternative: Relaybox on Vercel with Postgres on Supabase

> The recommended setup is [deploy-vercel-neon.md](deploy-vercel-neon.md) (own Neon database, pump on GitHub Actions, ADR 0010). This guide is the alternative for a Supabase project; it schedules the pump with Supabase Cron every minute instead. Note that `RELAYBOX_PUMP_BUDGET_MS` now defaults to 240000; with a one-minute schedule set it to 45000.

Since ADR 0009 the whole of Relaybox (dashboard, JSON API, ingest endpoint and delivery engine) is the Next.js app. There is no worker process and no Redis: Postgres holds every queue, lease, rate limit and session, and Supabase Cron calls the delivery pump every minute. The Laravel API in `api/` and the Render guide (`docs/deploy-render-vercel.md`) describe the previous architecture and stay until the old API is removed.

```
Stripe / Paystack / GitHub ──> POST /api/ingest/{token} ─┐
Browser ──> dashboard pages (server components, actions) ─┤  Next.js on Vercel  ──> Supabase Postgres (schema "relaybox")
Supabase Cron ──> POST /api/internal/pump (every minute) ─┘        │
                                                                   └──> your destinations (signed, SSRF-checked)
```

## 1. Supabase (database)

The free plan allows two active projects, shared with other apps, so Relaybox lives in its own schema and is never exposed to the browser.

1. Use an existing project or create one (region close to your Vercel functions, for example Frankfurt `eu-central-1`).
2. **Do not expose the schema.** Supabase Dashboard > Integrations > Data API > Settings > Exposed schemas: leave `relaybox` out (the default list is only `public` and `graphql_public`). The migration also revokes all access from the `anon` and `authenticated` roles and enables row level security on every table, so even an exposed schema would return nothing.
3. Get two connection strings from Dashboard > Connect:
   - **Transaction pooler** (port 6543) for the app: `DATABASE_URL`.
   - **Session pooler** (port 5432 on the pooler host) or the direct connection for migrations: `DATABASE_URL_MIGRATIONS`.
   Append `?sslmode=require` if it is not there.
4. Run the migrations from your machine (creates the schema if missing; never drops anything):
   ```powershell
   $env:DATABASE_URL_MIGRATIONS="<session pooler URL>"; $env:RELAYBOX_DB_SCHEMA="relaybox"; npm run db:migrate
   ```
   Or put both variables in `.env.local` and run `npm run db:migrate`.

## 2. Vercel (app)

| Setting | Value |
|---|---|
| Root Directory | the repository root (leave the setting empty) |
| Framework preset | Next.js |
| Node.js version | 24.x |
| Build and install | defaults |

### Environment variables

Kinds: **generate** (make a random value yourself), **Supabase** (copy from the Supabase dashboard), **plain** (literal), **after deploy** (known once the project has a URL).

| Variable | Kind | Value and where to find it |
|---|---|---|
| `DATABASE_URL` | Supabase | Connect > Transaction pooler (port 6543), with `?sslmode=require`. Mark sensitive. |
| `RELAYBOX_DB_SCHEMA` | plain | `relaybox` |
| `RELAYBOX_DB_POOL_MAX` | plain | `3` |
| `RELAYBOX_ENCRYPTION_KEY` | generate | `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`. Encrypts stored signing secrets; keep a copy somewhere safe. Mark sensitive. |
| `RELAYBOX_CRON_SECRET` | generate | `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` (at least 32 characters; shorter values make the pump refuse every call). Mark sensitive. |
| `RELAYBOX_APP_URL` | after deploy | `https://<project>.vercel.app` (or your domain). Ingest URLs are built from it. |
| `RELAYBOX_TRUST_PROXY` | plain | `true` (Vercel overwrites `x-forwarded-for` and `x-real-ip`, so per-IP limits see real clients) |
| `RELAYBOX_ALLOW_HTTP` | plain | `false` (ignored in production anyway) |
| `RELAYBOX_SSRF_ALLOW_PRIVATE` | plain | `false` (ignored in production anyway) |

Optional: `RELAYBOX_SESSION_DAYS` (7), `RELAYBOX_ALLOWED_PORTS` (`80,443,8080,8443`), `RELAYBOX_INGEST_MAX_BYTES` (1048576), `RELAYBOX_INGEST_PER_TOKEN` (600), `RELAYBOX_INGEST_PER_IP` (1200), `RELAYBOX_STRIPE_TOLERANCE` (300), `RELAYBOX_PUMP_BATCH` (50), `RELAYBOX_PUMP_BUDGET_MS` (45000). Every variable is documented in `.env.example`.

Not used on Vercel: `DATABASE_URL_MIGRATIONS` (only for running migrations), `RELAYBOX_PREVIOUS_ENCRYPTION_KEYS` (only during key rotation), `RELAYBOX_TEST_DATABASE_URL` (tests).

## 3. Supabase Cron (delivery pump)

Retries, recovered leases and anything the immediate attempt after ingest missed are handled by `POST /api/internal/pump`. Vercel's Hobby cron runs at most daily, so Supabase Cron calls it instead.

1. Database > Extensions: enable `pg_cron` and `pg_net`.
2. Open `db/supabase/cron.sql`, replace `<APP_URL>` and `<CRON_SECRET>` (the same value as `RELAYBOX_CRON_SECRET`), and run it in the SQL editor. The secret is stored in Supabase Vault.
3. Check it: `select * from cron.job_run_details order by start_time desc limit 5;` and the Vercel function logs for `/api/internal/pump` (200 with counts).

Note: `pg_net` keeps pending requests, headers included, in `net.http_request_queue` for a short time, readable by database login roles. Use a secret dedicated to this job and rotate it with `vault.update_secret` plus the Vercel variable.

## 4. After the first deploy

1. Set `RELAYBOX_APP_URL` to the real URL and redeploy.
2. Register on the dashboard, create a source, copy its ingest URL into the provider (Stripe, Paystack or GitHub webhook settings), and add a destination (public `https://` only in production).
3. Send a test event from the provider and watch it arrive under Events.

## Key rotation

1. Generate a new `RELAYBOX_ENCRYPTION_KEY`; move the old one to `RELAYBOX_PREVIOUS_ENCRYPTION_KEYS`; redeploy.
2. `curl -X POST https://<app>/api/internal/reencrypt -H "Authorization: Bearer <RELAYBOX_CRON_SECRET>"` rewrites every stored secret under the new key.
3. Remove `RELAYBOX_PREVIOUS_ENCRYPTION_KEYS` and redeploy.

## Free-tier behaviour and limits

- Supabase pauses projects after about 7 days of low activity; restore from the dashboard. Requests fail until then.
- Vercel functions on Hobby run up to 300 s; the pump stops starting new attempts after `RELAYBOX_PUMP_BUDGET_MS` and leaves the rest for the next minute.
- Request bodies over 4.5 MB are refused by Vercel before Relaybox sees them; Relaybox's own cap is 1 MiB.
- Retries are as timely as the cron (one minute). If cron stops, deliveries wait; nothing is lost, because rows are the source of truth, and the next pump catches up.
