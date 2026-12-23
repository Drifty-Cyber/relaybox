import { requireUser } from "@/server/auth";
import { retryDelivery } from "@/server/deliveries";
import { json, route, uuidParam } from "@/server/http";

export const POST = route(async (request: Request, { params }: { params: Promise<{ id: string }> }) => {
  const user = await requireUser(request);
  return json({ data: await retryDelivery(user, uuidParam((await params).id)) });
});
