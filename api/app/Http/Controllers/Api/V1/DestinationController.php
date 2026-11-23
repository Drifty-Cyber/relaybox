<?php

namespace App\Http\Controllers\Api\V1;

use App\Delivery\BlockedDestination;
use App\Delivery\UrlGuard;
use App\Http\Controllers\Controller;
use App\Http\Resources\DestinationResource;
use App\Models\Destination;
use App\Models\Source;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\AnonymousResourceCollection;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\Gate;
use Illuminate\Validation\ValidationException;

class DestinationController extends Controller
{
    public const MAX_PER_SOURCE = 20;

    public function __construct(private readonly UrlGuard $guard) {}

    public function index(Source $source): AnonymousResourceCollection
    {
        Gate::authorize('view', $source);

        return DestinationResource::collection($source->destinations()->oldest()->get());
    }

    public function store(Request $request, Source $source): JsonResponse
    {
        Gate::authorize('update', $source);

        $data = $request->validate($this->rules(required: true));
        $this->assertSafeUrl($data['url']);

        if ($source->destinations()->count() >= self::MAX_PER_SOURCE) {
            throw ValidationException::withMessages(['url' => 'This source already has the maximum number of destinations.']);
        }

        $destination = $source->destinations()->create($data);

        return response()->json([
            'data' => new DestinationResource($destination),
            // Shown once. Stored encrypted; never returned again except on rotation.
            'signing_secret' => $destination->signing_secret,
        ], 201);
    }

    public function show(Destination $destination): DestinationResource
    {
        Gate::authorize('view', $destination);

        return new DestinationResource($destination);
    }

    public function update(Request $request, Destination $destination): DestinationResource
    {
        Gate::authorize('update', $destination);

        $data = $request->validate($this->rules(required: false));
        if (isset($data['url'])) {
            $this->assertSafeUrl($data['url']);
        }

        $destination->update($data);

        return new DestinationResource($destination);
    }

    public function destroy(Destination $destination): Response
    {
        Gate::authorize('delete', $destination);

        $destination->delete();

        return response()->noContent();
    }

    public function rotateSecret(Destination $destination): JsonResponse
    {
        Gate::authorize('update', $destination);

        $destination->forceFill(['signing_secret' => Destination::newSigningSecret()])->save();

        return response()->json([
            'data' => new DestinationResource($destination),
            'signing_secret' => $destination->signing_secret,
        ]);
    }

    public function resetCircuit(Destination $destination): DestinationResource
    {
        Gate::authorize('update', $destination);

        $destination->forceFill([
            'circuit_state' => 'closed',
            'consecutive_failures' => 0,
            'circuit_open_count' => 0,
            'circuit_opened_until' => null,
        ])->save();

        return new DestinationResource($destination);
    }

    /** @return array<string, mixed> */
    private function rules(bool $required): array
    {
        $req = $required ? 'required' : 'sometimes';

        return [
            'name' => [$req, 'string', 'max:100'],
            'url' => [$req, 'string', 'max:2048'],
            'event_types' => ['sometimes', 'nullable', 'array', 'max:50'],
            'event_types.*' => ['string', 'regex:/^[A-Za-z0-9_.*-]{1,100}$/'],
            'enabled' => ['sometimes', 'boolean'],
            'max_attempts' => ['sometimes', 'integer', 'between:1,20'],
            'rate_limit_per_minute' => ['sometimes', 'integer', 'between:1,6000'],
            'timeout_seconds' => ['sometimes', 'integer', 'between:1,30'],
        ];
    }

    private function assertSafeUrl(string $url): void
    {
        try {
            $this->guard->check($url);
        } catch (BlockedDestination $e) {
            throw ValidationException::withMessages(['url' => 'Destination URL is not allowed: '.$e->getMessage()]);
        }
    }
}
