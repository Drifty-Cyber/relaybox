import { requireUser } from "@/server/auth";
import { json, readJson, route, uuidParam } from "@/server/http";
import { createDestination, listDestinations } from "@/server/destinations";


type Context = { params: Promise<{ id: string }> };

export const GET = route(async (request: Request, { params }: Context) => {
  const user = await requireUser(request);
  const id = uuidParam((await params).id);
  return json({ data: await listDestinations(user.id, id) });
});

export const POST = route(async (request: Request, { params }: Context) => {
  const user = await requireUser(request);
  const id = uuidParam((await params).id);
  return json(await createDestination(user.id, id, await readJson(request)), 201);
});
