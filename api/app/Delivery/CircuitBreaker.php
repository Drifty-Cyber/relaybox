<?php

namespace App\Delivery;

use App\Models\Destination;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;

/**
 * Per-destination circuit breaker (ADR 0005). State lives on the destination
 * row and every transition is a single conditional update, so concurrent
 * workers need no extra locking.
 */
class CircuitBreaker
{
    public function __construct(
        private readonly int $threshold,
        private readonly int $baseCooldown,
        private readonly int $maxCooldown,
        private readonly int $leaseGrace,
    ) {}

    public function decide(Destination $destination): CircuitDecision
    {
        $now = Carbon::now();
        $row = DB::table('destinations')->where('id', $destination->id)
            ->first(['circuit_state', 'circuit_opened_until', 'timeout_seconds']);

        if ($row->circuit_state === 'closed') {
            return CircuitDecision::allow();
        }

        $until = $row->circuit_opened_until !== null ? Carbon::parse($row->circuit_opened_until) : $now;
        if ($until->greaterThan($now)) {
            return CircuitDecision::defer($until);
        }

        // Cooldown over (or a previous probe's worker vanished): try to become the single probe.
        $probeUntil = $now->copy()->addSeconds($row->timeout_seconds + $this->leaseGrace);
        $won = DB::table('destinations')
            ->where('id', $destination->id)
            ->whereIn('circuit_state', ['open', 'half_open'])
            ->where('circuit_opened_until', '<=', $now)
            ->update(['circuit_state' => 'half_open', 'circuit_opened_until' => $probeUntil, 'updated_at' => $now]);

        if ($won === 1) {
            return CircuitDecision::probe();
        }

        $fresh = DB::table('destinations')->where('id', $destination->id)->first(['circuit_state', 'circuit_opened_until']);
        if ($fresh->circuit_state === 'closed') {
            return CircuitDecision::allow();
        }

        return CircuitDecision::defer($fresh->circuit_opened_until !== null
            ? Carbon::parse($fresh->circuit_opened_until)
            : $now->copy()->addSeconds(5));
    }

    public function recordSuccess(Destination $destination): void
    {
        DB::table('destinations')->where('id', $destination->id)->update([
            'circuit_state' => 'closed',
            'consecutive_failures' => 0,
            'circuit_open_count' => 0,
            'circuit_opened_until' => null,
            'updated_at' => Carbon::now(),
        ]);
    }

    public function recordFailure(Destination $destination, bool $wasProbe): void
    {
        $now = Carbon::now();

        if ($wasProbe) {
            $row = DB::selectOne(
                "update destinations set consecutive_failures = consecutive_failures + 1,
                    circuit_open_count = circuit_open_count + 1, circuit_state = 'open', updated_at = ?
                 where id = ? returning circuit_open_count",
                [$now, $destination->id],
            );
            DB::table('destinations')->where('id', $destination->id)
                ->update(['circuit_opened_until' => $now->copy()->addSeconds($this->cooldown((int) $row->circuit_open_count))]);

            return;
        }

        $row = DB::selectOne(
            'update destinations set consecutive_failures = consecutive_failures + 1, updated_at = ?
             where id = ? returning consecutive_failures',
            [$now, $destination->id],
        );

        if ((int) $row->consecutive_failures >= $this->threshold) {
            DB::table('destinations')
                ->where('id', $destination->id)
                ->where('circuit_state', 'closed')
                ->update([
                    'circuit_state' => 'open',
                    'circuit_open_count' => 1,
                    'circuit_opened_until' => $now->copy()->addSeconds($this->cooldown(1)),
                ]);
        }
    }

    /** A probe that never reached the receiver (rate limited, blocked) gives the slot back. */
    public function releaseProbe(Destination $destination): void
    {
        DB::table('destinations')
            ->where('id', $destination->id)
            ->where('circuit_state', 'half_open')
            ->update(['circuit_state' => 'open', 'circuit_opened_until' => Carbon::now()]);
    }

    public function cooldown(int $openCount): int
    {
        $exp = min(max($openCount, 1) - 1, 20);

        return (int) min($this->maxCooldown, $this->baseCooldown * (2 ** $exp));
    }
}
