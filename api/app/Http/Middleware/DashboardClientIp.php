<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * The dashboard calls the API from its server, so without help every login
 * would share the dashboard server's IP in the per-IP throttle. The dashboard
 * may name the browser's IP in X-Relaybox-Client-Ip, but only alongside the
 * shared dashboard key; anyone else's header is ignored and stripped.
 *
 * This is independent of TRUSTED_PROXIES, because hosted dashboards (Vercel)
 * have no fixed egress addresses to list.
 */
class DashboardClientIp
{
    public function handle(Request $request, Closure $next): Response
    {
        $claimed = $request->headers->get('X-Relaybox-Client-Ip');
        $presented = (string) $request->headers->get('X-Relaybox-Dashboard-Key', '');
        $key = (string) config('relaybox.dashboard_key');

        $request->headers->remove('X-Relaybox-Client-Ip');
        $request->headers->remove('X-Relaybox-Dashboard-Key');

        if ($claimed !== null
            && strlen($key) >= 32
            && hash_equals($key, $presented)
            && filter_var($claimed, FILTER_VALIDATE_IP) !== false) {
            // Behaves as if the browser connected directly: no proxy headers left to reinterpret.
            $request->server->set('REMOTE_ADDR', $claimed);
            $request->headers->remove('X-Forwarded-For');
            $request->headers->remove('Forwarded');
        }

        return $next($request);
    }
}
