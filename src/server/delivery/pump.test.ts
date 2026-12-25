import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/internal/pump/route";
import { db, t, useDatabase } from "@/test/db";
import { TEST_ENV } from "@/test/env";
import { createUser, req } from "@/test/factories";
import { claim } from "./processor";
import { pump } from "./pump";
import { send } from "./sender";
import { deliveryRow, fakeDns, insertDelivery, makeDestination, pendingDelivery } from "./test-helpers";
import { setResolver } from "./url-guard";

vi.mock("./sender", () => ({ send: vi.fn() }));

useDatabase();

const sendMock = vi.mocked(send);
const SECRET = TEST_ENV.RELAYBOX_CRON_SECRET;
const call = (token?: string) => POST(req("POST", "/api/internal/pump", { token }));

beforeEach(() => {
  fakeDns();
  sendMock.mockReset();
  sendMock.mockResolvedValue({ outcome: "success", statusCode: 200, error: null, responseExcerpt: "" });
});
afterEach(() => {
  setResolver(null);
  vi.unstubAllEnvs();
});

describe("POST /api/internal/pump", () => {
  it.each([
    ["no token", undefined],
    ["a wrong token", "x".repeat(SECRET.length)],
    ["a prefix of the secret", SECRET.slice(0, -1)],
  ])("is 401 with %s and does nothing", async (_name, token) => {
    const delivery = await pendingDelivery();

    const response = await call(token);

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ message: "Unauthenticated." });
    expect((await deliveryRow(delivery.id)).status).toBe("pending");
    expect(sendMock).not.toHaveBeenCalled();
  });

  it.each(["", "short-secret", "a".repeat(31)])("fails closed when the configured secret is %j", async (configured) => {
    vi.stubEnv("RELAYBOX_CRON_SECRET", configured);

    expect((await call(configured || undefined)).status).toBe(401);
  });

  it("processes due deliveries and returns counts with the right secret", async () => {
    const delivery = await pendingDelivery();

    const response = await call(SECRET);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ found: 1, processed: 1, failed: 0, left: 0 });
    expect((await deliveryRow(delivery.id)).status).toBe("delivered");
  });
});

describe("pump", () => {
  it("delivers deliveries whose immediate attempt was lost", async () => {
    const deliveries = [await pendingDelivery(), await pendingDelivery(), await pendingDelivery()];

    expect(await pump()).toMatchObject({ found: 3, processed: 3 });

    for (const d of deliveries) expect((await deliveryRow(d.id)).status).toBe("delivered");
  });

  it("recovers an expired lease", async () => {
    const delivery = await pendingDelivery();
    await claim(delivery.id, new Date(Date.now() - 60_000));

    expect(await pump()).toMatchObject({ found: 1, processed: 1 });
    expect((await deliveryRow(delivery.id)).status).toBe("delivered");
  });

  it("skips deliveries that are not due yet", async () => {
    const destination = await makeDestination();
    const due = await insertDelivery(destination);
    const later = await insertDelivery(destination, { nextAttemptAt: new Date(Date.now() + 3_600_000) });

    expect(await pump()).toMatchObject({ found: 1, processed: 1 });
    expect((await deliveryRow(due.id)).status).toBe("delivered");
    expect((await deliveryRow(later.id)).status).toBe("pending");
  });

  it("sends each delivery once when pumps overlap", async () => {
    const destination = await makeDestination();
    for (let i = 0; i < 6; i++) await insertDelivery(destination);

    await Promise.all([pump(), pump(), pump()]);

    expect(sendMock).toHaveBeenCalledTimes(6);
  });

  it("respects the batch size and the time budget", async () => {
    const destination = await makeDestination();
    for (let i = 0; i < 3; i++) await insertDelivery(destination);

    expect(await pump({ budgetMs: 0 })).toMatchObject({ found: 3, processed: 0, left: 3 });
    expect(await pump({ batch: 2, maxRounds: 1 })).toMatchObject({ found: 2, processed: 2, rounds: 1 });
    expect(await pump({ batch: 2 })).toMatchObject({ found: 1, processed: 1 });
  });

  it("prunes expired rate limit windows and sessions", async () => {
    const { user } = await createUser();
    const past = new Date(Date.now() - 60_000);
    await db()`insert into ${t("rate_limits")} (key, window_start, hits, expires_at) values ('old', ${past}, 1, ${past})`;
    await db()`insert into ${t("sessions")} (user_id, token_hash, expires_at) values (${user.id}, ${"f".repeat(64)}, ${past})`;

    expect(await pump()).toMatchObject({ pruned_rate_limits: 1, pruned_sessions: 1 });
    const [{ count }] = await db()<{ count: number }[]>`select count(*)::int as count from ${t("sessions")}`;
    expect(count).toBe(1);
  });
});

