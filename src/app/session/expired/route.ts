import { NextResponse } from "next/server";
import { SESSION_COOKIE, readSession } from "@/lib/session";
import { userFromToken } from "@/server/auth";

export const dynamic = "force-dynamic";

/**
 * Pages land here on a 401 to clear a dead session cookie. It is a GET any site
 * can link to, so it only clears the cookie when the session really is invalid;
 * a valid session goes back to the dashboard instead of being logged out.
 */
export async function GET(request: Request) {
  const token = await readSession();
  if (token && (await userFromToken(token))) {
    return NextResponse.redirect(new URL("/sources", request.url));
  }
  const response = NextResponse.redirect(new URL("/login", request.url));
  response.cookies.delete(SESSION_COOKIE);
  return response;
}
