import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as reset } from "@/app/api/v1/destinations/[id]/reset-circuit/route";
import { DELETE, GET as show, PATCH } from "@/app/api/v1/destinations/[id]/route";
import { POST as rotate } from "@/app/api/v1/destinations/[id]/rotate-secret/route";
import { GET as index, POST as store } from "@/app/api/v1/sources/[id]/destinations/route";
import { db, t, useDatabase } from "@/test/db";
import { createDestination, createSource, createUser, ctx, req } from "@/test/factories";
import { decryptSecret } from "./crypto";
import { setResolver } from "./delivery/url-guard";
import { acceptsEventType } from "./destinations";

 
useDatabase();
beforeEach(() => setResolver({ resolve: async (host) => (host === "receiver.example.com" ? ["93.184.216.34"] : []) }));
afterEach(() => setResolver(null));

async function setup() {
  const { user, token } = await createUser();
  const source = await createSource(user.id);
  return { token, sourceId: source.id };
}

const path = (id: string) => `/api/v1/destinations/${id}`;
const create = (token: string, sourceId: string, body: unknown) =>
  store(req("POST", `/api/v1/sources/${sourceId}/destinations`, { token, body }), ctx({ id: sourceId }));
const list = (token: string, sourceId: string) =>
  index(req("GET", `/api/v1/sources/${sourceId}/destinations`, { token }), ctx({ id: sourceId }));
const get = (token: string, id: string) => show(req("GET", path(id), { token }), ctx({ id }));
const patch = (token: string, id: string, body: unknown) => PATCH(req("PATCH", path(id), { token, body }), ctx({ id }));
const rotateSecret = (token: string, id: string) => rotate(req("POST", `${path(id)}/rotate-secret`, { token }), ctx({ id }));
const resetCircuit = (token: string, id: string) => reset(req("POST", `${path(id)}/reset-circuit`, { token }), ctx({ id }));
const remove = (token: string, id: string) => DELETE(req("DELETE", path(id), { token }), ctx({ id }));
const basic = { name: "x", url: "https://receiver.example.com/" };

async function row(id: string) {
  const [destination] = await db()<
    { name: string; url: string; signing_secret: string; event_types: string[] | null; circuit_state: string }[]
  >`select * from ${t("destinations")} where id = ${id}`;
  return destination;
}

