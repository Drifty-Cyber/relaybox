import { describe, expect, it } from "vitest";
import { SECRET_WARNING, secretNoticeFrom } from "./secret";

describe("secretNoticeFrom", () => {
  it("builds a notice from a create or rotate response", () => {
    expect(secretNoticeFrom({ data: {}, signing_secret: "rbx_abcDEF123456" }, "Title")).toEqual({
      secret: "rbx_abcDEF123456",
      title: "Title",
    });
  });

  it("returns null when no secret was returned", () => {
    expect(secretNoticeFrom({ data: {} }, "T")).toBeNull();
    expect(secretNoticeFrom(null, "T")).toBeNull();
    expect(secretNoticeFrom("rbx_abcdefghij", "T")).toBeNull();
  });

  it("drops values that do not look like a Relaybox secret", () => {
    expect(secretNoticeFrom({ signing_secret: "whsec_abcdefghij" }, "T")).toBeNull();
    expect(secretNoticeFrom({ signing_secret: "rbx_<script>alert(1)</script>" }, "T")).toBeNull();
    expect(secretNoticeFrom({ signing_secret: 5 }, "T")).toBeNull();
  });

  it("warns that the secret is shown once", () => {
    expect(SECRET_WARNING).toMatch(/will not be shown again/);
  });
});
