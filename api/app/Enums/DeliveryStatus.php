<?php

namespace App\Enums;

enum DeliveryStatus: string
{
    case Pending = 'pending';
    case InFlight = 'in_flight';
    case Delivered = 'delivered';
    case Dead = 'dead';
}
