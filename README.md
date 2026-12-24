# Relaybox

A webhook relay and replay service. Relaybox receives webhooks from Stripe, Paystack and GitHub, verifies each provider's signature, stores the event durably before acknowledging it, and forwards it to the destinations you configure. Deliveries are signed, retried with exponential backoff and jitter, and dead-lettered after N attempts. A dashboard lets you browse events and attempts and replay any event safely.

Relaybox is one Next.js 16 app holding the dashboard, the JSON API, the ingest endpoint and the delivery engine, on Postgres (its own Neon database in production). The first version was a Laravel 13 API with a separate dashboard; commit `8e0f444` is the last one that contains it (see [ADR 0009](docs/adr/0009-nextjs-backend-on-supabase.md) and [ADR 0010](docs/adr/0010-neon-and-github-actions-pump.md)).

```
Stripe / Paystack / GitHub
        |  POST /api/ingest/{token}
        v
  verify signature over the raw body -> INSERT event ON CONFLICT DO NOTHING + pending deliveries (one transaction) -> 200
        |
        v  immediate attempt after the response (after()); GitHub Actions calls /api/internal/pump every 15 minutes for retries
  claim with lease -> circuit breaker -> rate limit -> SSRF re-check -> POST to the pinned IP -> record (fenced by lease)
        |                                                                                          |
        v                                                                                          v
  your receiver (verifies Relaybox-Signature)                                   retry with backoff, or dead letter
```

> **Free-tier note:** the hosted demo runs on Vercel Hobby, Neon Free and GitHub Actions. Neon suspends the database after 5 idle minutes, so the first request after a quiet spell takes a second or two longer. Deliveries go out right after a webhook arrives; retries run on a 15-minute schedule, so a retry can be up to about 15 minutes late (later if GitHub delays the run). Deployment steps are in [docs/deploy-vercel-neon.md](docs/deploy-vercel-neon.md).

## What it proves

Tests run against real Postgres (`src/**/*.test.ts`).

| Problem | How | Tests |
|---|---|---|
| Provider signatures | Stripe timestamped HMAC-SHA256 with a 300 s window, Paystack HMAC-SHA512, GitHub `X-Hub-Signature-256`, computed over the raw bytes, constant-time compare | `server/ingest/verifiers.test.ts` |
| Durable before ack, dedupe | Event and deliveries in one transaction; unique `(source_id, provider_event_id)` with `ON CONFLICT DO NOTHING`; 10 concurrent copies of one event produce one row | `server/ingest/ingest.test.ts` |
| At-least-once, crashes | Lease token on claim (10 parallel claims, one winner), outcomes fenced by the token, the pump recovers expired leases; errors before sending spend an attempt so poison deliveries dead-letter | `server/delivery/engine.test.ts`, `pump.test.ts` |
| SSRF | Scheme, port and userinfo rules; every A/AAAA must be public; numeric host forms refused; re-checked per attempt with a DNS deadline; connection pinned to the checked IP through the socket `lookup`; no redirects; env proxies ignored | `server/delivery/url-guard.test.ts`, `real-http.test.ts` (real sockets) |
| Back-pressure | Per-destination rate limit and circuit breaker (closed, open, one half-open probe won by exactly one of several racing workers); deferrals spend no attempts; the pump takes at most 10 due rows per destination per run | `server/delivery/backpressure.test.ts`, `pump.test.ts` |
| Safe replay | `Idempotency-Key` per user, stored with the new deliveries in one transaction; 8 concurrent identical requests create one replay; stable outbound `Idempotency-Key` | `server/events.test.ts` |
| Secrets at rest | AES-256-GCM with a key id, previous keys for rotation, re-encrypt endpoint; secrets write-only (destination secret shown once) | `server/foundation.test.ts`, `sources.test.ts`, `destinations.test.ts` |
| Auth and ownership | scrypt passwords, hashed session tokens with expiry, httpOnly cookie for the dashboard and Bearer for the API; limits per IP, per account and IP, per account, and per user, all shared across serverless instances through Postgres; 403 on every other user's resource | `server/auth.test.ts` and the API tests above |
| Database isolation and transport | Own schema with RLS on every table (and `anon`/`authenticated` revoked where those roles exist); verified TLS to remote hosts; no session state over the pooler | `server/foundation.test.ts`, `server/connection.test.ts` |
| Infrequent scheduler | The pump works in rounds until the backlog is drained or its budget is spent, never picks a row twice per run, and recovers leases that expired long ago | `server/delivery/pump.test.ts` |

Design decisions are in [docs/adr](docs/adr), the plan in [PLAN.md](PLAN.md), and the endpoints in [docs/api.md](docs/api.md).

## Stack

Next.js 16 (TypeScript, route handlers and server components), postgres.js, PostgreSQL 17 (Neon in production), Vitest, GitHub Actions (CI and the delivery pump schedule).

