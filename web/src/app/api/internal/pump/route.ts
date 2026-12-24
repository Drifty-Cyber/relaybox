import { pump } from "@/server/delivery/pump";
import { json, route } from "@/server/http";
import { requireCronSecret } from "@/server/internal-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Vercel Hobby allows up to 300 s with Fluid compute; the pump budget (240 s) plus one attempt stays under it.
export const maxDuration = 300;

/** Called by the scheduler (GitHub Actions every 15 minutes, see .github/workflows/pump.yml). Fails closed without a strong secret. */
export const POST = route(async (request: Request) => {
  requireCronSecret(request);
  return json(await pump());
});
