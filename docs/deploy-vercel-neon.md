# Deploying Relaybox: Next.js on Vercel, Postgres on Neon, pump on GitHub Actions

Relaybox is one Next.js app holding the dashboard, the JSON API, the ingest endpoint and the delivery engine. It needs three free services: **Vercel** (the app), **Neon** (its own Postgres database) and **GitHub Actions** (a schedule that calls the delivery pump every 15 minutes). Design: [ADR 0009](adr/0009-nextjs-backend-on-supabase.md) and [ADR 0010](adr/0010-neon-and-github-actions-pump.md). A Supabase variant is in [deploy-vercel-supabase.md](deploy-vercel-supabase.md).

```
Stripe / Paystack / GitHub ──> POST /api/ingest/{token} ──┐
Browser ──> dashboard pages ───────────────────────────────┤  Next.js on Vercel ──> Neon Postgres (schema "relaybox")
GitHub Actions (every 15 min) ──> POST /api/internal/pump ─┘        │
                                                                    └──> your destinations (signed, SSRF-checked)
```

Deliveries are attempted right after a webhook arrives. The 15-minute pump handles retries, recovers deliveries whose attempt was interrupted, and runs circuit-breaker probes.

## 1. Neon (database)

1. Create a Neon project for Relaybox (Free plan; region close to your Vercel functions, for example AWS Europe Central 1, Frankfurt). Keep the default database or create one named `relaybox`.
2. In the project's **Connect** dialog, copy two connection strings for the same database and role:
   - **Pooled** (host contains `-pooler`): this is `DATABASE_URL` for the app.
   - **Direct** (pooling turned off): this is `DATABASE_URL_MIGRATIONS`.
   Leave the `sslmode=require` and `channel_binding=require` parameters as Neon gives them. Relaybox removes `channel_binding` (the driver cannot pass it through) and always verifies the server certificate, whatever `sslmode` says.
3. Run the migrations from your machine (creates the `relaybox` schema if missing; never drops anything):
   ```powershell
   $env:DATABASE_URL_MIGRATIONS="<direct URL>"; $env:RELAYBOX_DB_SCHEMA="relaybox"; npm run db:migrate
   ```
   Or put both variables in `.env.local` and run `npm run db:migrate`.

Neon Free suspends the database after 5 idle minutes; the first query after that waits about a second for it to wake. Relaybox closes idle connections after 20 seconds and does no background polling, so it never keeps the database awake by itself.

## 2. Vercel (app)

| Setting | Value |
|---|---|
| Root Directory | the repository root (leave the setting empty) |
| Framework preset | Next.js |
| Node.js version | 24.x |
| Build and install | defaults |

### Environment variables

Kinds: **generate** (make a random value yourself), **Neon** (copy from the Neon console), **plain** (literal), **after deploy** (known once the project has a URL).

| Variable | Kind | Value and where to find it |
|---|---|---|
| `DATABASE_URL` | Neon | Connect dialog, **pooled** connection string (host contains `-pooler`). Mark sensitive. |
| `RELAYBOX_DB_SCHEMA` | plain | `relaybox` |
| `RELAYBOX_DB_POOL_MAX` | plain | `3` |
| `RELAYBOX_ENCRYPTION_KEY` | generate | `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`. Encrypts stored signing secrets; keep a copy somewhere safe. Mark sensitive. |
| `RELAYBOX_CRON_SECRET` | generate | `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` (at least 32 characters, or the pump refuses every call). The same value goes into the GitHub secret below. Mark sensitive. |
| `RELAYBOX_APP_URL` | after deploy | `https://<project>.vercel.app` (or your domain). Ingest URLs are built from it. |
| `RELAYBOX_TRUST_PROXY` | plain | `true` (Vercel overwrites `x-forwarded-for` and `x-real-ip`, so per-IP limits see real clients) |
| `RELAYBOX_ALLOW_HTTP` | plain | `false` (ignored in production anyway) |
| `RELAYBOX_SSRF_ALLOW_PRIVATE` | plain | `false` (ignored in production anyway) |

