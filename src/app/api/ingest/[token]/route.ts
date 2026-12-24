import { clientIp } from "@/server/client-ip";
import { config } from "@/server/config";
import { HttpError, json, readBody, route } from "@/server/http";
import { findSource, receive } from "@/server/ingest/ingest";
import { enforce } from "@/server/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Public endpoint the providers call. The provider signature is the security boundary. */
export const POST = route(async (request: Request, context: { params: Promise<{ token: string }> }) => {
  const { token } = await context.params;
  if (!/^[A-Za-z0-9]{40}$/.test(token)) throw new HttpError(404, "Not found.");

  // IP first, so a blocked caller cannot keep using up a source's budget. Skipped when the IP is unknown.
  const ip = clientIp(request.headers);
  await enforce([
    ...(ip ? [{ key: `ingest:ip:${ip}`, max: config.ingest.perIpPerMinute(), windowSeconds: 60 }] : []),
    { key: `ingest:token:${token}`, max: config.ingest.perTokenPerMinute(), windowSeconds: 60 },
  ]);

  const body = await readBody(request, config.ingest.maxBodyBytes());

  const source = await findSource(token);
  if (!source) throw new HttpError(404, "Not found.");

  const result = await receive(source, body, Object.fromEntries(request.headers));

  return json({ received: true, event_id: result.eventId, duplicate: result.duplicate });
});
