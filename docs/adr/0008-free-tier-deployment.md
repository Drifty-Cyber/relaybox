# ADR 0008: Free-tier deployment on Render and Vercel

Status: superseded by ADR 0009 and ADR 0010 (the Render container served the Laravel API, removed after commit 8e0f444).

## Context

The public demo must cost nothing: one free Render web service (512 MB), a free Postgres and a free Key Value both shared with other projects, and the dashboard on Vercel. The app is going public, so the open risks from M5 (spoofable client IP forwarding, env-only proxy config, inline scripts in the CSP) had to close first.

## Decision

- **One container** (`infra/render/Dockerfile`): nginx + php-fpm, one `queue:work` and `schedule:work` under supervisord. Docker Compose keeps separate services for local use.
- **Shared database, own schema.** `DB_SEARCH_PATH=relaybox`; `relay:ensure-schema` only runs `CREATE SCHEMA IF NOT EXISTS` with a validated identifier, then forward migrations run. Nothing is ever dropped.
- **Shared Key Value**: Redis db 1, prefix `relaybox_`.
- **Generated secrets**: `APP_KEY` from Render's `generateValue` gets its `base64:` prefix in the entrypoint. `RELAYBOX_DASHBOARD_KEY` is any string of 32+ characters, so a generated value works as is.
- **Client IPs.** `TRUSTED_PROXIES` now lives in config and is applied with `TrustProxies::at()` at boot, so `config:cache` keeps it. Vercel has no fixed egress IPs to trust, so the dashboard names the browser IP in `X-Relaybox-Client-Ip` and proves itself with `X-Relaybox-Dashboard-Key`; the API compares in constant time and ignores and strips the headers otherwise. The dashboard only forwards when `RELAYBOX_TRUST_PROXY=true`, which is right on Vercel because its edge overwrites `X-Forwarded-For`.
- **CSP.** A Next.js `proxy.ts` sets a per-request nonce; scripts are allowed by nonce plus `'strict-dynamic'`, with no `'unsafe-inline'` or `'unsafe-eval'` in production. Every page renders dynamically so the nonce is applied. Styles keep `'unsafe-inline'` (inline style attributes; no script execution).
- **SSRF in production.** `APP_ENV=production` forces https-only and no private targets regardless of env flags.

## Consequences

- The free service sleeps when idle; the worker and scheduler sleep with it. Deliveries resume on wake and the pump catches up; providers retry webhooks that hit a cold start.
- If `RELAYBOX_DASHBOARD_KEY` leaks, the holder can choose the IP used for per-IP login throttling, but per-account limits still apply. Rotate it on both sides.
- Dynamic rendering of every page costs a little latency; the dashboard is already fully dynamic apart from the login and register shells.