describe("destinations", () => {
  it("creates a destination and returns its signing secret exactly once", async () => {
    const { token, sourceId } = await setup();
    const response = await create(token, sourceId, {
      name: "Orders service",
      url: "https://receiver.example.com/hooks",
      event_types: ["charge.*", "invoice.paid"],
    });
    expect(response.status).toBe(201);
    const { data, signing_secret } = await response.json();
    expect(data).toMatchObject({
      source_id: sourceId,
      circuit_state: "closed",
      enabled: true,
      max_attempts: 8,
      rate_limit_per_minute: 120,
      timeout_seconds: 10,
      event_types: ["charge.*", "invoice.paid"],
    });
    expect(signing_secret).toMatch(/^rbx_[0-9a-f]{64}$/);

    for (const other of [await get(token, data.id), await list(token, sourceId), await patch(token, data.id, { name: "y" })]) {
      expect(other.status).toBe(200);
      expect(await other.text()).not.toContain(signing_secret);
    }

    const stored = (await row(data.id)).signing_secret;
    expect(stored).not.toContain("rbx_");
    expect(decryptSecret(stored)).toBe(signing_secret);
  });

  it.each([
    "http://169.254.169.254/latest/meta-data/",
    "https://127.0.0.1/",
    "https://[::1]/",
    "https://10.1.2.3/",
    "https://2130706433/",
    "http://receiver.example.com/",
    "file:///etc/passwd",
  ])("rejects the SSRF target %s on create and update", async (url) => {
    const { token, sourceId } = await setup();
    const destination = await createDestination(sourceId);

    for (const response of [await create(token, sourceId, { name: "x", url }), await patch(token, destination.id, { url })]) {
      expect(response.status).toBe(422);
      expect((await response.json()).errors.url[0]).toContain("Destination URL is not allowed: ");
    }
    expect((await row(destination.id)).url).toBe("https://receiver.example.com/hooks");
  });

  it("validates limits and event type patterns", async () => {
    const { token, sourceId } = await setup();
    const response = await create(token, sourceId, {
      ...basic,
      max_attempts: 99,
      rate_limit_per_minute: 0,
      timeout_seconds: 120,
      event_types: ["<script>"],
    });
    expect(response.status).toBe(422);
    expect(Object.keys((await response.json()).errors).sort()).toEqual(
      ["event_types.0", "max_attempts", "rate_limit_per_minute", "timeout_seconds"],
    );

    const destination = await createDestination(sourceId);
    for (const body of [
      { max_attempts: null },
      { enabled: null },
      { name: "" },
      { url: null },
      { event_types: "charge.*" },
      { event_types: Array(51).fill("a") },
      { event_types: [1] },
    ]) {
      expect((await patch(token, destination.id, body)).status).toBe(422);
    }
  });

  it("updates fields and clears the event filter with null", async () => {
    const { token, sourceId } = await setup();
    const destination = await createDestination(sourceId, { event_types: ["a"] });

    const changed = await patch(token, destination.id, { enabled: false, max_attempts: 3, event_types: ["b.*"] });
    expect((await changed.json()).data).toMatchObject({ enabled: false, max_attempts: 3, event_types: ["b.*"] });
    const cleared = await patch(token, destination.id, { event_types: null });
    expect((await cleared.json()).data.event_types).toBeNull();
    expect((await patch(token, destination.id, { signing_secret: "mine" })).status).toBe(200);
    expect(decryptSecret((await row(destination.id)).signing_secret)).toBe(destination.secret);
  });

  it("caps destinations per source, even with parallel creates", async () => {
    const { token, sourceId } = await setup();
    for (let i = 0; i < 18; i++) await createDestination(sourceId);
    const statuses = await Promise.all(Array.from({ length: 6 }, async () => (await create(token, sourceId, basic)).status));
    expect(statuses.filter((s) => s === 201)).toHaveLength(2);
    expect(statuses.filter((s) => s === 422)).toHaveLength(4);
  });

  it("forbids managing another user's destinations", async () => {
    const { sourceId } = await setup();
    const destination = await createDestination(sourceId, { name: "Mine" });
    const { token } = await createUser();
    const { id } = destination;

    for (const response of [
      await list(token, sourceId),
      await create(token, sourceId, basic),
      await get(token, id),
      await patch(token, id, { name: "pwned" }),
      await rotateSecret(token, id),
      await resetCircuit(token, id),
      await remove(token, id),
    ]) {
      expect(response.status).toBe(403);
    }
    const stored = await row(id);
    expect(stored.name).toBe("Mine");
    expect(decryptSecret(stored.signing_secret)).toBe(destination.secret);
  });

  it("requires authentication and returns 404 for unknown or malformed ids", async () => {
    const { token, sourceId } = await setup();
    const { id } = await createDestination(sourceId);
    expect((await show(req("GET", path(id)), ctx({ id }))).status).toBe(401);
    for (const bad of ["00000000-0000-4000-8000-000000000000", "nope"]) {
      expect((await get(token, bad)).status).toBe(404);
      expect((await list(token, bad)).status).toBe(404);
    }
  });

  it("rotates the signing secret, resets the circuit and deletes", async () => {
    const { token, sourceId } = await setup();
    const destination = await createDestination(sourceId);
    const { id } = destination;

    const rotated = await rotateSecret(token, id);
    expect(rotated.status).toBe(200);
    const { signing_secret } = await rotated.json();
    expect(signing_secret).not.toBe(destination.secret);
    expect(decryptSecret((await row(id)).signing_secret)).toBe(signing_secret);

    await db()`update ${t("destinations")} set circuit_state = 'open', consecutive_failures = 5,
      circuit_open_count = 2, circuit_opened_until = now() where id = ${id}`;
    const reset = await resetCircuit(token, id);
    expect((await reset.json()).data).toMatchObject({ circuit_state: "closed", consecutive_failures: 0, circuit_opened_until: null });

    expect((await remove(token, id)).status).toBe(204);
    expect(await row(id)).toBeUndefined();
  });

  it("matches event types exactly, by prefix wildcard, or all", () => {
    const some = ["charge.*", "invoice.paid"];
    expect(acceptsEventType(null, "anything")).toBe(true);
    expect(acceptsEventType([], "anything")).toBe(true);
    expect(acceptsEventType(["*"], "anything")).toBe(true);
    expect(acceptsEventType(some, "charge.succeeded")).toBe(true);
    expect(acceptsEventType(some, "invoice.paid")).toBe(true);
    expect(acceptsEventType(some, "invoice.created")).toBe(false);
    expect(acceptsEventType(some, "charges")).toBe(false);
  });
});
