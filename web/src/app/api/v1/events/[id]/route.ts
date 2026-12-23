import { requireUser } from "@/server/auth";
import { showEvent } from "@/server/events";
import { json, route, uuidParam } from "@/server/http";

export const GET = route(async (request: Request, { params }: { params: Promise<{ id: string }> }) => {
  const user = await requireUser(request);
  return json({ data: await showEvent(user, uuidParam((await params).id)) });
});
