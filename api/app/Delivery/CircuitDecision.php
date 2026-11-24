<?php

namespace App\Delivery;

use Illuminate\Support\Carbon;

final readonly class CircuitDecision
{
    private function __construct(
        public bool $allowed,
        public bool $probe,
        public ?Carbon $deferUntil,
    ) {}

    public static function allow(): self
    {
        return new self(true, false, null);
    }

    public static function probe(): self
    {
        return new self(true, true, null);
    }

    public static function defer(Carbon $until): self
    {
        return new self(false, false, $until);
    }
}
