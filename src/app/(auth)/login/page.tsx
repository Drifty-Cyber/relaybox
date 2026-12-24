import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AuthForm } from "@/components/auth-form";
import { safeNextPath } from "@/lib/validate";
import { signIn } from "../actions";

export const metadata: Metadata = { title: "Sign in | Relaybox", robots: { index: false, follow: false } };

export default function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string | string[] }> }) {
  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-6 px-4 py-16">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Sign in to Relaybox</h1>
        <p className="text-sm text-neutral-500">Webhook relay and replay.</p>
      </div>
      <Suspense fallback={null}>
        <LoginWithNext searchParams={searchParams} />
      </Suspense>
      <p className="text-sm text-neutral-500">
        No account?{" "}
        <Link href="/register" className="font-medium underline underline-offset-4">
          Register
        </Link>
      </p>
    </main>
  );
}

async function LoginWithNext({ searchParams }: { searchParams: Promise<{ next?: string | string[] }> }) {
  const { next } = await searchParams;
  return (
    <AuthForm
      action={signIn}
      next={safeNextPath(next)}
      submitLabel="Sign in"
      fields={[
        { name: "email", label: "Email", type: "email", autoComplete: "username" },
        { name: "password", label: "Password", type: "password", autoComplete: "current-password" },
      ]}
    />
  );
}
