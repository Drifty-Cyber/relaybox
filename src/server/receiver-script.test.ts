import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verify } from "../../scripts/receiver.mjs";

const sign = (t: number, body: string, key: string) => `t=${t},v1=${createHmac("sha256", key).update(`${t}.${body}`).digest("hex")}`;

describe("reference receiver", () => {
  it("accepts a valid Relaybox signature and rejects tampering, wrong keys and stale timestamps", () => {
    const now = 1_800_000_000;
    const body = Buffer.from('{"id":"evt"}');
    const header = sign(now, '{"id":"evt"}', "rbx_key");

    expect(verify(header, body, "rbx_key", now)).toBe(true);
    expect(verify(header, Buffer.from('{"id":"evx"}'), "rbx_key", now)).toBe(false);
    expect(verify(header, body, "rbx_other", now)).toBe(false);
    expect(verify(header, body, "rbx_key", now + 301)).toBe(false);
    expect(verify("garbage", body, "rbx_key", now)).toBe(false);
    expect(verify(header, body, "", now)).toBe(false);
  });
});
