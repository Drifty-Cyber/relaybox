<?php

use App\Http\Controllers\Api\V1\AuthController;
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

        Route::whereUuid(['source'])->group(function () {
            Route::apiResource('sources', SourceController::class);
            Route::post('sources/{source}/rotate-token', [SourceController::class, 'rotateToken'])->name('sources.rotate-token');
        });
    });
});
