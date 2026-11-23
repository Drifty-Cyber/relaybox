<?php

namespace App\Webhooks;

use App\Models\Source;

/**
 * Decides which destinations an event fans out to. Destinations arrive in M2
 * and deliveries in M3; until then an event is stored with no deliveries.
 */
class DeliveryPlanner
{
    /** @return list<string> delivery ids */
    public function planInitial(Source $source, string $eventId, string $eventType): array
    {
        return [];
    }
}
