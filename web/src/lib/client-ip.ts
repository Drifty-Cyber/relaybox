import { isIP } from "node:net";

type Env = Record<string, string | undefined>;

/**
 * Headers that tell the API which browser IP a login or registration came
 * from, so its per-IP throttle sees real clients instead of this server.
 *
 * `X-Forwarded-For` can be set by anyone, so it is only trusted when this app
 * runs behind a proxy that overwrites it (Vercel does), which the operator
 * declares with RELAYBOX_TRUST_PROXY=true. The API only honours the client IP
 * when the shared dashboard key matches, so a direct caller cannot spoof it.
 */
export function clientIpHeaders(forwardedFor: string | null, env: Env = process.env): Record<string, string> | undefined {
  const key = env.RELAYBOX_DASHBOARD_KEY ?? "";
  if (env.RELAYBOX_TRUST_PROXY !== "true" || key.length < 32) return undefined;

  const first = forwardedFor?.split(",")[0]?.trim() ?? "";
  if (!isIP(first)) return undefined;

  return { "X-Relaybox-Client-Ip": first, "X-Relaybox-Dashboard-Key": key };
}
