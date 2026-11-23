<?php

namespace App\Http\Resources;

use App\Models\Destination;
use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\JsonResource;

/** @mixin Destination */
class DestinationResource extends JsonResource
{
    public function toArray(Request $request): array
    {
        return [
            'id' => $this->id,
            'source_id' => $this->source_id,
            'name' => $this->name,
            'url' => $this->url,
            'event_types' => $this->event_types,
            'enabled' => $this->enabled,
            'max_attempts' => $this->max_attempts,
            'rate_limit_per_minute' => $this->rate_limit_per_minute,
            'timeout_seconds' => $this->timeout_seconds,
            'circuit_state' => $this->circuit_state->value,
            'consecutive_failures' => $this->consecutive_failures,
            'circuit_opened_until' => $this->circuit_opened_until?->toIso8601String(),
            'created_at' => $this->created_at?->toIso8601String(),
        ];
    }
}
