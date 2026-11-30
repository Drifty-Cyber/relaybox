<?php

/*
 * The dashboard calls the API from its server, so browsers never need CORS.
 * Only origins listed in FRONTEND_URL (comma-separated) may make browser
 * calls to the dashboard API; nothing is allowed by default. The ingest
 * endpoint is called server to server by providers and is not listed.
 */

$origins = array_values(array_filter(array_map(
    fn (string $origin) => rtrim(trim($origin), '/'),
    explode(',', (string) env('FRONTEND_URL', '')),
)));

return [
    'paths' => ['api/v1/*'],
    'allowed_methods' => ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    'allowed_origins' => $origins,
    'allowed_origins_patterns' => [],
    'allowed_headers' => ['Accept', 'Authorization', 'Content-Type', 'Idempotency-Key'],
    'exposed_headers' => ['Idempotent-Replayed', 'Retry-After'],
    'max_age' => 600,
    // Bearer tokens only; the API never reads cookies.
    'supports_credentials' => false,
];
