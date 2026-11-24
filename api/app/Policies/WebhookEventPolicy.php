<?php

namespace App\Policies;

use App\Models\User;
use App\Models\WebhookEvent;

class WebhookEventPolicy
{
    public function view(User $user, WebhookEvent $event): bool
    {
        return $event->source->user_id === $user->id;
    }

    public function replay(User $user, WebhookEvent $event): bool
    {
        return $event->source->user_id === $user->id;
    }
}
