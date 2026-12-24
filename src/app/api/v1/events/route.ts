import { requireUser } from "@/server/auth";
import { listEvents } from "@/server/events";
import { json, route } from "@/server/http";

export const GET = route(async (request: Request) => {
  const user = await requireUser(request);
  const q = new URL(request.url).searchParams;
  return json(await listEvents(user, { source: q.get("source"), type: q.get("type"), status: q.get("status"), cursor: q.get("cursor") }));
});
