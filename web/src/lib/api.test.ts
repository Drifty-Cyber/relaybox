import { describe, expect, it } from "vitest";
import { useDatabase } from "@/test/db";
import { createSource, createUser } from "@/test/factories";
import { ApiError, auth, destinations, sources } from "./api";

useDatabase();

describe("dashboard data layer", () => {
  it("resolves the user from the session token and returns API-shaped resources", async () => {
    const { user, token } = await createUser();
    await createSource(user.id, { name: "Stripe live" });

    const list = await sources.list(token);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ name: "Stripe live", provider: "stripe" });
    expect(list[0].ingest_url).toMatch(/\/api\/ingest\/[A-Za-z0-9]{40}$/);
    expect(JSON.stringify(list)).not.toContain("signing_secret");
  });

  it("maps an unknown or expired token to a 401 ApiError", async () => {
    await expect(sources.list(`rbx_${"x".repeat(40)}`)).rejects.toMatchObject({ status: 401 });
    await expect(sources.list("not-a-token")).rejects.toBeInstanceOf(ApiError);
  });

  it("maps validation errors to 422 with field errors", async () => {
    const { token } = await createUser();
    const error = await sources.create(token, { name: "", provider: "stripe", signing_secret: "x" }).catch((e) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(422);
    expect(Object.keys(error.fieldErrors)).toEqual(expect.arrayContaining(["name", "signing_secret"]));
  });

  it("refuses another user's resources", async () => {
    const owner = await createUser();
    const source = await createSource(owner.user.id);
    const intruder = await createUser();

    await expect(sources.get(intruder.token, source.id)).rejects.toMatchObject({ status: 403 });
    await expect(destinations.list(intruder.token, source.id)).rejects.toMatchObject({ status: 403 });
  });

  it("logs in through the shared limiter and returns a usable session token", async () => {
    const { user } = await createUser({ email: "ada@example.com" });
    const res = await auth.login("ada@example.com", "correct-horse-battery", "203.0.113.5");

    expect(res.data.user.id).toBe(user.id);
    expect((await sources.list(res.data.token))).toEqual([]);
    await auth.logout(res.data.token);
    await expect(sources.list(res.data.token)).rejects.toMatchObject({ status: 401 });
  });

  it("carries Retry-After on throttled logins", async () => {
    await createUser({ email: "ada@example.com" });
    for (let i = 0; i < 5; i++) await auth.login("ada@example.com", "wrong-password", "203.0.113.5").catch(() => {});

    const error = await auth.login("ada@example.com", "correct-horse-battery", "203.0.113.5").catch((e) => e);
    expect(error).toMatchObject({ status: 429 });
    expect(error.retryAfter).toBeGreaterThan(0);
  });
});