describe("fairness", () => {
  it("skips paused destinations and caps one destination's backlog per run", async () => {
    const { db, t } = await import("@/test/db");
    const { makeDestination, insertDelivery } = await import("./test-helpers");
    const { pump } = await import("./pump");
    const noisy = await makeDestination();
    const paused = await makeDestination({ enabled: false });
    const quiet = await makeDestination();
    for (let i = 0; i < 30; i++) await insertDelivery(noisy);
    for (let i = 0; i < 30; i++) await insertDelivery(paused);
    const quietDelivery = await insertDelivery(quiet);

    // One round: at most 10 from the noisy destination, the quiet one is served, none paused.
    const first = await pump({ batch: 15, maxRounds: 1 });
    expect(first.found).toBe(11);
    const [row] = await db()<{ status: string }[]>`select status from ${t("deliveries")} where id = ${quietDelivery.id}`;
    expect(row.status).not.toBe("pending");

    // A full run keeps going in rounds until the backlog is drained; paused rows stay put.
    const rest = await pump({ batch: 15 });
    expect(rest).toMatchObject({ found: 20, processed: 20, rounds: 2 });
    const [{ n }] = await db()<{ n: number }[]>`select count(*)::int as n from ${t("deliveries")} where destination_id = ${paused.id} and status = 'pending'`;
    expect(n).toBe(30);
  });
});

describe("15-minute schedule", () => {
  it("drains a backlog larger than one batch in a single run", async () => {
    const { makeDestination, insertDelivery } = await import("./test-helpers");
    const { pump } = await import("./pump");
    const destinations = await Promise.all(Array.from({ length: 12 }, () => makeDestination()));
    for (const destination of destinations) for (let i = 0; i < 8; i++) await insertDelivery(destination);

    const result = await pump({ batch: 20 });

    expect(result).toMatchObject({ found: 96, processed: 96, failed: 0, left: 0 });
    expect(result.rounds).toBeGreaterThan(1);
  });

  it("never selects a row twice in one run, so failing or deferred deliveries cannot loop", async () => {
    const { makeDestination, insertDelivery } = await import("./test-helpers");
    const { pump } = await import("./pump");
    // Rate limit 1 per minute: the first attempt goes out, the rest are deferred, not retried in the same run.
    const limited = await makeDestination({ rate_limit_per_minute: 1 });
    for (let i = 0; i < 5; i++) await insertDelivery(limited);

    const result = await pump({ batch: 50 });

    expect(result.found).toBe(5);
    expect(result.rounds).toBe(1);
  });

  it("recovers leases that expired long ago and retries that came due during the gap", async () => {
    const { makeDestination, insertDelivery } = await import("./test-helpers");
    const { db, t } = await import("@/test/db");
    const { pump } = await import("./pump");
    const destination = await makeDestination();
    const stuck = await insertDelivery(destination);
    const due = await insertDelivery(destination, { nextAttemptAt: new Date(Date.now() - 14 * 60_000) });
    await db()`update ${t("deliveries")} set status = 'in_flight', lease_token = ${"a".repeat(32)}, lease_expires_at = ${new Date(Date.now() - 10 * 60_000)} where id = ${stuck.id}`;

    expect(await pump()).toMatchObject({ found: 2, processed: 2 });
    const rows = await db()<{ status: string }[]>`select status from ${t("deliveries")} where id in ${db()([stuck.id, due.id])}`;
    expect(rows.map((r) => r.status)).toEqual(["delivered", "delivered"]);
  });
});
