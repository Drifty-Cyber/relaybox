# ADR 0006: Replays are idempotent requests that create new deliveries

Status: accepted (M4). The design stands; it was first built in Laravel (removed after commit 8e0f444) and now lives in `src/server/` (ADR 0009). Laravel class and command names below are historical.

## Context

Users replay events after fixing a receiver. A double click, a retried HTTP request from the dashboard, or two tabs must not fan out duplicate deliveries.

## Decision

- `POST /api/v1/events/{event}/replay` requires an `Idempotency-Key` header (8 to 128 chars, `[A-Za-z0-9_-]`). The body optionally lists destination IDs (default: all enabled destinations of the source that match the event type).
- The key is stored in `replay_requests` with a unique index on `(user_id, idempotency_key)`, a hash of the request (event plus sorted destination IDs) and the response. The insert and the new delivery rows share one transaction.
  - Same key, same request: the stored response is returned with `Idempotent-Replayed: true`; nothing new is created.
  - Same key, different request: 422.
  - Concurrent identical requests: the unique index lets exactly one win; the other waits on the index and then reads the stored response.
- Replay deliveries are ordinary deliveries with `kind = replay`, so they get the same retries, rate limits, circuit breaker and SSRF checks.
- Outbound, a replay keeps the event's `Idempotency-Key` and `Relaybox-Event-Id`. A receiver that already processed the event can safely ignore it; one that wants to reprocess can look at `Relaybox-Delivery-Kind: replay`.
- Requeueing a dead delivery (`POST /deliveries/{id}/retry`) resets it to pending only from `dead`, as a conditional update, so it is naturally idempotent.

## Consequences

- Keys are scoped per user; one user's key cannot collide with or reveal another's.
- Idempotency records are kept; a retention job can prune them later.
