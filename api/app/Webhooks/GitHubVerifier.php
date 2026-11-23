<?php

namespace App\Webhooks;

/**
 * GitHub: `X-Hub-Signature-256: sha256=<hex>`, HMAC-SHA256 of the raw body.
 * The dedupe key is the `X-GitHub-Delivery` GUID, which GitHub keeps when it
 * redelivers.
 */
final class GitHubVerifier implements SignatureVerifier
{
    public function verify(string $body, array $headers, string $secret): VerifiedEvent
    {
        $header = $headers['x-hub-signature-256'] ?? '';

        if (preg_match('/^sha256=([0-9a-f]{64})$/', $header, $m) !== 1) {
            throw new InvalidSignature('github: malformed signature header');
        }

        if (! hash_equals(hash_hmac('sha256', $body, $secret), $m[1])) {
            throw new InvalidSignature('github: signature mismatch');
        }

        $delivery = Payload::cleanId($headers['x-github-delivery'] ?? null);
        if ($delivery === null) {
            throw new InvalidSignature('github: missing delivery id');
        }

        $type = Payload::cleanId($headers['x-github-event'] ?? null) ?? 'unknown';
        $action = Payload::cleanId((Payload::object($body) ?? [])['action'] ?? null);

        return new VerifiedEvent($delivery, $action !== null ? $type.'.'.$action : $type);
    }
}
