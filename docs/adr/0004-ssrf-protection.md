# ADR 0004: SSRF protection with DNS pinning

Status: accepted (M2). The design stands; it was first built in Laravel (removed after commit 8e0f444) and now lives in `src/server/` (ADR 0009). Laravel class and command names below are historical.

## Context

Users choose destination URLs. Without checks, Relaybox would POST to `http://169.254.169.254/` (cloud metadata), `localhost`, or internal services. Checking the hostname on save is not enough: DNS can change after the check (rebinding), and a redirect can bounce to an internal address.

## Decision

`UrlGuard` validates a URL and returns the exact IP to connect to:

1. Scheme `https`, or `http` only when `RELAYBOX_ALLOW_HTTP=true` (default false). No userinfo. Port in an allowlist (default 80, 443, 8080, 8443). Host must be present.
2. Resolve A and AAAA records. Refuse if resolution fails or if **any** address is non-public: 0.0.0.0/8, 10/8, 100.64/10, 127/8, 169.254/16, 172.16/12, 192.0.0/24, 192.0.2/24, 192.88.99/24, 192.168/16, 198.18/15, 198.51.100/24, 203.0.113/24, 224/4, 240/4, ::/128, ::1, ::ffff:0:0/96 (checked against the embedded IPv4), 64:ff9b::/96, 100::/64, 2001::/23, 2001:db8::/32, fc00::/7, fe80::/10, ff00::/8. PHP's `FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE` runs as well, so a gap in one list is covered by the other.
3. Numeric host forms that some resolvers accept (`2130706433`, `0x7f000001`, `0177.0.0.1`, `127.1`) are refused outright rather than trusting resolver behaviour.
4. The check runs when a destination is saved and again before every attempt.
5. The HTTP client connects to the checked IP using `CURLOPT_RESOLVE` (host:port:ip), so TLS SNI and the Host header still use the hostname but no second DNS lookup happens.
6. Redirects are never followed (`allow_redirects=false`); a 3xx is a failed attempt.
7. A blocked attempt is recorded with outcome `blocked` and retried on the normal schedule, since DNS may legitimately change back.

## Consequences

- Integration targets on private networks are unsupported by design. Local development can set `RELAYBOX_SSRF_ALLOW_PRIVATE=true`, which is ignored when `APP_ENV=production`.
- DNS resolution goes through an injectable `DnsResolver`, which is how the tests simulate rebinding.
