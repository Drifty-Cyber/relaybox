<?php

use App\Delivery\DeliveryProcessor;
use App\Delivery\DnsResolver;
use App\Enums\DeliveryKind;
use App\Models\Delivery;
use App\Models\Destination;
use App\Models\WebhookEvent;
use App\Webhooks\DeliveryPlanner;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Str;
use Tests\Support\FakeDnsResolver;
use Tests\TestCase;

pest()->extend(TestCase::class)
    ->use(RefreshDatabase::class)
    ->in('Feature');

pest()->extend(TestCase::class)->in('Unit');

/** Build Stripe-style signature headers for a body. */
function stripeHeaders(string $body, string $secret, ?int $timestamp = null): array
{
    $t = $timestamp ?? now()->getTimestamp();

    return ['Stripe-Signature' => "t=$t,v1=".hash_hmac('sha256', "$t.$body", $secret)];
}

function paystackHeaders(string $body, string $secret): array
{
    return ['X-Paystack-Signature' => hash_hmac('sha512', $body, $secret)];
}

function githubHeaders(string $body, string $secret, string $delivery, string $event = 'push'): array
{
    return [
        'X-Hub-Signature-256' => 'sha256='.hash_hmac('sha256', $body, $secret),
        'X-GitHub-Delivery' => $delivery,
        'X-GitHub-Event' => $event,
    ];
}

/** Lower-case header map as the verifiers receive it. */
function lowerHeaders(array $headers): array
{
    return array_change_key_case($headers, CASE_LOWER);
}

/** Swap the DNS resolver for a scripted one; receiver.example.com resolves to a public address. */
function fakeDns(): FakeDnsResolver
{
    $dns = (new FakeDnsResolver)->set('receiver.example.com', ['93.184.216.34']);
    app()->instance(DnsResolver::class, $dns);

    return $dns;
}

/** A stored event with one pending delivery, without dispatching any job. */
function pendingDelivery(array|Destination $destination = [], string $eventType = 'charge.succeeded'): Delivery
{
    $dest = $destination instanceof Destination ? $destination : Destination::factory()->create($destination);
    $event = WebhookEvent::forceCreate([
        'id' => (string) Str::uuid7(),
        'source_id' => $dest->source_id,
        'provider' => 'stripe',
        'provider_event_id' => 'evt_'.Str::random(8),
        'event_type' => $eventType,
        'headers' => ['content-type' => 'application/json'],
        'payload' => '{"id":"evt","type":"'.$eventType.'","amount":100}',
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
