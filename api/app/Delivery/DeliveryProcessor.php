<?php

namespace App\Delivery;

use App\Enums\AttemptOutcome;
use App\Jobs\DeliverWebhook;
use App\Models\Delivery;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;
use Throwable;

/**
 * Claims a delivery with a lease, sends one attempt and records the outcome
 * fenced by the lease token (ADR 0003).
 */
class DeliveryProcessor
{
    public function __construct(
        private readonly UrlGuard $guard,
        private readonly HttpSender $sender,
        private readonly OutboundSigner $signer,
        private readonly Backoff $backoff,
        private readonly CircuitBreaker $circuit,
        private readonly DestinationRateLimiter $rateLimiter,
    ) {}

    /**
     * Atomically take ownership of a due delivery, or of one whose previous
     * owner's lease expired. Returns the lease token, or null if not ours.
     */
    public function claim(string $deliveryId): ?string
    {
        $now = Carbon::now();
        $token = bin2hex(random_bytes(16));
        $grace = (int) config('relaybox.delivery.lease_grace_seconds');

        $claimed = DB::update(
            "update deliveries set
                status = 'in_flight',
                lease_token = ?,
                lease_expires_at = ?::timestamp + make_interval(secs => (select timeout_seconds from destinations where destinations.id = deliveries.destination_id) + ?),
                updated_at = ?
             where id = ?
               and ((status = 'pending' and next_attempt_at <= ?)
                 or (status = 'in_flight' and lease_expires_at < ?))",
            [$token, $now, $grace, $now, $deliveryId, $now, $now],
        );

        return $claimed === 1 ? $token : null;
    }

    public function process(string $deliveryId): void
    {
        $token = $this->claim($deliveryId);
        if ($token === null) {
            return;
        }

        $delivery = Delivery::with(['destination', 'event'])->findOrFail($deliveryId);
        $destination = $delivery->destination;

        if (! $destination->enabled) {
            // Paused: hold without spending an attempt.
            $this->release($delivery, $token, Carbon::now()->addMinutes(5), 'Destination disabled');

            return;
        }

        // Back-pressure before any network I/O; deferrals spend no attempt (ADR 0005).
        $decision = $this->circuit->decide($destination);
        if (! $decision->allowed) {
            $this->release($delivery, $token, $decision->deferUntil, 'Circuit open');

            return;
        }

        $wait = $this->rateLimiter->acquire($destination);
        if ($wait !== null) {
            if ($decision->probe) {
                $this->circuit->releaseProbe($destination);
            }
            $this->release($delivery, $token, Carbon::now()->addSeconds($wait), 'Rate limited');

            return;
        }

        $result = $this->attempt($delivery, $token);

        if ($result->succeeded()) {
            $this->circuit->recordSuccess($destination);
        } elseif ($result->isReceiverFailure()) {
            $this->circuit->recordFailure($destination, $decision->probe);
        } elseif ($decision->probe) {
            $this->circuit->releaseProbe($destination);
        }
    }

    /** Send one attempt for a claimed delivery and record it. */
    public function attempt(Delivery $delivery, string $token): SendResult
    {
        $destination = $delivery->destination;
        $event = $delivery->event;
        $attemptNumber = $delivery->attempts + 1;
        $startedAt = Carbon::now();
        $t0 = hrtime(true);

        try {
            $target = $this->guard->check($destination->url);
            $result = $this->sender->send(
                $target,
                $event->payload,
                $this->headers($delivery, $attemptNumber),
                $this->contentType($event->headers['content-type'] ?? null),
                $destination->timeout_seconds,
            );
        } catch (BlockedDestination $e) {
            $result = new SendResult(AttemptOutcome::Blocked, error: 'Blocked: '.$e->getMessage());
        }

        $durationMs = (int) ((hrtime(true) - $t0) / 1_000_000);
        $this->record($delivery, $token, $attemptNumber, $startedAt, $durationMs, $result);

        return $result;
    }

