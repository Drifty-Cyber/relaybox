import { describe, expect, it } from "vitest";
import { isIdempotencyKey, isUuid, newIdempotencyKey, safeNextPath } from "./validate";

describe("safeNextPath", () => {
  it("allows internal paths", () => {
    expect(safeNextPath("/events?status=dead")).toBe("/events?status=dead");
    expect(safeNextPath("/")).toBe("/");
  });

  it.each([
    "//evil.com",
    "/\\evil.com",
    "https://evil.com",
    "javascript:alert(1)",
    "evil.com",
    "/ok\nSet-Cookie: x=1",
    "/" + "a".repeat(300),
    "",
    undefined,
    null,
    42,
    ["/ok"],
  ])("falls back for %j", (input) => {
    expect(safeNextPath(input)).toBe("/sources");
  });

  it("uses a custom fallback", () => {
    expect(safeNextPath("//x", "/events")).toBe("/events");
  });
});

describe("isUuid", () => {
  it("accepts UUIDs", () => {
    expect(isUuid("123e4567-e89b-42d3-a456-426614174000")).toBe(true);
    expect(isUuid("123E4567-E89B-42D3-A456-426614174000")).toBe(true);
  });

  it.each(["", "..", "../x", "123e4567-e89b-42d3-a456-42661417400", "123e4567-e89b-42d3-a456-426614174000/x", 5, null])(
    "rejects %j",
    (value) => {
      expect(isUuid(value)).toBe(false);
    },
  );
});

describe("idempotency keys", () => {
  it("generates keys the API accepts, fresh each time", () => {
    const a = newIdempotencyKey();
    const b = newIdempotencyKey();
    expect(isIdempotencyKey(a)).toBe(true);
    expect(a).not.toBe(b);
  });

  it.each(["short", "has space 12345", "bad/char/12345", "x".repeat(129), "", null, 12345678])("rejects %j", (v) => {
    expect(isIdempotencyKey(v)).toBe(false);
  });

  it("a double submit of the same rendered form carries the same key", () => {
    const rendered = newIdempotencyKey();
    const first = new FormData();
    const second = new FormData();
    first.set("idempotency_key", rendered);
    second.set("idempotency_key", rendered);
    expect(first.get("idempotency_key")).toBe(second.get("idempotency_key"));
  });
});
