import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDatabase } from "@/test/db";
import { attempt, claim, loadDelivery, processDelivery, processMany } from "./processor";
import { pump } from "./pump";
import { send, type SendResult } from "./sender";
import { verifySignature } from "./signer";
import { attemptRows, deliveryRow, fakeDns, insertDelivery, makeDestination, pendingDelivery } from "./test-helpers";
import { checkUrl, setResolver } from "./url-guard";

vi.mock("./sender", () => ({ send: vi.fn() }));

useDatabase();

const sendMock = vi.mocked(send);
const respond = (status: number, body = ""): SendResult => ({
  outcome: status < 300 ? "success" : "http_error",
  statusCode: status,
  error: status < 300 ? null : `HTTP ${status}`,
  responseExcerpt: body,
});
const later = (seconds: number) => new Date(Date.now() + seconds * 1000);

let dns: ReturnType<typeof fakeDns>;
beforeEach(() => {
  dns = fakeDns();
  sendMock.mockReset();
  sendMock.mockResolvedValue(respond(200));
});
afterEach(() => setResolver(null));

describe("delivery engine", () => {
  it("signs the delivery and sends the original body with stable idempotency headers", async () => {
    const delivery = await pendingDelivery();
    const now = new Date();

    await processDelivery(delivery.id, now);

    const [target, request] = sendMock.mock.calls[0];
    expect(target.url.href).toBe("https://receiver.example.com/hooks");
    expect(target.ip).toBe("93.184.216.34");
    expect(request.body).toBe(delivery.payload);
    expect(request.contentType).toBe("application/json");
    expect(request.timeoutSeconds).toBe(10);
    const unix = Math.floor(now.getTime() / 1000);
    expect(verifySignature(request.headers["Relaybox-Signature"], delivery.payload, delivery.destination.secret, unix)).toBe(true);
    expect(verifySignature(request.headers["Relaybox-Signature"], delivery.payload, "wrong", unix)).toBe(false);
    expect(request.headers).toMatchObject({
      "Idempotency-Key": delivery.eventId,
      "Relaybox-Event-Id": delivery.eventId,
      "Relaybox-Delivery-Id": delivery.id,
      "Relaybox-Attempt": "1",
      "Relaybox-Delivery-Kind": "initial",
      "Relaybox-Event-Type": "charge.succeeded",
      "Relaybox-Provider": "stripe",
    });
    expect((await deliveryRow(delivery.id)).status).toBe("delivered");
    expect((await deliveryRow(delivery.id)).next_attempt_at).toBeNull();
  });

  it("strips characters a provider could use to inject headers", async () => {
    const delivery = await insertDelivery(await makeDestination(), { eventType: "a\r\nX-Evil: 1" });

    await processDelivery(delivery.id);

    expect(sendMock.mock.calls[0][1].headers["Relaybox-Event-Type"]).toBe("a??X-Evil: 1");
  });

  it("schedules a retry with backoff after a failure, records it, and does not retry early", async () => {
    sendMock.mockResolvedValue(respond(500, "boom"));
    const delivery = await pendingDelivery();
    const now = new Date();

    await processDelivery(delivery.id, now);
    await processDelivery(delivery.id, now);

    expect(sendMock).toHaveBeenCalledTimes(1);
    const row = await deliveryRow(delivery.id);
    expect(row).toMatchObject({ status: "pending", attempts: 1, last_status_code: 500, lease_token: null });
    expect(row.next_attempt_at!.getTime()).toBeGreaterThanOrEqual(now.getTime() + 1000);
    expect(row.next_attempt_at!.getTime()).toBeLessThanOrEqual(now.getTime() + 10_000);
    expect(await attemptRows(delivery.id)).toMatchObject([{ outcome: "http_error", response_excerpt: "boom", attempt_number: 1 }]);
  });

  it("dead-letters after max attempts, and dead is terminal", async () => {
    sendMock.mockResolvedValue(respond(503));
    const delivery = await insertDelivery(await makeDestination(), { maxAttempts: 3 });
    let now = new Date();

    for (let i = 0; i < 3; i++) {
      await processDelivery(delivery.id, now);
      now = (await deliveryRow(delivery.id)).next_attempt_at ?? now;
    }

    const row = await deliveryRow(delivery.id);
    expect(row).toMatchObject({ status: "dead", attempts: 3, next_attempt_at: null });
    expect(row.dead_at).not.toBeNull();
    expect(await attemptRows(delivery.id)).toHaveLength(3);
    await processDelivery(delivery.id, later(7200));
    expect(sendMock).toHaveBeenCalledTimes(3);
  });

  it("re-checks DNS at delivery time and blocks a rebinding attack", async () => {
    dns.set("rebind.example.com", ["93.184.216.34"], ["127.0.0.1"]);
    const delivery = await pendingDelivery({ url: "https://rebind.example.com/" });
    await checkUrl("https://rebind.example.com/"); // the save-time check

    await processDelivery(delivery.id);

    expect(sendMock).not.toHaveBeenCalled();
    expect(await attemptRows(delivery.id)).toMatchObject([{ outcome: "blocked" }]);
    expect((await deliveryRow(delivery.id)).status).toBe("pending");
  });

  it.each(["timeout", "network_error"] as const)("records a %s as a retryable attempt", async (outcome) => {
    sendMock.mockResolvedValue({ outcome, statusCode: null, error: "nope", responseExcerpt: null });
    const delivery = await pendingDelivery();

    await processDelivery(delivery.id);

    expect(await attemptRows(delivery.id)).toMatchObject([{ outcome }]);
    expect((await deliveryRow(delivery.id)).status).toBe("pending");
  });

  it("holds deliveries for a disabled destination without spending attempts", async () => {
    const delivery = await pendingDelivery({ enabled: false });
    const now = new Date();

    await processDelivery(delivery.id, now);

    expect(sendMock).not.toHaveBeenCalled();
    const row = await deliveryRow(delivery.id);
    expect(row).toMatchObject({ status: "pending", attempts: 0, last_error: "Destination disabled" });
    expect(row.next_attempt_at!.getTime()).toBe(now.getTime() + 300_000);
  });

  it("ignores ids that are not UUIDs", async () => {
    expect(await claim("1 or 1=1")).toBeNull();
  });
});

