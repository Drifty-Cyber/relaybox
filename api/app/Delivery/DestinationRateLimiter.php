<?php

namespace App\Delivery;

use App\Models\Destination;
use Illuminate\Support\Facades\RateLimiter;

/**
 * Requests-per-minute cap per destination (ADR 0005), on the shared cache
 * store (Redis in production) so it holds across all workers.
 */
class DestinationRateLimiter
{
    /** Take a slot. Returns null when allowed, otherwise seconds to wait. */
    public function acquire(Destination $destination): ?int
    {
        $key = 'relay:dest-rate:'.$destination->id;

        // Increment first, then compare: atomic on Redis, so two workers
        // cannot both take the last slot.
        $hits = RateLimiter::hit($key, 60);

        if ($hits > $destination->rate_limit_per_minute) {
            return max(1, RateLimiter::availableIn($key));
        }

        return null;
    }
}
