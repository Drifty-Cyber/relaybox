<?php

namespace App\Console\Commands;

use App\Models\Destination;
use App\Models\Source;
use Illuminate\Console\Attributes\Description;
use Illuminate\Console\Attributes\Signature;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\Crypt;
use Illuminate\Support\Facades\DB;

/**
 * After rotating APP_KEY (old key in APP_PREVIOUS_KEYS), rewrite every stored
 * secret under the current key (ADR 0007).
 */
#[Signature('relay:reencrypt-secrets')]
#[Description('Re-encrypt provider and destination secrets with the current APP_KEY')]
class ReencryptSecrets extends Command
{
    public function handle(): int
    {
        $count = 0;

        foreach ([Source::class => 'sources', Destination::class => 'destinations'] as $model => $table) {
            $model::query()->select(['id', 'signing_secret'])->chunkById(200, function ($rows) use ($table, &$count) {
                foreach ($rows as $row) {
                    // Reading decrypts with the current or a previous key; writing uses the current key.
                    DB::table($table)->where('id', $row->id)->update([
                        'signing_secret' => Crypt::encryptString($row->signing_secret),
                    ]);
                    $count++;
                }
            });
        }

        $this->info("Re-encrypted $count secrets.");

        return self::SUCCESS;
    }
}
