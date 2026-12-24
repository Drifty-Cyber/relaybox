# Deploying Relaybox: API on Render, dashboard on Vercel

> Superseded by [deploy-vercel-neon.md](deploy-vercel-neon.md) once the Next.js backend (ADR 0009, ADR 0010) replaces the Laravel API. Kept for the legacy `api/` deployment.

The free demo runs the whole backend (HTTP API, one queue worker, the scheduler) in a single Render web service, and the Next.js dashboard on Vercel.

```
Browser ──> Vercel (web/, Next.js) ──server-side fetch──> Render web service (Docker)
                                                           ├─ nginx on $PORT ─> php-fpm (API, /api/ingest, /up)
Stripe / Paystack / GitHub ──> /api/ingest/{token} ───────>├─ queue:work redis (1 worker)
                                                           └─ schedule:work (relay:pump every minute)
                                         Render Postgres (shared, schema "relaybox")   Render Key Value (shared, db 1, prefix relaybox_)
```

## Render web service (API)

| Setting | Value |
|---|---|
| Runtime | Docker |
| Region | Frankfurt |
| Plan | Free |
| Dockerfile path | `infra/render/Dockerfile` |
| Docker build context | `.` (repository root) |
| Health check path | `/up` |
| Port | Render sets `$PORT`; nginx listens on it (default 10000) |

On every start the entrypoint (`infra/render/entrypoint.sh`):

1. adds the `base64:` prefix to `APP_KEY` if Render's generated value lacks it,
2. caches config, routes and events,
3. runs `php artisan relay:ensure-schema`, which only ever runs `CREATE SCHEMA IF NOT EXISTS` for the schema named in `DB_SEARCH_PATH`,
4. runs `php artisan migrate --force` (forward migrations only; nothing is dropped),
5. starts supervisord with nginx, php-fpm (max 4 children), one queue worker and the scheduler.

### Render environment variables

Kinds: **generated** (`generateValue: true` in the Blueprint), **from database** / **from Key Value** (`fromDatabase` / `fromService` connection string), **plain** (literal value), **fill after deploy** (a URL you only know once the services exist).

| Variable | Kind | Value | Notes |
|---|---|---|---|
| `APP_KEY` | generated | | Base64 of 32 random bytes; the entrypoint adds `base64:`. Encrypts the stored provider and destination secrets. Changing it makes them unreadable unless the old key goes in `APP_PREVIOUS_KEYS` and `php artisan relay:reencrypt-secrets` runs. |
| `RELAYBOX_DASHBOARD_KEY` | generated | | Shared with the dashboard (copy the same value into Vercel). Must be at least 32 characters; Render's generated values are. |
| `DATABASE_URL` | from database | `connectionString` of the shared Postgres | Laravel reads it when `DB_URL` is unset. Use the internal connection string. |
| `REDIS_URL` | from Key Value | `connectionString` of the shared Key Value | Internal URL. |
| `APP_URL` | fill after deploy | `https://<api-service>.onrender.com` | Ingest URLs shown in the dashboard are built from it. |
| `FRONTEND_URL` | fill after deploy | `https://<project>.vercel.app` | CORS allowlist (comma-separated). The dashboard calls the API from its server, so this only matters for browser calls; empty allows none. |
| `APP_ENV` | plain | `production` | Also forces the SSRF guard to https-only with no private targets. |
| `APP_DEBUG` | plain | `false` | |
| `APP_NAME` | plain | `Relaybox` | |
| `LOG_CHANNEL` | plain | `stderr` | |
| `LOG_LEVEL` | plain | `info` | |
| `DB_CONNECTION` | plain | `pgsql` | |
| `DB_SEARCH_PATH` | plain | `relaybox` | Relaybox's own schema in the shared database. |
| `DB_SSLMODE` | plain | `prefer` | |
| `REDIS_CLIENT` | plain | `phpredis` | |
| `REDIS_DB` | plain | `1` | |
| `REDIS_CACHE_DB` | plain | `1` | Cache and rate limiter use the same db, separated by prefix. |
| `REDIS_PREFIX` | plain | `relaybox_` | |
| `QUEUE_CONNECTION` | plain | `redis` | |
| `CACHE_STORE` | plain | `redis` | |
| `SESSION_DRIVER` | plain | `array` | The API is stateless (bearer tokens). |
| `MAIL_MAILER` | plain | `log` | |
| `SANCTUM_EXPIRATION` | plain | `10080` | Token lifetime in minutes. |
| `RELAYBOX_ALLOW_HTTP` | plain | `false` | Ignored in production anyway. |
| `RELAYBOX_SSRF_ALLOW_PRIVATE` | plain | `false` | Ignored in production anyway; the guard cannot be turned off there. |
| `TRUSTED_PROXIES` | plain | `10.0.0.0/8,172.16.0.0/12,192.168.0.0/16` | Lets Render's load balancer set `X-Forwarded-For` so ingest per-IP limits see real callers. Verify after deploy (see below). |

