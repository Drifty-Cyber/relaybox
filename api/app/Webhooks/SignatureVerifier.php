<?php

namespace App\Webhooks;

interface SignatureVerifier
{
    /**
     * Verify the raw body against the provider signature and extract the
     * dedupe key and event type.
     *
     * @param  array<string, string>  $headers  lower-cased header names
     *
     * @throws InvalidSignature
     */
    public function verify(string $body, array $headers, string $secret): VerifiedEvent;
}
