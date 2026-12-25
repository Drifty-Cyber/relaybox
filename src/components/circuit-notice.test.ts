import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { DeliveryStatus } from "@/lib/types";
import { CircuitNotice } from "./circuit-notice";

const html = (status: DeliveryStatus, circuit_open_until: string | null) =>
  renderToStaticMarkup(
    createElement(CircuitNotice, {
      delivery: { status, circuit_open_until, destination_id: "d-1", destination_name: "orders <b>", source_id: "s-1" },
    }),
  );
const UNTIL = "2026-01-01T12:30:00+00:00";

describe("circuit notice", () => {
  it.each([
    ["dead", "A retry only queues until the circuit closes, not before 2026-01-01 12:30 UTC."],
    ["pending", "This delivery is queued and will be sent when the circuit closes, not before 2026-01-01 12:30 UTC."],
  ] as const)("explains the wait for a %s delivery and links to Reset circuit", (status, text) => {
    const out = html(status, UNTIL);
    expect(out).toContain(text);
    expect(out).toContain('href="/sources/s-1#destination-d-1"');
    expect(out).toContain("Reset circuit");
    expect(out).toContain("orders &lt;b&gt;");
  });

  it("shows nothing when the circuit is not holding the delivery", () => {
    expect(html("dead", null)).toBe("");
    expect(html("pending", null)).toBe("");
    expect(html("delivered", UNTIL)).toBe("");
  });
});
