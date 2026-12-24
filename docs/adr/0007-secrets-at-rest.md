# ADR 0007: Secrets encrypted at rest

Status: accepted (M2). The design stands; it was first built in Laravel (removed after commit 8e0f444) and now lives in `src/server/` (ADR 0009). Laravel class and command names below are historical.

## Context

Relaybox holds two kinds of secrets: provider signing secrets (to verify inbound webhooks) and destination signing secrets (to sign outbound deliveries). Both must be usable in plaintext by the app, so hashing is not an option. A database dump or backup leak must not expose them.

## Decision

- Both columns use Laravel's `encrypted` cast: AES-256-CBC with an HMAC-SHA256 MAC, key from `APP_KEY`. The database only ever holds ciphertext.
- Key rotation: set the new key as `APP_KEY` and the old one in `APP_PREVIOUS_KEYS`; reads fall back to previous keys and `php artisan relay:reencrypt-secrets` rewrites every secret under the current key.
- Secrets are `$hidden` on the models and never serialised. Provider secrets are write-only through the API. Destination secrets are returned once on create and once on rotate.
- Ingest tokens are not secrets in the same sense (they appear in provider dashboards) but are 40 CSPRNG characters and can be rotated.

## Consequences

- Losing `APP_KEY` loses every secret; users would have to re-enter provider secrets and rotate destination secrets. That is the right failure mode for a portfolio deployment; a production deployment would move the key to a KMS.
