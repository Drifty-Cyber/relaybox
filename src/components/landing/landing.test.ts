import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { JourneyLog } from "./journey-log";
import { RelayDemo } from "./relay-demo";

describe("landing simulation", () => {
  it("is labelled as a simulation and starts with the receiver down", () => {
    const html = renderToStaticMarkup(createElement(RelayDemo));
    expect(html).toContain("Simulation. It runs in your browser on sample data; nothing is sent anywhere.");
    expect(html).toContain("Down: returns 503");
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-checked="false"');
    expect(html).toContain('role="log"');
    expect(html).toContain("Send a sample webhook");
  });

  it("makes no network calls: no fetch, XHR, WebSocket, beacon or server action in its source", () => {
    const source = readFileSync(join(__dirname, "relay-demo.tsx"), "utf8");
    for (const api of ["fetch(", "XMLHttpRequest", "WebSocket", "EventSource", "sendBeacon", '"use server"', "@/server", "@/lib/api"]) {
      expect(source).not.toContain(api);
    }
  });

  it("labels the hero log as illustrative", () => {
    const html = renderToStaticMarkup(createElement(JourneyLog));
    expect(html).toContain("sample log");
    expect(html).toContain("Illustrative entries");
  });

  it("contains no em dashes in landing copy", () => {
    for (const file of ["relay-demo.tsx", "journey-log.tsx", "../../app/page.tsx", "../../app/opengraph-image.tsx"]) {
      expect(readFileSync(join(__dirname, file), "utf8")).not.toContain("\u2014");
    }
  });
});
