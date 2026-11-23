<?php

namespace App\Enums;

enum Provider: string
{
    case Stripe = 'stripe';
    case Paystack = 'paystack';
    case GitHub = 'github';
}