```
src/app/            landing page (/), dashboard (/sources, /events, ...) and route handlers: /api/v1, /api/ingest, /api/internal
src/components/     dashboard UI and the landing page (one webhook's timeline, browser-only simulation)
public/screenshots/ dashboard screenshots used on the landing page (made-up data)
src/server/         services: auth, sources, destinations, ingest, delivery engine, replay
src/lib/            dashboard data layer and helpers
db/migrations/      SQL migrations (npm run db:migrate)
db/supabase/        Supabase Cron setup (alternative to the GitHub Actions schedule)
scripts/            migrate.mjs, receiver.mjs (reference receiver for local testing)
docs/               ADRs, API reference, deploy guides
.github/workflows/  CI, and pump.yml (calls the delivery pump every 15 minutes)
Dockerfile          optional container image (Vercel is the recommended deploy)
```

## Local setup

Requirements: Node 24 and PostgreSQL 15 or later on `127.0.0.1:5432`.

```powershell
npm install
Copy-Item .env.example .env.local
```

Edit `.env.local`:

- `DATABASE_URL=postgres://postgres@127.0.0.1:5432/relaybox_next` (create the `relaybox_next` database first)
- `RELAYBOX_ENCRYPTION_KEY`: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`
- `RELAYBOX_CRON_SECRET`: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
- To deliver to your own machine: `RELAYBOX_ALLOW_HTTP=true` and `RELAYBOX_SSRF_ALLOW_PRIVATE=true` (ignored in production).

```powershell
npm run db:migrate
npm run dev          # http://localhost:3101 (landing page; the dashboard is at /sources)
```

Locally nothing calls the pump on a schedule. Deliveries are attempted right after ingest and replay; to run retries, call the pump yourself:

```powershell
curl.exe -X POST http://localhost:3101/api/internal/pump -H "Authorization: Bearer <RELAYBOX_CRON_SECRET>"
```

### Try it end to end

1. Open `http://localhost:3101`, choose Create account and create a Stripe source with signing secret `whsec_local_demo_secret`.
2. Add a destination `http://127.0.0.1:8443/hook` and copy the signing secret it shows once.
3. Run the reference receiver: `RELAYBOX_SECRET=rbx_... node scripts/receiver.mjs` (it listens on `127.0.0.1:8443` and logs whether each signature verifies).
4. Send a signed test event (bash):

   ```bash
   URL=http://localhost:3101/api/ingest/<token from the dashboard>
   BODY='{"id":"evt_demo_1","type":"charge.succeeded"}'
   T=$(date +%s)
   SIG=$(printf '%s' "$T.$BODY" | openssl dgst -sha256 -hmac whsec_local_demo_secret | sed 's/^.* //')
   curl -X POST "$URL" -H 'Content-Type: application/json' -H "Stripe-Signature: t=$T,v1=$SIG" --data-binary "$BODY"
   ```

   Send it twice to see `"duplicate": true`. The receiver logs `signature_valid: true`. Replay it from the event page.

## Verifying deliveries on the receiver side

```
Relaybox-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "{t}.{raw body}" keyed with the destination secret>
```

Recompute the HMAC over the raw body, compare in constant time, and reject timestamps older than your tolerance (300 s is typical). Dedupe on `Idempotency-Key` (the Relaybox event ID, stable across retries and replays). `scripts/receiver.mjs` is a working example.

## Tests and checks

```powershell
npm run lint
npm run typecheck
npm test        # creates and migrates relaybox_next_test on the local Postgres
npm run build
npm audit
```

`RELAYBOX_TEST_DATABASE_URL` points tests elsewhere (the database name must end in `_test`). CI runs the same steps against a Postgres service.

## Configuration

Every variable, with where to find it, is in [.env.example](.env.example). Delivery defaults (8 attempts, 10 s timeout, 120 per minute, backoff base 10 s capped at 1 h, circuit opens after 5 failures with a 30 s cooldown doubling to 30 min) are in `src/server/config.ts`.

## Known limits

- **GitHub replays.** GitHub signs only the body, not the delivery id header, so a captured request can be resent with a new `X-GitHub-Delivery` and be stored as a new event. Stripe's signed timestamp prevents this for Stripe; Paystack dedupes on a key that includes a hash of the signed body.
- **Paystack retries with different bytes.** Paystack sends no event ID, so only a byte-identical redelivery counts as a duplicate. A retry whose body differs is relayed again, because dropping it could lose a real update. It gets its own `Idempotency-Key`, so receivers should also be idempotent on the business object, for example the reference and status ([ADR 0002](docs/adr/0002-ingest-verify-store-ack.md)).
- **At-least-once.** A function killed after the receiver's 2xx but before the result is recorded causes a resend; receivers should dedupe on `Idempotency-Key`.
- **Retry timing** follows the 15-minute GitHub Actions schedule: retries, lease recovery and circuit probes can be up to about 15 minutes late, or later when GitHub delays scheduled runs. A delivery that keeps failing reaches the dead letters after about 2 hours. Scheduled workflows only run from the default branch, and GitHub disables them in public repositories after 60 days without activity.
- See also the "Not done" list in [PLAN.md](PLAN.md).
