import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as apiLogin } from "@/app/api/v1/auth/login/route";
import { POST as apiRegister } from "@/app/api/v1/auth/register/route";
import { db, t, useDatabase } from "@/test/db";
import { req } from "@/test/factories";
import { register, signIn } from "./actions";

const browser = vi.hoisted(() => ({ cookies: new Map<string, string>(), maxAge: 0 }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (name: string) => (browser.cookies.has(name) ? { value: browser.cookies.get(name) } : undefined),
    set: (name: string, value: string, options: { maxAge: number }) => {
      browser.cookies.set(name, value);
      browser.maxAge = options.maxAge;
    },
    delete: (name: string) => void browser.cookies.delete(name),
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));

useDatabase();
beforeEach(() => browser.cookies.clear());
afterEach(() => vi.unstubAllEnvs());

const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) data.set(name, value);
  return data;
};
const email = "ada@example.com";
const long = (length: number) => "Correct-horse-9 ".repeat(20).slice(0, length - 1) + "!";
const signUpForm = (password: string, confirmation = password) => register({}, form({ name: "Ada", email, password, password_confirmation: confirmation }));
const signInForm = (password: string) => signIn({}, form({ email, password }));
const viaApi = (password: string) => apiLogin(req("POST", "/api/v1/auth/login", { body: { email, password } }));

describe("passwords on the dashboard", () => {
  it.each([129, 200])("accepts one of %i characters that was set through the API", async (length) => {
    const password = long(length);
    const created = await apiRegister(req("POST", "/api/v1/auth/register", { body: { name: "Ada", email, password, password_confirmation: password } }));
    expect(created.status).toBe(201);
    await expect(signInForm(password)).rejects.toThrow("redirect /");
    expect(browser.cookies.size).toBe(1);
  });

  it("saves a long one whole, so it works in the API and its first 128 characters do not", async () => {
    const password = long(150);
    await expect(signUpForm(password)).rejects.toThrow("redirect /sources");
    expect((await viaApi(password)).status).toBe(200);
    expect((await viaApi(password.slice(0, 128))).status).toBe(422);
    expect((await signInForm(password.slice(0, 128))).error).toBeDefined();
  });

  it("keeps spaces at either end", async () => {
    await expect(signUpForm("  spaced out password ")).rejects.toThrow("redirect /sources");
    expect((await signInForm("spaced out password")).error).toBeDefined();
    await expect(signInForm("  spaced out password ")).rejects.toThrow("redirect /");
  });

  it("refuses more than 200 characters with a reason, and creates nothing", async () => {
    expect((await signUpForm(long(201))).fieldErrors?.password?.[0]).toMatch(/greater than 200/);
    expect((await signInForm(long(201))).fieldErrors?.password?.[0]).toMatch(/greater than 200/);
    expect(await db()`select 1 from ${t("users")}`).toHaveLength(0);
  });

  it("notices a confirmation that differs only after 128 characters", async () => {
    expect((await signUpForm(long(150), `${long(150).slice(0, -1)}?`)).fieldErrors?.password_confirmation).toEqual(["Passwords do not match."]);
  });
});

describe("the session cookie", () => {
  it.each([
    ["30", 30],
    ["", 7],
    ["0", 1],
    ["99999", 365],
  ])("lasts as long as the token inside it when RELAYBOX_SESSION_DAYS is '%s'", async (setting, days) => {
    vi.stubEnv("RELAYBOX_SESSION_DAYS", setting);
    await expect(signUpForm("a long enough password")).rejects.toThrow("redirect /sources");
    const [session] = await db()<{ expires_at: Date }[]>`select expires_at from ${t("sessions")}`;
    expect(browser.maxAge).toBe(days * 86_400);
    expect((session.expires_at.getTime() - Date.now()) / 86_400_000).toBeCloseTo(days, 1);
  });
});
