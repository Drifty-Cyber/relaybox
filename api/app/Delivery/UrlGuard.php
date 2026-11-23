<?php

namespace App\Delivery;

/**
 * SSRF guard for destination URLs (ADR 0004). Returns the exact address that
 * passed the check so the HTTP client can connect to it and nothing else.
 */
class UrlGuard
{
    /** Ranges that are never a legitimate webhook receiver. */
    private const BLOCKED_CIDRS = [
        '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
        '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24', '192.168.0.0/16',
        '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/4', '240.0.0.0/4',
        '::/128', '::1/128', '::/96', '64:ff9b::/96', '64:ff9b:1::/48', '100::/64', '2001::/23',
        '2001:db8::/32', '2002::/16', 'fc00::/7', 'fe80::/10', 'fec0::/10', 'ff00::/8',
    ];

    /**
     * @param  list<int>  $allowedPorts
     */
    public function __construct(
        private readonly DnsResolver $dns,
        private readonly bool $allowHttp,
        private readonly bool $allowPrivate,
        private readonly array $allowedPorts,
    ) {}

    /** @throws BlockedDestination */
    public function check(string $url): ResolvedTarget
    {
        if (strlen($url) > 2048 || preg_match('/[\x00-\x20\x7F\\\\]/', $url) === 1) {
            throw new BlockedDestination('URL contains invalid characters.');
        }

        $parts = parse_url($url);
        if ($parts === false || ! isset($parts['scheme'], $parts['host'])) {
            throw new BlockedDestination('URL must be absolute.');
        }

        $scheme = strtolower($parts['scheme']);
        if ($scheme !== 'https' && ! ($scheme === 'http' && $this->allowHttp)) {
            throw new BlockedDestination($this->allowHttp ? 'Only http and https are allowed.' : 'Only https is allowed.');
        }

        if (isset($parts['user']) || isset($parts['pass'])) {
            throw new BlockedDestination('Credentials in the URL are not allowed.');
        }

        $port = $parts['port'] ?? ($scheme === 'https' ? 443 : 80);
        if (! in_array($port, $this->allowedPorts, true)) {
            throw new BlockedDestination('Port is not allowed.');
        }

        $host = strtolower(rtrim($parts['host'], '.'));
        $isV6Literal = str_starts_with($host, '[') && str_ends_with($host, ']');
        $host = $isV6Literal ? substr($host, 1, -1) : $host;

        if ($host === '') {
            throw new BlockedDestination('URL must have a host.');
        }

        if (filter_var($host, FILTER_VALIDATE_IP) !== false) {
            $ips = [$host];
        } else {
            if (preg_match('/^[a-z0-9.-]+$/', $host) !== 1) {
                throw new BlockedDestination('Host name is not valid.');
            }

            // Numeric or hex final labels (2130706433, 127.1, 0x7f000001, 0177.0.0.1)
            // are IP forms some resolvers accept. No real TLD looks like this.
            $labels = explode('.', $host);
            $last = end($labels);
            if (ctype_digit($last) || str_starts_with($last, '0x')) {
                throw new BlockedDestination('Ambiguous numeric host.');
            }

            $ips = $this->dns->resolve($host);
            if ($ips === []) {
                throw new BlockedDestination('Host does not resolve.');
            }
        }

        if (! $this->allowPrivate) {
            foreach ($ips as $ip) {
                if (! self::isPublic($ip)) {
                    throw new BlockedDestination('Host resolves to a private or reserved address.');
                }
            }
        }

        // Prefer IPv4 for predictability on hosts without IPv6 egress.
        $v4 = array_values(array_filter($ips, fn (string $ip) => ! str_contains($ip, ':')));

        return new ResolvedTarget($url, $host, $port, $v4[0] ?? $ips[0]);
    }

    public static function isPublic(string $ip): bool
    {
        if (filter_var($ip, FILTER_VALIDATE_IP) === false) {
            return false;
        }

        // IPv4-mapped IPv6 (::ffff:a.b.c.d): judge the embedded IPv4 address.
        $packed = inet_pton($ip);
        if (strlen($packed) === 16 && str_starts_with($packed, str_repeat("\0", 10)."\xff\xff")) {
            return self::isPublic((string) inet_ntop(substr($packed, 12)));
        }

        if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) === false) {
            return false;
        }

        foreach (self::BLOCKED_CIDRS as $cidr) {
            if (self::inCidr($packed, $cidr)) {
                return false;
            }
        }

        return true;
    }

    private static function inCidr(string $packed, string $cidr): bool
    {
        [$net, $bits] = explode('/', $cidr);
        $netPacked = inet_pton($net);
        if (strlen($netPacked) !== strlen($packed)) {
            return false;
        }

        $bits = (int) $bits;
        $bytes = intdiv($bits, 8);
        if (substr($packed, 0, $bytes) !== substr($netPacked, 0, $bytes)) {
            return false;
        }

        $rest = $bits % 8;
        if ($rest === 0) {
            return true;
        }

        $mask = (0xFF << (8 - $rest)) & 0xFF;

        return (ord($packed[$bytes]) & $mask) === (ord($netPacked[$bytes]) & $mask);
    }
}
