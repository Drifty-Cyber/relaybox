<?php

namespace App\Policies;

use App\Models\Delivery;
use App\Models\User;

class DeliveryPolicy
{
    public function view(User $user, Delivery $delivery): bool
    {
        return $delivery->destination->source->user_id === $user->id;
    }

    public function retry(User $user, Delivery $delivery): bool
    {
        return $this->view($user, $delivery);
    }
}
