import "server-only";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { config } from "../config";
import { cleanId, objectOrNull } from "./payload";

/**
 * Provider signature checks over the raw request bytes (ADR 0002). `headers`
 * has lower-cased names. The InvalidSignature message is for logs only.
 */

export class InvalidSignature extends Error {}

export type Provider = "stripe" | "paystack" | "github";
export type VerifiedEvent = {
  providerEventId: string;
  eventType: string;
  /** Key an older release stored this event under. A match counts only if the stored body is identical too. */
  legacyEventId?: string;
};
export type Verifier = (body: Buffer, headers: Record<string, string>, secret: string) => VerifiedEvent;

/** Constant-time comparison of a hex signature (already checked for shape) with the expected digest. */
function matches(expected: Buffer, hex: string): boolean {
  const given = Buffer.from(hex, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** `Stripe-Signature: t=<unix>,v1=<hex>[,v1=<hex>...]`, HMAC-SHA256 over "{t}.{body}". */
export const verifyStripe: Verifier = (body, headers, secret) => {
  let timestamp: number | null = null;
  const signatures: string[] = [];

  for (const part of (headers["stripe-signature"] ?? "").split(",")) {
    const [key, ...rest] = part.trim().split("=");
    const value = rest.join("=");
    if (key === "t" && /^[0-9]{1,12}$/.test(value)) timestamp = Number(value);
    else if (key === "v1" && /^[0-9a-f]{64}$/.test(value)) signatures.push(value);
  }

  if (timestamp === null || signatures.length === 0) {
    throw new InvalidSignature("stripe: malformed signature header");
  }
  if (Math.abs(Math.floor(Date.now() / 1000) - timestamp) > config.ingest.stripeToleranceSeconds()) {
    throw new InvalidSignature("stripe: timestamp outside tolerance");
  }

  const expected = createHmac("sha256", secret).update(`${timestamp}.`).update(body).digest();
  let matched = false;
  for (const signature of signatures) {
    // No early exit, so timing does not reveal which candidate matched.
    matched = matches(expected, signature) || matched;
  }
  if (!matched) throw new InvalidSignature("stripe: signature mismatch");

  const payload = objectOrNull(body);
  const id = cleanId(payload?.id);
  if (id === null) throw new InvalidSignature("stripe: payload has no event id");

  return { providerEventId: id, eventType: cleanId(payload?.type) ?? "unknown" };
};

/**
 * `x-paystack-signature` is the hex HMAC-SHA512 of the raw body. Paystack sends
 * no event ID, and "{event}:{data.id}" alone is not one: two updates of the same
 * object share it. The key therefore includes a hash of the signed bytes, so only
 * an identical redelivery is a duplicate and a real event is never dropped.
 */
export const verifyPaystack: Verifier = (body, headers, secret) => {
  const signature = (headers["x-paystack-signature"] ?? "").toLowerCase();
  if (!/^[0-9a-f]{128}$/.test(signature)) {
    throw new InvalidSignature("paystack: malformed signature header");
  }
  if (!matches(createHmac("sha512", secret).update(body).digest(), signature)) {
    throw new InvalidSignature("paystack: signature mismatch");
  }

  const payload = objectOrNull(body);
  const type = cleanId(payload?.event);
  const data = payload?.data;
  const dataId = cleanId(data !== null && typeof data === "object" ? (data as Record<string, unknown>).id : null);

  const hash = `sha256:${createHash("sha256").update(body).digest("hex")}`;
  if (type === null || dataId === null) return { providerEventId: hash, eventType: type ?? "unknown" };

  const object = `${type}:${dataId}`;
  return { providerEventId: `${object}:${hash}`, eventType: type, legacyEventId: object };
};

/**
 * `X-Hub-Signature-256: sha256=<hex>`, HMAC-SHA256 of the raw body. The dedupe
 * key is `X-GitHub-Delivery`, which GitHub keeps when it redelivers.
 */
export const verifyGitHub: Verifier = (body, headers, secret) => {
  const match = /^sha256=([0-9a-f]{64})$/.exec(headers["x-hub-signature-256"] ?? "");
  if (!match) throw new InvalidSignature("github: malformed signature header");
  if (!matches(createHmac("sha256", secret).update(body).digest(), match[1])) {
    throw new InvalidSignature("github: signature mismatch");
  }

  const delivery = cleanId(headers["x-github-delivery"]);
  if (delivery === null) throw new InvalidSignature("github: missing delivery id");

  const type = cleanId(headers["x-github-event"]) ?? "unknown";
  const action = cleanId(objectOrNull(body)?.action);

  return { providerEventId: delivery, eventType: action !== null ? `${type}.${action}` : type };
};

export const verifiers: Record<Provider, Verifier> = {
  stripe: verifyStripe,
  paystack: verifyPaystack,
  github: verifyGitHub,
};
