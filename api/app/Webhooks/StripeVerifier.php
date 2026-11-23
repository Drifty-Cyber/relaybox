<?php

namespace App\Webhooks;

use Illuminate\Support\Carbon;

/**
 * Stripe: `Stripe-Signature: t=<unix>,v1=<hex>[,v1=<hex>...]`, HMAC-SHA256
 * over "{t}.{body}". Any v1 may match (Stripe sends several during secret
 * rotation). The timestamp must be inside the tolerance window.
 */
final class StripeVerifier implements SignatureVerifier
{
    public function __construct(private readonly int $toleranceSeconds) {}

    public function verify(string $body, array $headers, string $secret): VerifiedEvent
    {
        $header = $headers['stripe-signature'] ?? '';
        $timestamp = null;
        $signatures = [];

        foreach (explode(',', $header) as $part) {
            [$key, $value] = array_pad(explode('=', trim($part), 2), 2, '');
            if ($key === 't' && ctype_digit($value) && strlen($value) <= 12) {
                $timestamp = (int) $value;
            } elseif ($key === 'v1' && preg_match('/^[0-9a-f]{64}$/', $value) === 1) {
                $signatures[] = $value;
            }
        }

        if ($timestamp === null || $signatures === []) {
            throw new InvalidSignature('stripe: malformed signature header');
        }

        if (abs(Carbon::now()->getTimestamp() - $timestamp) > $this->toleranceSeconds) {
            throw new InvalidSignature('stripe: timestamp outside tolerance');
        }

        $expected = hash_hmac('sha256', $timestamp.'.'.$body, $secret);
        $matched = false;
        foreach ($signatures as $signature) {
            // No early exit, so timing does not reveal which candidate matched.
            $matched = hash_equals($expected, $signature) || $matched;
        }

        if (! $matched) {
            throw new InvalidSignature('stripe: signature mismatch');
        }

        $payload = Payload::object($body);
        $id = Payload::cleanId($payload['id'] ?? null);
        if ($id === null) {
            throw new InvalidSignature('stripe: payload has no event id');
        }

        return new VerifiedEvent($id, Payload::cleanId($payload['type'] ?? null) ?? 'unknown');
    }
}
