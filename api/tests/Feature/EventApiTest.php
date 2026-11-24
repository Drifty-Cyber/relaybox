<?php

use App\Enums\DeliveryStatus;
use App\Models\Delivery;
use App\Models\Destination;
use App\Models\User;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Queue;

beforeEach(fn () => fakeDns());

describe('browsing', function () {
    it('lists only the caller\'s events with delivery counts, newest first', function () {
        Http::fake(['*' => Http::response('', 200)]);
        $mine = pendingDelivery();
        processor()->process($mine->id);
        $this->travel(1)->minutes();
        $newer = pendingDelivery(Destination::factory()->for($mine->destination->source)->create());
        pendingDelivery(); // someone else's

        $response = $this->actingAs($mine->destination->source->user)->getJson('/api/v1/events');

        $response->assertOk()->assertJsonCount(2, 'data')
            ->assertJsonPath('data.0.id', $newer->event_id)
            ->assertJsonPath('data.1.deliveries.delivered', 1)
            ->assertJsonPath('data.0.deliveries.pending', 1)
            ->assertJsonStructure(['data', 'meta' => ['next_cursor', 'per_page']]);
    });

    it('filters by status, type and source', function () {
        $dead = pendingDelivery([], 'invoice.paid');
        $dead->forceFill(['status' => 'dead'])->save();
        $user = $dead->destination->source->user;
        pendingDelivery(Destination::factory()->for($dead->destination->source)->create(), 'charge.succeeded');

        $this->actingAs($user)->getJson('/api/v1/events?status=dead')->assertJsonCount(1, 'data')->assertJsonPath('data.0.id', $dead->event_id);
        $this->actingAs($user)->getJson('/api/v1/events?type=charge.succeeded')->assertJsonCount(1, 'data');
        $this->actingAs($user)->getJson('/api/v1/events?source='.$dead->destination->source_id)->assertJsonCount(2, 'data');
        $this->actingAs($user)->getJson('/api/v1/events?status=bogus')->assertUnprocessable();
    });

    it('cannot list another user\'s events by passing their source id', function () {
        $theirs = pendingDelivery();

        $this->actingAs(User::factory()->create())
            ->getJson('/api/v1/events?source='.$theirs->destination->source_id)
            ->assertOk()->assertJsonCount(0, 'data');
    });

    it('shows event detail with payload, headers and deliveries', function () {
        $delivery = pendingDelivery();

        $this->actingAs($delivery->destination->source->user)->getJson("/api/v1/events/{$delivery->event_id}")
            ->assertOk()
            ->assertJsonPath('data.payload', $delivery->event->payload)
            ->assertJsonPath('data.headers.content-type', 'application/json')
            ->assertJsonPath('data.deliveries_list.0.id', $delivery->id)
            ->assertJsonPath('data.deliveries_list.0.destination_name', $delivery->destination->name);
    });

    it('shows delivery detail with attempts and never leaks the lease token', function () {
        Http::fake(['*' => Http::response('nope', 500)]);
        $delivery = pendingDelivery();
        processor()->process($delivery->id);

        $response = $this->actingAs($delivery->destination->source->user)->getJson("/api/v1/deliveries/{$delivery->id}");

        $response->assertOk()
            ->assertJsonPath('data.attempts_list.0.outcome', 'http_error')
            ->assertJsonPath('data.attempts_list.0.response_excerpt', 'nope');
        expect($response->json('data'))->not->toHaveKey('lease_token');
    });

    it('lists dead letters', function () {
        $dead = pendingDelivery();
        $dead->forceFill(['status' => 'dead', 'dead_at' => now()])->save();
        pendingDelivery($dead->destination);

        $this->actingAs($dead->destination->source->user)->getJson('/api/v1/deliveries?status=dead')
            ->assertOk()->assertJsonCount(1, 'data')->assertJsonPath('data.0.id', $dead->id);
    });

    it('forbids viewing, replaying or retrying another user\'s events and deliveries', function () {
        $delivery = pendingDelivery();
        $intruder = User::factory()->create();

        $this->actingAs($intruder)->getJson("/api/v1/events/{$delivery->event_id}")->assertForbidden();
        $this->actingAs($intruder)->postJson("/api/v1/events/{$delivery->event_id}/replay", [], ['Idempotency-Key' => 'key-12345678'])->assertForbidden();
        $this->actingAs($intruder)->getJson("/api/v1/deliveries/{$delivery->id}")->assertForbidden();
        $this->actingAs($intruder)->postJson("/api/v1/deliveries/{$delivery->id}/retry")->assertForbidden();
        $this->actingAs($intruder)->getJson('/api/v1/deliveries')->assertJsonCount(0, 'data');
    });
});

