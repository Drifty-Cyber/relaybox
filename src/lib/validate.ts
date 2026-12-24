export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

/** Only same-site relative paths, so ?next= cannot send people elsewhere. */
/** Where to go after sign-in: an internal path, or the dashboard home. */
export const DASHBOARD_HOME = "/sources";

export function safeNextPath(next: unknown, fallback = DASHBOARD_HOME): string {
  if (typeof next !== "string" || !next.startsWith("/") || next.startsWith("//") || next.includes("\\")) {
    return fallback;
  }
  if (next.length > 200 || /[\u0000-\u001f\u007f]/.test(next)) {
    return fallback;
  }
  return next;
}

export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}

export function isIdempotencyKey(value: unknown): value is string {
  return typeof value === "string" && IDEMPOTENCY_KEY_PATTERN.test(value);
}
