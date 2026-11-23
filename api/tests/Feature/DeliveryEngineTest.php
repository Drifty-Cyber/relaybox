<?php

use App\Delivery\DeliveryProcessor;
use App\Delivery\HttpSender;
use App\Delivery\OutboundSigner;
use App\Delivery\UrlGuard;
use App\Enums\DeliveryKind;
use App\Enums\DeliveryStatus;
use App\Jobs\DeliverWebhook;
use App\Models\Delivery;
use App\Models\DeliveryAttempt;
use App\Models\Destination;
use App\Models\Source;
use App\Models\WebhookEvent;
use App\Webhooks\DeliveryPlanner;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Str;

beforeEach(function () {
    $this->dns = fakeDns();
});

/** A stored event with one pending delivery, without dispatching any job. */
function pendingDelivery(array $destination = []): Delivery
{
    $dest = Destination::factory()->create($destination);
    $event = WebhookEvent::forceCreate([
        'id' => (string) Str::uuid7(),
        'source_id' => $dest->source_id,
        'provider' => 'stripe',
        'provider_event_id' => 'evt_'.Str::random(8),
        'event_type' => 'charge.succeeded',
        'headers' => ['content-type' => 'application/json'],
        'payload' => '{"id":"evt","type":"charge.succeeded","amount":100}',
        'payload_sha256' => str_repeat('0', 64),
        'received_at' => now(),
    ]);
    [$id] = app(DeliveryPlanner::class)->insert($event->id, [$dest], DeliveryKind::Initial);

    return Delivery::findOrFail($id);
}

function processor(): DeliveryProcessor
{
    return app(DeliveryProcessor::class);
}

it('fans an ingested event out to enabled destinations whose filter matches, and delivers it', function () {
    Http::fake(['*' => Http::response('ok', 200)]);
    $source = Source::factory()->create(['signing_secret' => 'whsec_abc']);
    $match = Destination::factory()->for($source)->create(['event_types' => ['charge.*']]);
    Destination::factory()->for($source)->create(['event_types' => ['invoice.*']]);
    Destination::factory()->for($source)->create(['enabled' => false]);

    $body = '{"id":"evt_1","type":"charge.succeeded"}';
    $this->call('POST', "/api/ingest/{$source->ingest_token}", [], [], [], [
        'HTTP_STRIPE_SIGNATURE' => stripeHeaders($body, 'whsec_abc')['Stripe-Signature'],
        'CONTENT_TYPE' => 'application/json',
    ], $body)->assertOk();

    $delivery = Delivery::sole();
    expect($delivery->destination_id)->toBe($match->id)
        ->and($delivery->status)->toBe(DeliveryStatus::Delivered)
        ->and($delivery->attempts)->toBe(1);
    Http::assertSentCount(1);
});

it('stores the event and its deliveries even when the queue is down', function () {
    Http::fake(['*' => Http::response('', 200)]);
    Queue::shouldReceive('connection')->andThrow(new RuntimeException('redis down'));
    $source = Source::factory()->create(['signing_secret' => 'whsec_abc']);
    Destination::factory()->for($source)->create();
    $body = '{"id":"evt_q","type":"x"}';

    $this->call('POST', "/api/ingest/{$source->ingest_token}", [], [], [], [
        'HTTP_STRIPE_SIGNATURE' => stripeHeaders($body, 'whsec_abc')['Stripe-Signature'],
    ], $body)->assertOk();

    // Acknowledged and durable, but not sent: the pump will pick it up.
    expect(Delivery::sole()->status)->toBe(DeliveryStatus::Pending);
    Http::assertNothingSent();
});

