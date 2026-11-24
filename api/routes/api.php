<?php

use App\Http\Controllers\Api\V1\AuthController;
use App\Http\Controllers\Api\V1\DeliveryController;
use App\Http\Controllers\Api\V1\DestinationController;
use App\Http\Controllers\Api\V1\EventController;
use App\Http\Controllers\Api\V1\SourceController;
use App\Http\Controllers\IngestController;
use Illuminate\Support\Facades\Route;

// Called by Stripe, Paystack and GitHub. Authenticated by the provider signature.
Route::post('ingest/{token}', IngestController::class)
    ->where('token', '[A-Za-z0-9]{40}')
    ->middleware('throttle:ingest')
    ->name('ingest');

Route::prefix('v1')->name('v1.')->group(function () {
    Route::post('auth/register', [AuthController::class, 'register'])
        ->middleware('throttle:register')->name('auth.register');
    Route::post('auth/login', [AuthController::class, 'login'])
        ->middleware('throttle:login')->name('auth.login');

    Route::middleware(['auth:sanctum', 'throttle:api'])->group(function () {
        Route::post('auth/logout', [AuthController::class, 'logout'])->name('auth.logout');
        Route::get('me', [AuthController::class, 'me'])->name('me');

        Route::whereUuid(['source', 'destination'])->group(function () {
            Route::apiResource('sources', SourceController::class);
            Route::post('sources/{source}/rotate-token', [SourceController::class, 'rotateToken'])->name('sources.rotate-token');

            Route::apiResource('sources.destinations', DestinationController::class)->shallow();
            Route::post('destinations/{destination}/rotate-secret', [DestinationController::class, 'rotateSecret'])->name('destinations.rotate-secret');
            Route::post('destinations/{destination}/reset-circuit', [DestinationController::class, 'resetCircuit'])->name('destinations.reset-circuit');
        });

        Route::whereUuid(['event', 'delivery'])->group(function () {
            Route::get('events', [EventController::class, 'index'])->name('events.index');
            Route::get('events/{event}', [EventController::class, 'show'])->name('events.show');
            Route::post('events/{event}/replay', [EventController::class, 'replay'])
                ->middleware('throttle:replay')->name('events.replay');

            Route::get('deliveries', [DeliveryController::class, 'index'])->name('deliveries.index');
            Route::get('deliveries/{delivery}', [DeliveryController::class, 'show'])->name('deliveries.show');
            Route::post('deliveries/{delivery}/retry', [DeliveryController::class, 'retry'])
                ->middleware('throttle:replay')->name('deliveries.retry');
        });
    });
});
