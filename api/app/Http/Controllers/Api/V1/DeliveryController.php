<?php

namespace App\Http\Controllers\Api\V1;

use App\Delivery\DeliveryProcessor;
use App\Http\Controllers\Controller;
use App\Http\Resources\DeliveryResource;
use App\Models\Delivery;
use App\Models\Destination;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\AnonymousResourceCollection;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Gate;
use Illuminate\Validation\Rule;

class DeliveryController extends Controller
{
    public function index(Request $request): AnonymousResourceCollection
    {
        $filters = $request->validate([
            'status' => ['sometimes', Rule::in(['pending', 'in_flight', 'delivered', 'dead'])],
        ]);

        $destinationIds = Destination::query()
            ->whereIn('source_id', $request->user()->sources()->select('id'))
            ->select('id');

        $deliveries = Delivery::query()
            ->whereIn('destination_id', $destinationIds)
            ->when($filters['status'] ?? null, fn (Builder $q, string $s) => $q->where('status', $s))
            ->with('destination:id,name')
            ->orderByDesc('created_at')
            ->orderByDesc('id')
            ->cursorPaginate(25)
            ->withQueryString();

        return DeliveryResource::collection($deliveries);
    }

    public function show(Delivery $delivery): DeliveryResource
    {
        Gate::authorize('view', $delivery);

        return new DeliveryResource($delivery->load(['destination:id,name,source_id', 'attemptLog']));
    }

    /** Requeue a dead delivery. Conditional on `dead`, so repeats are no-ops (409). */
    public function retry(Delivery $delivery): DeliveryResource
    {
        Gate::authorize('retry', $delivery);

        $now = Carbon::now();
        $updated = DB::table('deliveries')
            ->where('id', $delivery->id)
            ->where('status', 'dead')
            ->update([
                'status' => 'pending',
                'next_attempt_at' => $now,
                'dead_at' => null,
                // Keep attempt numbers monotonic; grant a fresh budget.
                'max_attempts' => DB::raw('attempts + '.(int) $delivery->destination->max_attempts),
                'updated_at' => $now,
            ]);

        abort_if($updated !== 1, 409, 'Only dead deliveries can be retried.');

        DeliveryProcessor::dispatchSafely($delivery->id);

        return new DeliveryResource($delivery->fresh()->load('destination:id,name'));
    }
}
