<?php

use App\Enums\Provider;
use App\Models\Source;
use App\Models\WebhookEvent;
use Illuminate\Support\Facades\DB;

function ingest(Source $source, string $body, array $headers)
{
    $server = [];
    foreach ($headers as $name => $value) {
        $server['HTTP_'.strtoupper(str_replace('-', '_', $name))] = $value;
    }
    $server['CONTENT_TYPE'] = 'application/json';

    return test()->call('POST', '/api/ingest/'.$source->ingest_token, [], [], [], $server, $body);
}

it('verifies, stores and acknowledges a Stripe event', function () {
    $source = Source::factory()->create(['signing_secret' => 'whsec_abc']);
    $body = '{"id":"evt_1","type":"invoice.paid"}';

    $response = ingest($source, $body, stripeHeaders($body, 'whsec_abc'));

    $response->assertOk()->assertJson(['received' => true, 'duplicate' => false]);
    $event = WebhookEvent::sole();
    expect($event->id)->toBe($response->json('event_id'))
        ->and($event->payload)->toBe($body)
        ->and($event->provider_event_id)->toBe('evt_1')
        ->and($event->event_type)->toBe('invoice.paid')
        ->and($source->fresh()->events_received)->toBe(1);
});

it('stores Paystack and GitHub events', function () {
    $paystack = Source::factory()->provider(Provider::Paystack)->create(['signing_secret' => 'sk_test_x']);
    $github = Source::factory()->provider(Provider::GitHub)->create(['signing_secret' => 'gh-secret']);
    $p = '{"event":"charge.success","data":{"id":9}}';
    $g = '{"ref":"refs/heads/main"}';

    ingest($paystack, $p, paystackHeaders($p, 'sk_test_x'))->assertOk();
    ingest($github, $g, githubHeaders($g, 'gh-secret', 'd-1'))->assertOk();

    expect(WebhookEvent::pluck('provider_event_id')->sort()->values()->all())->toBe(['charge.success:9', 'd-1']);
});

it('dedupes a provider retry of the same event', function () {
    $source = Source::factory()->create(['signing_secret' => 'whsec_abc']);
    $body = '{"id":"evt_dup","type":"x"}';

    $first = ingest($source, $body, stripeHeaders($body, 'whsec_abc'));
    $second = ingest($source, $body, stripeHeaders($body, 'whsec_abc'));

    $second->assertOk()->assertJson(['duplicate' => true, 'event_id' => $first->json('event_id')]);
    expect(WebhookEvent::count())->toBe(1)->and($source->fresh()->events_received)->toBe(1);
});

it('collapses a racing duplicate through the unique index, not a pre-check', function () {
    // Simulate another worker committing the same event between our verify and our insert.
    $source = Source::factory()->create(['signing_secret' => 'whsec_abc']);
    $body = '{"id":"evt_race","type":"x"}';
    DB::table('webhook_events')->insert([
        'id' => (string) str()->uuid7(), 'source_id' => $source->id, 'provider' => 'stripe',
        'provider_event_id' => 'evt_race', 'event_type' => 'x', 'headers' => '{}', 'payload' => $body,
        'payload_sha256' => hash('sha256', $body), 'received_at' => now(), 'created_at' => now(), 'updated_at' => now(),
    ]);

    ingest($source, $body, stripeHeaders($body, 'whsec_abc'))->assertOk()->assertJsonPath('duplicate', true);
    expect(WebhookEvent::count())->toBe(1);
});

it('treats the same provider id on different sources as different events', function () {
    $a = Source::factory()->create(['signing_secret' => 'whsec_a']);
    $b = Source::factory()->create(['signing_secret' => 'whsec_b']);
    $body = '{"id":"evt_same","type":"x"}';

    ingest($a, $body, stripeHeaders($body, 'whsec_a'))->assertJsonPath('duplicate', false);
    ingest($b, $body, stripeHeaders($body, 'whsec_b'))->assertJsonPath('duplicate', false);

    expect(WebhookEvent::count())->toBe(2);
});

it('rejects a bad signature with 401, counts it, and stores nothing', function () {
    $source = Source::factory()->create(['signing_secret' => 'whsec_abc']);
    $body = '{"id":"evt_1","type":"x"}';

    ingest($source, $body, stripeHeaders($body, 'whsec_wrong'))
        ->assertUnauthorized()->assertExactJson(['message' => 'Invalid signature.']);

    expect(WebhookEvent::count())->toBe(0)->and($source->fresh()->signatures_rejected)->toBe(1);
});

it('rejects a replayed Stripe request outside the tolerance window', function () {
    $source = Source::factory()->create(['signing_secret' => 'whsec_abc']);
    $body = '{"id":"evt_old","type":"x"}';

    ingest($source, $body, stripeHeaders($body, 'whsec_abc', now()->subMinutes(10)->getTimestamp()))->assertUnauthorized();
});

it('returns 404 for an unknown token and 404 for a malformed one', function () {
    $this->postJson('/api/ingest/'.str_repeat('a', 40), [])->assertNotFound();
    $this->postJson('/api/ingest/short', [])->assertNotFound();
});

it('refuses bodies over the size cap before verifying', function () {
    config(['relaybox.ingest.max_body_bytes' => 100]);
    $source = Source::factory()->create(['signing_secret' => 'whsec_abc']);
    $body = json_encode(['id' => 'evt_big', 'pad' => str_repeat('x', 200)]);

    ingest($source, $body, stripeHeaders($body, 'whsec_abc'))->assertStatus(413);
    expect(WebhookEvent::count())->toBe(0);
});

it('stores only allowlisted headers', function () {
    $source = Source::factory()->create(['signing_secret' => 'whsec_abc']);
    $body = '{"id":"evt_h","type":"x"}';

    ingest($source, $body, stripeHeaders($body, 'whsec_abc') + ['Cookie' => 'session=secret', 'X-Forwarded-For' => '10.0.0.1'])->assertOk();

    $headers = WebhookEvent::sole()->headers;
    expect($headers)->toHaveKey('stripe-signature')
        ->and($headers)->not->toHaveKey('cookie')
        ->and($headers)->not->toHaveKey('x-forwarded-for');
});

it('rate limits ingest per source token', function () {
    config(['relaybox.ingest.per_token_per_minute' => 3]);
    $source = Source::factory()->create(['signing_secret' => 'whsec_abc']);

    foreach (range(1, 3) as $i) {
        $body = "{\"id\":\"evt_$i\",\"type\":\"x\"}";
        ingest($source, $body, stripeHeaders($body, 'whsec_abc'))->assertOk();
    }

    $body = '{"id":"evt_4","type":"x"}';
    ingest($source, $body, stripeHeaders($body, 'whsec_abc'))->assertTooManyRequests();
});
