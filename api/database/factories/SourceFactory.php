<?php

namespace Database\Factories;

use App\Enums\Provider;
use App\Models\Source;
use App\Models\User;
use Illuminate\Database\Eloquent\Factories\Factory;

/**
 * @extends Factory<Source>
 */
class SourceFactory extends Factory
{
    public function definition(): array
    {
        return [
            'user_id' => User::factory(),
            'name' => fake()->words(2, true),
            'provider' => Provider::Stripe,
            'signing_secret' => 'whsec_'.bin2hex(random_bytes(16)),
        ];
    }

    public function provider(Provider $provider): static
    {
        return $this->state(fn () => ['provider' => $provider]);
    }
}
