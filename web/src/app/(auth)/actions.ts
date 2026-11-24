"use server";

import { isIP } from "node:net";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "@/lib/api";
import { type ActionState, describeApiError } from "@/lib/action-state";
import { formString } from "@/lib/forms";
import { clearSession, readSession, setSession } from "@/lib/session";
import { safeNextPath } from "@/lib/validate";

async function clientIp(): Promise<string | null> {
  const first = (await headers()).get("x-forwarded-for")?.split(",")[0]?.trim() ?? "";
  return isIP(first) ? first : null;
}

export async function signIn(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const email = formString(formData, "email", 254);
  const password = String(formData.get("password") ?? "").slice(0, 128);
  const next = safeNextPath(formData.get("next"));

  if (!email || !password) {
    return { error: "Enter your email and password.", values: { email } };
  }

  try {
    const res = await auth.login(email, password, await clientIp());
    if (!res.data?.token) return { error: "Unexpected response from the API.", values: { email } };
    await setSession(res.data.token);
  } catch (error) {
    return { ...describeApiError(error), values: { email } };
  }
  redirect(next);
}

export async function register(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const values = { name: formString(formData, "name", 120), email: formString(formData, "email", 254) };
  const password = String(formData.get("password") ?? "").slice(0, 128);
  const confirmation = String(formData.get("password_confirmation") ?? "").slice(0, 128);

  if (!values.name || !values.email || !password) {
    return { error: "Fill in every field.", values };
  }
  if (password !== confirmation) {
    return { error: "Passwords do not match.", fieldErrors: { password_confirmation: ["Passwords do not match."] }, values };
  }

  try {
    const res = await auth.register({ ...values, password, password_confirmation: confirmation }, await clientIp());
    if (!res.data?.token) return { error: "Unexpected response from the API.", values };
    await setSession(res.data.token);
  } catch (error) {
    return { ...describeApiError(error), values };
  }
  redirect("/");
}

export async function signOut(): Promise<void> {
  const token = await readSession();
  if (token) await auth.logout(token).catch(() => undefined);
  await clearSession();
  redirect("/login");
}
