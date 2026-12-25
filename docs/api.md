# Relaybox API (v1)

All dashboard endpoints live under `/api/v1`, take and return JSON, and need `Authorization: Bearer <token>` unless marked public. IDs are UUIDs. Errors use a Laravel-compatible shape (kept from the first version): `{ "message": "...", "errors": { "field": ["..."] } }` for 422, `{ "message": "..." }` otherwise. 401 unauthenticated, 403 not yours, 404 missing, 409 wrong state, 429 throttled (with `Retry-After`).

## Auth

| Method | Path | Body | Response |
|---|---|---|---|
| POST | `/auth/register` (public, throttled) | `name, email, password, password_confirmation` | 201 `{ token, user }` |
| POST | `/auth/login` (public, throttled per IP and per email) | `email, password` | 200 `{ token, user }`, 422 on bad credentials |
| POST | `/auth/logout` | | 204 |
| GET | `/me` | | `{ data: User }` |

`User`: `{ id, name, email }`. Tokens expire after 7 days.

## Sources

| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/sources` | | `{ data: Source[] }` |
| POST | `/sources` | `name, provider (stripe, paystack, github), signing_secret` | 201 `{ data: Source }` |
| GET | `/sources/{id}` | | `{ data: Source }` |
| PATCH | `/sources/{id}` | `name?, signing_secret?` | `{ data: Source }` |
| DELETE | `/sources/{id}` | | 204 |
| POST | `/sources/{id}/rotate-token` | | `{ data: Source }` (new `ingest_url`) |

`Source`: `{ id, name, provider, ingest_url, events_received, signatures_rejected, last_event_at, created_at }`. The signing secret is write-only and never returned.

## Destinations

| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/sources/{id}/destinations` | | `{ data: Destination[] }` |
| POST | `/sources/{id}/destinations` | `name, url, event_types? (string[] or null for all), enabled?, max_attempts? (1-20), rate_limit_per_minute? (1-6000), timeout_seconds? (1-30)` | 201 `{ data: Destination, signing_secret }` |
| GET | `/destinations/{id}` | | `{ data: Destination }` |
| PATCH | `/destinations/{id}` | any of the create fields | `{ data: Destination }` |
| DELETE | `/destinations/{id}` | | 204 |
| POST | `/destinations/{id}/rotate-secret` | | `{ data: Destination, signing_secret }` |
| POST | `/destinations/{id}/reset-circuit` | | `{ data: Destination }`; deliveries the open circuit was holding become due at once |

`Destination`: `{ id, source_id, name, url, event_types, enabled, max_attempts, rate_limit_per_minute, timeout_seconds, circuit_state (closed, open, half_open), consecutive_failures, circuit_opened_until, created_at }`. `signing_secret` (`rbx_...`) is only returned on create and rotate. URLs failing the SSRF guard are a 422 on `url`.

## Events

| Method | Path | Query or body | Response |
|---|---|---|---|
| GET | `/events` | `source?, type?, status? (pending, delivered, dead), cursor?` | `{ data: EventSummary[], meta: { next_cursor, prev_cursor, per_page } }` |
| GET | `/events/{id}` | | `{ data: EventDetail }` |
| POST | `/events/{id}/replay` | header `Idempotency-Key` (8-128 chars, `[A-Za-z0-9_-]`), body `destination_ids?: string[]` | 201 `{ data: { deliveries: Delivery[] } }`; a repeat of the same key returns 200 with header `Idempotent-Replayed: true`; same key with a different body is 422 |

`EventSummary`: `{ id, source_id, source_name, provider, provider_event_id, event_type, received_at, deliveries: { pending, in_flight, delivered, dead } }`.
`EventDetail`: EventSummary plus `{ headers: object, payload: string (raw body), deliveries_list: Delivery[] }`.

## Deliveries

| Method | Path | Response |
|---|---|---|
| GET | `/deliveries?status=dead&cursor=` | `{ data: Delivery[], meta: { next_cursor, prev_cursor, per_page } }` |
| GET | `/deliveries/{id}` | `{ data: Delivery & { attempts_list: Attempt[] } }` |
| POST | `/deliveries/{id}/retry` | `{ data: Delivery }`; 409 unless status is `dead` |

`Delivery`: `{ id, event_id, destination_id, destination_name, kind (initial, replay), status (pending, in_flight, delivered, dead), attempts, max_attempts, next_attempt_at, last_status_code, last_error, delivered_at, dead_at, created_at }`.
The deliveries list, a single delivery and the retry response also carry `source_id` and `circuit_open_until`: a time while the destination's circuit is open (the delivery waits until then), otherwise null.
`Attempt`: `{ id, attempt_number, started_at, duration_ms, status_code, outcome (success, http_error, network_error, timeout, blocked), error, response_excerpt }`.

## Ingest (public)

`POST /api/ingest/{token}`: the provider calls this. Body is the raw provider payload, max 1 MiB. Returns 200 `{ received: true, event_id, duplicate }`, 401 on a bad signature, 404 for an unknown token, 413 for an oversized body (with `Connection: close` when it had no `Content-Length` and more than 1 MiB was still to come), 429 when throttled. A validly signed body that is not UTF-8 text (or contains NUL) is a 422, because it is stored byte for byte as text.

## Internal (Next.js backend)

Both take `Authorization: Bearer <RELAYBOX_CRON_SECRET>` and fail closed (401) when the configured secret is missing or shorter than 32 characters.

| Method | Path | Response |
|---|---|---|
| POST | `/api/internal/pump` | `{ found, processed, failed, left, rounds, pruned_rate_limits, pruned_sessions }`. Called every 15 minutes by GitHub Actions (`.github/workflows/pump.yml`); replaces the queue worker and `relay:pump`. Works in rounds until nothing is due or its 240 s budget is spent. |
| POST | `/api/internal/reencrypt` | `{ sources, destinations }`: secrets rewritten under the current `RELAYBOX_ENCRYPTION_KEY`. |

Timestamps use the format `2026-12-23T10:24:23+00:00`, a non-UUID id is a 404, and another user's resource is a 403, as before. Sessions from `/auth/login` and `/auth/register` are `rbx_` tokens used as `Authorization: Bearer` and expire after `RELAYBOX_SESSION_DAYS` (7).

## Outbound delivery format

Relaybox POSTs the original body byte for byte with these headers:

- `Content-Type`: copied from the original request (default `application/json`)
- `Relaybox-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "{t}.{body}" with the destination secret>`
- `Relaybox-Event-Id`, `Idempotency-Key`: the event UUID, stable across retries and replays
- `Relaybox-Delivery-Id`, `Relaybox-Attempt`, `Relaybox-Delivery-Kind` (initial or replay), `Relaybox-Event-Type`, `Relaybox-Provider`

Any 2xx is success. Redirects are not followed.
