import { createHash, createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanId, objectOrNull } from "./payload";
import { InvalidSignature, verifyGitHub, verifyPaystack, verifyStripe } from "./verifiers";

const SECRET = "whsec_test_secret_value";
const hmac = (algorithm: string, data: string | Buffer, secret = SECRET) => createHmac(algorithm, secret).update(data).digest("hex");
const now = () => Math.floor(Date.now() / 1000);
const buf = (s: string) => Buffer.from(s);
const stripe = (body: string, secret = SECRET, at = now()) => ({
  "stripe-signature": `t=${at},v1=${hmac("sha256", `${at}.${body}`, secret)}`,
});

afterEach(() => {
  vi.useRealTimers();
});

describe("Stripe", () => {
  const body = '{"id":"evt_123","type":"charge.succeeded","data":{}}';

  it("accepts a valid signature and extracts id and type", () => {
    expect(verifyStripe(buf(body), stripe(body), SECRET)).toEqual({ providerEventId: "evt_123", eventType: "charge.succeeded" });
  });

  it("accepts any matching v1 among several (secret rotation), in any position", () => {
    const t = now();
    const good = hmac("sha256", `${t}.${body}`);
    const bad = "a".repeat(64);
    for (const header of [`t=${t},v1=${bad},v1=${good}`, `t=${t},v1=${good},v1=${bad}`]) {
      expect(verifyStripe(buf(body), { "stripe-signature": header }, SECRET).providerEventId).toBe("evt_123");
    }
  });

  it.each([-301, 301])("rejects a timestamp %i seconds from now", (offset) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-01-01T12:00:00Z") });
    expect(() => verifyStripe(buf(body), stripe(body, SECRET, now() + offset), SECRET)).toThrow(InvalidSignature);
  });

  it.each([-300, 300])("accepts a timestamp at the edge of the window (%i)", (offset) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-01-01T12:00:00Z") });
    expect(verifyStripe(buf(body), stripe(body, SECRET, now() + offset), SECRET).providerEventId).toBe("evt_123");
  });

  it("rejects a tampered body", () => {
    expect(() => verifyStripe(buf(body.replace("123", "124")), stripe(body), SECRET)).toThrow(InvalidSignature);
  });

  it("rejects the wrong secret", () => {
    expect(() => verifyStripe(buf(body), stripe(body, "other"), SECRET)).toThrow(InvalidSignature);
  });

  it.each(["", "t=abc,v1=00", `v1=${"a".repeat(64)}`, "t=1700000000", "garbage"])("rejects malformed header %j", (header) => {
    expect(() => verifyStripe(buf(body), { "stripe-signature": header }, SECRET)).toThrow(InvalidSignature);
  });

  it("rejects a signed payload without an event id", () => {
    expect(() => verifyStripe(buf('{"type":"x"}'), stripe('{"type":"x"}'), SECRET)).toThrow(InvalidSignature);
  });

  it("signs the raw bytes, not a re-serialised document", () => {
    const spaced = '{ "id": "evt_1",\n  "type": "x" }';
    expect(verifyStripe(buf(spaced), stripe(spaced), SECRET).providerEventId).toBe("evt_1");
    expect(() => verifyStripe(buf(JSON.stringify(JSON.parse(spaced))), stripe(spaced), SECRET)).toThrow(InvalidSignature);
  });
});

describe("Paystack", () => {
  const sign = (body: string, secret = SECRET) => ({ "x-paystack-signature": hmac("sha512", body, secret) });

  it("derives the dedupe key from event, data.id and the body hash", () => {
    const body = '{"event":"charge.success","data":{"id":302961,"reference":"ref"}}';
    expect(verifyPaystack(buf(body), sign(body), SECRET)).toEqual({
      providerEventId: `charge.success:302961:sha256:${createHash("sha256").update(body).digest("hex")}`,
      eventType: "charge.success",
      legacyEventId: "charge.success:302961",
    });
  });

  it("gives two updates of the same object different keys, and identical bytes the same key", () => {
    const key = (body: string) => verifyPaystack(buf(body), sign(body), SECRET).providerEventId;
    const pending = '{"event":"invoice.update","data":{"id":7,"status":"pending"}}';
    const success = '{"event":"invoice.update","data":{"id":7,"status":"success"}}';
    expect(key(pending)).not.toBe(key(success));
    expect(key(pending)).toBe(key(pending));
  });

  it.each(['{"event":"transfer.success"}', '{"event":"a","data":{"id":9007199254740993}}'])(
    "falls back to a body hash when the id is missing or unsafe: %s",
    (body) => {
      const key = `sha256:${createHash("sha256").update(body).digest("hex")}`;
      expect(verifyPaystack(buf(body), sign(body), SECRET).providerEventId).toBe(key);
    },
  );

  it("accepts an upper-case hex signature", () => {
    const body = '{"event":"a","data":{"id":1}}';
    const headers = { "x-paystack-signature": hmac("sha512", body).toUpperCase() };
    expect(verifyPaystack(buf(body), headers, SECRET).providerEventId).toMatch(/^a:1:sha256:[0-9a-f]{64}$/);
  });

  it("rejects a bad signature", () => {
    const body = '{"event":"charge.success","data":{"id":1}}';
    expect(() => verifyPaystack(buf(body), sign(body, "wrong"), SECRET)).toThrow(InvalidSignature);
  });

  it("rejects a SHA-256 length signature", () => {
    expect(() => verifyPaystack(buf("{}"), { "x-paystack-signature": hmac("sha256", "{}") }, SECRET)).toThrow(InvalidSignature);
  });
});

describe("GitHub", () => {
  const body = '{"action":"opened","number":1}';
  const sign = (secret = SECRET) => ({
    "x-hub-signature-256": `sha256=${hmac("sha256", body, secret)}`,
    "x-github-delivery": "guid-1",
    "x-github-event": "pull_request",
  });

  it("accepts a valid signature and uses the delivery GUID", () => {
    expect(verifyGitHub(buf(body), sign(), SECRET)).toEqual({ providerEventId: "guid-1", eventType: "pull_request.opened" });
  });

  it("rejects a bad signature", () => {
    expect(() => verifyGitHub(buf(body), sign("wrong"), SECRET)).toThrow(InvalidSignature);
  });

  it("rejects the legacy sha1 header alone", () => {
    const headers = { "x-hub-signature": `sha1=${hmac("sha1", body)}`, "x-github-delivery": "g" };
    expect(() => verifyGitHub(buf(body), headers, SECRET)).toThrow(InvalidSignature);
  });

  it("rejects a missing delivery id", () => {
    const headers: Record<string, string> = sign();
    delete headers["x-github-delivery"];
    expect(() => verifyGitHub(buf(body), headers, SECRET)).toThrow(InvalidSignature);
  });
});

describe("payload helpers", () => {
  it("only returns JSON objects", () => {
    expect(objectOrNull('{"a":1}')).toEqual({ a: 1 });
    for (const bad of ["[1]", "1", "null", '"x"', "{"]) expect(objectOrNull(bad)).toBeNull();
  });

  it("only accepts short printable identifiers", () => {
    expect(cleanId(7)).toBe("7");
    for (const bad of ["", "a b", "a\n", "é", "x".repeat(201), 1.5, {}, null, true]) expect(cleanId(bad)).toBeNull();
  });
});
