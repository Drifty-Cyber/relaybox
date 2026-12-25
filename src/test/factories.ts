import { encryptSecret, hashPassword, randomAlphanumeric, sha256Hex } from "@/server/crypto";
import { db, t } from "@/server/db";

/** Raw-SQL factories shared by all DB tests. They bypass the services on purpose. */

let counter = 0;
const next = () => ++counter;

let cachedHash: Promise<string> | null = null;
const passwordHash = () => (cachedHash ??= hashPassword("correct-horse-battery"));

export const TEST_PASSWORD = "correct-horse-battery";

export async function createUser(attrs: { email?: string; name?: string } = {}) {
  const n = next();
  const [user] = await db()<{ id: number; name: string; email: string }[]>`
    insert into ${t("users")} (name, email, password_hash)
    values (${attrs.name ?? `User ${n}`}, ${attrs.email ?? `user${n}@example.com`}, ${await passwordHash()})
    returning id, name, email`;
  const token = `rbx_${randomAlphanumeric(40)}`;
  await db()`insert into ${t("sessions")} (user_id, token_hash, expires_at)
    values (${user.id}, ${sha256Hex(token)}, ${new Date(Date.now() + 86_400_000)})`;
  return { user: { ...user, id: Number(user.id) }, token };
}

export async function createSource(
  userId: number,
  attrs: { provider?: "stripe" | "paystack" | "github"; secret?: string; name?: string } = {},
) {
  const [source] = await db()<{ id: string; ingest_token: string; provider: string }[]>`
    insert into ${t("sources")} (user_id, name, provider, ingest_token, signing_secret)
    values (${userId}, ${attrs.name ?? `Source ${next()}`}, ${attrs.provider ?? "stripe"}, ${randomAlphanumeric(40)},
            ${encryptSecret(attrs.secret ?? "whsec_test_secret")})
    returning id, ingest_token, provider`;
  return source;
}

export async function createDestination(
  sourceId: string,
  attrs: {
    url?: string;
    name?: string;
    event_types?: string[] | null;
    enabled?: boolean;
    max_attempts?: number;
    rate_limit_per_minute?: number;
    timeout_seconds?: number;
    secret?: string;
  } = {},
) {
  const secret = attrs.secret ?? `rbx_${"ab".repeat(32)}`;
  const [destination] = await db()<{ id: string }[]>`
    insert into ${t("destinations")} (source_id, name, url, event_types, signing_secret, enabled, max_attempts, rate_limit_per_minute, timeout_seconds)
    values (${sourceId}, ${attrs.name ?? `Destination ${next()}`}, ${attrs.url ?? "https://receiver.example.com/hooks"},
            ${attrs.event_types === undefined || attrs.event_types === null ? null : db().json(attrs.event_types)},
            ${encryptSecret(secret)}, ${attrs.enabled ?? true}, ${attrs.max_attempts ?? 8},
            ${attrs.rate_limit_per_minute ?? 120}, ${attrs.timeout_seconds ?? 10})
    returning id`;
  return { ...destination, secret };
}

/** Build a Request for calling a route handler directly. */
export function req(method: string, url: string, opts: { token?: string; body?: unknown; raw?: string | Buffer; headers?: Record<string, string> } = {}) {
  const headers = new Headers(opts.headers);
  if (opts.token) headers.set("authorization", `Bearer ${opts.token}`);
  let body: BodyInit | undefined;
  if (opts.raw !== undefined) body = typeof opts.raw === "string" ? opts.raw : new Uint8Array(opts.raw);
  else if (opts.body !== undefined) {
    headers.set("content-type", "application/json");
    body = JSON.stringify(opts.body);
  }
  return new Request(new URL(url, "http://localhost:3101"), { method, headers, body });
}

/** Route context for dynamic segments, as Next passes it. */
export const ctx = <P extends Record<string, string>>(params: P) => ({ params: Promise.resolve(params) });
