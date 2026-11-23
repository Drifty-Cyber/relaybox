<?php

use App\Delivery\BlockedDestination;
use App\Delivery\UrlGuard;
use Tests\Support\FakeDnsResolver;

function guard(?FakeDnsResolver $dns = null, bool $allowHttp = false, bool $allowPrivate = false): UrlGuard
{
    return new UrlGuard($dns ?? new FakeDnsResolver, $allowHttp, $allowPrivate, [80, 443, 8080, 8443]);
}

it('allows a public https host and returns the checked IP to pin', function () {
    $dns = (new FakeDnsResolver)->set('hooks.example.com', ['93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946']);

    $target = guard($dns)->check('https://hooks.example.com/in?x=1');

    expect($target->ip)->toBe('93.184.216.34')
        ->and($target->port)->toBe(443)
        ->and($target->curlResolve())->toBe('hooks.example.com:443:93.184.216.34');
});

it('blocks private, loopback, link-local and reserved IPv4 literals', function (string $ip) {
    guard()->check("https://$ip/hook");
})->with([
    '127.0.0.1', '127.255.255.254', '10.0.0.5', '172.16.0.1', '172.31.255.255', '192.168.1.1',
    '169.254.169.254', '100.64.0.1', '0.0.0.0', '192.0.0.1', '192.0.2.10', '198.18.0.1',
    '198.51.100.7', '203.0.113.9', '224.0.0.1', '240.0.0.1', '255.255.255.255',
])->throws(BlockedDestination::class);

it('blocks private and special IPv6 literals, including IPv4-mapped and NAT64', function (string $ip) {
    guard()->check("https://[$ip]/hook");
})->with([
    '::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1', 'ff02::1', '2001:db8::1',
    '::ffff:127.0.0.1', '::ffff:169.254.169.254', '::ffff:10.0.0.1', '64:ff9b::a9fe:a9fe', '::127.0.0.1',
])->throws(BlockedDestination::class);

it('blocks numeric host forms that some resolvers treat as IPs', function (string $host) {
    guard()->check("https://$host/hook");
})->with(['2130706433', '0x7f000001', '0177.0.0.1', '127.1', '0x7f.0.0.1', 'example.123'])
    ->throws(BlockedDestination::class);

it('blocks a hostname if any resolved address is private', function () {
    $dns = (new FakeDnsResolver)->set('mixed.example.com', ['93.184.216.34', '10.0.0.8']);

    guard($dns)->check('https://mixed.example.com/');
})->throws(BlockedDestination::class, 'private or reserved');

it('blocks hostnames that resolve to loopback, like localhost tricks', function () {
    $dns = (new FakeDnsResolver)->set('localtest.me', ['127.0.0.1']);

    guard($dns)->check('https://localtest.me/');
})->throws(BlockedDestination::class);

it('blocks unresolvable hosts', function () {
    guard(new FakeDnsResolver)->check('https://nowhere.invalid/');
})->throws(BlockedDestination::class, 'does not resolve');

it('refuses non-https schemes unless http is enabled', function (string $url) {
    guard()->check($url);
})->with(['http://hooks.example.com/', 'ftp://hooks.example.com/', 'file:///etc/passwd', 'gopher://x.example.com/', 'javascript:alert(1)'])
    ->throws(BlockedDestination::class);

it('allows http when configured', function () {
    $dns = (new FakeDnsResolver)->set('hooks.example.com', ['93.184.216.34']);

    expect(guard($dns, allowHttp: true)->check('http://hooks.example.com/')->port)->toBe(80);
});

it('refuses credentials, odd ports and control characters', function (string $url) {
    $dns = (new FakeDnsResolver)->set('hooks.example.com', ['93.184.216.34']);
    guard($dns)->check($url);
})->with([
    'https://user:pass@hooks.example.com/',
    'https://hooks.example.com:22/',
    'https://hooks.example.com:6379/',
    "https://hooks.example.com/\r\nHost: evil",
    'https://hooks.example.com\\@127.0.0.1/',
])->throws(BlockedDestination::class);

it('allows private targets only when explicitly enabled for local development', function () {
    $dns = (new FakeDnsResolver)->set('localhost', ['127.0.0.1']);

    expect(guard($dns, allowHttp: true, allowPrivate: true)->check('http://localhost:8080/')->ip)->toBe('127.0.0.1');
});

it('classifies public addresses correctly', function () {
    expect(UrlGuard::isPublic('8.8.8.8'))->toBeTrue()
        ->and(UrlGuard::isPublic('2606:4700:4700::1111'))->toBeTrue()
        ->and(UrlGuard::isPublic('::ffff:8.8.8.8'))->toBeTrue()
        ->and(UrlGuard::isPublic('not-an-ip'))->toBeFalse();
});
