<?php

namespace App\Jobs;

use App\Delivery\DeliveryProcessor;
use Illuminate\Contracts\Queue\ShouldBeUniqueUntilProcessing;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Queue\Queueable;

/**
 * A nudge to process one delivery. Carries only the ID; the deliveries table
 * is the source of truth. Unique while queued so the pump does not stack
 * duplicates; the lock is released when processing starts so the job can
 * schedule its own retry.
 */
class DeliverWebhook implements ShouldBeUniqueUntilProcessing, ShouldQueue
{
    use Queueable;

    /** Retries are scheduled by the engine, not by the queue. */
    public int $tries = 1;

    public int $timeout = 60;

    public int $uniqueFor = 300;

    public function __construct(public readonly string $deliveryId)
    {
        $this->onQueue(config('relaybox.delivery.queue'));
    }

    public function uniqueId(): string
    {
        return $this->deliveryId;
    }

    public function handle(DeliveryProcessor $processor): void
    {
        $processor->process($this->deliveryId);
    }
}
