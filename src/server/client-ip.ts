import "server-only";
import { isIP } from "node:net";
import { config } from "./config";

/**
 * The caller's IP for per-IP rate limits. Forwarding headers are only trusted
 * when RELAYBOX_TRUST_PROXY=true, which is correct on Vercel because its edge
 * overwrites x-forwarded-for and x-real-ip. Otherwise the IP is unknown (null)
 * and per-IP limits are skipped rather than putting every caller in one bucket
 * that a single flooder could exhaust; per-account and per-token limits still apply.
 */
export function clientIp(headers: Headers): string | null {
  if (!config.trustProxy()) return null;

  const candidates = [headers.get("x-real-ip"), headers.get("x-forwarded-for")?.split(",")[0]];
  for (const candidate of candidates) {
    const ip = candidate?.trim() ?? "";
    if (isIP(ip)) return ip;
  }
  return null;
}