describe("leases", () => {
  it("lets exactly one of 10 parallel claims win", async () => {
    const delivery = await pendingDelivery();

    const tokens = await Promise.all(Array.from({ length: 10 }, () => claim(delivery.id)));

    const won = tokens.filter((token) => token !== null);
    expect(won).toHaveLength(1);
    expect(won[0]).toMatch(/^[0-9a-f]{32}$/);
  });

  it("sends once when the same delivery is processed many times in parallel", async () => {
    const delivery = await pendingDelivery();

    await Promise.all(Array.from({ length: 6 }, () => processDelivery(delivery.id)));
    await processMany([delivery.id, delivery.id]);

    expect(sendMock).toHaveBeenCalledTimes(1);
  });

  it("recovers a delivery whose worker crashed, and fences the stale worker out", async () => {
    const delivery = await pendingDelivery();
    const staleToken = (await claim(delivery.id))!;
    expect((await deliveryRow(delivery.id)).status).toBe("in_flight");

    // Before the lease expires nobody else can take it, even via the pump.
    await pump();
    expect((await deliveryRow(delivery.id)).status).toBe("in_flight");
    expect(sendMock).not.toHaveBeenCalled();

    // After the lease (10 s timeout + 30 s grace) worker B delivers.
    await pump({ now: later(41) });
    expect((await deliveryRow(delivery.id)).status).toBe("delivered");
    expect(sendMock).toHaveBeenCalledTimes(1);

    // Worker A wakes up and tries to record a failure.
    sendMock.mockResolvedValue(respond(500));
    await attempt((await loadDelivery(delivery.id))!, staleToken);

    expect(await deliveryRow(delivery.id)).toMatchObject({ status: "delivered", attempts: 1 });
    const lost = (await attemptRows(delivery.id)).filter((a) => a.error?.includes("lease lost"));
    expect(lost).toHaveLength(1);
  });

  it("keeps processing the rest when one delivery throws, and spends an attempt on it", async () => {
    const bad = await pendingDelivery({ max_attempts: 1 });
    const good = await pendingDelivery();
    sendMock.mockImplementation(async (_target, request) => {
      if (request.headers["Relaybox-Delivery-Id"] === bad.id) throw new Error("boom");
      return respond(200);
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    await processMany([bad.id, good.id]);

    expect((await deliveryRow(good.id)).status).toBe("delivered");
    // An error before sending is a failed attempt, so a poison delivery ends in the dead letters.
    expect((await deliveryRow(bad.id)).status).toBe("dead");
    expect((await attemptRows(bad.id))[0]).toMatchObject({ outcome: "network_error", error: "Internal error before sending" });
    log.mockRestore();
  });
});
