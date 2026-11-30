import { describe, expect, it } from "vitest";
import { clientIpHeaders } from "./client-ip";

const KEY = "k".repeat(43);
const trusted = { RELAYBOX_TRUST_PROXY: "true", RELAYBOX_DASHBOARD_KEY: KEY };

describe("clientIpHeaders", () => {
  it("forwards nothing unless the proxy is explicitly trusted", () => {
    expect(clientIpHeaders("203.0.113.9", { RELAYBOX_DASHBOARD_KEY: KEY })).toBeUndefined();
    expect(clientIpHeaders("203.0.113.9", { RELAYBOX_TRUST_PROXY: "1", RELAYBOX_DASHBOARD_KEY: KEY })).toBeUndefined();
  });

  it("forwards nothing without a strong dashboard key", () => {
    expect(clientIpHeaders("203.0.113.9", { RELAYBOX_TRUST_PROXY: "true" })).toBeUndefined();
    expect(clientIpHeaders("203.0.113.9", { RELAYBOX_TRUST_PROXY: "true", RELAYBOX_DASHBOARD_KEY: "short" })).toBeUndefined();
  });

  it("forwards the first X-Forwarded-For entry with the key when trusted", () => {
    expect(clientIpHeaders("203.0.113.9, 10.0.0.1", trusted)).toEqual({
      "X-Relaybox-Client-Ip": "203.0.113.9",
      "X-Relaybox-Dashboard-Key": KEY,
    });
    expect(clientIpHeaders("2001:db8::1", trusted)?.["X-Relaybox-Client-Ip"]).toBe("2001:db8::1");
  });

  it("never sends a non-IP value", () => {
    expect(clientIpHeaders("evil\r\nX-Injected: 1", trusted)).toBeUndefined();
    expect(clientIpHeaders("", trusted)).toBeUndefined();
    expect(clientIpHeaders(null, trusted)).toBeUndefined();
  });
});
