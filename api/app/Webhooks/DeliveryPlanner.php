<?php

namespace App\Webhooks;

use App\Enums\DeliveryKind;
use App\Enums\DeliveryStatus;
use App\Models\Destination;
use App\Models\Source;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

/**
 * Creates pending delivery rows (the outbox). Always called inside the
 * transaction that stores the event or the replay request.
 */
class DeliveryPlanner
{
    /** @return list<string> delivery ids */
    public function planInitial(Source $source, string $eventId, string $eventType): array
    {
        $destinations = $source->destinations()->where('enabled', true)->get()
            ->filter(fn (Destination $d) => $d->accepts($eventType));

        return $this->insert($eventId, $destinations->all(), DeliveryKind::Initial);
    }

    /**
     * @param  list<Destination>  $destinations
     * @return list<string>
     */
    public function insert(string $eventId, array $destinations, DeliveryKind $kind): array
    {
        $now = Carbon::now();
        $rows = [];

        foreach ($destinations as $destination) {
            $rows[] = [
                'id' => (string) Str::uuid7(),
                'event_id' => $eventId,
                'destination_id' => $destination->id,
                'kind' => $kind->value,
                'status' => DeliveryStatus::Pending->value,
                'attempts' => 0,
                'max_attempts' => $destination->max_attempts,
                'next_attempt_at' => $now,
                'created_at' => $now,
                'updated_at' => $now,
            ];
        }

        if ($rows !== []) {
            DB::table('deliveries')->insert($rows);
        }

        return array_column($rows, 'id');
    }
}
