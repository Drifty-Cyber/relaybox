<?php

namespace App\Enums;

enum DeliveryKind: string
{
    case Initial = 'initial';
    case Replay = 'replay';
}
