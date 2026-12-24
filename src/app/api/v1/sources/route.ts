import { requireUser } from "@/server/auth";
import { json, readJson, route } from "@/server/http";
import { createSource, listSources } from "@/server/sources";

export const GET = route(async (request: Request) => {
  const user = await requireUser(request);
  return json({ data: await listSources(user.id) });
});

export const POST = route(async (request: Request) => {
  const user = await requireUser(request);
  return json({ data: await createSource(user.id, await readJson(request)) }, 201);
});
