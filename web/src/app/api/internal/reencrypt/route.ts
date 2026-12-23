import { json, route } from "@/server/http";
import { requireCronSecret } from "@/server/internal-auth";
import { reencryptSecrets } from "@/server/reencrypt";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** After rotating RELAYBOX_ENCRYPTION_KEY (old key in RELAYBOX_PREVIOUS_ENCRYPTION_KEYS), rewrite stored secrets under the new key. */
export const POST = route(async (request: Request) => {
  requireCronSecret(request);
  return json(await reencryptSecrets());
});
