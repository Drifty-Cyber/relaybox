<?php

use App\Webhooks\GitHubVerifier;
use App\Webhooks\InvalidSignature;
use App\Webhooks\PaystackVerifier;
use App\Webhooks\StripeVerifier;

const SECRET = 'whsec_test_secret_value';

describe('Stripe', function () {
    $body = '{"id":"evt_123","type":"charge.succeeded","data":{}}';

    it('accepts a valid signature and extracts id and type', function () use ($body) {
        $event = (new StripeVerifier(300))->verify($body, lowerHeaders(stripeHeaders($body, SECRET)), SECRET);

        expect($event->providerEventId)->toBe('evt_123')->and($event->eventType)->toBe('charge.succeeded');
    });

    it('accepts any matching v1 among several (secret rotation)', function () use ($body) {
        $t = now()->getTimestamp();
        $good = hash_hmac('sha256', "$t.$body", SECRET);
        $header = "t=$t,v1=".str_repeat('a', 64).",v1=$good";

        expect((new StripeVerifier(300))->verify($body, ['stripe-signature' => $header], SECRET)->providerEventId)->toBe('evt_123');
    });

    it('rejects timestamps outside the tolerance window, past and future', function (int $offset) use ($body) {
        $t = now()->getTimestamp() + $offset;
        (new StripeVerifier(300))->verify($body, lowerHeaders(stripeHeaders($body, SECRET, $t)), SECRET);
    })->with([-301, 301])->throws(InvalidSignature::class);

    it('accepts timestamps at the edge of the window', function () use ($body) {
        $t = now()->getTimestamp() - 300;
        expect((new StripeVerifier(300))->verify($body, lowerHeaders(stripeHeaders($body, SECRET, $t)), SECRET))->not->toBeNull();
    });

    it('rejects a tampered body', function () use ($body) {
        $headers = lowerHeaders(stripeHeaders($body, SECRET));
        (new StripeVerifier(300))->verify(str_replace('123', '124', $body), $headers, SECRET);
    })->throws(InvalidSignature::class);

    it('rejects the wrong secret', function () use ($body) {
        (new StripeVerifier(300))->verify($body, lowerHeaders(stripeHeaders($body, 'other')), SECRET);
    })->throws(InvalidSignature::class);

    it('rejects malformed headers', function (string $header) use ($body) {
        (new StripeVerifier(300))->verify($body, ['stripe-signature' => $header], SECRET);
    })->with(['', 't=abc,v1=00', 'v1='.str_repeat('a', 64), 't=1700000000', 'garbage'])->throws(InvalidSignature::class);

    it('rejects a signed payload without an event id', function () {
        $body = '{"type":"x"}';
        (new StripeVerifier(300))->verify($body, lowerHeaders(stripeHeaders($body, SECRET)), SECRET);
    })->throws(InvalidSignature::class);
});

describe('Paystack', function () {
    it('accepts a valid HMAC-SHA512 and derives the dedupe key from event and data.id', function () {
        $body = '{"event":"charge.success","data":{"id":302961,"reference":"ref"}}';
        $event = (new PaystackVerifier)->verify($body, lowerHeaders(paystackHeaders($body, SECRET)), SECRET);

        expect($event->providerEventId)->toBe('charge.success:302961')->and($event->eventType)->toBe('charge.success');
    });

    it('falls back to a body hash when the payload has no id', function () {
        $body = '{"event":"transfer.success"}';
        $event = (new PaystackVerifier)->verify($body, lowerHeaders(paystackHeaders($body, SECRET)), SECRET);

        expect($event->providerEventId)->toBe('sha256:'.hash('sha256', $body));
    });

    it('accepts an upper-case hex signature', function () {
        $body = '{"event":"a","data":{"id":1}}';
        $header = ['x-paystack-signature' => strtoupper(hash_hmac('sha512', $body, SECRET))];

        expect((new PaystackVerifier)->verify($body, $header, SECRET)->providerEventId)->toBe('a:1');
    });

    it('rejects a bad signature', function () {
        $body = '{"event":"charge.success","data":{"id":1}}';
        (new PaystackVerifier)->verify($body, lowerHeaders(paystackHeaders($body, 'wrong')), SECRET);
    })->throws(InvalidSignature::class);

    it('rejects a SHA-256 length signature', function () {
        $body = '{}';
        (new PaystackVerifier)->verify($body, ['x-paystack-signature' => hash_hmac('sha256', $body, SECRET)], SECRET);
    })->throws(InvalidSignature::class);
});

describe('GitHub', function () {
    $body = '{"action":"opened","number":1}';

    it('accepts a valid X-Hub-Signature-256 and uses the delivery GUID', function () use ($body) {
        $event = (new GitHubVerifier)->verify($body, lowerHeaders(githubHeaders($body, SECRET, 'guid-1', 'pull_request')), SECRET);

        expect($event->providerEventId)->toBe('guid-1')->and($event->eventType)->toBe('pull_request.opened');
    });

    it('rejects a bad signature', function () use ($body) {
        (new GitHubVerifier)->verify($body, lowerHeaders(githubHeaders($body, 'wrong', 'guid-1')), SECRET);
    })->throws(InvalidSignature::class);

    it('rejects the legacy sha1 header alone', function () use ($body) {
        (new GitHubVerifier)->verify($body, ['x-hub-signature' => 'sha1='.hash_hmac('sha1', $body, SECRET), 'x-github-delivery' => 'g'], SECRET);
    })->throws(InvalidSignature::class);

    it('rejects a missing delivery id', function () use ($body) {
        $headers = lowerHeaders(githubHeaders($body, SECRET, 'x'));
        unset($headers['x-github-delivery']);
        (new GitHubVerifier)->verify($body, $headers, SECRET);
    })->throws(InvalidSignature::class);
});
