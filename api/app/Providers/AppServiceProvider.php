<?php

namespace App\Providers;

use App\Delivery\Backoff;
use App\Delivery\CircuitBreaker;
use App\Delivery\DnsResolver;
use App\Delivery\HttpSender;
use App\Delivery\SystemDnsResolver;
use App\Delivery\UrlGuard;
use App\Models\WebhookEvent;
use Illuminate\Cache\RateLimiting\Limit;
use Illuminate\Http\Middleware\TrustProxies;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Facades\Route;
use Illuminate\Support\ServiceProvider;
use Illuminate\Support\Str;

class AppServiceProvider extends ServiceProvider
{
    public function register(): void
    {
        $this->app->bind(DnsResolver::class, SystemDnsResolver::class);

        $this->app->bind(Backoff::class, fn () => new Backoff(
            (int) config('relaybox.delivery.backoff_base_seconds'),
            (int) config('relaybox.delivery.backoff_cap_seconds'),
        ));

        $this->app->bind(CircuitBreaker::class, fn () => new CircuitBreaker(
            (int) config('relaybox.circuit.failure_threshold'),
            (int) config('relaybox.circuit.base_cooldown_seconds'),
            (int) config('relaybox.circuit.max_cooldown_seconds'),
            (int) config('relaybox.delivery.lease_grace_seconds'),
        ));

        $this->app->bind(HttpSender::class, fn () => new HttpSender((int) config('relaybox.delivery.response_excerpt_bytes')));

        $this->app->bind(UrlGuard::class, fn ($app) => new UrlGuard(
            $app->make(DnsResolver::class),
            // Production is https-only with no private targets, whatever the env says.
            (bool) config('relaybox.ssrf.allow_http') && ! $app->environment('production'),
            (bool) config('relaybox.ssrf.allow_private') && ! $app->environment('production'),
            config('relaybox.ssrf.allowed_ports'),
        ));
    }

    public function boot(): void
    {
        $this->configureRateLimits();

        // Read from config (not env) so it survives config:cache.
        TrustProxies::at(config('relaybox.trusted_proxies'));

        Route::model('event', WebhookEvent::class);
    }

    private function configureRateLimits(): void
    {
        RateLimiter::for('login', function (Request $request) {
            $email = Str::lower((string) $request->input('email'));

            return [
                // Per account, regardless of IP, so a botnet cannot spray one account.
                Limit::perMinute(5)->by('login:email:'.sha1($email)),
                Limit::perHour(30)->by('login:email-hour:'.sha1($email)),
                Limit::perMinute(20)->by('login:ip:'.$request->ip()),
            ];
        });

        RateLimiter::for('replay', fn (Request $request) => Limit::perMinute(30)->by('replay:'.$request->user()?->id));

        RateLimiter::for('register', fn (Request $request) => Limit::perHour(10)->by('register:'.$request->ip()));

        RateLimiter::for('api', fn (Request $request) => Limit::perMinute(300)->by('api:'.($request->user()?->id ?? $request->ip())));

        RateLimiter::for('ingest', function (Request $request) {
            $token = (string) $request->route('token');

            return [
                Limit::perMinute((int) config('relaybox.ingest.per_token_per_minute'))->by('ingest:token:'.sha1($token)),
                Limit::perMinute((int) config('relaybox.ingest.per_ip_per_minute'))->by('ingest:ip:'.$request->ip()),
            ];
        });
    }
}
