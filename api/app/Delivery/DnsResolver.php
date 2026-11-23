<?php

namespace App\Delivery;

interface DnsResolver
{
    /**
     * Resolve a hostname to every A and AAAA address.
     *
     * @return list<string>
     */
    public function resolve(string $host): array;
}
