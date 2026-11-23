<?php

namespace App\Console\Commands;

use App\Delivery\DeliveryProcessor;
use Illuminate\Console\Attributes\Description;
use Illuminate\Console\Attributes\Signature;
use Illuminate\Console\Command;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;

/**
 * Safety net for at-least-once delivery (ADR 0003): finds deliveries that are
 * due or whose worker died mid-flight (expired lease) and queues them again.
 * Duplicate nudges are harmless because claiming is atomic.
 */
#[Signature('relay:pump {--limit= : Maximum deliveries to queue}')]
#[Description('Queue due deliveries and recover deliveries whose lease expired')]
class PumpDeliveries extends Command
{
    public function handle(): int
    {
        $now = Carbon::now();
        $limit = (int) ($this->option('limit') ?: config('relaybox.delivery.pump_batch'));

        $ids = DB::table('deliveries')
            ->where(fn ($q) => $q->where('status', 'pending')->where('next_attempt_at', '<=', $now))
            ->orWhere(fn ($q) => $q->where('status', 'in_flight')->where('lease_expires_at', '<', $now))
            ->orderBy('next_attempt_at')
            ->limit($limit)
            ->pluck('id');

        foreach ($ids as $id) {
            DeliveryProcessor::dispatchSafely($id);
        }

        $this->info('Queued '.count($ids).' deliveries.');

        return self::SUCCESS;
    }
}
