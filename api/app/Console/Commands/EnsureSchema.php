<?php

namespace App\Console\Commands;

use Illuminate\Console\Attributes\Description;
use Illuminate\Console\Attributes\Signature;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;

/**
 * Creates the PostgreSQL schema named in DB_SEARCH_PATH if it is missing,
 * so Relaybox can share a database with other apps without touching their
 * tables. Only ever creates; never drops or alters anything.
 */
#[Signature('relay:ensure-schema')]
#[Description('Create the schema from DB_SEARCH_PATH if it does not exist')]
class EnsureSchema extends Command
{
    public function handle(): int
    {
        $searchPath = config('database.connections.pgsql.search_path', 'public');
        $schema = trim(explode(',', is_array($searchPath) ? implode(',', $searchPath) : (string) $searchPath)[0]);

        // An identifier, not a value: allow only a plain lower-case name.
        if (preg_match('/^[a-z_][a-z0-9_]{0,62}$/', $schema) !== 1) {
            $this->error('DB_SEARCH_PATH must start with a plain schema name ([a-z_][a-z0-9_]*).');

            return self::FAILURE;
        }

        if ($schema === 'public') {
            $this->info('Using the public schema; nothing to create.');

            return self::SUCCESS;
        }

        DB::connection('pgsql')->statement('create schema if not exists "'.$schema.'"');
        $this->info("Schema \"$schema\" is ready.");

        return self::SUCCESS;
    }
}
