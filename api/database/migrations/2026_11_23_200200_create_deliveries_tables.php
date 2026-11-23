<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('deliveries', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->foreignUuid('event_id')->constrained('webhook_events')->cascadeOnDelete();
            $table->foreignUuid('destination_id')->constrained()->cascadeOnDelete();
            $table->string('kind', 10);
            $table->string('status', 12);
            $table->unsignedSmallInteger('attempts')->default(0);
            $table->unsignedSmallInteger('max_attempts');
            $table->timestamp('next_attempt_at')->nullable();
            $table->string('lease_token', 64)->nullable();
            $table->timestamp('lease_expires_at')->nullable();
            $table->unsignedSmallInteger('last_status_code')->nullable();
            $table->string('last_error', 500)->nullable();
            $table->timestamp('delivered_at')->nullable();
            $table->timestamp('dead_at')->nullable();
            $table->timestamps();
            $table->index(['event_id', 'status']);
            $table->index(['destination_id', 'status']);
            $table->index(['status', 'created_at']);
        });

        // The pump only ever scans the two "needs work" states.
        DB::statement("CREATE INDEX deliveries_due_idx ON deliveries (next_attempt_at) WHERE status = 'pending'");
        DB::statement("CREATE INDEX deliveries_lease_idx ON deliveries (lease_expires_at) WHERE status = 'in_flight'");

        Schema::create('delivery_attempts', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->foreignUuid('delivery_id')->constrained()->cascadeOnDelete();
            $table->unsignedSmallInteger('attempt_number');
            $table->timestamp('started_at');
            $table->unsignedInteger('duration_ms');
            $table->unsignedSmallInteger('status_code')->nullable();
            $table->string('outcome', 20);
            $table->string('error', 500)->nullable();
            $table->text('response_excerpt')->nullable();
            $table->timestamps();
            $table->index(['delivery_id', 'attempt_number']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('delivery_attempts');
        Schema::dropIfExists('deliveries');
    }
};
