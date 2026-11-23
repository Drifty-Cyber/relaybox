<?php

namespace App\Http\Controllers\Api\V1;

use App\Enums\Provider;
use App\Http\Controllers\Controller;
use App\Http\Resources\SourceResource;
use App\Models\Source;
use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\AnonymousResourceCollection;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\Gate;
use Illuminate\Validation\Rule;

class SourceController extends Controller
{
    public function index(Request $request): AnonymousResourceCollection
    {
        return SourceResource::collection(
            $request->user()->sources()->latest()->limit(200)->get(),
        );
    }

    public function store(Request $request): SourceResource
    {
        $data = $request->validate([
            'name' => ['required', 'string', 'max:100'],
            'provider' => ['required', Rule::enum(Provider::class)],
            'signing_secret' => ['required', 'string', 'min:8', 'max:500'],
        ]);

        if ($request->user()->sources()->count() >= 50) {
            abort(422, 'Source limit reached.');
        }

        return new SourceResource($request->user()->sources()->create($data));
    }

    public function show(Source $source): SourceResource
    {
        Gate::authorize('view', $source);

        return new SourceResource($source);
    }

    public function update(Request $request, Source $source): SourceResource
    {
        Gate::authorize('update', $source);

        $source->update($request->validate([
            'name' => ['sometimes', 'string', 'max:100'],
            'signing_secret' => ['sometimes', 'string', 'min:8', 'max:500'],
        ]));

        return new SourceResource($source);
    }

    public function destroy(Source $source): Response
    {
        Gate::authorize('delete', $source);

        $source->delete();

        return response()->noContent();
    }

    public function rotateToken(Source $source): SourceResource
    {
        Gate::authorize('update', $source);

        $source->forceFill(['ingest_token' => Source::newIngestToken()])->save();

        return new SourceResource($source);
    }
}
