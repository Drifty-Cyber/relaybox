# ADR 0001: Stack, layout and dashboard auth

Status: superseded by ADR 0009 (the Laravel API and Sanctum tokens were replaced by the Next.js backend; the httpOnly-cookie idea for the dashboard still holds). The Laravel code was removed after commit 8e0f444.

## Context

Relaybox is one of a set of portfolio projects. Gatepass already uses Laravel 13, PostgreSQL, Redis and Next.js 16 with an `api/`, `web/`, `infra/`, `docs/` layout. The hard parts of a webhook relay are durable state transitions and outbound HTTP hygiene, not raw throughput.

## Decision

- Same stack and layout as Gatepass. PostgreSQL gives us `INSERT ... ON CONFLICT`, `FOR UPDATE SKIP LOCKED` and partial indexes, which the delivery engine relies on.
- Queue workers run as plain `php artisan queue:work redis`. Horizon is not installed: it needs `ext-pcntl`, which the Windows development machine lacks. The Docker Compose stack runs `queue:work` too, so there is one code path. Horizon can be added later on Linux without code changes.
- The dashboard authenticates with Sanctum personal access tokens (7 day expiry). The Next.js app keeps the token in an httpOnly, SameSite=Lax cookie and calls the API from the server, so browser JavaScript never sees it (same as Gatepass ADR 0001).

## Consequences

- The API never reads cookies, so it has no CSRF surface.
- The ingest endpoint is unauthenticated by design; it is protected by an unguessable per-source token plus the provider's signature.
