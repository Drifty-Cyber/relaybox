import { describe, expect, it } from "vitest";
import { formatPayload } from "./payload";

describe("formatPayload", () => {
  it("pretty-prints JSON objects", () => {
    expect(formatPayload('{"a":1,"b":[1,2]}')).toEqual({
      kind: "json",
      text: JSON.stringify({ a: 1, b: [1, 2] }, null, 2),
    });
  });

  it("pretty-prints arrays", () => {
    expect(formatPayload("[1]").kind).toBe("json");
  });

  it("returns invalid JSON untouched", () => {
    expect(formatPayload("{not json")).toEqual({ kind: "text", text: "{not json" });
  });

  it("treats scalar JSON and form bodies as raw text", () => {
    expect(formatPayload("42")).toEqual({ kind: "text", text: "42" });
    expect(formatPayload("a=1&b=2")).toEqual({ kind: "text", text: "a=1&b=2" });
  });

  it("never alters HTML-looking content", () => {
    const html = "<script>alert(1)</script>";
    expect(formatPayload(html)).toEqual({ kind: "text", text: html });
    expect(formatPayload('{"x":"<img src=x onerror=1>"}').text).toContain("<img src=x onerror=1>");
  });

  it("handles empty input", () => {
    expect(formatPayload("")).toEqual({ kind: "text", text: "" });
  });
});
