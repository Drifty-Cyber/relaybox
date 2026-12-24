import { login } from "@/server/auth";
import { clientIp } from "@/server/client-ip";
import { json, readJson, route } from "@/server/http";

export const POST = route(async (request: Request) => {
  return json(await login(await readJson(request), clientIp(request.headers)));
});
