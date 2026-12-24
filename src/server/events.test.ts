import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { GET as listDeliveriesRoute } from "@/app/api/v1/deliveries/route";
import { POST as retryRoute } from "@/app/api/v1/deliveries/[id]/retry/route";
import { GET as showDeliveryRoute } from "@/app/api/v1/deliveries/[id]/route";
import { POST as resetRoute } from "@/app/api/v1/destinations/[id]/reset-circuit/route";
import { POST as replayRoute } from "@/app/api/v1/events/[id]/replay/route";
import { GET as showEventRoute } from "@/app/api/v1/events/[id]/route";
import { GET as listEventsRoute } from "@/app/api/v1/events/route";
import { db, t, useDatabase } from "@/test/db";
import { createDestination, createSource, createUser, ctx, req } from "@/test/factories";
import { clearScheduled, flushScheduled } from "./delivery/dispatch";
import { setResolver } from "./delivery/url-guard";

useDatabase();

/* A local receiver; destinations point at "receiver.example.com", pinned to 127.0.0.1 by the scripted resolver. */
let server: http.Server;
let port = 0;
let status = 200;
const received: { headers: http.IncomingHttpHeaders; body: string }[] = [];

beforeAll(async () => {
  server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (c) => (body += c));
    request.on("end", () => {
      received.push({ headers: request.headers, body });
      response.writeHead(status).end(status === 200 ? "ok" : "nope");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
  process.env.RELAYBOX_ALLOW_HTTP = "true";
  process.env.RELAYBOX_SSRF_ALLOW_PRIVATE = "true";
  process.env.RELAYBOX_ALLOWED_PORTS = `80,443,${port}`;
  setResolver({ resolve: async (host) => (host === "receiver.example.com" ? ["127.0.0.1"] : []) });
});

afterAll(async () => {
  setResolver(null);
  process.env.RELAYBOX_ALLOW_HTTP = "false";
  process.env.RELAYBOX_SSRF_ALLOW_PRIVATE = "false";
  delete process.env.RELAYBOX_ALLOWED_PORTS;
  await new Promise((resolve) => server.close(resolve));
});

afterEach(() => {
  received.length = 0;
  status = 200;
  clearScheduled();
});

const receiverUrl = () => `http://receiver.example.com:${port}/hooks`;

/** An event with one pending delivery to a destination of a fresh source. */
async function pendingDelivery(opts: { userId?: number; sourceId?: string; eventType?: string; destination?: Parameters<typeof createDestination>[1] } = {}) {
  const userId = opts.userId ?? (await createUser()).user.id;
  const sourceId = opts.sourceId ?? (await createSource(userId)).id;
  const destination = await createDestination(sourceId, { url: receiverUrl(), ...opts.destination });
  const type = opts.eventType ?? "charge.succeeded";
  const [event] = await db()<{ id: string }[]>`
    insert into ${t("webhook_events")} (source_id, provider, provider_event_id, event_type, headers, payload, payload_sha256, received_at)
    values (${sourceId}, 'stripe', ${`evt_${Math.random().toString(36).slice(2)}`}, ${type}, ${db().json({ "content-type": "application/json" })},
            ${`{"id":"evt","type":"${type}"}`}, ${"0".repeat(64)}, ${new Date()})
    returning id`;
  const [delivery] = await db()<{ id: string }[]>`
    insert into ${t("deliveries")} (event_id, destination_id, kind, status, max_attempts, next_attempt_at)
    values (${event.id}, ${destination.id}, 'initial', 'pending', 8, ${new Date()})
    returning id`;
  return { userId, sourceId, destinationId: destination.id, eventId: event.id, deliveryId: delivery.id };
}

async function tokenFor(userId: number) {
  const { randomAlphanumeric, sha256Hex } = await import("./crypto");
  const token = `rbx_${randomAlphanumeric(40)}`;
  await db()`insert into ${t("sessions")} (user_id, token_hash, expires_at) values (${userId}, ${sha256Hex(token)}, ${new Date(Date.now() + 60_000)})`;
  return token;
}

describe("browsing", () => {
  it("lists only the caller's events with delivery counts, newest first", async () => {
    const { user, token } = await createUser();
    const older = await pendingDelivery({ userId: user.id });
    await db()`update ${t("deliveries")} set status = 'delivered' where id = ${older.deliveryId}`;
    await db()`update ${t("webhook_events")} set received_at = now() - interval '1 minute' where id = ${older.eventId}`;
    const newer = await pendingDelivery({ userId: user.id, sourceId: older.sourceId });
    await pendingDelivery(); // someone else's

    const res = await listEventsRoute(req("GET", "/api/v1/events", { token }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.map((e: { id: string }) => e.id)).toEqual([newer.eventId, older.eventId]);
    expect(body.data[0].deliveries).toEqual({ pending: 1, in_flight: 0, delivered: 0, dead: 0 });
    expect(body.data[1].deliveries.delivered).toBe(1);
    expect(body.meta).toEqual({ next_cursor: null, prev_cursor: null, per_page: 25 });
  });

  it("filters by status, type and source, and validates filters", async () => {
    const { user, token } = await createUser();
    const dead = await pendingDelivery({ userId: user.id, eventType: "invoice.paid" });
    await db()`update ${t("deliveries")} set status = 'dead' where id = ${dead.deliveryId}`;
    await pendingDelivery({ userId: user.id, sourceId: dead.sourceId, eventType: "charge.succeeded" });

    const get = async (qs: string) => listEventsRoute(req("GET", `/api/v1/events?${qs}`, { token }));
    expect((await (await get("status=dead")).json()).data.map((e: { id: string }) => e.id)).toEqual([dead.eventId]);
    expect((await (await get("type=charge.succeeded")).json()).data).toHaveLength(1);
    expect((await (await get(`source=${dead.sourceId}`)).json()).data).toHaveLength(2);
    expect((await get("status=bogus")).status).toBe(422);
    expect((await get("source=not-a-uuid")).status).toBe(422);
    expect((await get("cursor=garbage!")).status).toBe(422);
  });

  it("cannot list another user's events by passing their source id", async () => {
    const theirs = await pendingDelivery();
    const { token } = await createUser();

    const body = await (await listEventsRoute(req("GET", `/api/v1/events?source=${theirs.sourceId}`, { token }))).json();
    expect(body.data).toEqual([]);
  });

  it("paginates with stable next and previous cursors", async () => {
    const { user, token } = await createUser();
    const source = await createSource(user.id);
    for (let i = 0; i < 30; i++) {
      await db()`insert into ${t("webhook_events")} (source_id, provider, provider_event_id, event_type, headers, payload, payload_sha256, received_at)
        values (${source.id}, 'stripe', ${`evt_${i}`}, 'x', ${db().json({})}, '{}', ${"0".repeat(64)}, ${new Date(Date.UTC(2026, 0, 1, 0, 0, i))})`;
    }

    const page1 = await (await listEventsRoute(req("GET", "/api/v1/events", { token }))).json();
    const page2 = await (await listEventsRoute(req("GET", `/api/v1/events?cursor=${page1.meta.next_cursor}`, { token }))).json();
    const back = await (await listEventsRoute(req("GET", `/api/v1/events?cursor=${page2.meta.prev_cursor}`, { token }))).json();

    expect(page1.data).toHaveLength(25);
    expect(page2.data).toHaveLength(5);
    expect(page2.meta.next_cursor).toBeNull();
    expect(page1.data.at(-1).provider_event_id).toBe("evt_5");
    expect(page2.data[0].provider_event_id).toBe("evt_4");
    expect(back.data.map((e: { id: string }) => e.id)).toEqual(page1.data.map((e: { id: string }) => e.id));
  });

  it("shows event detail with payload, headers and deliveries", async () => {
    const { user, token } = await createUser();
    const d = await pendingDelivery({ userId: user.id });

    const res = await showEventRoute(req("GET", `/api/v1/events/${d.eventId}`, { token }), ctx({ id: d.eventId }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.payload).toBe('{"id":"evt","type":"charge.succeeded"}');
    expect(body.data.headers["content-type"]).toBe("application/json");
    expect(body.data.deliveries_list[0]).toMatchObject({ id: d.deliveryId, kind: "initial", status: "pending" });
    expect(body.data.deliveries_list[0].destination_name).toMatch(/^Destination/);
  });

  it("shows delivery detail with attempts and never leaks the lease token", async () => {
    status = 500;
    const { user, token } = await createUser();
    const d = await pendingDelivery({ userId: user.id });
    const { processMany } = await import("./delivery/processor");
    await processMany([d.deliveryId]);

    const body = await (await showDeliveryRoute(req("GET", `/api/v1/deliveries/${d.deliveryId}`, { token }), ctx({ id: d.deliveryId }))).json();

    expect(body.data.attempts_list[0]).toMatchObject({ outcome: "http_error", status_code: 500, response_excerpt: "nope" });
    expect(JSON.stringify(body)).not.toContain("lease");
  });

  it("lists dead letters", async () => {
    const { user, token } = await createUser();
    const dead = await pendingDelivery({ userId: user.id });
    await db()`update ${t("deliveries")} set status = 'dead', dead_at = now() where id = ${dead.deliveryId}`;
    await pendingDelivery({ userId: user.id, sourceId: dead.sourceId });

    const body = await (await listDeliveriesRoute(req("GET", "/api/v1/deliveries?status=dead", { token }))).json();
    expect(body.data.map((d: { id: string }) => d.id)).toEqual([dead.deliveryId]);
  });

  it("forbids viewing, replaying or retrying another user's events and deliveries", async () => {
    const d = await pendingDelivery();
    const { token } = await createUser();
    const key = { "idempotency-key": "key-12345678" };

    expect((await showEventRoute(req("GET", `/api/v1/events/${d.eventId}`, { token }), ctx({ id: d.eventId }))).status).toBe(403);
    expect((await replayRoute(req("POST", `/api/v1/events/${d.eventId}/replay`, { token, headers: key }), ctx({ id: d.eventId }))).status).toBe(403);
    expect((await showDeliveryRoute(req("GET", `/api/v1/deliveries/${d.deliveryId}`, { token }), ctx({ id: d.deliveryId }))).status).toBe(403);
    expect((await retryRoute(req("POST", `/api/v1/deliveries/${d.deliveryId}/retry`, { token }), ctx({ id: d.deliveryId }))).status).toBe(403);
    expect((await (await listDeliveriesRoute(req("GET", "/api/v1/deliveries", { token }))).json()).data).toEqual([]);
  });

  it("404s unknown and malformed ids and 401s without a token", async () => {
    const { token } = await createUser();
    const missing = "00000000-0000-4000-8000-000000000000";
    expect((await showEventRoute(req("GET", `/api/v1/events/${missing}`, { token }), ctx({ id: missing }))).status).toBe(404);
    expect((await showEventRoute(req("GET", "/api/v1/events/1 or 1=1", { token }), ctx({ id: "1 or 1=1" }))).status).toBe(404);
    expect((await listEventsRoute(req("GET", "/api/v1/events"))).status).toBe(401);
  });
});

describe("replay", () => {
  it("creates replay deliveries to matching destinations and delivers them", async () => {
    const { user, token } = await createUser();
    const d = await pendingDelivery({ userId: user.id });

    const res = await replayRoute(
      req("POST", `/api/v1/events/${d.eventId}/replay`, { token, headers: { "idempotency-key": "replay-key-0001" } }),
      ctx({ id: d.eventId }),
    );
    const body = await res.json();

    expect(res.status).toBe(201);
    expect(res.headers.get("idempotent-replayed")).toBe("false");
    expect(body.data.deliveries).toHaveLength(1);
    expect(body.data.deliveries[0].kind).toBe("replay");

    await flushScheduled();
    const [row] = await db()<{ status: string }[]>`select status from ${t("deliveries")} where id = ${body.data.deliveries[0].id}`;
    expect(row.status).toBe("delivered");
    expect(received[0].headers["relaybox-delivery-kind"]).toBe("replay");
    expect(received[0].headers["idempotency-key"]).toBe(d.eventId);
  });

  it("is idempotent: the same key returns the same result and creates nothing new", async () => {
    const { user, token } = await createUser();
    const d = await pendingDelivery({ userId: user.id });
    const call = () =>
      replayRoute(req("POST", `/api/v1/events/${d.eventId}/replay`, { token, headers: { "idempotency-key": "double-click-1" } }), ctx({ id: d.eventId }));

    const first = await call();
    const second = await call();

    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.headers.get("idempotent-replayed")).toBe("true");
    expect(await second.json()).toEqual(await first.json());
    const [{ n }] = await db()<{ n: number }[]>`select count(*)::int as n from ${t("deliveries")} where kind = 'replay'`;
    expect(n).toBe(1);
  });

  it("creates exactly one replay when the same key arrives concurrently", async () => {
    const { user, token } = await createUser();
    const d = await pendingDelivery({ userId: user.id });
    const responses = await Promise.all(
      Array.from({ length: 8 }, () =>
        replayRoute(req("POST", `/api/v1/events/${d.eventId}/replay`, { token, headers: { "idempotency-key": "race-key-0001" } }), ctx({ id: d.eventId })),
      ),
    );
    const bodies = await Promise.all(responses.map((r) => r.json()));

    expect(responses.filter((r) => r.status === 201)).toHaveLength(1);
    expect(responses.filter((r) => r.status === 200)).toHaveLength(7);
    for (const body of bodies) expect(body).toEqual(bodies[0]);
    const [{ n }] = await db()<{ n: number }[]>`select count(*)::int as n from ${t("deliveries")} where kind = 'replay'`;
    expect(n).toBe(1);
  });

  it("rejects reusing a key for a different request", async () => {
    const { user, token } = await createUser();
    const a = await pendingDelivery({ userId: user.id });
    const b = await pendingDelivery({ userId: user.id, sourceId: a.sourceId });
    const headers = { "idempotency-key": "reused-key-1" };

    expect((await replayRoute(req("POST", `/api/v1/events/${a.eventId}/replay`, { token, headers }), ctx({ id: a.eventId }))).status).toBe(201);
    const [{ n: before }] = await db()<{ n: number }[]>`select count(*)::int as n from ${t("deliveries")} where kind = 'replay'`;
    const reused = await replayRoute(req("POST", `/api/v1/events/${b.eventId}/replay`, { token, headers }), ctx({ id: b.eventId }));

    expect(reused.status).toBe(422);
    expect((await reused.json()).errors.idempotency_key).toBeDefined();
    const [{ n: after }] = await db()<{ n: number }[]>`select count(*)::int as n from ${t("deliveries")} where kind = 'replay'`;
    expect(after).toBe(before);
  });

  it("scopes keys per user", async () => {
    const a = await pendingDelivery();
    const b = await pendingDelivery();
    const headers = { "idempotency-key": "shared-key-1" };

    expect((await replayRoute(req("POST", `/api/v1/events/${a.eventId}/replay`, { token: await tokenFor(a.userId), headers }), ctx({ id: a.eventId }))).status).toBe(201);
    expect((await replayRoute(req("POST", `/api/v1/events/${b.eventId}/replay`, { token: await tokenFor(b.userId), headers }), ctx({ id: b.eventId }))).status).toBe(201);
  });

  it.each([null, "short", "a".repeat(129), "has spaces in it", "semi;colon;key"])("requires a well-formed Idempotency-Key (%s)", async (key) => {
    const { user, token } = await createUser();
    const d = await pendingDelivery({ userId: user.id });
    const headers: Record<string, string> = key === null ? {} : { "idempotency-key": key };

    const res = await replayRoute(req("POST", `/api/v1/events/${d.eventId}/replay`, { token, headers }), ctx({ id: d.eventId }));
    expect(res.status).toBe(422);
    expect((await res.json()).errors.idempotency_key).toBeDefined();
  });

  it("replays to chosen destinations of the same source only", async () => {
    const { user, token } = await createUser();
    const d = await pendingDelivery({ userId: user.id });
    const sibling = await createDestination(d.sourceId, { event_types: ["never.matches"] });
    const foreign = await pendingDelivery();

    const chosen = await replayRoute(
      req("POST", `/api/v1/events/${d.eventId}/replay`, { token, headers: { "idempotency-key": "chosen-dest-1" }, body: { destination_ids: [sibling.id] } }),
      ctx({ id: d.eventId }),
    );
    expect(chosen.status).toBe(201);
    expect((await chosen.json()).data.deliveries[0].destination_id).toBe(sibling.id);

    const cross = await replayRoute(
      req("POST", `/api/v1/events/${d.eventId}/replay`, { token, headers: { "idempotency-key": "foreign-dest-1" }, body: { destination_ids: [foreign.destinationId] } }),
      ctx({ id: d.eventId }),
    );
    expect(cross.status).toBe(422);
    const [{ n }] = await db()<{ n: number }[]>`select count(*)::int as n from ${t("deliveries")} where destination_id = ${foreign.destinationId} and kind = 'replay'`;
    expect(n).toBe(0);
  });

  it("treats destination order as the same request", async () => {
    const { user, token } = await createUser();
    const d = await pendingDelivery({ userId: user.id });
    const second = await createDestination(d.sourceId);
    const ids = [d.destinationId, second.id];
    const call = (destination_ids: string[]) =>
      replayRoute(req("POST", `/api/v1/events/${d.eventId}/replay`, { token, headers: { "idempotency-key": "order-key-01" }, body: { destination_ids } }), ctx({ id: d.eventId }));

    expect((await call(ids)).status).toBe(201);
    expect((await call([...ids].reverse())).status).toBe(200);
  });

  it("rate limits replays per user", async () => {
    const { user, token } = await createUser();
    const d = await pendingDelivery({ userId: user.id });
    let last = 0;
    for (let i = 0; i < 31; i++) {
      last = (await replayRoute(req("POST", `/api/v1/events/${d.eventId}/replay`, { token, headers: { "idempotency-key": `rate-key-${i}-xx` } }), ctx({ id: d.eventId }))).status;
    }
    expect(last).toBe(429);
  });
});

describe("dead letter retry", () => {
  it("requeues a dead delivery with a fresh attempt budget, and only once", async () => {
    const { user, token } = await createUser();
    const d = await pendingDelivery({ userId: user.id, destination: { max_attempts: 2 } });
    await db()`update ${t("deliveries")} set status = 'dead', attempts = 2, max_attempts = 2, dead_at = now() where id = ${d.deliveryId}`;

    const res = await retryRoute(req("POST", `/api/v1/deliveries/${d.deliveryId}/retry`, { token }), ctx({ id: d.deliveryId }));
    expect(res.status).toBe(200);
    await flushScheduled();

    const [row] = await db()<{ status: string; attempts: number; max_attempts: number }[]>`
      select status, attempts, max_attempts from ${t("deliveries")} where id = ${d.deliveryId}`;
    expect(row).toEqual({ status: "delivered", attempts: 3, max_attempts: 4 });

    const again = await retryRoute(req("POST", `/api/v1/deliveries/${d.deliveryId}/retry`, { token }), ctx({ id: d.deliveryId }));
    expect(again.status).toBe(409);
  });

  it("reports an open circuit on the retry, and a reset sends the waiting delivery without the old cooldown", async () => {
    const { user, token } = await createUser();
    const d = await pendingDelivery({ userId: user.id });
    const until = new Date(Date.now() + 30 * 60_000);
    await db()`update ${t("deliveries")} set status = 'dead', attempts = 8, dead_at = now() where id = ${d.deliveryId}`;
    await db()`update ${t("destinations")} set circuit_state = 'open', circuit_open_count = 7, circuit_opened_until = ${until} where id = ${d.destinationId}`;
    const show = async () =>
      (await (await showDeliveryRoute(req("GET", `/api/v1/deliveries/${d.deliveryId}`, { token }), ctx({ id: d.deliveryId }))).json()).data;
    const openUntil = until.toISOString().replace(/\.\d{3}Z$/, "+00:00");

    const listed = await (await listDeliveriesRoute(req("GET", "/api/v1/deliveries?status=dead", { token }))).json();
    expect(listed.data[0]).toMatchObject({ source_id: d.sourceId, circuit_open_until: openUntil });

    const res = await retryRoute(req("POST", `/api/v1/deliveries/${d.deliveryId}/retry`, { token }), ctx({ id: d.deliveryId }));
    expect((await res.json()).data).toMatchObject({ status: "pending", source_id: d.sourceId, circuit_open_until: openUntil });
    await flushScheduled();
    expect(received).toHaveLength(0);
    expect(await show()).toMatchObject({ status: "pending", next_attempt_at: openUntil, circuit_open_until: openUntil });

    const reset = await resetRoute(req("POST", `/api/v1/destinations/${d.destinationId}/reset-circuit`, { token }), ctx({ id: d.destinationId }));
    expect(reset.status).toBe(200);
    await flushScheduled();
    expect(received).toHaveLength(1);
    expect(await show()).toMatchObject({ status: "delivered", circuit_open_until: null });
  });

  it("a reset releases only this destination's circuit waits, not backoffs", async () => {
    const { user, token } = await createUser();
    const later = new Date(Date.now() + 30 * 60_000);
    const held = await pendingDelivery({ userId: user.id });
    await pendingDelivery({ userId: user.id });
    await db()`update ${t("deliveries")} set next_attempt_at = ${later}, last_error = 'Circuit open'`;
    await db()`
      insert into ${t("deliveries")} (event_id, destination_id, kind, status, max_attempts, next_attempt_at, last_error)
      values (${held.eventId}, ${held.destinationId}, 'replay', 'pending', 8, ${later}, 'HTTP 500')`;

    await resetRoute(req("POST", `/api/v1/destinations/${held.destinationId}/reset-circuit`, { token }), ctx({ id: held.destinationId }));

    const due = await db()<{ id: string }[]>`select id from ${t("deliveries")} where next_attempt_at <= now()`;
    expect(due.map((r) => r.id)).toEqual([held.deliveryId]);
    expect(await flushScheduled()).toEqual([held.deliveryId]);
  });
});
