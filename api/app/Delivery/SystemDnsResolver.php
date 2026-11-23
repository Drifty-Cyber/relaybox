<?php

namespace App\Delivery;

final class SystemDnsResolver implements DnsResolver
{
    public function resolve(string $host): array
    {
        $ips = [];

        // DNS records (A and AAAA).
        $records = @dns_get_record($host, DNS_A | DNS_AAAA);
        foreach (is_array($records) ? $records : [] as $record) {
            if (isset($record['ip'])) {
                $ips[] = $record['ip'];
            }
            if (isset($record['ipv6'])) {
                $ips[] = $record['ipv6'];
            }
        }

        // The system resolver as well (hosts file, search domains), so an
        // address only it would return is still checked.
        $v4 = @gethostbynamel($host);
        foreach (is_array($v4) ? $v4 : [] as $ip) {
            $ips[] = $ip;
        }

        return array_values(array_unique($ips));
    }
}
