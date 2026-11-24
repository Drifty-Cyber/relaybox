<?php

namespace App\Http\Resources;

use App\Models\Delivery;
use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\JsonResource;

/** @mixin Delivery */
class DeliveryResource extends JsonResource
{
    public function toArray(Request $request): array
    {
        return [
            'id' => $this->id,
            'event_id' => $this->event_id,
            'destination_id' => $this->destination_id,
            'destination_name' => $this->whenLoaded('destination', fn () => $this->destination->name),
            'kind' => $this->kind->value,
            'status' => $this->status->value,
            'attempts' => $this->attempts,
            'max_attempts' => $this->max_attempts,
            'next_attempt_at' => $this->next_attempt_at?->toIso8601String(),
            'last_status_code' => $this->last_status_code,
            'last_error' => $this->last_error,
            'delivered_at' => $this->delivered_at?->toIso8601String(),
            'dead_at' => $this->dead_at?->toIso8601String(),
            'created_at' => $this->created_at?->toIso8601String(),
            'attempts_list' => $this->whenLoaded('attemptLog', fn () => $this->attemptLog->map(fn ($a) => [
                'id' => $a->id,
                'attempt_number' => $a->attempt_number,
                'started_at' => $a->started_at?->toIso8601String(),
                'duration_ms' => $a->duration_ms,
                'status_code' => $a->status_code,
                'outcome' => $a->outcome->value,
                'error' => $a->error,
                'response_excerpt' => $a->response_excerpt,
            ])->values()),
        ];
    }
}
