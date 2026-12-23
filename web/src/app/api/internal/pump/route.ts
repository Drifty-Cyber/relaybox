import { pump } from "@/server/delivery/pump";
import { json, route } from "@/server/http";
import { requireCronSecret } from "@/server/internal-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Called by Supabase Cron every minute. Fails closed when no strong secret is configured. */
export const POST = route(async (request: Request) => {
  requireCronSecret(request);
  return json(await pump());
});
