import "server-only";

/** Decode a JSON object body, or return null if it is not one. */
export function objectOrNull(body: Buffer | string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(body.toString());
    return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Accept only short, printable identifiers from provider payloads. */
export function cleanId(value: unknown): string | null {
  // Integers beyond 2^53 are rounded by JSON.parse, so two ids could collide: refuse them.
  const text = Number.isSafeInteger(value) ? String(value) : value;
  if (typeof text !== "string" || text.length > 200) return null;
  return /^[\x21-\x7E]+$/.test(text) ? text : null;
}
