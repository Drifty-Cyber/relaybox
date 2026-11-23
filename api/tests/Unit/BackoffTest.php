<?php

use App\Delivery\Backoff;
use App\Delivery\OutboundSigner;

it('grows the ceiling exponentially and caps it', function () {
    $backoff = new Backoff(10, 3600);

    expect(array_map(fn ($n) => $backoff->ceiling($n), [1, 2, 3, 4, 8, 9, 20]))
        ->toBe([10, 20, 40, 80, 1280, 2560, 3600]);
});

it('applies full jitter between 1 second and the ceiling', function () {
    $min = new Backoff(10, 3600, fn ($lo, $hi) => $lo);
    $max = new Backoff(10, 3600, fn ($lo, $hi) => $hi);

    expect($min->delay(5))->toBe(1)->and($max->delay(5))->toBe(160);
});

it('spreads real delays across the window', function () {
    $backoff = new Backoff(10, 3600);
    $delays = array_map(fn () => $backoff->delay(6), range(1, 200));

    expect(min($delays))->toBeGreaterThanOrEqual(1)
        ->and(max($delays))->toBeLessThanOrEqual(320)
        ->and(count(array_unique($delays)))->toBeGreaterThan(50);
});

it('produces signatures a receiver can verify, and rejects tampering and stale timestamps', function () {
    $signer = new OutboundSigner;
    $header = $signer->header('rbx_secret', 1_700_000_000, '{"a":1}');

    expect($header)->toMatch('/^t=1700000000,v1=[0-9a-f]{64}$/')
        ->and(OutboundSigner::verify($header, '{"a":1}', 'rbx_secret', 1_700_000_100))->toBeTrue()
        ->and(OutboundSigner::verify($header, '{"a":2}', 'rbx_secret', 1_700_000_100))->toBeFalse()
        ->and(OutboundSigner::verify($header, '{"a":1}', 'rbx_other', 1_700_000_100))->toBeFalse()
        ->and(OutboundSigner::verify($header, '{"a":1}', 'rbx_secret', 1_700_001_000))->toBeFalse();
});
