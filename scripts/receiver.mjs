#!/usr/bin/env node
// Reference receiver for local testing: verifies the Relaybox signature the way a real
// receiver should, logs each delivery, and can be told to fail. Never deploy this.
//
//   RELAYBOX_SECRET=rbx_... node scripts/receiver.mjs            (listens on 127.0.0.1:8443)
//   PORT=9000 RELAYBOX_SECRET=rbx_... node scripts/receiver.mjs
//   RELAYBOX_SECRET=rbx_a,rbx_b node scripts/receiver.mjs     (one receiver for several destinations)
//
// Add ?fail to the destination URL to get 500s (to watch retries, dead letters and the
// circuit breaker). Locally, Relaybox only delivers to it with RELAYBOX_ALLOW_HTTP=true and
// RELAYBOX_SSRF_ALLOW_PRIVATE=true, which production ignores.
import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const secrets = (process.env.RELAYBOX_SECRET ?? "").split(",").map((x) => x.trim()).filter(Boolean);
const port = Number(process.env.PORT ?? 8443);
const TOLERANCE_SECONDS = 300;

export function verify(header, body, key, now = Math.floor(Date.now() / 1000)) {
  const match = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/.exec(header ?? "");
  if (!key || !match || Math.abs(now - Number(match[1])) > TOLERANCE_SECONDS) return false;
  const expected = createHmac("sha256", key).update(`${match[1]}.`).update(body).digest();
  const given = Buffer.from(match[2], "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

const isMain = process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  if (secrets.length === 0) console.warn("RELAYBOX_SECRET is not set: every delivery will fail verification.");
  createServer((req, res) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size <= 1024 * 1024) chunks.push(chunk);
    });
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const valid = secrets.some((key) => verify(req.headers["relaybox-signature"], body, key));
      console.log(
        JSON.stringify({
          at: new Date().toISOString(),
          event_id: req.headers["relaybox-event-id"] ?? null,
          kind: req.headers["relaybox-delivery-kind"] ?? null,
          attempt: req.headers["relaybox-attempt"] ?? null,
          signature_valid: valid,
          bytes: size,
        }),
      );
      if (!valid) return void res.writeHead(401).end("bad signature");
      if (new URL(req.url ?? "/", "http://x").searchParams.has("fail")) return void res.writeHead(500).end("failing on purpose");
      res.writeHead(200).end("ok");
    });
  }).listen(port, "127.0.0.1", () => console.log(`receiver listening on http://127.0.0.1:${port}`));
}
