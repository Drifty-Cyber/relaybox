<?php

use App\Delivery\BlockedDestination;
use App\Delivery\UrlGuard;
use Illuminate\Http\Middleware\TrustProxies;
use Illuminate\Support\Facades\DB;

const DASHBOARD_KEY = 'test-dashboard-key-0123456789abcdef0123';

function failLogin(string $email, array $headers = [])
{
    return test()->withHeaders($headers)->postJson('/api/v1/auth/login', ['email' => $email, 'password' => 'whatever-pass']);
}

describe('dashboard client IP', function () {
    beforeEach(fn () => config(['relaybox.dashboard_key' => DASHBOARD_KEY]));

    it('throttles per browser IP when the dashboard presents the key', function () {
        foreach (range(1, 25) as $i) {
            failLogin("user$i@example.com", ['X-Relaybox-Client-Ip' => "198.51.100.$i", 'X-Relaybox-Dashboard-Key' => DASHBOARD_KEY])
                ->assertUnprocessable();
        }

        // Twenty attempts from one claimed IP still hit the per-IP limit.
        foreach (range(1, 20) as $i) {
            failLogin("other$i@example.com", ['X-Relaybox-Client-Ip' => '203.0.113.50', 'X-Relaybox-Dashboard-Key' => DASHBOARD_KEY]);
        }
        failLogin('last@example.com', ['X-Relaybox-Client-Ip' => '203.0.113.50', 'X-Relaybox-Dashboard-Key' => DASHBOARD_KEY])
            ->assertTooManyRequests();
    });

    it('ignores a claimed IP without the key or with a wrong key', function (array $extra) {
        foreach (range(1, 20) as $i) {
            failLogin("user$i@example.com", ['X-Relaybox-Client-Ip' => "198.51.100.$i"] + $extra)->assertUnprocessable();
        }

        failLogin('fresh@example.com', ['X-Relaybox-Client-Ip' => '198.51.100.200'] + $extra)->assertTooManyRequests();
    })->with([
        'no key' => [[]],
        'wrong key' => [['X-Relaybox-Dashboard-Key' => 'not-the-key-not-the-key-not-the-key']],
    ]);

    it('is disabled when the configured key is too short', function () {
        config(['relaybox.dashboard_key' => 'short']);

        foreach (range(1, 20) as $i) {
            failLogin("user$i@example.com", ['X-Relaybox-Client-Ip' => "198.51.100.$i", 'X-Relaybox-Dashboard-Key' => 'short']);
        }

        failLogin('fresh@example.com', ['X-Relaybox-Client-Ip' => '198.51.100.200', 'X-Relaybox-Dashboard-Key' => 'short'])
            ->assertTooManyRequests();
    });
});

describe('trusted proxies', function () {
    it('reads TRUSTED_PROXIES through config so it survives config caching', function () {
        $_ENV['TRUSTED_PROXIES'] = $_SERVER['TRUSTED_PROXIES'] = '127.0.0.1';
        putenv('TRUSTED_PROXIES=127.0.0.1');

        try {
            $this->refreshApplication();
            expect(config('relaybox.trusted_proxies'))->toBe(['127.0.0.1']);

            // The load balancer at 127.0.0.1 forwards distinct clients: no shared per-IP bucket.
            foreach (range(1, 25) as $i) {
                failLogin("user$i@example.com", ['X-Forwarded-For' => "198.51.100.$i"])->assertUnprocessable();
            }
        } finally {
            $_ENV['TRUSTED_PROXIES'] = $_SERVER['TRUSTED_PROXIES'] = '';
            putenv('TRUSTED_PROXIES=');
            TrustProxies::at([]);
        }
    });
});

describe('schema', function () {
    it('creates the configured schema and never touches anything else', function () {
        config(['database.connections.pgsql.search_path' => 'relaybox_ci_schema']);

        $this->artisan('relay:ensure-schema')->assertSuccessful();
        $this->artisan('relay:ensure-schema')->assertSuccessful(); // idempotent

        expect(DB::selectOne("select count(*) as n from information_schema.schemata where schema_name = 'relaybox_ci_schema'")->n)->toBe(1);
    });

    it('refuses schema names that are not plain identifiers', function (string $path) {
        config(['database.connections.pgsql.search_path' => $path]);

        $this->artisan('relay:ensure-schema')->assertFailed();
    })->with(['Relaybox', 'x"; drop schema public; --', '1abc', '']);
});

describe('production SSRF', function () {
    it('refuses http and private targets in production even if the env allows them', function (string $url) {
        config(['relaybox.ssrf.allow_http' => true, 'relaybox.ssrf.allow_private' => true]);
        app()->detectEnvironment(fn () => 'production');

        try {
            app(UrlGuard::class)->check($url);
        } finally {
            app()->detectEnvironment(fn () => 'testing');
        }
    })->with(['http://93.184.216.34/', 'https://127.0.0.1/', 'https://10.0.0.1/'])->throws(BlockedDestination::class);
});

describe('CORS', function () {
    it('allows only configured dashboard origins and nothing by default', function () {
        $preflight = fn (string $origin) => $this->call('OPTIONS', '/api/v1/me', [], [], [], [
            'HTTP_ORIGIN' => $origin,
            'HTTP_ACCESS_CONTROL_REQUEST_METHOD' => 'GET',
        ]);

        expect($preflight('https://evil.example')->headers->get('Access-Control-Allow-Origin'))->toBeNull();

        config(['cors.allowed_origins' => ['https://relaybox.vercel.app']]);
        expect($preflight('https://relaybox.vercel.app')->headers->get('Access-Control-Allow-Origin'))->toBe('https://relaybox.vercel.app')
            // With one allowed origin the header is fixed, so a browser on another origin is refused.
            ->and($preflight('https://evil.example')->headers->get('Access-Control-Allow-Origin'))->not->toBe('https://evil.example');
    });
});
