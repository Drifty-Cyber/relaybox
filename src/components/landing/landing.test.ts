import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RelayDemo } from "./relay-demo";

describe("landing simulation", () => {
  it("is labelled as a simulation and starts with the receiver down", () => {
    const html = renderToStaticMarkup(createElement(RelayDemo));
    expect(html).toContain("Simulation. It runs in your browser on sample data; nothing is sent anywhere.");
    expect(html).toContain("Down: returns 503");
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-checked="false"');
    expect(html).toContain('role="log"');
    expect(html).toContain("Send another webhook");
    expect(html).toContain("503 from receiver; a retry is scheduled");
    expect(html).toContain("evt_sim_001");
  });

  it("makes no network calls: no fetch, XHR, WebSocket, beacon or server action in its source", () => {
    const source = readFileSync(join(__dirname, "relay-demo.tsx"), "utf8");
    for (const api of ["fetch(", "XMLHttpRequest", "WebSocket", "EventSource", "sendBeacon", '"use server"', "@/server", "@/lib/api"]) {
      expect(source).not.toContain(api);
    }
  });

  it("contains no em dashes in landing copy", () => {
    for (const file of ["relay-demo.tsx", "log-entry.tsx", "../../app/page.tsx", "../../app/opengraph-image.tsx"]) {
      expect(readFileSync(join(__dirname, file), "utf8")).not.toContain("\u2014");
    }
  });
});
