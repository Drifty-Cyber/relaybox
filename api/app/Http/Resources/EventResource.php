<?php

namespace App\Http\Resources;

use App\Models\WebhookEvent;
use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\JsonResource;

/** @mixin WebhookEvent */
class EventResource extends JsonResource
{
    public bool $detail = false;

    public function withDetail(): static
    {
        $this->detail = true;

        return $this;
    }

    public function toArray(Request $request): array
    {
        $summary = [
            'id' => $this->id,
            'source_id' => $this->source_id,
            'source_name' => $this->whenLoaded('source', fn () => $this->source->name),
            'provider' => $this->provider->value,
            'provider_event_id' => $this->provider_event_id,
            'event_type' => $this->event_type,
            'received_at' => $this->received_at?->toIso8601String(),
            'deliveries' => [
                'pending' => (int) ($this->pending_count ?? 0),
                'in_flight' => (int) ($this->in_flight_count ?? 0),
                'delivered' => (int) ($this->delivered_count ?? 0),
                'dead' => (int) ($this->dead_count ?? 0),
            ],
        ];

        if (! $this->detail) {
            return $summary;
        }

        return $summary + [
            'headers' => (object) ($this->headers ?? []),
            'payload' => $this->payload,
            'deliveries_list' => DeliveryResource::collection($this->deliveries),
        ];
    }
}
