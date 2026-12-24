# ADR 0005: Per-destination rate limits and circuit breaker

Status: accepted (M4). The design stands; it was first built in Laravel (removed after commit 8e0f444) and now lives in `src/server/` (ADR 0009). Laravel class and command names below are historical.

## Context

A replay of thousands of events, or a provider burst, can flood a receiver. A receiver that is down should not burn every delivery's retry budget or keep our workers busy timing out.

## Decision

- **Rate limit.** Each destination has `rate_limit_per_minute` (default 120). Workers take a token from the cache-backed `RateLimiter` (Redis in production), keyed by destination, before sending. If none is left, the delivery is released back to `pending` with `next_attempt_at = now + availableIn`, and the attempt counter is not touched.
- **Circuit breaker.** State lives on the destination row: `circuit_state`, `consecutive_failures`, `circuit_opened_until`, `circuit_open_count`.
  - closed: every result is recorded; success resets `consecutive_failures`; reaching the threshold (default 5) opens the circuit.
  - open: deliveries are deferred to `circuit_opened_until` without consuming attempts.
  - half_open: after the cooldown, the first worker to win a conditional update (`circuit_state = open AND circuit_opened_until <= now`) sends a single probe. Others defer. Success closes the circuit; failure reopens it with cooldown `min(30 s * 2^(opens-1), 30 min)`.
  - A probe whose worker crashes would leave the circuit half-open forever, so the probe also sets `circuit_opened_until = now + lease`; a half-open circuit past that time can be probed again.
- Both rules are checked after a delivery is claimed and before any network I/O.

## Consequences

- Deferrals do not count as attempts, so a long outage delays deliveries rather than dead-lettering them. Dead-lettering is reserved for a receiver that is reachable but keeps failing.
- State changes are single-row conditional updates, so they are safe under concurrent workers without explicit locks.
- A dead delivery that is retried while the circuit is open only queues. The dashboard says so and links to Reset circuit. A reset also makes the deliveries the circuit was holding due at once, tries up to 10 immediately and leaves the rest to the pump.
