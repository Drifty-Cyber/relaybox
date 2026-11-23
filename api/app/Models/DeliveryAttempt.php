<?php

namespace App\Models;

use App\Enums\AttemptOutcome;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class DeliveryAttempt extends Model
{
    use HasUuids;

    protected $guarded = ['*'];

    /** @return BelongsTo<Delivery, $this> */
    public function delivery(): BelongsTo
    {
        return $this->belongsTo(Delivery::class);
    }

    protected function casts(): array
    {
        return [
            'outcome' => AttemptOutcome::class,
            'started_at' => 'datetime',
            'duration_ms' => 'integer',
            'status_code' => 'integer',
            'attempt_number' => 'integer',
        ];
    }
}
