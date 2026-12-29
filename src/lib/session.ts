import "server-only";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { config } from "@/server/config";
import { ApiError } from "./api";

export const SESSION_COOKIE = "rbx_session";
const TOKEN_PATTERN = /^[A-Za-z0-9|_.~-]{10,255}$/;

/** The API token lives only in an httpOnly cookie (ADR 0001); browser scripts never see it. */
export async function setSession(token: string): Promise<void> {
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    // The same length as the token inside it.
    maxAge: config.sessionDays() * 86_400,
  });
}

export async function readSession(): Promise<string | null> {
  const value = (await cookies()).get(SESSION_COOKIE)?.value;
  return value && TOKEN_PATTERN.test(value) ? value : null;
}

export async function clearSession(): Promise<void> {
  (await cookies()).delete(SESSION_COOKIE);
}

export async function requireToken(): Promise<string> {
  const token = await readSession();
  if (!token) redirect("/login");
  return token;
}

/** Server components cannot edit cookies, so a 401 goes through a route handler that clears it. */
export function sessionExpired(): never {
  redirect("/session/expired");
}

/** Runs an API call for a page. 401 ends the session; 403 and 404 become notFound. */
export async function loadPage<T>(fn: (token: string) => Promise<T>): Promise<T> {
  const token = await requireToken();
  try {
    return await fn(token);
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 401) sessionExpired();
      if (error.status === 403 || error.status === 404) notFound();
    }
    throw error;
  }
}
