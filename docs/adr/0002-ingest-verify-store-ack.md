# ADR 0002: Ingest is verify, store, then acknowledge

Status: accepted (M1). The design stands; it was first built in Laravel (removed after commit 8e0f444) and now lives in `src/server/` (ADR 0009). Laravel class and command names below are historical.

## Context

Providers consider a webhook delivered once they get a 2xx. If Relaybox acknowledges before the event is durable, a crash loses it. Providers also retry, so the same event arrives more than once, sometimes concurrently.

## Decision

1. Each source has an ingest URL `/api/ingest/{token}` where the token is 40 random characters from a CSPRNG. The token identifies the source; it is not the security boundary, the provider signature is.
2. The raw body is capped at 1 MiB and verified against the source's provider secret before anything is written:
   - Stripe: `Stripe-Signature: t=...,v1=...`; HMAC-SHA256 over `"{t}.{body}"`; any matching `v1` is accepted; `t` must be within 300 s of now (both directions).
   - Paystack: `x-paystack-signature` is hex HMAC-SHA512 of the body with the secret key.
   - GitHub: `X-Hub-Signature-256: sha256=<hex>` HMAC-SHA256 of the body.
   All comparisons use `hash_equals`.
3. Dedupe key per provider: Stripe `id`; GitHub `X-GitHub-Delivery`; Paystack has no event ID, so `"{event}:{data.id}:sha256:{body hash}"` and, if either is missing, `"sha256:{body hash}"` (amended 2026-12-24, see below).
4. The event row and one pending delivery per matching destination are written in a single transaction with `INSERT ... ON CONFLICT (source_id, provider_event_id) DO NOTHING`. Only after commit does the API return 200. A duplicate returns 200 with `duplicate: true` and creates no deliveries.
5. Requests with bad signatures are rejected with 401 and only counted on the source (`signatures_rejected`). Their bodies are not stored: they are attacker-controlled and storing them invites disk-filling.

## Consequences

- An event acknowledged to a provider is always on disk with its deliveries queued, even if Redis is down (the pump in ADR 0003 picks it up).
- Paystack replay protection is weaker than Stripe's (no signed timestamp). Dedupe covers byte-identical replays of the same event; that is the best the provider's scheme allows.
- Only a small allowlist of request headers is stored with the event, so we do not keep cookies or proxy headers.

## Amendment, 2026-12-24: the Paystack key includes the body hash

The first key, `"{event}:{data.id}"`, dropped real events. Two `invoice.update` webhooks for one invoice (pending, then success) share it, so the second was answered `duplicate: true` and never forwarded. For a relay, losing a real event is worse than sending an extra one.

- Only a byte-identical redelivery is now a duplicate.
- A Paystack retry with different bytes, even just a changed timestamp or key order, is stored and relayed as a new event with its own `Idempotency-Key`. Receivers should be idempotent on the business object as well, for example the reference and status.
- Events stored under the old key are not rewritten. When a webhook arrives, a row with the old key and the same `payload_sha256` still counts as a duplicate, so redeliveries that span the deploy are not sent twice. While old and new instances overlap during a deploy, an event may be stored twice, but never lost.
- Updates that were dropped before this change were never stored and cannot be recovered from Relaybox.
