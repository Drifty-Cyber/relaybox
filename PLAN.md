# Relaybox: plan

> History: M0 to M5 below describe the first version (Laravel API plus a separate Next.js dashboard). It was replaced by the single Next.js app (N0 to N5 at the end) and removed after commit `8e0f444`.

A webhook relay and replay service. Relaybox receives webhooks from Stripe, Paystack and GitHub, verifies each provider's signature, stores the event durably before acknowledging it, and forwards it to the destination URLs each user configures. Deliveries are signed, retried with exponential backoff and jitter, and dead-lettered after N attempts. A dashboard lets users browse events and delivery attempts and replay any event safely.

The portfolio goal is to show senior-level handling of delivery guarantees, idempotency, SSRF defence, back-pressure (rate limits and circuit breakers) and secret management, with proof (tests, written trade-offs) in the repo.

## Stack

| Layer | Choice |
|---|---|
| API and workers | Laravel 13, PHP 8.4, PostgreSQL |
| Queues and cache | Redis queue workers (Horizon deferred, see ADR 0001), Laravel scheduler (delivery pump) |
| Dashboard | Next.js 16, TypeScript |
| Infra | Docker Compose locally, GitHub Actions CI |
| Testing | Pest (API), Vitest (web), k6 (ingest load) |

Same stack and layout as Gatepass. Nothing about this project argues for a different one: the hard parts are database-backed delivery state and HTTP hygiene, which Laravel and PostgreSQL handle well (`FOR UPDATE SKIP LOCKED`, partial indexes, transactional outbox).

Repo layout (monorepo):

```
Relaybox/
  api/        Laravel API, ingest endpoint, delivery workers
  web/        Next.js dashboard (now the repository root)
  infra/      docker compose, k6 scripts
  docs/       ADRs
```

## MVP features

- User sign-up and login (bearer tokens held server-side by the web app, as in Gatepass).
- Sources: a user creates a source per provider (Stripe, Paystack, GitHub) with that provider's signing secret. Each source gets an unguessable ingest URL.
- Ingest: verify the provider signature, dedupe on the provider event ID, store, then acknowledge.
- Destinations: HTTPS URLs per source, with an optional event-type filter, a per-destination signing secret, rate limit and retry policy.
- Delivery: at-least-once, signed, retried with backoff and jitter, dead-lettered after N attempts.
- Dashboard: browse events, payloads and delivery attempts; replay an event to all or some destinations; requeue dead deliveries.

Later: payload transforms, fan-in from custom HMAC sources, per-team accounts, retention policies and archival, alerting on dead letters.

## Data model (core)

- `users`
- `sources`: uuid, user_id, provider (stripe, paystack, github), name, ingest_token (unique, random), signing_secret (encrypted), events_received, signatures_rejected, last_event_at
- `destinations`: uuid, source_id, name, url, event_types (json, null means all), signing_secret (encrypted), enabled, max_attempts, rate_limit_per_minute, timeout_seconds, circuit_state (closed, open, half_open), consecutive_failures, circuit_opened_until
- `events`: uuid, source_id, provider, provider_event_id, event_type, headers (filtered json), payload (raw body text), payload_sha256, received_at; unique (source_id, provider_event_id)
- `deliveries`: uuid, event_id, destination_id, kind (initial, replay), status (pending, in_flight, delivered, dead), attempts, next_attempt_at, lease_token, lease_expires_at, last_status_code, last_error, delivered_at, dead_at
- `delivery_attempts`: delivery_id, attempt_number, started_at, duration_ms, status_code, outcome (success, http_error, network_error, blocked, timeout), error, response_excerpt
- `replay_requests`: user_id, idempotency_key, event_id, request_hash, response (json); unique (user_id, idempotency_key)

## Hard problems

### 1. Dedupe on provider event IDs

Providers retry their own webhooks, so the same event arrives more than once. Each provider gives (or implies) a stable ID: Stripe's `id`, GitHub's `X-GitHub-Delivery`, and for Paystack (no event ID) a derived key of `event`, `data.id` and a hash of the signed body, so two updates of one object are both kept. A unique index on `(source_id, provider_event_id)` plus `INSERT ... ON CONFLICT DO NOTHING` makes concurrent duplicates collapse to one row; the loser is acknowledged with `duplicate: true` and creates no deliveries. Proof: tests that send the same event twice and concurrently.

### 2. At-least-once delivery that survives a worker crash

The event row and its delivery rows are written in one transaction before the 200 goes back (transactional outbox). Queue jobs are only a nudge. A worker claims a delivery with an atomic conditional update that sets a lease (`lease_token`, `lease_expires_at`). If the worker dies mid-delivery, the lease expires and the scheduler's pump re-claims it. A stale worker that wakes up later cannot record a result because its lease token no longer matches. Proof: a test claims a delivery, abandons it, advances the clock past the lease and shows a second worker delivers it; another shows a lost Redis job is recovered by the pump.

