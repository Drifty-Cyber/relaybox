import { requireUser } from "@/server/auth";
import { json, route, uuidParam } from "@/server/http";
import { resetCircuit } from "@/server/destinations";


type Context = { params: Promise<{ id: string }> };

export const POST = route(async (request: Request, { params }: Context) => {
  const user = await requireUser(request);
  const id = uuidParam((await params).id);
  return json({ data: await resetCircuit(user.id, id) });
});
