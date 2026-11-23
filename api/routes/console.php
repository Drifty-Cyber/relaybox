<?php

use Illuminate\Support\Facades\Schedule;

// Safety net for at-least-once delivery: due retries and expired leases.
Schedule::command('relay:pump')->everyMinute()->withoutOverlapping();
