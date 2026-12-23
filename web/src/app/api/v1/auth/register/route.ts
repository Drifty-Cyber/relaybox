import { register } from "@/server/auth";
import { clientIp } from "@/server/client-ip";
import { json, readJson, route } from "@/server/http";

export const POST = route(async (request: Request) => {
  const result = await register(await readJson(request), clientIp(request.headers));
  return json(result, 201);
});