### 3. SSRF on destination URLs

Users choose destination URLs, so Relaybox must not become a proxy into its own network. URLs must be http(s) on an allowed port with no userinfo. Every resolved address (A and AAAA) must be public: private, loopback, link-local, CGNAT, multicast, reserved, documentation, IPv4-mapped IPv6 and NAT64 ranges are refused. The check runs on save and again at delivery time, and the delivery connects to the exact IP that was checked (pinned with `CURLOPT_RESOLVE`), so DNS rebinding cannot swap the address between check and connect. Redirects are not followed. Proof: tests for each range, decimal and hex IP forms, a rebinding resolver, and redirect refusal.

### 4. Back-pressure: per-endpoint rate limits and a circuit breaker

Each destination has a requests-per-minute limit; a delivery over the limit is pushed back without consuming an attempt. After K consecutive failures the destination's circuit opens for a cooldown; while open, deliveries wait without consuming attempts. After the cooldown one probe is allowed (half-open, claimed atomically); success closes the circuit, failure reopens it with a longer cooldown. Proof: tests for each state transition.

### 5. Safe replays

Replays create new delivery rows of kind `replay`. The replay endpoint requires an `Idempotency-Key`; the same key with the same body returns the original result and creates nothing, the same key with a different body is a 422. Outbound deliveries carry a stable `Relaybox-Event-Id` (and `Idempotency-Key`) so receivers can dedupe too, plus `Relaybox-Delivery-Kind: replay`.

### 6. Secrets at rest

Provider signing secrets and destination signing secrets are encrypted with Laravel's encrypter (AES-256 with a MAC, key from `APP_KEY`, rotation through `APP_PREVIOUS_KEYS`). They are never returned by the API after creation, except a destination secret shown once and on explicit rotation. Proof: a test reads the raw column and finds ciphertext.

## Security baseline

- Rate limits per IP and per email on login and registration; per source token and per IP on ingest.
- Ingest tokens from a CSPRNG (40 chars), looked up by exact match; bad signatures counted but not stored.
- Request body cap on ingest (1 MiB) and response excerpt cap on deliveries.
- Ownership checks on every source, destination, event and delivery endpoint (policies scoped through the source's user).
- Constant-time signature comparison everywhere.
- Secrets only in env; no secrets committed.
- Tests prove each protection.

## Milestones

- [x] M0: repo skeleton, CI, auth, Docker Compose, ADRs
- [x] M1: sources, ingest endpoint, provider signature verification, durable storage, dedupe
- [x] M2: destinations, SSRF guard, encrypted secrets, event-type routing
- [x] M3: delivery engine: outbox, leases, retries with backoff and jitter, dead letters, outbound signing, crash recovery
- [x] M4: per-destination rate limits, circuit breaker, replay with idempotency, events and attempts browse API
- [x] M5: Next.js dashboard, k6 ingest script, README

M0 to M5 are the MVP.

## Not done

- **Multi-process concurrency proof.** Claims, circuit probes and replay keys rely on single-statement conditional updates and unique indexes; tests exercise them sequentially in one process, not with competing workers.
- **Dashboard page tests.** Vitest covers the API client and helpers; pages and server actions were checked by hand against the live API, with no Playwright suite yet.
- **Rate limiter on Redis.** Tests use the array cache; the limiter's atomicity on Redis is by design, not by test.
- **Destination URL editing in the dashboard.** The API supports `PATCH /destinations/{id}`; the UI only toggles, rotates, resets and deletes.
- **Retention.** Events, attempts and idempotency records are kept forever.

## Next.js migration (Laravel API into the Next.js app, Postgres on Supabase, then Neon)

Decision record: [ADR 0009](docs/adr/0009-nextjs-backend-on-supabase.md). The Laravel `api/` was removed after review; commit `8e0f444` is the last that contains it.

- [x] N0: ADR (data access, migrations, auth, scheduling, pooling, risks)
- [x] N1: schema, data layer, registration, login, logout, sessions, sources and destinations with ownership checks and encrypted secrets
- [x] N2: ingest with signature checks over the raw body, dedupe, event and deliveries in one transaction before the 200
- [x] N3: delivery engine (leases, backoff, dead letters, signing, SSRF with pinned connections, rate limits, circuit breaker), cron-triggered pump endpoint, immediate attempt after ingest
- [x] N4: idempotent replay, dashboard on the in-app backend, CI with `npm audit`, README and deploy guide
- [x] N5: own Neon database and GitHub Actions pump every 15 minutes ([ADR 0010](docs/adr/0010-neon-and-github-actions-pump.md)): pump drains backlogs in rounds, verified TLS, Neon-safe pooling, docs
- [x] N6: Laravel API removed (last in commit `8e0f444`), Next.js app moved from `web/` to the repository root
- [x] N7: public landing page at / (webhook journey log, browser-only simulation, real screenshots, hard parts with limits); dashboard moved to /sources
