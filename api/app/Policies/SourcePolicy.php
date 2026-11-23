<?php

namespace App\Policies;

use App\Models\Source;
use App\Models\User;

class SourcePolicy
{
    public function view(User $user, Source $source): bool
    {
        return $source->user_id === $user->id;
    }

    public function update(User $user, Source $source): bool
    {
        return $source->user_id === $user->id;
    }

    public function delete(User $user, Source $source): bool
    {
        return $source->user_id === $user->id;
    }
}
