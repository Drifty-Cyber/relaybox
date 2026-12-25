import { describe, expect, it } from "vitest";
import { Backoff } from "./backoff";
import { signatureHeader, verifySignature } from "./signer";

describe("backoff", () => {
  it("grows the ceiling exponentially and caps it", () => {
    const backoff = new Backoff(10, 3600);
    expect([1, 2, 3, 4, 8, 9, 20, 1000].map((n) => backoff.ceiling(n))).toEqual([10, 20, 40, 80, 1280, 2560, 3600, 3600]);
  });

  it("applies full jitter between 1 second and the ceiling", () => {
    expect(new Backoff(10, 3600, (lo) => lo).delay(5)).toBe(1);
    expect(new Backoff(10, 3600, (_lo, hi) => hi).delay(5)).toBe(160);
  });

  it("spreads real delays across the window", () => {
    const backoff = new Backoff(10, 3600);
    const delays = Array.from({ length: 200 }, () => backoff.delay(6));
    expect(Math.min(...delays)).toBeGreaterThanOrEqual(1);
    expect(Math.max(...delays)).toBeLessThanOrEqual(320);
    expect(new Set(delays).size).toBeGreaterThan(50);
  });
});

describe("outbound signature", () => {
  it("verifies for a receiver and rejects tampering, malformed headers and stale timestamps", () => {
    const header = signatureHeader("rbx_secret", 1_700_000_000, '{"a":1}');
    expect(header).toMatch(/^t=1700000000,v1=[0-9a-f]{64}$/);
    expect(verifySignature(header, '{"a":1}', "rbx_secret", 1_700_000_100)).toBe(true);
    expect(verifySignature(header, '{"a":2}', "rbx_secret", 1_700_000_100)).toBe(false);
    expect(verifySignature(header, '{"a":1}', "rbx_other", 1_700_000_100)).toBe(false);
    expect(verifySignature(header, '{"a":1}', "rbx_secret", 1_700_001_000)).toBe(false);
    expect(verifySignature(header, '{"a":1}', "rbx_secret", 1_699_999_000)).toBe(false);
    expect(verifySignature(`${header}\n`, '{"a":1}', "rbx_secret", 1_700_000_100)).toBe(false);
    expect(verifySignature("t=1700000000,v1=abc", '{"a":1}', "rbx_secret", 1_700_000_100)).toBe(false);
  });
});
