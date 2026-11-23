<?php

namespace App\Webhooks;

use App\Models\Source;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

/**
 * Stores a verified event and its pending deliveries in one transaction
 * (ADR 0002). Dedupe is enforced by the unique index, not by a read before
 * the write, so concurrent duplicates collapse to one row.
 */
class IngestService
{
    /** Headers worth keeping for audit and debugging. */
    public const STORED_HEADERS = [
        'content-type', 'user-agent',
        'stripe-signature',
        'x-paystack-signature',
        'x-github-event', 'x-github-delivery', 'x-github-hook-id', 'x-hub-signature-256',
    ];

    public function __construct(private readonly DeliveryPlanner $planner) {}

    /**
     * @param  array<string, string>  $headers  lower-cased
     */
    public function store(Source $source, VerifiedEvent $verified, string $body, array $headers): IngestResult
    {
        $now = Carbon::now();
        $stored = array_intersect_key($headers, array_flip(self::STORED_HEADERS));

        return DB::transaction(function () use ($source, $verified, $body, $stored, $now) {
            $id = (string) Str::uuid7();

            $inserted = DB::selectOne(
                'insert into webhook_events
                    (id, source_id, provider, provider_event_id, event_type, headers, payload, payload_sha256, received_at, created_at, updated_at)
                 values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 on conflict (source_id, provider_event_id) do nothing
                 returning id',
                [
                    $id, $source->id, $source->provider->value, $verified->providerEventId, $verified->eventType,
                    json_encode($stored, JSON_THROW_ON_ERROR), $body, hash('sha256', $body), $now, $now, $now,
                ],
            );

            if ($inserted === null) {
                $existing = DB::table('webhook_events')
                    ->where('source_id', $source->id)
                    ->where('provider_event_id', $verified->providerEventId)
                    ->value('id');

                return new IngestResult((string) $existing, true, []);
            }

            DB::table('sources')->where('id', $source->id)->update([
                'events_received' => DB::raw('events_received + 1'),
                'last_event_at' => $now,
            ]);

            $deliveryIds = $this->planner->planInitial($source, $id, $verified->eventType);

            return new IngestResult($id, false, $deliveryIds);
        });
    }
}
