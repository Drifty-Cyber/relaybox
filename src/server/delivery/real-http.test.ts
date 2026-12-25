import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createServer as createTlsServer } from "node:tls";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useDatabase } from "@/test/db";
import { processDelivery } from "./processor";
import { send } from "./sender";
import { verifySignature } from "./signer";
import { attemptRows, deliveryRow, fakeDns, pendingDelivery } from "./test-helpers";
import { setResolver, type ResolvedTarget } from "./url-guard";

/* Real sockets, no mocks: proves the pin, the redirect rule, the caps and the timeouts. */

useDatabase();

let server: Server;
let port: number;
let seen: { url: string; headers: IncomingHttpHeaders; body: string }[] = [];

beforeAll(async () => {
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      seen.push({ url: request.url!, headers: request.headers, body: Buffer.concat(chunks).toString() });
      switch (request.url) {
        case "/redirect":
          response.writeHead(302, { Location: `http://127.0.0.1:${port}/followed` }).end();
          break;
        case "/big":
          response.writeHead(500).end("y".repeat(50_000));
          break;
        case "/binary":
          response.end(Buffer.concat([Buffer.from([0, 0xff]), Buffer.from("é".repeat(3000))]));
          break;
        case "/huge-declared":
          response.writeHead(200, { "Content-Length": String(5 * 1024 * 1024) }).write("x");
          break;
        case "/huge-streamed":
          response.writeHead(200);
          response.end(Buffer.alloc(2 * 1024 * 1024, "z"));
          break;
        case "/slow":
          break;
        case "/cut":
          response.writeHead(200, { "Content-Length": "100" });
          response.write("half", () => response.socket?.destroy());
          break;
        default:
          response.end("ok");
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
  vi.stubEnv("RELAYBOX_ALLOW_HTTP", "true");
  vi.stubEnv("RELAYBOX_SSRF_ALLOW_PRIVATE", "true");
  vi.stubEnv("RELAYBOX_ALLOWED_PORTS", String(port));
});

afterAll(async () => {
  vi.unstubAllEnvs();
  setResolver(null);
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  seen = [];
});

const target = (path: string, host = "pinned.relaybox.invalid", toPort = port, protocol = "http"): ResolvedTarget => ({
  url: new URL(`${protocol}://${host}:${toPort}${path}`),
  host,
  port: toPort,
  ip: "127.0.0.1",
  family: 4,
});

const sendTo = (to: ResolvedTarget, timeoutSeconds = 5) =>
  send(to, { body: '{"id":"evt_real"}', headers: { "Relaybox-Signature": "t=1,v1=abc" }, contentType: "application/json", timeoutSeconds });

describe("real delivery over a socket", () => {
  it("connects to the pinned IP when the hostname does not resolve, keeping the Host header", async () => {
    // .invalid never resolves in DNS; only the pinned lookup can make this work.
    const result = await sendTo(target("/hook?x=1"));

    expect(result).toMatchObject({ outcome: "success", statusCode: 200, responseExcerpt: "ok" });
    expect(seen[0]).toMatchObject({ url: "/hook?x=1", body: '{"id":"evt_real"}' });
    expect(seen[0].headers).toMatchObject({
      host: `pinned.relaybox.invalid:${port}`,
      "user-agent": "Relaybox/1.0",
      "content-type": "application/json",
      "relaybox-signature": "t=1,v1=abc",
    });
  });

  it("uses the hostname for TLS SNI and rejects an unverifiable server", async () => {
    let sni: string | undefined;
    const tls = createTlsServer({
      SNICallback: (name, callback) => {
        sni = name;
        callback(new Error("no certificate"));
      },
    });
    await new Promise<void>((resolve) => tls.listen(0, "127.0.0.1", resolve));

    const result = await sendTo(target("/", "secure.relaybox.invalid", (tls.address() as AddressInfo).port, "https"));
    tls.close();

    expect(sni).toBe("secure.relaybox.invalid");
    expect(result.outcome).toBe("network_error");
  });

  it("does not follow a real redirect", async () => {
    const result = await sendTo(target("/redirect"));

    expect(result).toMatchObject({ outcome: "http_error", statusCode: 302, error: "Redirect not followed" });
    expect(seen.map((r) => r.url)).toEqual(["/redirect"]);
  });

  it("keeps only an excerpt of a large response", async () => {
    const result = await sendTo(target("/big"));

    expect(result.statusCode).toBe(500);
    expect(Buffer.byteLength(result.responseExcerpt!)).toBe(2048);
  });

  it("keeps the excerpt storable: no NUL, valid UTF-8, at most 2048 bytes", async () => {
    const { responseExcerpt } = await sendTo(target("/binary"));

    expect(responseExcerpt!.startsWith("??é")).toBe(true);
    expect(responseExcerpt!.endsWith("é")).toBe(true);
    expect(Buffer.byteLength(responseExcerpt!)).toBeLessThanOrEqual(2048);
  });

  it.each(["/huge-declared", "/huge-streamed"])("aborts an oversized response (%s)", async (path) => {
    expect(await sendTo(target(path))).toMatchObject({ outcome: "network_error", error: "Response too large" });
  });

  it("reports a timeout", async () => {
    expect(await sendTo(target("/slow"), 1)).toMatchObject({ outcome: "timeout", error: "Timed out" });
  });

  it("reports a truncated response and a refused connection as network errors", async () => {
    expect((await sendTo(target("/cut"))).outcome).toBe("network_error");
    expect((await sendTo(target("/", "gone.relaybox.invalid", 1))).outcome).toBe("network_error");
  });

  it("returns an error, not a throw, for an invalid header value", async () => {
    const result = await send(target("/"), { body: "", headers: { "X-Bad": "a\r\nb" }, contentType: "text/plain", timeoutSeconds: 5 });

    expect(result.outcome).toBe("network_error");
    expect(seen).toHaveLength(0);
  });

  it("ignores proxy environment variables", async () => {
    for (const name of ["HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "ALL_PROXY"]) vi.stubEnv(name, "http://127.0.0.1:1");
    vi.stubEnv("NODE_USE_ENV_PROXY", "1");

    expect((await sendTo(target("/hook"))).outcome).toBe("success");
    expect(seen[0].url).toBe("/hook");
  });

  it("delivers end to end: DNS check, pin, signature and recorded attempt", async () => {
    fakeDns().set("pinned.relaybox.invalid", ["127.0.0.1"]);
    const delivery = await pendingDelivery({ url: `http://pinned.relaybox.invalid:${port}/hook` });

    await processDelivery(delivery.id);

    expect((await deliveryRow(delivery.id)).status).toBe("delivered");
    expect(await attemptRows(delivery.id)).toMatchObject([{ outcome: "success", response_excerpt: "ok" }]);
    const header = seen[0].headers["relaybox-signature"] as string;
    expect(verifySignature(header, seen[0].body, delivery.destination.secret)).toBe(true);
    expect(seen[0].body).toBe(delivery.payload);
  });
});
