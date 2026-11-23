<?php

namespace Database\Factories;

use App\Models\Destination;
use App\Models\Source;
use Illuminate\Database\Eloquent\Factories\Factory;

/**
 * @extends Factory<Destination>
 */
class DestinationFactory extends Factory
{
    public function definition(): array
    {
        return [
            'source_id' => Source::factory(),
            'name' => fake()->words(2, true),
            'url' => 'https://receiver.example.com/hooks',
            'event_types' => null,
            'enabled' => true,
        ];
    }
}
