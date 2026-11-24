import { describe, expect, it } from "vitest";
import { parseEventTypes, parseOptionalInt } from "./forms";

describe("parseEventTypes", () => {
  it("splits, trims and dedupes", () => {
    expect(parseEventTypes(" a.b , c.d,a.b ,, ")).toEqual(["a.b", "c.d"]);
  });
  it("returns null for blank input (all events)", () => {
    expect(parseEventTypes("  , ")).toBeNull();
    expect(parseEventTypes("")).toBeNull();
  });
});

describe("parseOptionalInt", () => {
  it("treats blank as unset", () => {
    expect(parseOptionalInt("", "X", 1, 5)).toEqual({});
    expect(parseOptionalInt(null, "X", 1, 5)).toEqual({});
  });
  it("accepts in-range integers", () => {
    expect(parseOptionalInt("5", "X", 1, 5)).toEqual({ value: 5 });
  });
  it("rejects out-of-range and non-integers", () => {
    expect(parseOptionalInt("0", "X", 1, 5).error).toMatch(/between 1 and 5/);
    expect(parseOptionalInt("6", "X", 1, 5).error).toBeDefined();
    expect(parseOptionalInt("1.5", "X", 1, 5).error).toBeDefined();
    expect(parseOptionalInt("abc", "X", 1, 5).error).toBeDefined();
  });
});