it('signs the delivery and sends the original body byte for byte with stable idempotency headers', function () {
    Http::fake(['*' => Http::response('', 204)]);
    $delivery = pendingDelivery();

    processor()->process($delivery->id);

    Http::assertSent(function (Request $request) use ($delivery) {
        $secret = $delivery->destination->signing_secret;

        return $request->url() === 'https://receiver.example.com/hooks'
            && $request->body() === $delivery->event->payload
            && OutboundSigner::verify($request->header('Relaybox-Signature')[0], $request->body(), $secret, now()->getTimestamp())
            && ! OutboundSigner::verify($request->header('Relaybox-Signature')[0], $request->body(), 'wrong', now()->getTimestamp())
            && $request->header('Idempotency-Key')[0] === $delivery->event_id
            && $request->header('Relaybox-Event-Id')[0] === $delivery->event_id
            && $request->header('Relaybox-Delivery-Id')[0] === $delivery->id
            && $request->header('Relaybox-Attempt')[0] === '1'
            && $request->header('Relaybox-Delivery-Kind')[0] === 'initial'
            && $request->header('Content-Type')[0] === 'application/json';
    });
    expect($delivery->fresh()->status)->toBe(DeliveryStatus::Delivered);
});

it('schedules a retry with backoff after a failure and records the attempt', function () {
    Http::fake(['*' => Http::response('boom', 500)]);
    $delivery = pendingDelivery();

    processor()->process($delivery->id);

    $fresh = $delivery->fresh();
    expect($fresh->status)->toBe(DeliveryStatus::Pending)
        ->and($fresh->attempts)->toBe(1)
        ->and($fresh->last_status_code)->toBe(500)
        ->and($fresh->next_attempt_at->between(now()->addSecond(), now()->addSeconds(10)))->toBeTrue();

    $attempt = DeliveryAttempt::sole();
    expect($attempt->outcome->value)->toBe('http_error')
        ->and($attempt->response_excerpt)->toBe('boom')
        ->and($attempt->attempt_number)->toBe(1);
});

it('does not retry before the backoff elapses', function () {
    Http::fake(['*' => Http::response('', 500)]);
    $delivery = pendingDelivery();

    processor()->process($delivery->id);
    processor()->process($delivery->id);

    expect($delivery->fresh()->attempts)->toBe(1);
    Http::assertSentCount(1);
});

it('dead-letters after max attempts', function () {
    Http::fake(['*' => Http::response('', 503)]);
    $delivery = pendingDelivery(['max_attempts' => 3]);

    foreach (range(1, 3) as $i) {
        processor()->process($delivery->id);
        $this->travelTo($delivery->fresh()->next_attempt_at ?? now());
    }

    $fresh = $delivery->fresh();
    expect($fresh->status)->toBe(DeliveryStatus::Dead)
        ->and($fresh->attempts)->toBe(3)
        ->and($fresh->dead_at)->not->toBeNull()
        ->and(DeliveryAttempt::count())->toBe(3);

    // Dead is terminal for the engine.
    $this->travel(2)->hours();
    processor()->process($delivery->id);
    Http::assertSentCount(3);
});

it('does not follow redirects', function () {
    Http::fake(['*' => Http::response('', 302, ['Location' => 'http://169.254.169.254/latest/meta-data/'])]);
    $delivery = pendingDelivery();

    processor()->process($delivery->id);

    Http::assertSentCount(1);
    expect($delivery->fresh()->last_error)->toBe('Redirect not followed')
        ->and($delivery->fresh()->status)->toBe(DeliveryStatus::Pending);
});

it('pins the connection to the checked IP and disables redirects at the client', function () {
    $target = app(UrlGuard::class)->check('https://receiver.example.com/hooks');
    $options = app(HttpSender::class)->options($target);

    expect($options['allow_redirects'])->toBeFalse()
        ->and($options['curl'][CURLOPT_RESOLVE])->toBe(['receiver.example.com:443:93.184.216.34'])
        ->and($options['curl'][CURLOPT_PROTOCOLS])->toBe(CURLPROTO_HTTP | CURLPROTO_HTTPS);
});

it('re-checks DNS at delivery time and blocks a rebinding attack', function () {
    Http::fake();
    // Public when the destination was saved, loopback by the time we deliver.
    $this->dns->set('rebind.example.com', ['93.184.216.34'], ['127.0.0.1']);
    $this->actingAs(Source::factory()->create()->user);
    $delivery = pendingDelivery(['url' => 'https://rebind.example.com/']);
    app(UrlGuard::class)->check('https://rebind.example.com/'); // the save-time check

    processor()->process($delivery->id);

    Http::assertNothingSent();
    expect(DeliveryAttempt::sole()->outcome->value)->toBe('blocked')
        ->and($delivery->fresh()->status)->toBe(DeliveryStatus::Pending);
});

