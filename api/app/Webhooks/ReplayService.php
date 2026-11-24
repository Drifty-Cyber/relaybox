<?php

namespace App\Webhooks;

use App\Enums\DeliveryKind;
use App\Http\Resources\DeliveryResource;
use App\Models\Delivery;
use App\Models\Destination;
use App\Models\User;
use App\Models\WebhookEvent;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

/**
 * Idempotent replays (ADR 0006). The idempotency record and the new delivery
 * rows commit together; a repeat of the same key returns the stored response.
 */
class ReplayService
{
    public function __construct(private readonly DeliveryPlanner $planner) {}

    /**
     * @param  list<string>|null  $destinationIds
     * @return array{response: array<string, mixed>, replayed: bool, delivery_ids: list<string>}
     */
    public function replay(User $user, WebhookEvent $event, string $key, ?array $destinationIds): array
    {
        $ids = $destinationIds === null ? null : array_values(array_unique($destinationIds));
        if ($ids !== null) {
            sort($ids);
        }
        $hash = hash('sha256', json_encode([$event->id, $ids ?? 'all'], JSON_THROW_ON_ERROR));

        $existing = $this->stored($user, $key, $hash);
        if ($existing !== null) {
            return ['response' => $existing, 'replayed' => true, 'delivery_ids' => []];
        }

        $destinations = $this->destinations($event, $ids);

        return DB::transaction(function () use ($user, $event, $key, $hash, $destinations) {
            $now = Carbon::now();

            // A concurrent request with the same key blocks here on the unique
            // index until the first commits, then inserts nothing.
            $row = DB::selectOne(
                'insert into replay_requests (user_id, idempotency_key, event_id, request_hash, response, created_at, updated_at)
                 values (?, ?, ?, ?, ?, ?, ?)
                 on conflict (user_id, idempotency_key) do nothing
                 returning id',
                [$user->id, $key, $event->id, $hash, '{}', $now, $now],
            );

            if ($row === null) {
                return ['response' => $this->stored($user, $key, $hash) ?? [], 'replayed' => true, 'delivery_ids' => []];
            }

            $deliveryIds = $this->planner->insert($event->id, $destinations, DeliveryKind::Replay);
            $deliveries = Delivery::with('destination')->whereIn('id', $deliveryIds)->get();
            $response = ['deliveries' => DeliveryResource::collection($deliveries)->resolve()];

            DB::table('replay_requests')->where('id', $row->id)->update([
                'response' => json_encode($response, JSON_THROW_ON_ERROR),
            ]);

            return ['response' => $response, 'replayed' => false, 'delivery_ids' => $deliveryIds];
        });
    }

    /** @return array<string, mixed>|null */
    private function stored(User $user, string $key, string $hash): ?array
    {
        $existing = DB::table('replay_requests')
            ->where('user_id', $user->id)
            ->where('idempotency_key', $key)
            ->first(['request_hash', 'response']);

        if ($existing === null) {
            return null;
        }

        if (! hash_equals($existing->request_hash, $hash)) {
            throw ValidationException::withMessages([
                'idempotency_key' => 'This Idempotency-Key was already used for a different request.',
            ]);
        }

        return json_decode($existing->response, true, 512, JSON_THROW_ON_ERROR);
    }

    /**
     * @param  list<string>|null  $ids
     * @return list<Destination>
     */
    private function destinations(WebhookEvent $event, ?array $ids): array
    {
        $query = Destination::where('source_id', $event->source_id);

        if ($ids === null) {
            return $query->where('enabled', true)->get()
                ->filter(fn (Destination $d) => $d->accepts($event->event_type))
                ->values()->all();
        }

        $found = $query->whereIn('id', $ids)->get();
        if ($found->count() !== count($ids)) {
            // Unknown IDs or destinations of another source: never fan out across sources.
            throw ValidationException::withMessages(['destination_ids' => 'Every destination must belong to this event\'s source.']);
        }

        return $found->all();
    }
}
