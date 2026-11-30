<?php

return [

    // Proxies allowed to set X-Forwarded-For (comma-separated IPs or CIDRs).
    // Empty means the socket address is always the client. On Render, the
    // platform's load balancer forwards from a private address.
    'trusted_proxies' => array_values(array_filter(array_map('trim', explode(',', (string) env('TRUSTED_PROXIES', ''))))),

    // Shared with the dashboard server so it can name the browser's IP for
    // login throttling (App\Http\Middleware\DashboardClientIp). At least 32
    // characters; empty disables the feature.
    'dashboard_key' => (string) env('RELAYBOX_DASHBOARD_KEY', ''),

    // Public origin(s) of the dashboard, for CORS (config/cors.php reads FRONTEND_URL).
    'frontend_url' => (string) env('FRONTEND_URL', ''),

    'ingest' => [
        // Bodies larger than this are refused with 413 before verification.
        'max_body_bytes' => (int) env('RELAYBOX_INGEST_MAX_BYTES', 1024 * 1024),
        'per_token_per_minute' => (int) env('RELAYBOX_INGEST_PER_TOKEN', 600),
        'per_ip_per_minute' => (int) env('RELAYBOX_INGEST_PER_IP', 1200),
        // Stripe signature timestamp tolerance, both directions.
        'stripe_tolerance_seconds' => (int) env('RELAYBOX_STRIPE_TOLERANCE', 300),
    ],

    'delivery' => [
        'default_max_attempts' => 8,
        'default_timeout_seconds' => 10,
        'default_rate_limit_per_minute' => 120,
        'backoff_base_seconds' => 10,
        'backoff_cap_seconds' => 3600,
        // Added to the destination timeout to get the lease length.
        'lease_grace_seconds' => 30,
        'response_excerpt_bytes' => 2048,
        'pump_batch' => 500,
        'queue' => env('RELAYBOX_DELIVERY_QUEUE', 'deliveries'),
    ],

    'circuit' => [
        'failure_threshold' => 5,
        'base_cooldown_seconds' => 30,
        'max_cooldown_seconds' => 1800,
    ],

    'ssrf' => [
        'allow_http' => (bool) env('RELAYBOX_ALLOW_HTTP', false),
        // Never honoured in production; see App\Delivery\UrlGuard.
        'allow_private' => (bool) env('RELAYBOX_SSRF_ALLOW_PRIVATE', false),
        'allowed_ports' => array_map('intval', explode(',', env('RELAYBOX_ALLOWED_PORTS', '80,443,8080,8443'))),
    ],

];
