import { bearerToken, logout, requireUser } from "@/server/auth";
import { route } from "@/server/http";

export const POST = route(async (request: Request) => {
  await requireUser(request);
  await logout(bearerToken(request)!);
  return new Response(null, { status: 204 });
});
