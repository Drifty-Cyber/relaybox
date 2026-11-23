<?php

namespace App\Models;

use App\Enums\Provider;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

class WebhookEvent extends Model
{
    use HasUuids;

    protected $guarded = ['*'];

    /** @return BelongsTo<Source, $this> */
    public function source(): BelongsTo
    {
        return $this->belongsTo(Source::class);
    }

    /** @return HasMany<Delivery, $this> */
    public function deliveries(): HasMany
    {
        return $this->hasMany(Delivery::class, 'event_id');
    }

    protected function casts(): array
    {
        return [
            'provider' => Provider::class,
            'headers' => 'array',
            'received_at' => 'datetime',
        ];
    }
}
