<?php

use App\Models\User;
use Laravel\Sanctum\PersonalAccessToken;

it('registers a user and returns a token', function () {
    $response = $this->postJson('/api/v1/auth/register', [
        'name' => 'Ada',
        'email' => 'Ada@Example.com',
        'password' => 'correct-horse-battery',
        'password_confirmation' => 'correct-horse-battery',
    ]);

    $response->assertCreated()->assertJsonPath('user.email', 'ada@example.com');
    $this->withToken($response->json('token'))->getJson('/api/v1/me')->assertOk()->assertJsonPath('data.name', 'Ada');
});

it('rejects weak passwords and duplicate emails', function () {
    User::factory()->create(['email' => 'taken@example.com']);

    $this->postJson('/api/v1/auth/register', [
        'name' => 'X', 'email' => 'taken@example.com', 'password' => 'short', 'password_confirmation' => 'short',
    ])->assertUnprocessable()->assertJsonValidationErrors(['email', 'password']);
});

it('logs in with valid credentials and rejects bad ones without saying which part was wrong', function () {
    User::factory()->create(['email' => 'ada@example.com', 'password' => 'correct-horse-battery']);

    $this->postJson('/api/v1/auth/login', ['email' => 'ada@example.com', 'password' => 'correct-horse-battery'])
        ->assertOk()->assertJsonStructure(['token', 'user' => ['id', 'email']]);

    $wrongPassword = $this->postJson('/api/v1/auth/login', ['email' => 'ada@example.com', 'password' => 'nope-nope-nope']);
    $unknownEmail = $this->postJson('/api/v1/auth/login', ['email' => 'ghost@example.com', 'password' => 'nope-nope-nope']);

    $wrongPassword->assertUnprocessable();
    $unknownEmail->assertUnprocessable();
    expect($wrongPassword->json('errors'))->toBe($unknownEmail->json('errors'));
});

it('throttles login attempts per account even across IPs', function () {
    User::factory()->create(['email' => 'ada@example.com', 'password' => 'correct-horse-battery']);

    foreach (range(1, 5) as $i) {
        $this->withServerVariables(['REMOTE_ADDR' => "203.0.113.$i"])
            ->postJson('/api/v1/auth/login', ['email' => 'ada@example.com', 'password' => 'wrong-password-'.$i])
            ->assertUnprocessable();
    }

    // Sixth try from a fresh IP, with the right password, is still throttled.
    $this->withServerVariables(['REMOTE_ADDR' => '198.51.100.77'])
        ->postJson('/api/v1/auth/login', ['email' => 'ada@example.com', 'password' => 'correct-horse-battery'])
        ->assertTooManyRequests();
});

it('throttles login attempts per IP across accounts', function () {
    foreach (range(1, 20) as $i) {
        $this->postJson('/api/v1/auth/login', ['email' => "user$i@example.com", 'password' => 'whatever-pass'])
            ->assertUnprocessable();
    }

    $this->postJson('/api/v1/auth/login', ['email' => 'another@example.com', 'password' => 'whatever-pass'])
        ->assertTooManyRequests();
});

it('ignores a spoofed X-Forwarded-For from an untrusted peer when throttling', function () {
    foreach (range(1, 20) as $i) {
        $this->withHeader('X-Forwarded-For', "198.51.100.$i")
            ->postJson('/api/v1/auth/login', ['email' => "user$i@example.com", 'password' => 'whatever-pass'])
            ->assertUnprocessable();
    }

    $this->withHeader('X-Forwarded-For', '198.51.100.200')
        ->postJson('/api/v1/auth/login', ['email' => 'fresh@example.com', 'password' => 'whatever-pass'])
        ->assertTooManyRequests();
});

it('logs out by revoking the token', function () {
    $user = User::factory()->create();
    $token = $user->createToken('dashboard')->plainTextToken;

    $this->withToken($token)->postJson('/api/v1/auth/logout')->assertNoContent();

    expect(PersonalAccessToken::count())->toBe(0);
});

it('rejects expired tokens', function () {
    $user = User::factory()->create();
    $token = $user->createToken('dashboard', ['*'], now()->subMinute())->plainTextToken;

    $this->withToken($token)->getJson('/api/v1/me')->assertUnauthorized();
});

it('requires authentication for the dashboard API', function () {
    $this->getJson('/api/v1/me')->assertUnauthorized();
});
