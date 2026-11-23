<?php

namespace App\Delivery;

use App\Enums\AttemptOutcome;

final readonly class SendResult
{
    public function __construct(
        public AttemptOutcome $outcome,
        public ?int $statusCode = null,
        public ?string $error = null,
        public ?string $responseExcerpt = null,
    ) {}

    public function succeeded(): bool
    {
        return $this->outcome === AttemptOutcome::Success;
    }

    /** Failures that say something about the receiver's health. */
    public function isReceiverFailure(): bool
    {
        return in_array($this->outcome, [AttemptOutcome::HttpError, AttemptOutcome::NetworkError, AttemptOutcome::Timeout], true);
    }
}
