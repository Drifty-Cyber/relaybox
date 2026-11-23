<?php

namespace Tests\Support;

use App\Delivery\DnsResolver;

/** Scripted DNS for tests, including answers that change between lookups. */
final class FakeDnsResolver implements DnsResolver
{
    /** @var array<string, list<list<string>>> */
    private array $answers = [];

    /** @var list<string> */
    public array $lookups = [];

    /** Each call to resolve($host) returns the next answer; the last one repeats. */
    public function set(string $host, array ...$answers): self
    {
        $this->answers[$host] = $answers;

        return $this;
    }

    public function resolve(string $host): array
    {
        $this->lookups[] = $host;
        $queue = $this->answers[$host] ?? [[]];
        $answer = count($queue) > 1 ? array_shift($queue) : $queue[0];
        $this->answers[$host] = $queue;

        return $answer;
    }
}
