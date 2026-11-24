<?php

/*
 * Reference receiver for local testing. Verifies the Relaybox signature the
 * way a real receiver should, logs each delivery, and can be told to fail.
 *
 *   RELAYBOX_SECRET=rbx_... php -S 127.0.0.1:8443 infra/receiver/index.php
 *
 * Append ?fail to the destination URL to make it return 500 (to watch retries,
 * dead letters and the circuit breaker). Never deploy this.
 */

$body = file_get_contents('php://input');
$secret = (string) getenv('RELAYBOX_SECRET');
$header = $_SERVER['HTTP_RELAYBOX_SIGNATURE'] ?? '';
$tolerance = 300;

$valid = false;
if ($secret !== '' && preg_match('/^t=(\d{1,12}),v1=([0-9a-f]{64})$/', $header, $m) === 1) {
    $fresh = abs(time() - (int) $m[1]) <= $tolerance;
    $valid = $fresh && hash_equals(hash_hmac('sha256', $m[1].'.'.$body, $secret), $m[2]);
}

$entry = [
    'at' => date('c'),
    'event_id' => $_SERVER['HTTP_RELAYBOX_EVENT_ID'] ?? null,
    'idempotency_key' => $_SERVER['HTTP_IDEMPOTENCY_KEY'] ?? null,
    'kind' => $_SERVER['HTTP_RELAYBOX_DELIVERY_KIND'] ?? null,
    'attempt' => $_SERVER['HTTP_RELAYBOX_ATTEMPT'] ?? null,
    'signature_valid' => $valid,
    'bytes' => strlen($body),
];
file_put_contents('php://stderr', json_encode($entry).PHP_EOL);

if (! $valid) {
    http_response_code(401);
    echo 'bad signature';

    return;
}

if (isset($_GET['fail'])) {
    http_response_code(500);
    echo 'failing on purpose';

    return;
}

http_response_code(200);
echo 'ok';
