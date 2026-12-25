import "server-only";
import { createHmac } from "node:crypto";
import { safeEqual } from "../crypto";

/**
 * `Relaybox-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "{t}.{body}">`.
 * Receivers recompute the HMAC with their destination secret, compare in
 * constant time and reject timestamps outside their tolerance window.
 */

function mac(secret: string, timestamp: string, body: string | Buffer): string {
  return createHmac("sha256", secret).update(`${timestamp}.`).update(body).digest("hex");
}

export function signatureHeader(secret: string, timestamp: number, body: string | Buffer): string {
  return `t=${timestamp},v1=${mac(secret, String(timestamp), body)}`;
}

/** Reference verifier, as a receiver would implement it. `now` is in unix seconds. */
export function verifySignature(
  header: string,
  body: string | Buffer,
  secret: string,
  now: number = Math.floor(Date.now() / 1000),
  tolerance = 300,
): boolean {
  const match = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/.exec(header);
  if (!match) return false;
  if (Math.abs(now - Number(match[1])) > tolerance) return false;
  return safeEqual(mac(secret, match[1], body), match[2]);
}
