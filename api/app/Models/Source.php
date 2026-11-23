<?php

namespace App\Models;

use App\Enums\Provider;
use Database\Factories\SourceFactory;
use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Attributes\Hidden;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Support\Str;

#[Fillable(['name', 'provider', 'signing_secret'])]
#[Hidden(['signing_secret', 'ingest_token'])]
class Source extends Model
{
    /** @use HasFactory<SourceFactory> */
    use HasFactory, HasUuids;

    protected static function booted(): void
    {
        static::creating(function (Source $source) {
            $source->ingest_token ??= self::newIngestToken();
        });
    }

    /** 40 alphanumeric characters from random_bytes (CSPRNG), about 238 bits. */
    public static function newIngestToken(): string
    {
        return Str::random(40);
    }

    /** @return BelongsTo<User, $this> */
    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }

    /** @return HasMany<Destination, $this> */
    public function destinations(): HasMany
    {
        return $this->hasMany(Destination::class);
    }

    /** @return HasMany<WebhookEvent, $this> */
    public function events(): HasMany
    {
        return $this->hasMany(WebhookEvent::class);
    }

    public function ingestUrl(): string
    {
        return rtrim((string) config('app.url'), '/').'/api/ingest/'.$this->ingest_token;
    }

    protected function casts(): array
    {
        return [
            'provider' => Provider::class,
            'signing_secret' => 'encrypted',
            'last_event_at' => 'datetime',
            'events_received' => 'integer',
            'signatures_rejected' => 'integer',
        ];
    }
}
