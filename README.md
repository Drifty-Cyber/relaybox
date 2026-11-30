# Relaybox

A webhook relay and replay service. Relaybox receives webhooks from Stripe, Paystack and GitHub, verifies each provider's signature, stores the event durably before acknowledging it, and forwards it to the destinations you configure. Deliveries are signed, retried with exponential backoff and jitter, and dead-lettered after N attempts. A dashboard lets you browse events and attempts and replay any event safely.

```
Stripe / Paystack / GitHub
        |  POST /api/ingest/{token}
        v
  verify signature -> INSERT event ON CONFLICT DO NOTHING + pending deliveries (one transaction) -> 200
        |
        v  (queue job is only a nudge; relay:pump is the safety net)
  claim with lease -> circuit breaker -> rate limit -> SSRF re-check -> POST pinned IP -> record (fenced by lease)
        |                                                                                  |
        v                                                                                  v
  your receiver (verifies Relaybox-Signature)                           retry with backoff, or dead letter
```

> **Live demo note:** the hosted demo runs on Render's free tier, which sleeps when idle. The first load after a quiet spell can take about a minute while the API wakes up. Deployment steps are in [docs/deploy-render-vercel.md](docs/deploy-render-vercel.md).

## What it proves

| Problem | How | Tests |
|---|---|---|
| Provider signatures | Stripe timestamped HMAC-SHA256 with a 300 s window, Paystack HMAC-SHA512, GitHub `X-Hub-Signature-256`, all `hash_equals` | `tests/Unit/SignatureVerifierTest.php` |
| Durable before ack, dedupe | Event and deliveries in one transaction; unique `(source_id, provider_event_id)` with `ON CONFLICT DO NOTHING` | `tests/Feature/IngestTest.php` |
| At-least-once, worker crashes | Lease token on claim, outcomes fenced by the token, `relay:pump` re-queues expired leases and lost jobs | `tests/Feature/DeliveryEngineTest.php` |
| SSRF | Scheme, port and userinfo rules; every A/AAAA must be public; numeric host forms refused; re-checked per attempt; connection pinned with `CURLOPT_RESOLVE`; no redirects; env proxies ignored | `tests/Unit/UrlGuardTest.php`, `tests/Feature/RealHttpDeliveryTest.php` (real sockets) |
| Back-pressure | Per-destination rate limit and circuit breaker (closed, open, single half-open probe); deferrals spend no attempts | `tests/Feature/BackPressureTest.php` |
| Safe replay | `Idempotency-Key` per user, stored with the new deliveries in one transaction; stable outbound `Idempotency-Key` | `tests/Feature/EventApiTest.php` |
| Secrets at rest | Laravel `encrypted` cast (AES-256 + MAC), write-only via API, `relay:reencrypt-secrets` for key rotation | `tests/Feature/SourceApiTest.php`, `tests/Feature/DestinationApiTest.php` |
| Auth and ownership | Sanctum tokens held server-side by the dashboard; login throttled per account and per IP; policies on every resource | `tests/Feature/AuthTest.php` and the API tests above |

Design decisions are in [docs/adr](docs/adr), the plan in [PLAN.md](PLAN.md), and the endpoints in [docs/api.md](docs/api.md).

## Stack

Laravel 13 (PHP 8.4), PostgreSQL, Redis queues, Next.js 16 (TypeScript), Pest, Vitest, k6, Docker Compose, GitHub Actions.

```
api/     Laravel API, ingest endpoint, delivery engine, workers
web/     Next.js dashboard
infra/   Docker Compose, Dockerfiles, k6 script, reference receiver
docs/    ADRs and API reference
```

## Local setup

Requirements: PHP 8.4 with `pdo_pgsql` and `redis`, Composer, Node 24, PostgreSQL, Redis.

```bash
# API
cd api
composer install
cp .env.example .env
php artisan key:generate
# Create the databases (relaybox and relaybox_test), then set DB_* in .env.
php artisan migrate
php artisan serve --port=8010          # API on http://127.0.0.1:8010
php artisan queue:work redis --queue=deliveries,default --tries=1   # worker (separate terminal)
php artisan schedule:work              # runs relay:pump every minute (separate terminal)

# Dashboard
cd ../web
npm install
echo "RELAYBOX_API_URL=http://127.0.0.1:8010" > .env.local
npm run dev                            # http://localhost:3000
```

