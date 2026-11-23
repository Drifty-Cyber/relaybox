<?php

namespace App\Delivery;

use Closure;

/**
 * Exponential backoff with full jitter: random(0, min(cap, base * 2^(n-1))),
 * floored at 1 second. Full jitter spreads retries from many deliveries that
 * failed together, so a recovering receiver is not hit by a synchronized wave.
 */
class Backoff
{
    /** @var Closure(int, int): int */
    private Closure $random;

    /**
     * @param  (Closure(int, int): int)|null  $random  inclusive range, CSPRNG by default
     */
    public function __construct(
        private readonly int $baseSeconds,
        private readonly int $capSeconds,
        ?Closure $random = null,
    ) {
        $this->random = $random ?? fn (int $min, int $max): int => random_int($min, $max);
    }

    public function ceiling(int $attempt): int
    {
        $exp = min(max($attempt, 1) - 1, 30);

        return (int) min($this->capSeconds, $this->baseSeconds * (2 ** $exp));
    }

    public function delay(int $attempt): int
    {
        return max(1, ($this->random)(0, $this->ceiling($attempt)));
    }
}
