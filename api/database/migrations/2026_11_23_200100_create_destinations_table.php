<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('destinations', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->foreignUuid('source_id')->constrained()->cascadeOnDelete();
            $table->string('name', 100);
            $table->string('url', 2048);
            $table->json('event_types')->nullable();
            $table->text('signing_secret'); // encrypted (ADR 0007)
            $table->boolean('enabled')->default(true);
            $table->unsignedSmallInteger('max_attempts');
            $table->unsignedInteger('rate_limit_per_minute');
            $table->unsignedSmallInteger('timeout_seconds');
            $table->string('circuit_state', 10)->default('closed');
            $table->unsignedInteger('consecutive_failures')->default(0);
            $table->unsignedInteger('circuit_open_count')->default(0);
            $table->timestamp('circuit_opened_until')->nullable();
            $table->timestamps();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('destinations');
    }
};
