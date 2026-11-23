<?php

namespace App\Webhooks;

/**
 * Paystack: `x-paystack-signature` is the hex HMAC-SHA512 of the raw body,
 * keyed with the secret key. Paystack sends no event ID, so the dedupe key is
 * "{event}:{data.id}", or a body hash when either is missing (ADR 0002).
 */
final class PaystackVerifier implements SignatureVerifier
{
    public function verify(string $body, array $headers, string $secret): VerifiedEvent
    {
        $signature = strtolower($headers['x-paystack-signature'] ?? '');

        if (preg_match('/^[0-9a-f]{128}$/', $signature) !== 1) {
            throw new InvalidSignature('paystack: malformed signature header');
        }

        if (! hash_equals(hash_hmac('sha512', $body, $secret), $signature)) {
            throw new InvalidSignature('paystack: signature mismatch');
        }

        $payload = Payload::object($body) ?? [];
        $type = Payload::cleanId($payload['event'] ?? null);
        $dataId = Payload::cleanId(is_array($payload['data'] ?? null) ? ($payload['data']['id'] ?? null) : null);

        $key = ($type !== null && $dataId !== null)
            ? $type.':'.$dataId
            : 'sha256:'.hash('sha256', $body);

        return new VerifiedEvent($key, $type ?? 'unknown');
    }
}
