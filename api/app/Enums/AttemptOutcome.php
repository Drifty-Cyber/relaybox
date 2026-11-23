<?php

namespace App\Enums;

enum AttemptOutcome: string
{
    case Success = 'success';
    case HttpError = 'http_error';
    case NetworkError = 'network_error';
    case Timeout = 'timeout';
    case Blocked = 'blocked';
}
