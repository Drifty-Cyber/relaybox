import type { Metadata } from "next";
import { connection } from "next/server";
import { grotesk, mono } from "./fonts";
import "./globals.css";

const appUrl = (process.env.RELAYBOX_APP_URL || "http://localhost:3101").replace(/\/+$/, "");

export const metadata: Metadata = {
  metadataBase: new URL(appUrl),
  title: { default: "Relaybox", template: "%s | Relaybox" },
  description: "Webhook relay and replay: verified, stored, delivered with retries, and replayable.",
  openGraph: {
    type: "website",
    siteName: "Relaybox",
    title: "Relaybox: webhook relay and replay",
    description: "Receive Stripe, Paystack and GitHub webhooks, verify and store them, deliver them with retries, and replay any event.",
  },
  twitter: { card: "summary_large_image" },
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Render every page per request so Next can attach the CSP nonce from src/proxy.ts.
  // A statically prerendered page would ship scripts without a nonce and be blocked.
  await connection();

  return (
    <html lang="en" className={`${grotesk.variable} ${mono.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col">{children}</body>
    </html>
  );
}
