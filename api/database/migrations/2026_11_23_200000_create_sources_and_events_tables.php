<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('sources', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->foreignId('user_id')->constrained()->cascadeOnDelete();
            $table->string('name', 100);
            $table->string('provider', 20);
            $table->string('ingest_token', 40)->unique();
            $table->text('signing_secret'); // encrypted (ADR 0007)
            $table->unsignedBigInteger('events_received')->default(0);
            $table->unsignedBigInteger('signatures_rejected')->default(0);
            $table->timestamp('last_event_at')->nullable();
            $table->timestamps();
            $table->index(['user_id', 'created_at']);
        });

        Schema::create('webhook_events', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->foreignUuid('source_id')->constrained()->cascadeOnDelete();
            $table->string('provider', 20);
            $table->string('provider_event_id', 200);
            $table->string('event_type', 200);
            $table->json('headers');
            $table->text('payload');
            $table->char('payload_sha256', 64);
            $table->timestamp('received_at');
            $table->timestamps();
            $table->unique(['source_id', 'provider_event_id']);
            $table->index(['source_id', 'received_at']);
            $table->index('received_at');
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('webhook_events');
        Schema::dropIfExists('sources');
    }
};
