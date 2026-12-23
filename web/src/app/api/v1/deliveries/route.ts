import { requireUser } from "@/server/auth";
import { listDeliveries } from "@/server/deliveries";
import { json, route } from "@/server/http";

export const GET = route(async (request: Request) => {
  const user = await requireUser(request);
  const q = new URL(request.url).searchParams;
  return json(await listDeliveries(user, { status: q.get("status"), cursor: q.get("cursor") }));
});
