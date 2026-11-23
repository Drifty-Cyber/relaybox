<?php

namespace App\Providers;

use Illuminate\Cache\RateLimiting\Limit;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\ServiceProvider;
use Illuminate\Support\Str;

class AppServiceProvider extends ServiceProvider
{
    public function register(): void
    {
        //
    }

    public function boot(): void
    {
        $this->configureRateLimits();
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