    /**
     * Put a claimed delivery back to pending without spending an attempt
     * (rate limit, open circuit, paused destination).
     */
    public function release(Delivery $delivery, string $token, Carbon $until, ?string $reason = null): bool
    {
        return DB::table('deliveries')
            ->where('id', $delivery->id)
            ->where('lease_token', $token)
            ->where('status', 'in_flight')
            ->update([
                'status' => 'pending',
                'next_attempt_at' => $until,
                'lease_token' => null,
                'lease_expires_at' => null,
                'last_error' => $reason,
                'updated_at' => Carbon::now(),
            ]) === 1;
    }

    /** @return array<string, string> */
    public function headers(Delivery $delivery, int $attemptNumber): array
    {
        $event = $delivery->event;

        return [
            'Relaybox-Signature' => $this->signer->header($delivery->destination->signing_secret, Carbon::now()->getTimestamp(), $event->payload),
            'Relaybox-Event-Id' => $event->id,
            'Idempotency-Key' => $event->id,
            'Relaybox-Delivery-Id' => $delivery->id,
            'Relaybox-Attempt' => (string) $attemptNumber,
            'Relaybox-Delivery-Kind' => $delivery->kind->value,
            'Relaybox-Event-Type' => $event->event_type,
            'Relaybox-Provider' => $event->provider->value,
        ];
    }

    private function record(Delivery $delivery, string $token, int $attemptNumber, Carbon $startedAt, int $durationMs, SendResult $result): void
    {
        $now = Carbon::now();
        $retryAt = null;

        $applied = DB::transaction(function () use ($delivery, $token, $attemptNumber, $startedAt, $durationMs, $result, $now, &$retryAt) {
            $common = [
                'attempts' => $attemptNumber,
                'last_status_code' => $result->statusCode,
                'last_error' => $result->error,
                'lease_token' => null,
                'lease_expires_at' => null,
                'updated_at' => $now,
            ];

            if ($result->succeeded()) {
                $changes = $common + ['status' => 'delivered', 'delivered_at' => $now, 'next_attempt_at' => null];
            } elseif ($attemptNumber >= $delivery->max_attempts) {
                $changes = $common + ['status' => 'dead', 'dead_at' => $now, 'next_attempt_at' => null];
            } else {
                $retryAt = $now->copy()->addSeconds($this->backoff->delay($attemptNumber));
                $changes = $common + ['status' => 'pending', 'next_attempt_at' => $retryAt];
            }

            // Fencing: only the current lease holder may record an outcome.
            $applied = DB::table('deliveries')
                ->where('id', $delivery->id)
                ->where('lease_token', $token)
                ->where('status', 'in_flight')
                ->update($changes) === 1;

            DB::table('delivery_attempts')->insert([
                'id' => (string) Str::uuid7(),
                'delivery_id' => $delivery->id,
                'attempt_number' => $attemptNumber,
                'started_at' => $startedAt,
                'duration_ms' => $durationMs,
                'status_code' => $result->statusCode,
                'outcome' => $result->outcome->value,
                'error' => $applied ? $result->error : mb_substr(trim(($result->error ?? '').' (lease lost; result not applied)'), 0, 500),
                'response_excerpt' => $result->responseExcerpt,
                'created_at' => $now,
                'updated_at' => $now,
            ]);

            return $applied;
        });

        if (! $applied) {
            Log::warning('delivery.stale_lease', ['delivery' => $delivery->id]);
            $retryAt = null;
        }

        if ($retryAt !== null) {
            self::dispatchSafely($delivery->id, $retryAt);
        }
    }

    /**
     * Queue a nudge for a delivery. The database row is the source of truth,
     * so a queue outage only delays delivery until the pump runs.
     */
    public static function dispatchSafely(string $deliveryId, ?Carbon $at = null): void
    {
        try {
            $pending = DeliverWebhook::dispatch($deliveryId);
            if ($at !== null && $at->isFuture()) {
                $pending->delay($at);
            }
            // PendingDispatch sends on destruction; do it here so failures are caught.
            unset($pending);
        } catch (Throwable $e) {
            Log::warning('delivery.dispatch_failed', ['delivery' => $deliveryId, 'error' => $e->getMessage()]);
        }
    }

    private function contentType(?string $value): string
    {
        if ($value !== null && preg_match('#^[\w.+-]+/[\w.+-]+(;\s*charset=[\w-]+)?$#i', $value) === 1) {
            return $value;
        }

        return 'application/json';
    }
}
