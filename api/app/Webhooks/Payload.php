<?php

namespace App\Webhooks;

final class Payload
{
    /**
     * Decode a JSON object body, or return null if it is not one.
     *
     * @return array<string, mixed>|null
     */
    public static function object(string $body): ?array
    {
        try {
            $decoded = json_decode($body, true, 64, JSON_THROW_ON_ERROR);
        } catch (\JsonException) {
            return null;
        }

        return is_array($decoded) && ! array_is_list($decoded) ? $decoded : null;
    }

    /** Accept only short, printable identifiers from provider payloads. */
    public static function cleanId(mixed $value): ?string
    {
        if (is_int($value)) {
            $value = (string) $value;
        }

        if (! is_string($value) || $value === '' || strlen($value) > 200) {
            return null;
        }

        return preg_match('/^[\x21-\x7E]+$/', $value) === 1 ? $value : null;
    }
}
