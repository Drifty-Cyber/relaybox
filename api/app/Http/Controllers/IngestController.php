<?php

namespace App\Http\Controllers;

use App\Delivery\DeliveryProcessor;
use App\Models\Source;
use App\Webhooks\IngestService;
use App\Webhooks\InvalidSignature;
use App\Webhooks\VerifierRegistry;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

/**
 * Public endpoint the providers call. Verify, store, then acknowledge
 * (ADR 0002). Responses never say which verification step failed.
 */
class IngestController extends Controller
{
    public function __construct(
        private readonly VerifierRegistry $verifiers,
        private readonly IngestService $ingest,
    ) {}

    public function __invoke(Request $request, string $token): JsonResponse
    {
        $max = (int) config('relaybox.ingest.max_body_bytes');
        $declared = $request->header('Content-Length');
        if ($declared !== null && (int) $declared > $max) {
            return response()->json(['message' => 'Payload too large.'], 413);
        }

        $body = $request->getContent();
        if (strlen($body) > $max) {
            return response()->json(['message' => 'Payload too large.'], 413);
        }

        $source = Source::where('ingest_token', $token)->first();
        if ($source === null) {
            return response()->json(['message' => 'Not found.'], 404);
        }

        $headers = [];
        foreach ($request->headers->all() as $name => $values) {
            $headers[strtolower($name)] = (string) ($values[0] ?? '');
        }

        try {
            $verified = $this->verifiers->for($source->provider)->verify($body, $headers, $source->signing_secret);
        } catch (InvalidSignature $e) {
            DB::table('sources')->where('id', $source->id)->increment('signatures_rejected');
            Log::info('ingest.rejected', ['source' => $source->id, 'reason' => $e->getMessage()]);

            return response()->json(['message' => 'Invalid signature.'], 401);
        }

        $result = $this->ingest->store($source, $verified, $body, $headers);

        // Committed: the provider can be acknowledged. Jobs are only a nudge;
        // if the queue is down the pump picks these up (ADR 0003).
        foreach ($result->deliveryIds as $deliveryId) {
            DeliveryProcessor::dispatchSafely($deliveryId);
        }

        return response()->json([
            'received' => true,
            'event_id' => $result->eventId,
            'duplicate' => $result->duplicate,
        ]);
    }
}
