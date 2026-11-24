<?php

use App\Delivery\CircuitBreaker;
use App\Enums\CircuitState;
use App\Enums\DeliveryStatus;
use App\Models\Destination;
use Illuminate\Support\Facades\Http;

beforeEach(fn () => fakeDns());

describe('rate limit', function () {
    it('defers deliveries over the per-destination limit without spending attempts', function () {
        Http::fake(['*' => Http::response('', 200)]);
        $destination = Destination::factory()->create(['rate_limit_per_minute' => 2]);
        $deliveries = collect(range(1, 3))->map(fn () => pendingDelivery($destination));

        $deliveries->each(fn ($d) => processor()->process($d->id));

        Http::assertSentCount(2);
        $limited = $deliveries->last()->fresh();
        expect($limited->status)->toBe(DeliveryStatus::Pending)
            ->and($limited->attempts)->toBe(0)
            ->and($limited->last_error)->toBe('Rate limited')
            ->and($limited->next_attempt_at->isFuture())->toBeTrue();

        // The window rolls over and the deferred delivery goes out.
        $this->travel(61)->seconds();
        processor()->process($limited->id);
        expect($limited->fresh()->status)->toBe(DeliveryStatus::Delivered);
    });

    it('keeps limits independent per destination', function () {
        Http::fake(['*' => Http::response('', 200)]);
        $a = Destination::factory()->create(['rate_limit_per_minute' => 1]);
        $b = Destination::factory()->create(['rate_limit_per_minute' => 1]);

        processor()->process(pendingDelivery($a)->id);
        processor()->process(pendingDelivery($b)->id);

        Http::assertSentCount(2);
    });
});

describe('circuit breaker', function () {
    function failUntilOpen(Destination $destination): void
    {
        foreach (range(1, 5) as $i) {
            processor()->process(pendingDelivery($destination)->id);
        }
    }

    it('opens after consecutive failures and then defers without sending or spending attempts', function () {
        Http::fake(['*' => Http::response('', 500)]);
        $destination = Destination::factory()->create();

        failUntilOpen($destination);

        $destination->refresh();
        expect($destination->circuit_state)->toBe(CircuitState::Open)
            ->and($destination->consecutive_failures)->toBe(5)
            ->and($destination->circuit_opened_until->diffInSeconds(now()->addSeconds(30), true))->toBeLessThan(2);

        $held = pendingDelivery($destination);
        processor()->process($held->id);

        Http::assertSentCount(5);
        expect($held->fresh()->attempts)->toBe(0)
            ->and($held->fresh()->last_error)->toBe('Circuit open')
            ->and($held->fresh()->next_attempt_at->equalTo($destination->circuit_opened_until))->toBeTrue();
    });

    it('a success resets the failure count while closed', function () {
        $destination = Destination::factory()->create();
        Http::fake(['*' => Http::sequence()->push('', 500)->push('', 500)->push('', 200)->push('', 500)]);

        foreach (range(1, 4) as $i) {
            processor()->process(pendingDelivery($destination)->id);
        }

        expect($destination->fresh()->consecutive_failures)->toBe(1)
            ->and($destination->fresh()->circuit_state)->toBe(CircuitState::Closed);
    });

    it('allows exactly one probe after the cooldown, and closes on success', function () {
        $destination = Destination::factory()->create();
        Http::fake(['*' => Http::sequence()->push('', 500)->push('', 500)->push('', 500)->push('', 500)->push('', 500)->push('', 200)]);
        failUntilOpen($destination);
        $this->travel(31)->seconds();

        // The first worker takes the probe; until it reports, others are deferred.
        $probe = pendingDelivery($destination);
        $other = pendingDelivery($destination);
        $probeToken = processor()->claim($probe->id);
        $decision = app(CircuitBreaker::class)->decide($destination);
        expect($decision->probe)->toBeTrue();

        processor()->process($other->id);
        expect($other->fresh()->last_error)->toBe('Circuit open')
            ->and($destination->fresh()->circuit_state)->toBe(CircuitState::HalfOpen);

        // The probe succeeds and the circuit closes.
        processor()->attempt($probe->fresh()->load(['destination', 'event']), $probeToken);
        app(CircuitBreaker::class)->recordSuccess($destination);
        expect($destination->fresh()->circuit_state)->toBe(CircuitState::Closed)
            ->and($destination->fresh()->consecutive_failures)->toBe(0);
    });

    it('reopens with a doubled cooldown when the probe fails', function () {
        Http::fake(['*' => Http::response('', 500)]);
        $destination = Destination::factory()->create();
        failUntilOpen($destination);
        $this->travel(31)->seconds();

        processor()->process(pendingDelivery($destination)->id);

        $destination->refresh();
        expect($destination->circuit_state)->toBe(CircuitState::Open)
            ->and($destination->circuit_open_count)->toBe(2)
            ->and($destination->circuit_opened_until->diffInSeconds(now()->addSeconds(60), true))->toBeLessThan(2);
        Http::assertSentCount(6);
    });

    it('recovers a probe whose worker crashed', function () {
        Http::fake(['*' => Http::response('', 500)]);
        $destination = Destination::factory()->create();
        failUntilOpen($destination);
        $this->travel(31)->seconds();

        // A worker takes the probe and dies.
        expect(app(CircuitBreaker::class)->decide($destination)->probe)->toBeTrue();

        // Past the probe lease another worker may probe.
        $this->travel(41)->seconds();
        expect(app(CircuitBreaker::class)->decide($destination)->probe)->toBeTrue();
    });

    it('does not count blocked (SSRF) attempts as receiver failures', function () {
        Http::fake();
        fakeDns()->set('receiver.example.com', ['10.0.0.1']);
        $destination = Destination::factory()->create();

        foreach (range(1, 6) as $i) {
            processor()->process(pendingDelivery($destination)->id);
        }

        expect($destination->fresh()->circuit_state)->toBe(CircuitState::Closed);
        Http::assertNothingSent();
    });

    it('can be reset by the owner', function () {
        Http::fake(['*' => Http::response('', 500)]);
        $destination = Destination::factory()->create();
        failUntilOpen($destination);

        $this->actingAs($destination->source->user)
            ->postJson("/api/v1/destinations/{$destination->id}/reset-circuit")
            ->assertOk()->assertJsonPath('data.circuit_state', 'closed');
    });

    it('computes capped exponential cooldowns', function () {
        $breaker = app(CircuitBreaker::class);

        expect([$breaker->cooldown(1), $breaker->cooldown(2), $breaker->cooldown(3), $breaker->cooldown(20)])
            ->toBe([30, 60, 120, 1800]);
    });
});
