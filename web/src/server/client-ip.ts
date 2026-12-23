import "server-only";
import { isIP } from "node:net";
import { config } from "./config";

/**
 * The caller's IP for per-IP rate limits. Forwarding headers are only trusted
 * when RELAYBOX_TRUST_PROXY=true, which is correct on Vercel because its edge
 * overwrites x-forwarded-for and x-real-ip. Otherwise every caller shares one
 * bucket ("untrusted"), which is strict but never spoofable; per-account limits
 * still apply.
 */
export function clientIp(headers: Headers): string {
  if (!config.trustProxy()) return "untrusted";

  const candidates = [headers.get("x-real-ip"), headers.get("x-forwarded-for")?.split(",")[0]];
  for (const candidate of candidates) {
    const ip = candidate?.trim() ?? "";
    if (isIP(ip)) return ip;
  }
  return "unknown";
}
