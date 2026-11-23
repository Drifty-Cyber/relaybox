<?php

namespace App\Models;

use App\Enums\CircuitState;
use Database\Factories\DestinationFactory;
use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Attributes\Hidden;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

#[Fillable(['name', 'url', 'event_types', 'enabled', 'max_attempts', 'rate_limit_per_minute', 'timeout_seconds'])]
#[Hidden(['signing_secret'])]
class Destination extends Model
{
    /** @use HasFactory<DestinationFactory> */
    use HasFactory, HasUuids;

    protected $attributes = [
        'circuit_state' => 'closed',
        'consecutive_failures' => 0,
        'circuit_open_count' => 0,
        'enabled' => true,
    ];

    protected static function booted(): void
    {
        static::creating(function (Destination $destination) {
            $destination->signing_secret ??= self::newSigningSecret();
            $destination->max_attempts ??= (int) config('relaybox.delivery.default_max_attempts');
            $destination->rate_limit_per_minute ??= (int) config('relaybox.delivery.default_rate_limit_per_minute');
            $destination->timeout_seconds ??= (int) config('relaybox.delivery.default_timeout_seconds');
        });
    }

    /** 32 bytes from random_bytes (CSPRNG). */
    public static function newSigningSecret(): string
    {
        return 'rbx_'.bin2hex(random_bytes(32));
    }

    /**
     * Event-type filter: null or empty means every event; otherwise an exact
     * match, `*`, or a `prefix.*` wildcard.
     */
    public function accepts(string $eventType): bool
    {
        $patterns = $this->event_types;
        if ($patterns === null || $patterns === []) {
            return true;
        }

        foreach ($patterns as $pattern) {
            if ($pattern === '*' || $pattern === $eventType) {
                return true;
            }
            if (str_ends_with($pattern, '.*') && str_starts_with($eventType, substr($pattern, 0, -1))) {
                return true;
            }
        }

        return false;
    }

    /** @return BelongsTo<Source, $this> */
    public function source(): BelongsTo
    {
        return $this->belongsTo(Source::class);
    }

    /** @return HasMany<Delivery, $this> */
    public function deliveries(): HasMany
    {
        return $this->hasMany(Delivery::class);
    }

    protected function casts(): array
    {
        return [
            'event_types' => 'array',
            'signing_secret' => 'encrypted',
            'enabled' => 'boolean',
            'max_attempts' => 'integer',
            'rate_limit_per_minute' => 'integer',
            'timeout_seconds' => 'integer',
            'circuit_state' => CircuitState::class,
            'consecutive_failures' => 'integer',
            'circuit_open_count' => 'integer',
            'circuit_opened_until' => 'datetime',
        ];
    }
}
