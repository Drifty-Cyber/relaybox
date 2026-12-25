import "server-only";
import { hit } from "../rate-limit";

/**
 * Requests-per-minute cap per destination (ADR 0005), counted in Postgres so
 * it holds across every instance. Returns null when a slot was taken,
 * otherwise the number of seconds to wait.
 */
export async function acquireSlot(
  destination: { id: string; rateLimitPerMinute: number },
  now = new Date(),
): Promise<number | null> {
  const result = await hit({ key: `dest:${destination.id}`, max: destination.rateLimitPerMinute, windowSeconds: 60 }, now);
  return result.allowed ? null : result.retryAfter;
}