Optional: `RELAYBOX_SESSION_DAYS` (7), `RELAYBOX_ALLOWED_PORTS` (`80,443,8080,8443`), `RELAYBOX_INGEST_MAX_BYTES` (1048576), `RELAYBOX_INGEST_PER_TOKEN` (600), `RELAYBOX_INGEST_PER_IP` (1200), `RELAYBOX_STRIPE_TOLERANCE` (300), `RELAYBOX_PUMP_BATCH` (50), `RELAYBOX_PUMP_BUDGET_MS` (240000; keep it under the 300 s function limit). Every variable is documented in `.env.example`.

Not set on Vercel: `DATABASE_URL_MIGRATIONS` (only for running migrations), `RELAYBOX_PREVIOUS_ENCRYPTION_KEYS` (only during key rotation), `RELAYBOX_DB_SSL` (leave unset; it cannot weaken TLS for remote hosts anyway), `RELAYBOX_TEST_DATABASE_URL` (tests).

## 3. GitHub Actions (delivery pump)

`.github/workflows/pump.yml` calls `POST /api/internal/pump` every 15 minutes. It needs one secret and one variable in the repository (**Settings > Secrets and variables > Actions**):

| Name | Where | Value |
|---|---|---|
| `RELAYBOX_CRON_SECRET` | Secrets tab | The same value as `RELAYBOX_CRON_SECRET` in Vercel. |
| `RELAYBOX_APP_URL` | Variables tab | `https://<project>.vercel.app`, the plain https origin (no path). |

Until both exist the job logs a notice and does nothing. To test it, open **Actions > Delivery pump > Run workflow**; a successful run logs `Pump result: {"found":...}`.

The workflow runs with no repository permissions, uses no third-party actions, requires https, does not follow redirects, and keeps the secret out of the log and the command line.

Limits to know:

- **Timing.** Retries can be up to about 15 minutes late, and later when GitHub delays scheduled runs, which happens at busy times. A delivery that keeps failing reaches the dead letters after about 2 hours.
- **Default branch only.** Scheduled workflows run from the default branch, so the pump starts once this workflow is on `main`.
- **60-day rule.** In public repositories GitHub disables scheduled workflows after 60 days without repository activity. Re-enable it from the Actions tab (GitHub also emails a warning).
- **Neon budget.** Each run wakes the database for a few seconds plus Neon's 5 minute suspend delay: about 60 of the 100 free CU-hours a month at the smallest size when otherwise idle. If the allowance runs short, change the cron line to `*/30 * * * *`.

## 4. After the first deploy

1. Set `RELAYBOX_APP_URL` (Vercel variable and GitHub variable) to the real URL and redeploy.
2. Register on the dashboard, create a source, copy its ingest URL into the provider (Stripe, Paystack or GitHub webhook settings), and add a destination (public `https://` only in production).
3. Send a test event from the provider and watch it arrive under Events.
4. Run the pump workflow once by hand and check it returns 200.

## Key rotation

1. Generate a new `RELAYBOX_ENCRYPTION_KEY`; move the old one to `RELAYBOX_PREVIOUS_ENCRYPTION_KEYS`; redeploy.
2. `curl -X POST https://<app>/api/internal/reencrypt -H "Authorization: Bearer <RELAYBOX_CRON_SECRET>"` rewrites every stored secret under the new key.
3. Remove `RELAYBOX_PREVIOUS_ENCRYPTION_KEYS` and redeploy.

To rotate the cron secret, change it in Vercel and in the GitHub secret together.

## Free-tier behaviour and limits

- Vercel functions on Hobby run up to 300 s; the pump stops starting new attempts after `RELAYBOX_PUMP_BUDGET_MS` and leaves the rest for the next run.
- Request bodies over 4.5 MB are refused by Vercel before Relaybox sees them; Relaybox's own cap is 1 MiB.
- If the workflow stops, nothing is lost: rows are the source of truth, and deliveries go out on the next run or the next ingest.
