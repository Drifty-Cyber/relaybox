import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { POST as logout } from "@/app/api/v1/auth/logout/route";
import { POST as register } from "@/app/api/v1/auth/register/route";
import { GET as me } from "@/app/api/v1/me/route";
import { db, t, useDatabase } from "@/test/db";
import { createUser, req, TEST_PASSWORD } from "@/test/factories";

 
useDatabase();

beforeEach(() => {
  // Freeze the clock just inside a rate-limit window so the counts cannot straddle two.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000 + 1000));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const signUp = (body: Record<string, unknown>, headers: Record<string, string> = {}) =>
  register(req("POST", "/api/v1/auth/register", { body, headers }));
const signIn = (email: string, password: string, headers: Record<string, string> = {}) =>
  login(req("POST", "/api/v1/auth/login", { body: { email, password }, headers }));
const whoAmI = (token?: string) => me(req("GET", "/api/v1/me", { token }));

const newAccount = {
  name: "Ada",
  email: "Ada@Example.com",
  password: TEST_PASSWORD,
  password_confirmation: TEST_PASSWORD,
};

describe("register", () => {
  it("registers a user and returns a working token", async () => {
    const response = await signUp(newAccount);
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.user.email).toBe("ada@example.com");
    expect(JSON.stringify(body)).not.toContain("password");

    const profile = await whoAmI(body.token);
    expect(profile.status).toBe(200);
    expect((await profile.json()).data.name).toBe("Ada");
  });

  it("rejects weak passwords and duplicate emails", async () => {
    await createUser({ email: "taken@example.com" });
    const weak = await signUp({ name: "X", email: "new@example.com", password: "short", password_confirmation: "short" });
    expect(weak.status).toBe(422);
    expect((await weak.json()).errors).toHaveProperty("password");

    const duplicate = await signUp({ ...newAccount, email: "Taken@example.com" });
    expect(duplicate.status).toBe(422);
    expect((await duplicate.json()).errors).toHaveProperty("email");
  });

  it("is throttled per IP", async () => {
    for (let i = 0; i < 10; i++) await signUp({}, { "x-real-ip": "203.0.113.9" });
    expect((await signUp(newAccount, { "x-real-ip": "203.0.113.9" })).status).toBe(429);
  });
});

describe("login", () => {
  it("accepts good credentials and rejects bad ones without saying which part was wrong", async () => {
    await createUser({ email: "ada@example.com" });

    const good = await signIn("ada@example.com", TEST_PASSWORD);
    expect(good.status).toBe(200);
    const body = await good.json();
    expect(body.token).toMatch(/^rbx_/);
    expect(body.user).toMatchObject({ email: "ada@example.com" });

    const wrongPassword = await signIn("ada@example.com", "nope-nope-nope");
    const unknownEmail = await signIn("ghost@example.com", "nope-nope-nope");
    expect([wrongPassword.status, unknownEmail.status]).toEqual([422, 422]);
    expect(await wrongPassword.json()).toEqual(await unknownEmail.json());
  });

  it("throttles per account even across IPs", async () => {
    await createUser({ email: "ada@example.com" });
    for (let i = 1; i <= 5; i++) {
      expect((await signIn("ada@example.com", `wrong-password-${i}`, { "x-real-ip": `203.0.113.${i}` })).status).toBe(422);
    }
    const sixth = await signIn("ada@example.com", TEST_PASSWORD, { "x-real-ip": "198.51.100.77" });
    expect(sixth.status).toBe(429);
    expect(Number(sixth.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("throttles per IP across accounts", async () => {
    const headers = { "x-real-ip": "203.0.113.5" };
    for (let i = 1; i <= 20; i++) expect((await signIn(`user${i}@example.com`, "whatever-pass", headers)).status).toBe(422);
    expect((await signIn("another@example.com", "whatever-pass", headers)).status).toBe(429);
  });

  it("ignores spoofed forwarding headers when the proxy is not trusted", async () => {
    vi.stubEnv("RELAYBOX_TRUST_PROXY", "false");
    const spoof = (i: number) => ({ "x-real-ip": `198.51.100.${i}`, "x-forwarded-for": `198.51.100.${i}` });
    for (let i = 1; i <= 20; i++) expect((await signIn(`user${i}@example.com`, "whatever-pass", spoof(i))).status).toBe(422);
    expect((await signIn("fresh@example.com", "whatever-pass", spoof(200))).status).toBe(429);
  });
});

describe("sessions", () => {
  it("logs out by revoking the token", async () => {
    const { token } = await createUser();
    const response = await logout(req("POST", "/api/v1/auth/logout", { token }));
    expect(response.status).toBe(204);

    const [{ count }] = await db()<{ count: number }[]>`select count(*)::int as count from ${t("sessions")}`;
    expect(count).toBe(0);
    expect((await whoAmI(token)).status).toBe(401);
  });

  it("rejects expired sessions", async () => {
    const { token } = await createUser();
    await db()`update ${t("sessions")} set expires_at = ${new Date(Date.now() - 60_000)}`;
    expect((await whoAmI(token)).status).toBe(401);
  });

  it("requires authentication", async () => {
    expect((await whoAmI()).status).toBe(401);
    expect((await whoAmI(`rbx_${"a".repeat(40)}`)).status).toBe(401);
    expect((await logout(req("POST", "/api/v1/auth/logout"))).status).toBe(401);
  });
});
