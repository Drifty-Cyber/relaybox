import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDatabase } from "@/test/db";
import * as circuit from "./circuit";
import { attempt, claim, loadDelivery, processDelivery } from "./processor";
import { send, type SendResult } from "./sender";
import {
  circuitRow,
  deliveryRow,
  fakeDns,
  insertDelivery,
  makeDestination,
  type TestDestination,
} from "./test-helpers";
import { setResolver } from "./url-guard";

vi.mock("./sender", () => ({ send: vi.fn() }));

useDatabase();

const sendMock = vi.mocked(send);
const ok: SendResult = { outcome: "success", statusCode: 200, error: null, responseExcerpt: "" };
const boom: SendResult = { outcome: "http_error", statusCode: 500, error: "HTTP 500", responseExcerpt: "" };
/** Fixed instants inside one minute, so rate-limit windows never roll over by accident. */
const T0 = new Date(Math.floor(Date.now() / 60_000) * 60_000);
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);

let dns: ReturnType<typeof fakeDns>;
beforeEach(() => {
  dns = fakeDns();
  sendMock.mockReset();
  sendMock.mockResolvedValue(ok);
});
afterEach(() => setResolver(null));

const processOne = async (destination: TestDestination, now = T0) => {
  const delivery = await insertDelivery(destination);
  await processDelivery(delivery.id, now);
  return delivery;
};

async function failUntilOpen(destination: TestDestination) {
  sendMock.mockResolvedValue(boom);
  for (let i = 0; i < 5; i++) await processOne(destination);
}

describe("rate limit", () => {
  it("defers deliveries over the per-destination limit without spending attempts", async () => {
    const destination = await makeDestination({ rate_limit_per_minute: 2 });

    await processOne(destination);
    await processOne(destination);
    const limited = await processOne(destination);

    expect(sendMock).toHaveBeenCalledTimes(2);
    const row = await deliveryRow(limited.id);
    expect(row).toMatchObject({ status: "pending", attempts: 0, last_error: "Rate limited" });
    expect(row.next_attempt_at!.getTime()).toBe(at(60).getTime());

    await processDelivery(limited.id, at(61));
    expect((await deliveryRow(limited.id)).status).toBe("delivered");
  });

  it("holds the limit under concurrent workers", async () => {
    const destination = await makeDestination({ rate_limit_per_minute: 3 });
    const deliveries: Awaited<ReturnType<typeof insertDelivery>>[] = [];
    for (let i = 0; i < 8; i++) deliveries.push(await insertDelivery(destination));

    await Promise.all(deliveries.map((d) => processDelivery(d.id, T0)));

    expect(sendMock).toHaveBeenCalledTimes(3);
  });

  it("keeps limits independent per destination", async () => {
    await processOne(await makeDestination({ rate_limit_per_minute: 1 }));
    await processOne(await makeDestination({ rate_limit_per_minute: 1 }));

    expect(sendMock).toHaveBeenCalledTimes(2);
  });
});

