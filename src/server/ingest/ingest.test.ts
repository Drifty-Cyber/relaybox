import { createHash, createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/ingest/[token]/route";
import { scheduleAttempts } from "@/server/delivery/dispatch";
import { useDatabase, db, t } from "@/test/db";
import { createDestination, createSource, createUser, ctx, req } from "@/test/factories";

vi.mock("@/server/delivery/dispatch", () => ({ scheduleAttempts: vi.fn() }));

 
useDatabase();

beforeEach(() => {
  vi.mocked(scheduleAttempts).mockReset();
  vi.spyOn(console, "info").mockImplementation(() => {});
  // Mid-window, so fixed-window rate limits cannot roll over during a test.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-01-01T12:00:05Z") });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const hmac = (algorithm: string, secret: string, data: string | Buffer) => createHmac(algorithm, secret).update(data).digest("hex");

function stripeHeaders(body: string | Buffer, secret = "whsec_abc", at = Math.floor(Date.now() / 1000)) {
  const signature = createHmac("sha256", secret).update(`${at}.`).update(body).digest("hex");
  return { "stripe-signature": `t=${at},v1=${signature}` };
}

async function send(token: string, raw: string | Buffer, headers: Record<string, string>) {
  const request = req("POST", `/api/ingest/${token}`, { raw, headers: { "content-type": "application/json", ...headers } });
  const response = await POST(request, ctx({ token }));
  return { status: response.status, headers: response.headers, body: await response.json() };
}

async function source(provider: "stripe" | "paystack" | "github" = "stripe", secret = "whsec_abc") {
  const { user } = await createUser();
  return createSource(user.id, { provider, secret });
}

const events = () => db()`select * from ${t("webhook_events")} order by provider_event_id`;
const deliveries = () => db()`select * from ${t("deliveries")}`;
const counters = async (id: string) => {
  const [row] = await db()`select events_received, signatures_rejected, last_event_at from ${t("sources")} where id = ${id}`;
  return { received: Number(row.events_received), rejected: Number(row.signatures_rejected), lastEventAt: row.last_event_at };
};

describe("POST /api/ingest/{token}", () => {
  it("verifies, stores the exact bytes and acknowledges a Stripe event", async () => {
    const s = await source();
    const body = '{ "id": "evt_1",\n "type": "invoice.paid", "note": "caf\u00e9" }';

    const res = await send(s.ingest_token, body, stripeHeaders(body));

    expect(res.status).toBe(200);
    const [event] = await events();
    expect(res.body).toEqual({ received: true, event_id: event.id, duplicate: false });
    expect(event).toMatchObject({ payload: body, provider_event_id: "evt_1", event_type: "invoice.paid", provider: "stripe" });
    expect(await counters(s.id)).toMatchObject({ received: 1, rejected: 0, lastEventAt: expect.any(Date) });
  });

  it("stores Paystack and GitHub events", async () => {
    const paystack = await source("paystack", "sk_test_x");
    const github = await source("github", "gh-secret");
    const p = '{"event":"charge.success","data":{"id":9}}';
    const g = '{"ref":"refs/heads/main"}';

    const a = await send(paystack.ingest_token, p, { "x-paystack-signature": hmac("sha512", "sk_test_x", p) });
    const b = await send(github.ingest_token, g, {
      "x-hub-signature-256": `sha256=${hmac("sha256", "gh-secret", g)}`,
      "x-github-delivery": "d-1",
      "x-github-event": "push",
    });

    expect([a.status, b.status]).toEqual([200, 200]);
    expect((await events()).map((e) => e.provider_event_id)).toEqual([`charge.success:9:sha256:${createHash("sha256").update(p).digest("hex")}`, "d-1"]);
  });

  it("keeps every Paystack update of one object and dedupes only identical bytes", async () => {
    const s = await source("paystack", "sk_test_x");
    await createDestination(s.id);
    const post = (body: string) => send(s.ingest_token, body, { "x-paystack-signature": hmac("sha512", "sk_test_x", body) });
    const pending = '{"event":"invoice.update","data":{"id":7,"status":"pending"}}';
    const success = '{"event":"invoice.update","data":{"id":7,"status":"success"}}';

    const first = await post(pending);
    const second = await post(success);
    const again = await post(success);

    expect([first, second, again].map((r) => r.body.duplicate)).toEqual([false, false, true]);
    expect(again.body.event_id).toBe(second.body.event_id);
    expect((await events()).map((e) => e.payload).sort()).toEqual([pending, success].sort());
    expect(await deliveries()).toHaveLength(2);
  });

  it("recognises a redelivery of a Paystack event stored under the old key, but not a different body", async () => {
    const s = await source("paystack", "sk_test_x");
    const other = await source("paystack", "sk_test_x");
    await createDestination(s.id);
    const post = (token: string, body: string) => send(token, body, { "x-paystack-signature": hmac("sha512", "sk_test_x", body) });
    const old = '{"event":"invoice.update","data":{"id":7,"status":"pending"}}';
    const update = '{"event":"invoice.update","data":{"id":7,"status":"success"}}';
    const [row] = await db()`
      insert into ${t("webhook_events")} (source_id, provider, provider_event_id, event_type, headers, payload, payload_sha256, received_at)
      values (${s.id}, 'paystack', 'invoice.update:7', 'invoice.update', ${db().json({})}, ${old},
              ${createHash("sha256").update(old).digest("hex")}, now())
      returning id`;

    expect((await post(s.ingest_token, old)).body).toEqual({ received: true, event_id: row.id, duplicate: true });
    expect(await deliveries()).toHaveLength(0);
    expect((await post(s.ingest_token, update)).body.duplicate).toBe(false);
    expect((await post(other.ingest_token, old)).body.duplicate).toBe(false);
    expect(await events()).toHaveLength(3);
  });

  it("dedupes a provider retry of the same event", async () => {
    const s = await source();
    await createDestination(s.id);
    const body = '{"id":"evt_dup","type":"x"}';

    const first = await send(s.ingest_token, body, stripeHeaders(body));
    const second = await send(s.ingest_token, body, stripeHeaders(body));

    expect(second.body).toEqual({ received: true, event_id: first.body.event_id, duplicate: true });
    expect(await events()).toHaveLength(1);
    expect(await deliveries()).toHaveLength(1);
    expect((await counters(s.id)).received).toBe(1);
  });

  it("collapses 10 concurrent copies into one event and one set of deliveries", async () => {
    const s = await source();
    await createDestination(s.id);
    await createDestination(s.id);
    const body = '{"id":"evt_race","type":"x"}';
    const headers = stripeHeaders(body);

    const results = await Promise.all(Array.from({ length: 10 }, () => send(s.ingest_token, body, headers)));

    expect(results.map((r) => r.status)).toEqual(Array(10).fill(200));
    expect(results.filter((r) => r.body.duplicate === false)).toHaveLength(1);
    expect(new Set(results.map((r) => r.body.event_id)).size).toBe(1);
    expect(await events()).toHaveLength(1);
    expect(await deliveries()).toHaveLength(2);
    expect((await counters(s.id)).received).toBe(1);
    expect(vi.mocked(scheduleAttempts).mock.calls.flatMap(([ids]) => ids)).toHaveLength(2);
  });

  it("treats the same provider id on different sources as different events", async () => {
    const a = await source("stripe", "whsec_a");
    const b = await source("stripe", "whsec_b");
    const body = '{"id":"evt_same","type":"x"}';

    expect((await send(a.ingest_token, body, stripeHeaders(body, "whsec_a"))).body.duplicate).toBe(false);
    expect((await send(b.ingest_token, body, stripeHeaders(body, "whsec_b"))).body.duplicate).toBe(false);
    expect(await events()).toHaveLength(2);
  });

  it("rejects a bad signature with 401, counts it, and stores nothing", async () => {
    const s = await source();
    await createDestination(s.id);
    const body = '{"id":"evt_1","type":"x"}';

    const res = await send(s.ingest_token, body, stripeHeaders(body, "whsec_wrong"));

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ message: "Invalid signature." });
    expect(await events()).toHaveLength(0);
    expect(await deliveries()).toHaveLength(0);
    expect(await counters(s.id)).toMatchObject({ received: 0, rejected: 1 });
    expect(scheduleAttempts).not.toHaveBeenCalled();
  });

  it("rejects a replayed Stripe request outside the tolerance window", async () => {
    const s = await source();
    const body = '{"id":"evt_old","type":"x"}';
    const res = await send(s.ingest_token, body, stripeHeaders(body, "whsec_abc", Math.floor(Date.now() / 1000) - 600));
    expect(res.status).toBe(401);
  });

  it("returns 404 for an unknown token and for a malformed one", async () => {
    expect((await send("a".repeat(40), "{}", {})).status).toBe(404);
    expect((await send("short", "{}", {})).status).toBe(404);
    expect((await send(`${"a".repeat(39)}-`, "{}", {})).status).toBe(404);
  });

  it("refuses bodies over the size cap before verifying", async () => {
    vi.stubEnv("RELAYBOX_INGEST_MAX_BYTES", "100");
    const s = await source();
    const body = JSON.stringify({ id: "evt_big", pad: "x".repeat(200) });

    expect((await send(s.ingest_token, body, stripeHeaders(body))).status).toBe(413);
    expect((await send(s.ingest_token, body, {})).status).toBe(413);
    expect(await events()).toHaveLength(0);
    expect((await counters(s.id)).rejected).toBe(0);
  });

  /** Send a body with no Content-Length: `chunks` pieces of 60 bytes, then end or stall. */
  async function sendStream(chunks: number, stall = false) {
    vi.stubEnv("RELAYBOX_INGEST_MAX_BYTES", "100");
    const s = await source();
    const seen = { pulled: 0, cancelled: false };
    const body = new ReadableStream({
      pull(controller) {
        if (seen.pulled < chunks) {
          seen.pulled++;
          controller.enqueue(new Uint8Array(60));
        } else if (stall) return new Promise(() => {});
        else controller.close();
      },
      cancel() {
        seen.cancelled = true;
      },
    });
    const init = { method: "POST", body, duplex: "half" } as RequestInit;
    const response = await POST(new Request(`http://localhost:3101/api/ingest/${s.ingest_token}`, init), ctx({ token: s.ingest_token }));
    return { status: response.status, connection: response.headers.get("connection"), ...seen };
  }

  it("reads out a slightly oversized body of undeclared length, so the connection stays usable", async () => {
    expect(await sendStream(3)).toEqual({ status: 413, connection: null, pulled: 3, cancelled: false });
  });

  it("stops reading an endless body and closes the connection", async () => {
    const result = await sendStream(Infinity);
    expect(result).toMatchObject({ status: 413, connection: "close", cancelled: true });
    expect(result.pulled).toBeLessThanOrEqual(6);
  });

  it("does not wait forever for the rest of an oversized body", async () => {
    expect(await sendStream(2, true)).toMatchObject({ status: 413, connection: "close", cancelled: true });
  });

  it.each([Buffer.from('{"x":"\xff"}', "latin1"), Buffer.from("{}\u0000")])(
    "refuses a signed body that cannot be stored byte for byte",
    async (body) => {
      const s = await source("paystack", "sk_test_x");
      const res = await send(s.ingest_token, body, { "x-paystack-signature": hmac("sha512", "sk_test_x", body) });
      expect(res.status).toBe(422);
      expect(await events()).toHaveLength(0);
    },
  );

  it("stores only allowlisted headers", async () => {
    const s = await source();
    const body = '{"id":"evt_h","type":"x"}';

    await send(s.ingest_token, body, { ...stripeHeaders(body), Cookie: "session=secret", "X-Forwarded-For": "10.0.0.1" });

    const [event] = await events();
    expect(Object.keys(event.headers).sort()).toEqual(["content-type", "stripe-signature"]);
  });

  it("rate limits ingest per source token", async () => {
    vi.stubEnv("RELAYBOX_INGEST_PER_TOKEN", "3");
    const s = await source();
    for (let i = 1; i <= 3; i++) {
      const body = `{"id":"evt_${i}","type":"x"}`;
      expect((await send(s.ingest_token, body, stripeHeaders(body))).status).toBe(200);
    }
    const body = '{"id":"evt_4","type":"x"}';
    const res = await send(s.ingest_token, body, stripeHeaders(body));
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await events()).toHaveLength(3);
  });

  it("rate limits per IP across tokens without using up another caller's token budget", async () => {
    vi.stubEnv("RELAYBOX_INGEST_PER_IP", "2");
    vi.stubEnv("RELAYBOX_INGEST_PER_TOKEN", "3");
    const s = await source();
    const attacker = { "x-real-ip": "203.0.113.9" };

    expect((await send("a".repeat(40), "{}", attacker)).status).toBe(404);
    expect((await send("b".repeat(40), "{}", attacker)).status).toBe(404);
    for (let i = 0; i < 5; i++) expect((await send(s.ingest_token, "{}", attacker)).status).toBe(429);

    const body = '{"id":"evt_ok","type":"x"}';
    const res = await send(s.ingest_token, body, { ...stripeHeaders(body), "x-real-ip": "198.51.100.1" });
    expect(res.status).toBe(200);
  });
});

