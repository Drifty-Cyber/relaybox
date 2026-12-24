import "server-only";
import http, { type ClientRequest, type IncomingMessage } from "node:http";
import https from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { config } from "../config";
import type { ResolvedTarget } from "./url-guard";

export type AttemptOutcome = "success" | "http_error" | "network_error" | "timeout" | "blocked";

export type SendResult = {
  outcome: AttemptOutcome;
  statusCode: number | null;
  error: string | null;
  responseExcerpt: string | null;
};

export type OutboundRequest = {
  body: string | Buffer;
  headers: Record<string, string>;
  contentType: string;
  timeoutSeconds: number;
};

const CONNECT_TIMEOUT_SECONDS = 5;
const USER_AGENT = "Relaybox/1.0";

/** Postgres text cannot hold NUL, and a hostile receiver must not be able to make recording fail. */
const clip = (message: string) => message.replace(/\u0000/g, "?").slice(0, 480);

/** At most `maxBytes` bytes, never splitting a UTF-8 sequence; invalid bytes become "?". */
function excerptOf(chunks: Buffer[], maxBytes: number): string {
  const bytes = Buffer.concat(chunks).subarray(0, maxBytes);
  return new TextDecoder("utf-8").decode(bytes, { stream: true }).replace(/[\u0000\uFFFD]/g, "?");
}

const failure = (outcome: "network_error" | "timeout", error: string): SendResult => ({
  outcome,
  statusCode: null,
  error: clip(error),
  responseExcerpt: null,
});

/**
 * Sends one delivery attempt to an address that already passed checkUrl (ADR 0004).
 * The connection is pinned to that address (no second DNS lookup, while Host and
 * TLS SNI keep the hostname), redirects are not followed, proxy variables are
 * ignored (agent: false) and only a bounded excerpt of the response is kept.
 */
export function send(target: ResolvedTarget, outbound: OutboundRequest): Promise<SendResult> {
  const { timeoutSeconds } = outbound;
  const excerptBytes = config.delivery.responseExcerptBytes;
  const maxBytes = config.delivery.maxResponseBytes;

  return new Promise((resolve) => {
    let request: ClientRequest | undefined;
    let settled = false;
    let responded = false;
    const timers: NodeJS.Timeout[] = [];

    const finish = (result: SendResult) => {
      if (settled) return;
      settled = true;
      timers.forEach(clearTimeout);
      request?.destroy();
      resolve(result);
    };
    const timedOut = () => finish(failure("timeout", "Timed out"));

    const onResponse = (response: IncomingMessage) => {
      responded = true;
      const status = response.statusCode ?? 0;
      const chunks: Buffer[] = [];
      let kept = 0;
      let received = 0;
      const tooLarge = () => finish(failure("network_error", "Response too large"));

      response.on("error", (error) => finish(failure("network_error", error.message)));
      if (Number(response.headers["content-length"] ?? 0) > maxBytes) return tooLarge();

      response.on("data", (chunk: Buffer) => {
        received += chunk.length;
        if (received > maxBytes) return tooLarge();
        if (kept < excerptBytes) {
          chunks.push(chunk);
          kept += chunk.length;
        }
      });
      response.on("end", () => {
        if (!response.complete) return finish(failure("network_error", "Response was cut short"));
        const ok = status >= 200 && status < 300;
        const error = ok ? null : status >= 300 && status < 400 ? "Redirect not followed" : `HTTP ${status}`;
        finish({
          outcome: ok ? "success" : "http_error",
          statusCode: status,
          error,
          responseExcerpt: excerptOf(chunks, excerptBytes),
        });
      });
    };

    try {
      const secure = target.url.protocol === "https:";
      // Whatever name is asked for, answer only with the checked address.
      const lookup: LookupFunction = (_hostname, options, callback) => {
        if (options.all) callback(null, [{ address: target.ip, family: target.family }]);
        else callback(null, target.ip, target.family);
      };
      const body = Buffer.isBuffer(outbound.body) ? outbound.body : Buffer.from(outbound.body, "utf8");

      request = (secure ? https : http).request({
        method: "POST",
        // An IP literal skips lookup, so connect to the checked address itself.
        hostname: isIP(target.host) ? target.ip : target.host,
        port: target.port,
        path: `${target.url.pathname}${target.url.search}`,
        lookup,
        agent: false,
        ...(secure ? { servername: isIP(target.host) ? "" : target.host, rejectUnauthorized: true } : {}),
        headers: {
          ...outbound.headers,
          Host: target.url.host,
          "User-Agent": USER_AGENT,
          "Content-Type": outbound.contentType,
          "Content-Length": String(body.length),
        },
      });

      request.on("response", onResponse);
      request.on("error", (error) => finish(failure("network_error", error.message)));
      request.on("close", () => {
        // Covers endings that emit neither a response nor an error (for example a protocol upgrade).
        if (!responded) finish(failure("network_error", "Connection closed"));
      });

      const connectTimer = setTimeout(timedOut, Math.min(CONNECT_TIMEOUT_SECONDS, timeoutSeconds) * 1000);
      timers.push(connectTimer, setTimeout(timedOut, timeoutSeconds * 1000));
      request.on("socket", (socket) => {
        socket.once(secure ? "secureConnect" : "connect", () => clearTimeout(connectTimer));
      });

      request.end(body);
    } catch (error) {
      finish(failure("network_error", error instanceof Error ? error.message : "Request failed"));
    }
  });
}
