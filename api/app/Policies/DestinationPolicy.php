<?php

namespace App\Policies;

use App\Models\Destination;
use App\Models\User;

class DestinationPolicy
{
    public function view(User $user, Destination $destination): bool
    {
        return $destination->source->user_id === $user->id;
    }

    public function update(User $user, Destination $destination): bool
    {
        return $destination->source->user_id === $user->id;
    }

    public function delete(User $user, Destination $destination): bool
    {
        return $destination->source->user_id === $user->id;
    }
}
