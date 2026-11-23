<?php

namespace App\Webhooks;

final readonly class IngestResult
{
    /**
     * @param  list<string>  $deliveryIds
     */
    public function __construct(
        public string $eventId,
        public bool $duplicate,
        public array $deliveryIds,
    ) {}
}