Set `APP_URL` in `api/.env` to the API's public URL; ingest URLs shown in the dashboard are built from it.

### Try it end to end

1. Register at `http://localhost:3000/register` and create a Stripe source with any signing secret, for example `whsec_local_demo_secret`.
2. To deliver to your own machine, set `RELAYBOX_ALLOW_HTTP=true` and `RELAYBOX_SSRF_ALLOW_PRIVATE=true` in `api/.env` (local only; private targets are always refused in production), and restart the API and worker.
3. Add a destination `http://127.0.0.1:8443/hook` on the source page and copy the signing secret it shows once.
4. Run the reference receiver: `RELAYBOX_SECRET=rbx_... php -S 127.0.0.1:8443 infra/receiver/index.php`
5. Send a signed test event (bash):

   ```bash
   URL=http://127.0.0.1:8010/api/ingest/<token from the dashboard>
   BODY='{"id":"evt_demo_1","type":"charge.succeeded"}'
   T=$(date +%s)
   SIG=$(printf '%s' "$T.$BODY" | openssl dgst -sha256 -hmac whsec_local_demo_secret | sed 's/^.* //')
   curl -X POST "$URL" -H 'Content-Type: application/json' -H "Stripe-Signature: t=$T,v1=$SIG" --data-binary "$BODY"
   ```

   Send it twice to see `"duplicate": true`. The receiver logs `signature_valid: true`. Append `?fail` to the destination URL to watch retries, dead letters and the circuit breaker, then replay from the event page.

### Docker Compose

```bash
cp api/.env.example api/.env    # set APP_KEY: php artisan key:generate --show
docker compose -f infra/docker-compose.yml up --build
```

Runs PostgreSQL, Redis, the API (port 8000), a queue worker, the scheduler and the dashboard (port 3000). To throttle logins per browser IP, set the same `RELAYBOX_DASHBOARD_KEY` (32+ characters) in `api/.env` and the web service, plus `RELAYBOX_TRUST_PROXY=true` on the web service only if a proxy in front of it overwrites `X-Forwarded-For`.

## Verifying deliveries on the receiver side

```
Relaybox-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "{t}.{raw body}" keyed with the destination secret>
```

Recompute the HMAC over the raw body, compare in constant time, and reject timestamps older than your tolerance (300 s is typical). Dedupe on `Idempotency-Key` (the Relaybox event ID, stable across retries and replays). `infra/receiver/index.php` is a working example.

## Tests and checks

```bash
cd api && vendor/bin/pint --test && php artisan test
cd web && npm run lint && npm test && npm run build
```

Load test (needs [k6](https://k6.io)); raise the ingest throttles first:

```bash
k6 run -e BASE_URL=http://127.0.0.1:8010 -e INGEST_TOKEN=... -e STRIPE_SECRET=... infra/k6/ingest.js
```

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `RELAYBOX_ALLOW_HTTP` | `false` | Allow `http://` destinations |
| `RELAYBOX_SSRF_ALLOW_PRIVATE` | `false` | Allow private targets; ignored when `APP_ENV=production` |
| `RELAYBOX_ALLOWED_PORTS` | `80,443,8080,8443` | Destination ports |
| `RELAYBOX_INGEST_MAX_BYTES` | `1048576` | Ingest body cap |
| `RELAYBOX_INGEST_PER_TOKEN` / `_PER_IP` | `600` / `1200` | Ingest requests per minute |
| `RELAYBOX_STRIPE_TOLERANCE` | `300` | Stripe signature window in seconds |
| `TRUSTED_PROXIES` | empty | Load balancers allowed to set `X-Forwarded-For` (read via config, safe with `config:cache`) |
| `RELAYBOX_DASHBOARD_KEY` | empty | Shared secret that lets the dashboard name the browser IP for login throttling |
| `FRONTEND_URL` | empty | Dashboard origins allowed for browser CORS calls |
| `DB_SEARCH_PATH` | `public` | Postgres schema; created by `relay:ensure-schema` |
| `SANCTUM_EXPIRATION` | `10080` | Token lifetime in minutes |

Delivery defaults (8 attempts, 10 s timeout, 120 per minute, backoff base 10 s capped at 1 h, circuit opens after 5 failures with a 30 s cooldown doubling to 30 min) are in `api/config/relaybox.php`.

## Known limits

See the "Not done" section of [PLAN.md](PLAN.md).
