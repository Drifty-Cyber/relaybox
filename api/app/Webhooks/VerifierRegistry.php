<?php

namespace App\Webhooks;

use App\Enums\Provider;

final class VerifierRegistry
{
    public function for(Provider $provider): SignatureVerifier
    {
        return match ($provider) {
            Provider::Stripe => new StripeVerifier((int) config('relaybox.ingest.stripe_tolerance_seconds')),
            Provider::Paystack => new PaystackVerifier,
            Provider::GitHub => new GitHubVerifier,
        };
    }
}
