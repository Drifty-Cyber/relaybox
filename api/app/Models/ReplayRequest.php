<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class ReplayRequest extends Model
{
    protected $guarded = ['*'];

    protected function casts(): array
    {
        return ['response' => 'array'];
    }
}
