<?php

use Illuminate\Foundation\Testing\RefreshDatabase;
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
