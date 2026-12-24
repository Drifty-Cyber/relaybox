import { requireUser } from "@/server/auth";
import { json, route } from "@/server/http";

export const GET = route(async (request: Request) => json({ data: await requireUser(request) }));
