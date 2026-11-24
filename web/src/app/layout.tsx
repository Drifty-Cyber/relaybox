import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Relaybox",
  description: "Webhook relay and replay dashboard.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="flex min-h-full flex-col">{children}</body>
    </html>
  );
}
