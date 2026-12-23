import { requireUser } from "@/server/auth";
import { showDelivery } from "@/server/deliveries";
import { json, route, uuidParam } from "@/server/http";

export const GET = route(async (request: Request, { params }: { params: Promise<{ id: string }> }) => {
  const user = await requireUser(request);
  return json({ data: await showDelivery(user, uuidParam((await params).id)) });
});
