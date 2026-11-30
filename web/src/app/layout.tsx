import type { Metadata } from "next";
import { connection } from "next/server";
import "./globals.css";

export const metadata: Metadata = {
  title: "Relaybox",
  description: "Webhook relay and replay dashboard.",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Render every page per request so Next can attach the CSP nonce from src/proxy.ts.
  // A statically prerendered page would ship scripts without a nonce and be blocked.
  await connection();

  return (
    <html lang="en" className="h-full antialiased">
      <body className="flex min-h-full flex-col">{children}</body>
    </html>
  );
}
