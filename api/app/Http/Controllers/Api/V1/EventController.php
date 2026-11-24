<?php

namespace App\Http\Controllers\Api\V1;

use App\Delivery\DeliveryProcessor;
use App\Http\Controllers\Controller;
use App\Http\Resources\EventResource;
use App\Models\WebhookEvent;
use App\Webhooks\ReplayService;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\AnonymousResourceCollection;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Facades\Validator;
use Illuminate\Validation\Rule;

class EventController extends Controller
{
    public function index(Request $request): AnonymousResourceCollection
    {
        $filters = $request->validate([
            'source' => ['sometimes', 'uuid'],
            'type' => ['sometimes', 'string', 'max:200'],
            'status' => ['sometimes', Rule::in(['pending', 'delivered', 'dead'])],
        ]);

        $sourceIds = $request->user()->sources()->select('id');

        $events = WebhookEvent::query()
            ->whereIn('source_id', $sourceIds)
            ->when($filters['source'] ?? null, fn (Builder $q, string $s) => $q->where('source_id', $s))
            ->when($filters['type'] ?? null, fn (Builder $q, string $t) => $q->where('event_type', $t))
            ->when($filters['status'] ?? null, function (Builder $q, string $status) {
                $states = $status === 'pending' ? ['pending', 'in_flight'] : [$status];
                $q->whereHas('deliveries', fn (Builder $d) => $d->whereIn('status', $states));
            })
            ->with('source:id,name')
            ->withCount(self::deliveryCounts())
            ->orderByDesc('received_at')
            ->orderByDesc('id')
            ->cursorPaginate(25)
            ->withQueryString();

        return EventResource::collection($events);
    }

    public function show(WebhookEvent $event): EventResource
    {
        Gate::authorize('view', $event);

        $event->load(['source:id,name,user_id', 'deliveries' => fn ($q) => $q->with('destination:id,name')->orderBy('created_at')])
            ->loadCount(self::deliveryCounts());

        return (new EventResource($event))->withDetail();
    }

    public function replay(Request $request, WebhookEvent $event, ReplayService $replays): JsonResponse
    {
        Gate::authorize('replay', $event);

        Validator::make(
            ['idempotency_key' => $request->header('Idempotency-Key')],
            ['idempotency_key' => ['required', 'string', 'regex:/^[A-Za-z0-9_-]{8,128}$/']],
            ['idempotency_key.required' => 'An Idempotency-Key header is required.'],
        )->validate();

        $data = $request->validate([
            'destination_ids' => ['sometimes', 'nullable', 'array', 'min:1', 'max:20'],
            'destination_ids.*' => ['uuid'],
        ]);

        $result = $replays->replay($request->user(), $event, $request->header('Idempotency-Key'), $data['destination_ids'] ?? null);

        foreach ($result['delivery_ids'] as $id) {
            DeliveryProcessor::dispatchSafely($id);
        }

        return response()
            ->json(['data' => $result['response']], $result['replayed'] ? 200 : 201)
            ->header('Idempotent-Replayed', $result['replayed'] ? 'true' : 'false');
    }

    /** @return array<string, \Closure> */
    private static function deliveryCounts(): array
    {
        $counts = [];
        foreach (['pending', 'in_flight', 'delivered', 'dead'] as $status) {
            $counts["deliveries as {$status}_count"] = fn (Builder $q) => $q->where('status', $status);
        }

        return $counts;
    }
}
