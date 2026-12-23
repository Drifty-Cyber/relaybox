import "server-only";
import { config } from "./config";
import { safeEqual } from "./crypto";
import { HttpError } from "./http";

/**
 * Internal endpoints (pump, re-encrypt) take `Authorization: Bearer <RELAYBOX_CRON_SECRET>`.
 * Fails closed: if the configured secret is missing or shorter than 32 characters, nothing is accepted.
 */
export function requireCronSecret(request: Request): void {
  const secret = config.cronSecret();
  const header = request.headers.get("authorization") ?? "";
  const presented = /^Bearer\s+(\S+)$/i.exec(header)?.[1] ?? "";
  if (secret.length < 32 || !safeEqual(presented, secret)) throw new HttpError(401, "Unauthenticated.");
}