describe("circuit breaker", () => {
  it("opens after consecutive failures, then defers without sending or spending attempts", async () => {
    const destination = await makeDestination();
    await failUntilOpen(destination);

    const state = await circuitRow(destination.id);
    expect(state).toMatchObject({ circuit_state: "open", consecutive_failures: 5 });
    expect(state.circuit_opened_until!.getTime()).toBe(at(30).getTime());

    const held = await processOne(destination);

    expect(sendMock).toHaveBeenCalledTimes(5);
    const row = await deliveryRow(held.id);
    expect(row).toMatchObject({ attempts: 0, last_error: "Circuit open" });
    expect(row.next_attempt_at!.getTime()).toBe(state.circuit_opened_until!.getTime());
  });

  it("a success resets the failure count while closed", async () => {
    const destination = await makeDestination();
    for (const result of [boom, boom, ok, boom]) {
      sendMock.mockResolvedValue(result);
      await processOne(destination);
    }

    expect(await circuitRow(destination.id)).toMatchObject({ circuit_state: "closed", consecutive_failures: 1 });
  });

  it("allows exactly one probe after the cooldown, and closes on success", async () => {
    const destination = await makeDestination();
    await failUntilOpen(destination);
    sendMock.mockResolvedValue(ok);
    const probe = await insertDelivery(destination);
    const token = (await claim(probe.id, at(31)))!;
    expect((await circuit.decide(destination.id, at(31))).probe).toBe(true);

    const other = await processOne(destination, at(31));
    expect((await deliveryRow(other.id)).last_error).toBe("Circuit open");
    expect((await circuitRow(destination.id)).circuit_state).toBe("half_open");

    await attempt((await loadDelivery(probe.id))!, token, at(31));
    await circuit.recordSuccess(destination.id, at(31));
    expect(await circuitRow(destination.id)).toMatchObject({ circuit_state: "closed", consecutive_failures: 0 });
  });

  it("lets exactly one of several racing workers win the half-open probe", async () => {
    const destination = await makeDestination();
    await failUntilOpen(destination);

    const decisions = await Promise.all(Array.from({ length: 10 }, () => circuit.decide(destination.id, at(31))));

    expect(decisions.filter((d) => d.probe)).toHaveLength(1);
    expect(decisions.filter((d) => !d.allowed)).toHaveLength(9);
  });

  it("sends a single request when several workers hit an expired cooldown", async () => {
    const destination = await makeDestination();
    await failUntilOpen(destination);
    sendMock.mockClear();
    const deliveries: Awaited<ReturnType<typeof insertDelivery>>[] = [];
    for (let i = 0; i < 6; i++) deliveries.push(await insertDelivery(destination));
    // The probe stays in the air until every other worker has been deferred.
    let finishProbe: (result: SendResult) => void = () => {};
    sendMock.mockImplementation(() => new Promise<SendResult>((resolve) => (finishProbe = resolve)));

    const running = deliveries.map((d) => processDelivery(d.id, at(31)));
    await vi.waitFor(async () => {
      const errors = await Promise.all(deliveries.map(async (d) => (await deliveryRow(d.id)).last_error));
      expect(errors.filter((e) => e === "Circuit open")).toHaveLength(5);
    });
    finishProbe(ok);
    await Promise.all(running);

    expect(sendMock).toHaveBeenCalledTimes(1);
    expect((await circuitRow(destination.id)).circuit_state).toBe("closed");
  });

  it("reopens with a doubled cooldown when the probe fails", async () => {
    const destination = await makeDestination();
    await failUntilOpen(destination);

    await processOne(destination, at(31));

    const state = await circuitRow(destination.id);
    expect(state).toMatchObject({ circuit_state: "open", circuit_open_count: 2 });
    expect(state.circuit_opened_until!.getTime()).toBe(at(91).getTime());
    expect(sendMock).toHaveBeenCalledTimes(6);
  });

  it("recovers a probe whose worker crashed", async () => {
    const destination = await makeDestination();
    await failUntilOpen(destination);

    expect((await circuit.decide(destination.id, at(31))).probe).toBe(true);
    expect((await circuit.decide(destination.id, at(72))).probe).toBe(true);
  });

  it("gives the probe back when it is rate limited", async () => {
    const destination = await makeDestination({ rate_limit_per_minute: 5 });
    await failUntilOpen(destination);

    await processOne(destination, at(31));

    expect((await circuitRow(destination.id)).circuit_state).toBe("open");
    expect((await circuit.decide(destination.id, at(32))).probe).toBe(true);
  });

  it("does not count blocked (SSRF) attempts as receiver failures", async () => {
    dns.set("receiver.example.com", ["10.0.0.1"]);
    const destination = await makeDestination();

    for (let i = 0; i < 6; i++) await processOne(destination);

    expect(await circuitRow(destination.id)).toMatchObject({ circuit_state: "closed", consecutive_failures: 0 });
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("computes capped exponential cooldowns", () => {
    expect([1, 2, 3, 20].map(circuit.cooldown)).toEqual([30, 60, 120, 1800]);
  });
});