describe('replay', function () {
    it('creates replay deliveries to matching destinations and delivers them', function () {
        Http::fake(['*' => Http::response('', 200)]);
        $original = pendingDelivery();
        processor()->process($original->id);

        $response = $this->actingAs($original->destination->source->user)
            ->postJson("/api/v1/events/{$original->event_id}/replay", [], ['Idempotency-Key' => 'replay-key-0001']);

        $response->assertCreated()->assertHeader('Idempotent-Replayed', 'false')
            ->assertJsonCount(1, 'data.deliveries')
            ->assertJsonPath('data.deliveries.0.kind', 'replay');
        $replay = Delivery::find($response->json('data.deliveries.0.id'));
        expect($replay->status)->toBe(DeliveryStatus::Delivered);
        Http::assertSent(fn ($request) => $request->header('Relaybox-Delivery-Kind')[0] === 'replay'
            && $request->header('Idempotency-Key')[0] === $original->event_id);
    });

    it('is idempotent: the same key returns the same result and creates nothing new', function () {
        Queue::fake();
        $delivery = pendingDelivery();
        $user = $delivery->destination->source->user;

        $first = $this->actingAs($user)->postJson("/api/v1/events/{$delivery->event_id}/replay", [], ['Idempotency-Key' => 'double-click-1']);
        $second = $this->actingAs($user)->postJson("/api/v1/events/{$delivery->event_id}/replay", [], ['Idempotency-Key' => 'double-click-1']);

        $first->assertCreated();
        $second->assertOk()->assertHeader('Idempotent-Replayed', 'true');
        expect($second->json('data'))->toBe($first->json('data'))
            ->and(Delivery::where('kind', 'replay')->count())->toBe(1);
    });

    it('rejects reusing a key for a different request', function () {
        Queue::fake();
        $delivery = pendingDelivery();
        $user = $delivery->destination->source->user;
        $other = pendingDelivery(Destination::factory()->for($delivery->destination->source)->create());

        $this->actingAs($user)->postJson("/api/v1/events/{$delivery->event_id}/replay", [], ['Idempotency-Key' => 'reused-key-1'])->assertCreated();
        $afterFirst = Delivery::where('kind', 'replay')->count();
        $this->actingAs($user)->postJson("/api/v1/events/{$other->event_id}/replay", [], ['Idempotency-Key' => 'reused-key-1'])
            ->assertUnprocessable()->assertJsonValidationErrors('idempotency_key');

        expect(Delivery::where('kind', 'replay')->count())->toBe($afterFirst)
            ->and(Delivery::where('kind', 'replay')->where('event_id', $other->event_id)->count())->toBe(0);
    });

    it('scopes keys per user', function () {
        Queue::fake();
        $a = pendingDelivery();
        $b = pendingDelivery();

        $this->actingAs($a->destination->source->user)->postJson("/api/v1/events/{$a->event_id}/replay", [], ['Idempotency-Key' => 'shared-key-1'])->assertCreated();
        $this->actingAs($b->destination->source->user)->postJson("/api/v1/events/{$b->event_id}/replay", [], ['Idempotency-Key' => 'shared-key-1'])->assertCreated();
    });

    it('requires a well-formed Idempotency-Key', function (?string $key) {
        $delivery = pendingDelivery();
        $headers = $key === null ? [] : ['Idempotency-Key' => $key];

        $this->actingAs($delivery->destination->source->user)
            ->postJson("/api/v1/events/{$delivery->event_id}/replay", [], $headers)
            ->assertUnprocessable()->assertJsonValidationErrors('idempotency_key');
    })->with([null, 'short', str_repeat('a', 129), 'has spaces in it', 'semi;colon;key']);

    it('replays to chosen destinations of the same source only', function () {
        Queue::fake();
        $delivery = pendingDelivery();
        $user = $delivery->destination->source->user;
        $sibling = Destination::factory()->for($delivery->destination->source)->create(['event_types' => ['never.matches']]);
        $foreign = Destination::factory()->create();

        $this->actingAs($user)->postJson("/api/v1/events/{$delivery->event_id}/replay", ['destination_ids' => [$sibling->id]], ['Idempotency-Key' => 'chosen-dest-1'])
            ->assertCreated()->assertJsonPath('data.deliveries.0.destination_id', $sibling->id);

        $this->actingAs($user)->postJson("/api/v1/events/{$delivery->event_id}/replay", ['destination_ids' => [$foreign->id]], ['Idempotency-Key' => 'foreign-dest-1'])
            ->assertUnprocessable()->assertJsonValidationErrors('destination_ids');
        expect(Delivery::where('destination_id', $foreign->id)->count())->toBe(0);
    });

    it('treats destination order as the same request', function () {
        Queue::fake();
        $delivery = pendingDelivery();
        $user = $delivery->destination->source->user;
        $second = Destination::factory()->for($delivery->destination->source)->create();
        $ids = [$delivery->destination_id, $second->id];

        $this->actingAs($user)->postJson("/api/v1/events/{$delivery->event_id}/replay", ['destination_ids' => $ids], ['Idempotency-Key' => 'order-key-01'])->assertCreated();
        $this->actingAs($user)->postJson("/api/v1/events/{$delivery->event_id}/replay", ['destination_ids' => array_reverse($ids)], ['Idempotency-Key' => 'order-key-01'])->assertOk();
    });
});

describe('dead letter retry', function () {
    it('requeues a dead delivery with a fresh attempt budget, and only once', function () {
        Http::fake(['*' => Http::response('', 200)]);
        $delivery = pendingDelivery(['max_attempts' => 2]);
        $delivery->forceFill(['status' => 'dead', 'attempts' => 2, 'dead_at' => now()])->save();
        $user = $delivery->destination->source->user;

        $this->actingAs($user)->postJson("/api/v1/deliveries/{$delivery->id}/retry")->assertOk();

        $fresh = $delivery->fresh();
        expect($fresh->status)->toBe(DeliveryStatus::Delivered)
            ->and($fresh->attempts)->toBe(3)
            ->and($fresh->max_attempts)->toBe(4);
        $this->actingAs($user)->postJson("/api/v1/deliveries/{$delivery->id}/retry")->assertStatus(409);
    });
});
