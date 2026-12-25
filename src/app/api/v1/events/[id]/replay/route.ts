import { requireUser } from "@/server/auth";
import { json, readJson, route, uuidParam } from "@/server/http";
import { replayEvent } from "@/server/replay";

export const POST = route(async (request: Request, { params }: { params: Promise<{ id: string }> }) => {
  const user = await requireUser(request);
  const id = uuidParam((await params).id);
  const result = await replayEvent(user, id, request.headers.get("idempotency-key"), await readJson(request));
  return json({ data: result.response }, result.replayed ? 200 : 201, {
    "Idempotent-Replayed": result.replayed ? "true" : "false",
  });
});
