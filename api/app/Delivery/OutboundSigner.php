<?php

namespace App\Delivery;

/**
 * `Relaybox-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "{t}.{body}">`.
 * Receivers recompute the HMAC with their destination secret, compare in
 * constant time and reject timestamps outside their tolerance window.
 */
class OutboundSigner
{
    public function header(string $secret, int $timestamp, string $body): string
    {
        return 't='.$timestamp.',v1='.hash_hmac('sha256', $timestamp.'.'.$body, $secret);
    }

    /** Reference verifier, as a receiver would implement it. */
    public static function verify(string $header, string $body, string $secret, int $now, int $tolerance = 300): bool
    {
        if (preg_match('/^t=(\d{1,12}),v1=([0-9a-f]{64})$/', $header, $m) !== 1) {
            return false;
        }

        if (abs($now - (int) $m[1]) > $tolerance) {
            return false;
        }

        return hash_equals(hash_hmac('sha256', $m[1].'.'.$body, $secret), $m[2]);
    }
}
