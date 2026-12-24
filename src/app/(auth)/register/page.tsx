import type { Metadata } from "next";
import Link from "next/link";
import { AuthForm } from "@/components/auth-form";
import { register } from "../actions";

export const metadata: Metadata = { title: "Register | Relaybox", robots: { index: false, follow: false } };

export default function RegisterPage() {
  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-6 px-4 py-16">
      <h1 className="text-2xl font-semibold tracking-tight">Create your Relaybox account</h1>
      <AuthForm
        action={register}
        submitLabel="Create account"
        fields={[
          { name: "name", label: "Name", type: "text", autoComplete: "name" },
          { name: "email", label: "Email", type: "email", autoComplete: "username" },
          { name: "password", label: "Password", type: "password", autoComplete: "new-password" },
          { name: "password_confirmation", label: "Confirm password", type: "password", autoComplete: "new-password" },
        ]}
      />
      <p className="text-sm text-neutral-500">
        Already registered?{" "}
        <Link href="/login" className="font-medium underline underline-offset-4">
          Sign in
        </Link>
      </p>
    </main>
  );
}
