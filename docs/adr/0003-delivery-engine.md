# ADR 0003: Delivery engine: outbox, leases, backoff, dead letters

Status: accepted (M3). The design stands; it was first built in Laravel (removed after commit 8e0f444) and now lives in `src/server/` (ADR 0009). Laravel class and command names below are historical.

## Context

We promise at-least-once delivery. Workers can crash mid-request, Redis can lose jobs, and the same delivery must never be finalised twice by two workers.

## Decision

- **Outbox.** The `deliveries` table is the source of truth. Queue jobs carry only a delivery ID and are a latency optimisation.
- **Claiming with a lease.** A worker claims a delivery with one conditional update: `status = in_flight, lease_token = <random>, lease_expires_at = now + timeout + grace` where the row is `pending` and due, or `in_flight` with an expired lease. Zero rows means someone else owns it.
- **Fencing.** Recording a result is another conditional update that requires the same `lease_token`. A worker that stalled past its lease cannot overwrite the outcome of the worker that took over.
- **Pump.** `relay:pump` runs every minute from the scheduler. It finds due pending deliveries and expired leases (through partial indexes on each state) and dispatches jobs for them. This recovers from worker crashes and lost jobs. Duplicate jobs are harmless because the claim is atomic; jobs are also unique per delivery while queued (`ShouldBeUniqueUntilProcessing`), so the pump does not pile up duplicates behind a slow worker.
- **Retry scheduling.** After a failed attempt the worker queues a delayed job for `next_attempt_at`. If that job is lost, the pump still finds the row once it is due.
- **Queue outages.** Dispatch failures are logged and swallowed: the event and its deliveries are already committed, so ingest still acknowledges and the pump delivers later.
- **Retries.** Any non-2xx, timeout or network error is a failed attempt. The next attempt is scheduled with exponential backoff and full jitter: `delay = random(0, min(cap, base * 2^(attempt-1)))`, base 10 s, cap 1 h, with a floor of 1 s. After `max_attempts` (default 8) the delivery becomes `dead`. Dead deliveries can be requeued from the dashboard.
- **Every attempt is recorded** in `delivery_attempts` with status code, duration, outcome and a 2 KiB response excerpt.
- **Outbound signing.** Each destination has its own secret (32 random bytes, shown once). Requests carry:
  - `Relaybox-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "{t}.{body}">` (Stripe-style, so receivers can reuse familiar verification code and enforce a tolerance window),
  - `Relaybox-Event-Id` and `Idempotency-Key` set to the event UUID (stable across retries and replays),
  - `Relaybox-Delivery-Id`, `Relaybox-Attempt`, `Relaybox-Delivery-Kind` (initial or replay), `Relaybox-Event-Type`, `Relaybox-Provider`.
  The body is the original provider payload, byte for byte.

## Consequences

- A receiver may see the same event more than once (crash after their 2xx but before our commit, or a replay). That is inherent to at-least-once; the stable `Idempotency-Key` lets them dedupe.
- The pump bounds recovery time to roughly the lease length plus one pump interval.
