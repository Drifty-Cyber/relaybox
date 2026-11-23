<?php

namespace App\Models;

use App\Enums\DeliveryKind;
use App\Enums\DeliveryStatus;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

class Delivery extends Model
{
    use HasUuids;

    protected $guarded = ['*'];

    protected $hidden = ['lease_token'];

    /** @return BelongsTo<WebhookEvent, $this> */
    public function event(): BelongsTo
    {
        return $this->belongsTo(WebhookEvent::class, 'event_id');
    }

    /** @return BelongsTo<Destination, $this> */
    public function destination(): BelongsTo
    {
        return $this->belongsTo(Destination::class);
    }

    /** @return HasMany<DeliveryAttempt, $this> */
    public function attemptLog(): HasMany
    {
        return $this->hasMany(DeliveryAttempt::class)->orderBy('attempt_number')->orderBy('created_at');
    }

    protected function casts(): array
    {
        return [
            'kind' => DeliveryKind::class,
            'status' => DeliveryStatus::class,
            'attempts' => 'integer',
            'max_attempts' => 'integer',
            'last_status_code' => 'integer',
            'next_attempt_at' => 'datetime',
            'lease_expires_at' => 'datetime',
            'delivered_at' => 'datetime',
            'dead_at' => 'datetime',
        ];
    }
}