describe("fan-out", () => {
  it("plans a delivery only for enabled destinations whose filter matches, then schedules it", async () => {
    const s = await source();
    const match = await createDestination(s.id, { event_types: ["charge.*"], max_attempts: 3 });
    const all = await createDestination(s.id);
    const star = await createDestination(s.id, { event_types: ["*"] });
    const exact = await createDestination(s.id, { event_types: ["charge.succeeded"] });
    const empty = await createDestination(s.id, { event_types: [] });
    await createDestination(s.id, { event_types: ["invoice.*"] });
    await createDestination(s.id, { enabled: false });
    await createDestination((await source()).id);

    // Read on another connection when scheduled: the rows must already be committed.
    let committed: Promise<number> | undefined;
    vi.mocked(scheduleAttempts).mockImplementation(() => {
      committed = deliveries().then((rows) => rows.length);
    });
    const body = '{"id":"evt_1","type":"charge.succeeded"}';
    expect((await send(s.ingest_token, body, stripeHeaders(body))).status).toBe(200);

    const rows = await deliveries();
    expect(rows.map((d) => d.destination_id).sort()).toEqual([match.id, all.id, star.id, exact.id, empty.id].sort());
    expect(rows.every((d) => d.status === "pending" && d.kind === "initial" && d.attempts === 0 && d.next_attempt_at)).toBe(true);
    expect(rows.find((d) => d.destination_id === match.id)?.max_attempts).toBe(3);
    expect(scheduleAttempts).toHaveBeenCalledTimes(1);
    expect(vi.mocked(scheduleAttempts).mock.calls[0][0].sort()).toEqual(rows.map((d) => d.id).sort());
    expect(await committed).toBe(5);
  });

  it("keeps the event and pending deliveries when scheduling fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(scheduleAttempts).mockImplementation(() => {
      throw new Error("scheduler down");
    });
    const s = await source();
    await createDestination(s.id);
    const body = '{"id":"evt_q","type":"x"}';

    expect((await send(s.ingest_token, body, stripeHeaders(body))).status).toBe(200);
    expect((await deliveries()).map((d) => d.status)).toEqual(["pending"]);
  });
});

describe("token rotation", () => {
  it("stops accepting the old ingest URL after the token is rotated", async () => {
    const { rotateToken } = await import("@/server/sources");
    const { user } = await createUser();
    const source = await createSource(user.id, { secret: "whsec_abc" });
    const body = '{"id":"evt_rot","type":"x"}';
    const send = (token: string) =>
      POST(req("POST", `/api/ingest/${token}`, { raw: body, headers: { ...stripeHeaders(body), "content-type": "application/json" } }), ctx({ token }));

    await rotateToken(user.id, source.id);

    expect((await send(source.ingest_token)).status).toBe(404);
  });
});
