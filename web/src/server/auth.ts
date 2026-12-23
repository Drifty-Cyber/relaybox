import "server-only";
import { config } from "./config";
import { dummyPasswordHash, hashPassword, randomAlphanumeric, sha256Hex, verifyPassword } from "./crypto";
import { db, t } from "./db";
import { HttpError, ValidationError } from "./http";
import { enforce } from "./rate-limit";
import { Validator } from "./validation";

export type User = { id: number; name: string; email: string };

/** Session tokens: "rbx_" + 40 CSPRNG characters; only the SHA-256 is stored. */
async function issueSession(userId: number, now = new Date()): Promise<string> {
  const token = `rbx_${randomAlphanumeric(40)}`;
  const expires = new Date(now.getTime() + config.sessionDays() * 86_400_000);
  await db()`insert into ${t("sessions")} (user_id, token_hash, expires_at) values (${userId}, ${sha256Hex(token)}, ${expires})`;
  return token;
}

export function userPayload(user: User): User {
  return { id: Number(user.id), name: user.name, email: user.email };
}

export async function register(input: Record<string, unknown>, ip: string | null): Promise<{ token: string; user: User }> {
  // Per IP when the IP is trustworthy; otherwise a generous global cap so sign-up cannot be flooded.
  await enforce([ip ? { key: `register:ip:${ip}`, max: 10, windowSeconds: 3600 } : { key: "register:global", max: 100, windowSeconds: 3600 }]);

  const v = new Validator(input);
  const name = v.string("name", { required: true, max: 100 });
  const email = v.email("email");
  const password = v.string("password", { required: true, min: 10, max: 200, trim: false });
  const confirmation = input.password_confirmation;
  if (password !== undefined && confirmation !== password) v.fail("password", "The password field confirmation does not match.");
  v.validate();

  const passwordHash = await hashPassword(password!);
  const [user] = await db()<User[]>`
    insert into ${t("users")} (name, email, password_hash) values (${name!}, ${email!}, ${passwordHash})
    on conflict (email) do nothing
    returning id, name, email`;
  if (!user) throw ValidationError.field("email", "The email has already been taken.");

  return { token: await issueSession(user.id), user: userPayload(user) };
}

export async function login(input: Record<string, unknown>, ip: string | null): Promise<{ token: string; user: User }> {
  const email = typeof input.email === "string" ? input.email.trim().toLowerCase().slice(0, 254) : "";

  // IP first, so a blocked IP cannot keep burning a victim's counters. A tight limit per account
  // and IP stops guessing; a higher account-wide cap stops a botnet spraying one account,
  // while being hard enough to hit that it is a poor tool for locking the owner out.
  await enforce([
    ...(ip ? [{ key: `login:ip:${ip}`, max: 20, windowSeconds: 60 }] : []),
    { key: `login:email-ip:${email}:${ip ?? "unknown"}`, max: 5, windowSeconds: 60 },
    { key: `login:email:${email}`, max: 30, windowSeconds: 60 },
    { key: `login:email-hour:${email}`, max: 200, windowSeconds: 3600 },
  ]);

  const v = new Validator(input);
  v.email("email");
  const password = v.string("password", { required: true, max: 200, trim: false });
  v.validate();

  const [user] = await db()<(User & { password_hash: string })[]>`
    select id, name, email, password_hash from ${t("users")} where email = ${email}`;

  // Always verify a hash so timing does not reveal whether the email exists.
  const ok = await verifyPassword(password!, user?.password_hash ?? (await dummyPasswordHash()));
  if (!ok || !user) throw ValidationError.field("email", "These credentials do not match our records.");

  return { token: await issueSession(user.id), user: userPayload(user) };
}

export async function logout(token: string): Promise<void> {
  await db()`delete from ${t("sessions")} where token_hash = ${sha256Hex(token)}`;
}

/** The user behind a session token, or null if unknown or expired. */
export async function userFromToken(token: string | null | undefined, now = new Date()): Promise<User | null> {
  if (!token || !/^rbx_[A-Za-z0-9]{40}$/.test(token)) return null;
  const [row] = await db()<User[]>`
    update ${t("sessions")} s set last_used_at = ${now}
    from ${t("users")} u
    where s.token_hash = ${sha256Hex(token)} and s.expires_at > ${now} and u.id = s.user_id
    returning u.id, u.name, u.email`;
  return row ? userPayload(row) : null;
}

export function bearerToken(request: Request): string | null {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  return match ? match[1] : null;
}

/** For /api/v1 route handlers: Bearer token only; cookies are ignored so there is no CSRF surface. */
export async function requireUser(request: Request): Promise<User> {
  const user = await userFromToken(bearerToken(request));
  if (!user) throw new HttpError(401, "Unauthenticated.");
  // Laravel's throttle:api: 300 requests per minute per user, shared across instances.
  await enforce([{ key: `api:user:${user.id}`, max: 300, windowSeconds: 60 }]);
  return user;
}

export async function pruneSessions(now = new Date()): Promise<number> {
  return (await db()`delete from ${t("sessions")} where expires_at < ${now}`).count;
}
