import { describe, expect, it } from "vitest";
import { buildCsp, newNonce } from "./csp";

describe("buildCsp", () => {
  it("allows scripts only by nonce in production, with no unsafe-inline or unsafe-eval", () => {
    const csp = buildCsp("abc123", false);
    const script = csp.split("; ").find((d) => d.startsWith("script-src"));

    expect(script).toBe("script-src 'self' 'nonce-abc123' 'strict-dynamic'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("upgrade-insecure-requests");
  });

  it("adds unsafe-eval only in development", () => {
    expect(buildCsp("n", true)).toContain("'unsafe-eval'");
    expect(buildCsp("n", false)).not.toContain("'unsafe-eval'");
  });
});

describe("newNonce", () => {
  it("returns a fresh 128-bit base64 value each call", () => {
    const a = newNonce();
    const b = newNonce();

    expect(a).not.toBe(b);
    expect(atob(a)).toHaveLength(16);
  });
});
