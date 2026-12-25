import { JetBrains_Mono, Schibsted_Grotesk } from "next/font/google";

// Downloaded at build time and served from this app (/_next/static/media), so pages make
// no requests to Google and the font-src 'self' policy holds.
export const grotesk = Schibsted_Grotesk({ subsets: ["latin"], variable: "--font-schibsted", display: "swap" });
export const mono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jbmono", display: "swap" });
