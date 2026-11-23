<?php

use App\Models\Destination;
use App\Models\Source;
use App\Models\User;
use Illuminate\Support\Facades\Crypt;
use Illuminate\Support\Facades\DB;

beforeEach(fn () => fakeDns());

it('creates a destination and returns its signing secret exactly once', function () {
    $source = Source::factory()->create();

    $created = $this->actingAs($source->user)->postJson("/api/v1/sources/{$source->id}/destinations", [
        'name' => 'Orders service',
        'url' => 'https://receiver.example.com/hooks',
        'event_types' => ['charge.*', 'invoice.paid'],
    ]);

    $created->assertCreated()
        ->assertJsonPath('data.circuit_state', 'closed')
        ->assertJsonPath('data.max_attempts', 8);
    expect($created->json('signing_secret'))->toMatch('/^rbx_[0-9a-f]{64}$/');

    $shown = $this->actingAs($source->user)->getJson('/api/v1/destinations/'.$created->json('data.id'));
    $listed = $this->actingAs($source->user)->getJson("/api/v1/sources/{$source->id}/destinations");

    foreach ([$shown, $listed] as $response) {
        expect($response->getContent())->not->toContain($created->json('signing_secret'));
    }
});

it('encrypts the destination secret at rest', function () {
    $destination = Destination::factory()->create();

    $raw = DB::table('destinations')->where('id', $destination->id)->value('signing_secret');

    expect($raw)->not->toContain('rbx_')
        ->and(Crypt::decryptString($raw))->toBe($destination->signing_secret);
});

it('rejects SSRF targets on create and on update', function (string $url) {
    $destination = Destination::factory()->create();
    $user = $destination->source->user;

    $this->actingAs($user)->postJson("/api/v1/sources/{$destination->source_id}/destinations", ['name' => 'x', 'url' => $url])
        ->assertUnprocessable()->assertJsonValidationErrors('url');
    $this->actingAs($user)->patchJson("/api/v1/destinations/{$destination->id}", ['url' => $url])
        ->assertUnprocessable()->assertJsonValidationErrors('url');

    expect($destination->fresh()->url)->toBe('https://receiver.example.com/hooks');
})->with([
    'http://169.254.169.254/latest/meta-data/',
    'https://127.0.0.1/',
    'https://[::1]/',
    'https://10.1.2.3/',
    'https://2130706433/',
    'http://receiver.example.com/',
    'file:///etc/passwd',
]);

it('validates limits and event type patterns', function () {
    $source = Source::factory()->create();

    $this->actingAs($source->user)->postJson("/api/v1/sources/{$source->id}/destinations", [
        'name' => 'x', 'url' => 'https://receiver.example.com/', 'max_attempts' => 99,
        'rate_limit_per_minute' => 0, 'timeout_seconds' => 120, 'event_types' => ['<script>'],
    ])->assertUnprocessable()->assertJsonValidationErrors(['max_attempts', 'rate_limit_per_minute', 'timeout_seconds', 'event_types.0']);
});

it('caps destinations per source', function () {
    $source = Source::factory()->create();
    Destination::factory()->count(20)->for($source)->create();

    $this->actingAs($source->user)->postJson("/api/v1/sources/{$source->id}/destinations", ['name' => 'x', 'url' => 'https://receiver.example.com/'])
        ->assertUnprocessable();
});

it('forbids managing another user\'s destinations', function () {
    $destination = Destination::factory()->create();
    $intruder = User::factory()->create();

    $this->actingAs($intruder)->getJson("/api/v1/sources/{$destination->source_id}/destinations")->assertForbidden();
    $this->actingAs($intruder)->postJson("/api/v1/sources/{$destination->source_id}/destinations", ['name' => 'x', 'url' => 'https://receiver.example.com/'])->assertForbidden();
    $this->actingAs($intruder)->getJson("/api/v1/destinations/{$destination->id}")->assertForbidden();
    $this->actingAs($intruder)->patchJson("/api/v1/destinations/{$destination->id}", ['name' => 'pwned'])->assertForbidden();
    $this->actingAs($intruder)->postJson("/api/v1/destinations/{$destination->id}/rotate-secret")->assertForbidden();
    $this->actingAs($intruder)->postJson("/api/v1/destinations/{$destination->id}/reset-circuit")->assertForbidden();
    $this->actingAs($intruder)->deleteJson("/api/v1/destinations/{$destination->id}")->assertForbidden();

    expect($destination->fresh()->name)->not->toBe('pwned');
});

it('rotates the signing secret', function () {
    $destination = Destination::factory()->create();
    $old = $destination->signing_secret;

    $response = $this->actingAs($destination->source->user)->postJson("/api/v1/destinations/{$destination->id}/rotate-secret");

    $response->assertOk();
    expect($response->json('signing_secret'))->not->toBe($old)
        ->and($destination->fresh()->signing_secret)->toBe($response->json('signing_secret'));
});

it('matches event types exactly, by prefix wildcard, or all', function () {
    $all = new Destination(['event_types' => null]);
    $some = new Destination(['event_types' => ['charge.*', 'invoice.paid']]);

    expect($all->accepts('anything'))->toBeTrue()
        ->and($some->accepts('charge.succeeded'))->toBeTrue()
        ->and($some->accepts('invoice.paid'))->toBeTrue()
        ->and($some->accepts('invoice.created'))->toBeFalse()
        ->and($some->accepts('charges'))->toBeFalse();
});

it('re-encrypts secrets after an APP_KEY rotation', function () {
    $source = Source::factory()->create(['signing_secret' => 'whsec_rotate_me']);
    $destination = Destination::factory()->for($source)->create();
    $destSecret = $destination->signing_secret;

    $oldKey = config('app.key');
    $newKey = 'base64:'.base64_encode(random_bytes(32));
    config(['app.key' => $newKey, 'app.previous_keys' => [$oldKey]]);
    app()->forgetInstance('encrypter');
    Crypt::clearResolvedInstance('encrypter');

    $this->artisan('relay:reencrypt-secrets')->assertSuccessful();

    // Only the new key is needed from now on.
    config(['app.previous_keys' => []]);
    app()->forgetInstance('encrypter');
    Crypt::clearResolvedInstance('encrypter');

    expect(Source::find($source->id)->signing_secret)->toBe('whsec_rotate_me')
        ->and(Destination::find($destination->id)->signing_secret)->toBe($destSecret);
});
