<?php

use App\Models\Source;
use App\Models\User;
use Illuminate\Support\Facades\Crypt;
use Illuminate\Support\Facades\DB;

it('creates a source with a random ingest URL and never returns the secret', function () {
    $user = User::factory()->create();

    $response = $this->actingAs($user)->postJson('/api/v1/sources', [
        'name' => 'Stripe live', 'provider' => 'stripe', 'signing_secret' => 'whsec_supersecret',
    ]);

    $response->assertCreated()->assertJsonPath('data.provider', 'stripe');
    expect($response->json('data.ingest_url'))->toMatch('#/api/ingest/[A-Za-z0-9]{40}$#')
        ->and($response->getContent())->not->toContain('whsec_supersecret')
        ->and($response->json('data'))->not->toHaveKeys(['signing_secret', 'ingest_token']);
});

it('encrypts the provider secret at rest', function () {
    $source = Source::factory()->create(['signing_secret' => 'whsec_plaintext_value']);

    $raw = DB::table('sources')->where('id', $source->id)->value('signing_secret');

    expect($raw)->not->toContain('whsec_plaintext_value')
        ->and(Crypt::decryptString($raw))->toBe('whsec_plaintext_value')
        ->and($source->fresh()->signing_secret)->toBe('whsec_plaintext_value');
});

it('validates provider and secret', function () {
    $this->actingAs(User::factory()->create())
        ->postJson('/api/v1/sources', ['name' => 'x', 'provider' => 'paypal', 'signing_secret' => 'short'])
        ->assertUnprocessable()->assertJsonValidationErrors(['provider', 'signing_secret']);
});

it('lists only the caller\'s sources', function () {
    $mine = Source::factory()->create();
    Source::factory()->create();

    $this->actingAs($mine->user)->getJson('/api/v1/sources')
        ->assertOk()->assertJsonCount(1, 'data')->assertJsonPath('data.0.id', $mine->id);
});

it('forbids reading, changing, rotating or deleting another user\'s source', function () {
    $source = Source::factory()->create();
    $intruder = User::factory()->create();

    $this->actingAs($intruder)->getJson("/api/v1/sources/{$source->id}")->assertForbidden();
    $this->actingAs($intruder)->patchJson("/api/v1/sources/{$source->id}", ['name' => 'pwned'])->assertForbidden();
    $this->actingAs($intruder)->postJson("/api/v1/sources/{$source->id}/rotate-token")->assertForbidden();
    $this->actingAs($intruder)->deleteJson("/api/v1/sources/{$source->id}")->assertForbidden();

    expect($source->fresh()->name)->not->toBe('pwned');
});

it('rotates the ingest token so the old URL stops working', function () {
    $source = Source::factory()->create(['signing_secret' => 'whsec_abc']);
    $old = $source->ingest_token;

    $this->actingAs($source->user)->postJson("/api/v1/sources/{$source->id}/rotate-token")->assertOk();

    $body = '{"id":"evt_1","type":"x"}';
    $this->call('POST', "/api/ingest/$old", [], [], [], ['HTTP_STRIPE_SIGNATURE' => stripeHeaders($body, 'whsec_abc')['Stripe-Signature']], $body)
        ->assertNotFound();
    expect($source->fresh()->ingest_token)->not->toBe($old);
});

it('updates the secret and deletes a source', function () {
    $source = Source::factory()->create();

    $this->actingAs($source->user)->patchJson("/api/v1/sources/{$source->id}", ['signing_secret' => 'whsec_new_value'])->assertOk();
    expect($source->fresh()->signing_secret)->toBe('whsec_new_value');

    $this->actingAs($source->user)->deleteJson("/api/v1/sources/{$source->id}")->assertNoContent();
    expect(Source::count())->toBe(0);
});
