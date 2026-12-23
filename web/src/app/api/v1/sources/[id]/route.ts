import { requireUser } from "@/server/auth";
import { json, readJson, route, uuidParam } from "@/server/http";
import { deleteSource, getSource, updateSource } from "@/server/sources";

type Context = { params: Promise<{ id: string }> };

export const GET = route(async (request: Request, { params }: Context) => {
  const user = await requireUser(request);
  const id = uuidParam((await params).id);
  return json({ data: await getSource(user.id, id) });
});

export const PATCH = route(async (request: Request, { params }: Context) => {
  const user = await requireUser(request);
  const id = uuidParam((await params).id);
  return json({ data: await updateSource(user.id, id, await readJson(request)) });
});

export const DELETE = route(async (request: Request, { params }: Context) => {
  const user = await requireUser(request);
  const id = uuidParam((await params).id);
  await deleteSource(user.id, id);
  return new Response(null, { status: 204 });
});
