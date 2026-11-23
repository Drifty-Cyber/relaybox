<?php

namespace App\Webhooks;

final readonly class VerifiedEvent
{
    public function __construct(
        public string $providerEventId,
        public string $eventType,
    ) {}
}