it('records network errors and timeouts', function (string $message, string $outcome) {
    Http::fake(fn () => throw new ConnectionException($message));
    $delivery = pendingDelivery();

    processor()->process($delivery->id);

    expect(DeliveryAttempt::sole()->outcome->value)->toBe($outcome)
        ->and($delivery->fresh()->status)->toBe(DeliveryStatus::Pending);
})->with([
    ['cURL error 28: Operation timed out after 10001 milliseconds', 'timeout'],
    ['cURL error 7: Failed to connect', 'network_error'],
]);

it('caps the stored response excerpt', function () {
    Http::fake(['*' => Http::response(str_repeat('x', 10_000), 500)]);
    $delivery = pendingDelivery();

    processor()->process($delivery->id);

    expect(strlen(DeliveryAttempt::sole()->response_excerpt))->toBe(2048);
});

it('lets only one worker claim a delivery', function () {
    $delivery = pendingDelivery();

    $first = processor()->claim($delivery->id);
    $second = processor()->claim($delivery->id);

    expect($first)->not->toBeNull()->and($second)->toBeNull();
});

it('recovers a delivery whose worker crashed mid-flight, and fences the stale worker out', function () {
    Http::fake(['*' => Http::response('', 200)]);
    $delivery = pendingDelivery();

    // Worker A claims and dies before recording anything.
    $staleToken = processor()->claim($delivery->id);
    expect($delivery->fresh()->status)->toBe(DeliveryStatus::InFlight);

    // Before the lease expires nobody else can take it, even via the pump.
    $this->artisan('relay:pump')->assertSuccessful();
    expect($delivery->fresh()->status)->toBe(DeliveryStatus::InFlight);
    Http::assertNothingSent();

    // After the lease (timeout 10 s + 30 s grace) the pump re-queues it and worker B delivers.
    $this->travel(41)->seconds();
    $this->artisan('relay:pump')->assertSuccessful();
    expect($delivery->fresh()->status)->toBe(DeliveryStatus::Delivered);
    Http::assertSentCount(1);

    // Worker A wakes up and tries to record a failure: the lease token no longer matches.
    Http::fake(['*' => Http::response('', 500)]);
    processor()->attempt($delivery->fresh()->load(['destination', 'event']), $staleToken);

    $fresh = $delivery->fresh();
    expect($fresh->status)->toBe(DeliveryStatus::Delivered)
        ->and($fresh->attempts)->toBe(1)
        ->and(DeliveryAttempt::where('error', 'like', '%lease lost%')->count())->toBe(1);
});

it('delivers deliveries whose queue job was lost, via the pump', function () {
    Http::fake(['*' => Http::response('', 200)]);
    $deliveries = collect(range(1, 3))->map(fn () => pendingDelivery());

    $this->artisan('relay:pump')->assertSuccessful();

    $deliveries->each(fn (Delivery $d) => expect($d->fresh()->status)->toBe(DeliveryStatus::Delivered));
});

it('queues one job per due delivery and skips ones not yet due', function () {
    Queue::fake();
    $due = pendingDelivery();
    $later = pendingDelivery();
    $later->forceFill(['next_attempt_at' => now()->addHour()])->save();

    $this->artisan('relay:pump')->assertSuccessful();

    Queue::assertPushed(DeliverWebhook::class, 1);
    Queue::assertPushed(DeliverWebhook::class, fn (DeliverWebhook $job) => $job->deliveryId === $due->id);
});

it('holds deliveries for a disabled destination without spending attempts', function () {
    Http::fake();
    $delivery = pendingDelivery(['enabled' => false]);

    processor()->process($delivery->id);

    Http::assertNothingSent();
    $fresh = $delivery->fresh();
    expect($fresh->status)->toBe(DeliveryStatus::Pending)
        ->and($fresh->attempts)->toBe(0)
        ->and($fresh->next_attempt_at->isFuture())->toBeTrue();
});
