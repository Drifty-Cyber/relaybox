import "server-only";
import { createHash } from "node:crypto";
import { db, t, type Db } from "./db";
import { HttpError } from "./http";

export type Limit = { key: string; max: number; windowSeconds: number };
export type HitResult = { allowed: boolean; hits: number; retryAfter: number };

/**
 * Fixed-window counter in Postgres, shared by every serverless instance. The
 * increment is one atomic upsert, so concurrent requests cannot both take the
 * last slot. Keys are hashed so emails and IPs are not stored in clear.
 */
export async function hit(limit: Limit, now = new Date(), sql: Db = db()): Promise<HitResult> {
  const windowMs = limit.windowSeconds * 1000;
  const start = new Date(Math.floor(now.getTime() / windowMs) * windowMs);
  const expires = new Date(start.getTime() + windowMs);
  const key = createHash("sha256").update(limit.key).digest("hex");

  const [row] = await sql<{ hits: number }[]>`
    insert into ${t("rate_limits")} (key, window_start, hits, expires_at)
    values (${key}, ${start}, 1, ${expires})
    on conflict (key, window_start) do update set hits = ${t("rate_limits")}.hits + 1
    returning hits`;

  const retryAfter = Math.max(1, Math.ceil((expires.getTime() - now.getTime()) / 1000));
  return { allowed: row.hits <= limit.max, hits: row.hits, retryAfter };
}

/** Apply several limits; the first one exceeded throws 429 with Retry-After. */
export async function enforce(limits: Limit[], now = new Date()): Promise<void> {
  for (const limit of limits) {
    const result = await hit(limit, now);
    if (!result.allowed) {
      throw new HttpError(429, "Too Many Attempts.", { "Retry-After": String(result.retryAfter) });
    }
  }
}

export async function pruneRateLimits(now = new Date()): Promise<number> {
  const rows = await db()`delete from ${t("rate_limits")} where expires_at < ${now}`;
  return rows.count;
}