Do not set `PORT` (Render provides it) or `DB_URL`.

## Vercel project (dashboard)

| Setting | Value |
|---|---|
| Root Directory | `web` |
| Framework preset | Next.js |
| Node.js version | 24.x |
| Build / install | defaults (`npm install`, `next build`) |

### Vercel environment variables

| Variable | Kind | Value | Notes |
|---|---|---|---|
| `RELAYBOX_API_URL` | fill after deploy | `https://<api-service>.onrender.com` | Origin only; the app appends `/api/v1`. Server-side only, never sent to the browser. |
| `RELAYBOX_DASHBOARD_KEY` | copy from Render | the generated `RELAYBOX_DASHBOARD_KEY` | Mark as sensitive. |
| `RELAYBOX_TRUST_PROXY` | plain | `true` | Vercel overwrites `X-Forwarded-For` with the real client IP, so the dashboard may forward it. The API only accepts it together with the dashboard key. |

No `NEXT_PUBLIC_` variables exist; the browser never learns the API URL or the token.

## How client IPs work

- **Providers to API:** Render's proxy sets `X-Forwarded-For`; `TRUSTED_PROXIES` lets Laravel read it.
- **Browser to dashboard to API:** Vercel's egress IPs are not fixed, so they cannot be listed as trusted proxies. Instead the dashboard sends `X-Relaybox-Client-Ip` with `X-Relaybox-Dashboard-Key`. The API (`App\Http\Middleware\DashboardClientIp`) uses the IP only when the key matches in constant time, and strips both headers otherwise. Per-account login limits apply regardless.

## Free tier behaviour

- The web service sleeps after about 15 minutes without traffic. The first request afterwards takes about a minute while the container starts and migrations run. While asleep, the worker and scheduler are stopped too: deliveries resume on wake, and `relay:pump` catches up on anything due.
- A provider's first webhook to a sleeping service may time out. Providers retry (Stripe, Paystack and GitHub all do), and dedupe makes the retry safe.
- Free Postgres on Render has an expiry date; check the database page.
- 512 MB RAM: php-fpm is capped at 4 children, one queue worker recycles itself every 500 jobs or hour, and PHP's memory limit is 128 MB.
- 25 MB Key Value: queue payloads hold only delivery IDs, and rate-limit keys expire after a minute.

## After the first deploy

1. Fill `APP_URL` and `FRONTEND_URL` on Render and `RELAYBOX_API_URL` on Vercel, then redeploy both.
2. `curl https://<api-service>.onrender.com/up` returns 200.
3. Register on the dashboard, create a source, and send a signed test event to its ingest URL (README, "Try it end to end"). Destinations must be public `https://` URLs in production.
4. Verify `TRUSTED_PROXIES`: send two ingest requests and check the API logs or a throttled response; if every caller shares one address, Render's proxy is outside the listed ranges.
