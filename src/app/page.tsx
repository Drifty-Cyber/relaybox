import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { JourneyLog } from "@/components/landing/journey-log";
import { RelayDemo } from "@/components/landing/relay-demo";
import { readSession } from "@/lib/session";

const REPO = "https://github.com/Drifty-Cyber/relaybox";

export const metadata: Metadata = {
  title: { absolute: "Relaybox: webhook relay and replay" },
  description:
    "Relaybox receives Stripe, Paystack and GitHub webhooks, verifies their signatures, stores them before acknowledging, delivers them with retries, and lets you replay any event.",
};

const PROBLEMS = [
  {
    tag: "signatures",
    title: "Every webhook is verified before it is stored",
    body: "Stripe's timestamped HMAC-SHA256 (rejected outside 300 seconds), Paystack's HMAC-SHA512 and GitHub's X-Hub-Signature-256 are checked over the raw bytes with constant-time comparison. Bad signatures are counted, never stored.",
    limit: "GitHub signs only the body, so a captured GitHub request resent with a new delivery id is stored as a new event.",
  },
  {
    tag: "idempotency",
    title: "Duplicates collapse to one event",
    body: "The event and its deliveries are written in one transaction with a unique key per provider event, before the 200 goes back. Ten concurrent copies of one event produce one row. Replays require an Idempotency-Key, so a double click creates one replay.",
    limit: "Paystack sends no event id, so its key is derived from the event name and data id.",
  },
  {
    tag: "leases and retries",
    title: "At-least-once delivery that survives a crash",
    body: "A worker claims a delivery with a lease; only the lease holder can record the result. A delivery whose worker died is picked up again when its lease expires. Failures back off exponentially with jitter, and dead-letter after the destination's attempt limit.",
    limit: "Retries run when the scheduler fires (every 15 minutes on the free setup), so they can be late. Receivers may see an event twice and should dedupe on Idempotency-Key.",
  },
  {
    tag: "SSRF guard",
    title: "Destinations cannot point inside the network",
    body: "Destination URLs must be https on an allowed port. Every resolved address must be public: private, loopback, link-local, metadata and IPv4-mapped ranges are refused. The check runs again before each attempt, and the connection goes to the exact address that was checked, with no redirects.",
    limit: "Receivers on private networks are not supported in production, by design.",
  },
];

const SHOTS = [
  { src: "/screenshots/events.png", alt: "Events list in the Relaybox dashboard, with delivery counts per event", caption: "Events, with delivery counts by status." },
  { src: "/screenshots/event.png", alt: "Event detail showing the stored payload, headers, deliveries and the replay form", caption: "One event: payload, headers, deliveries and replay." },
  { src: "/screenshots/delivery.png", alt: "Delivery detail listing each attempt with status code, outcome and response excerpt", caption: "Every attempt, with status code and response excerpt." },
];

export default async function Landing() {
  // A cookie check only: no database call, so this page stays fast even when the database sleeps.
  const signedIn = (await readSession()) !== null;

  return (
    <div className="lp flex min-h-full flex-col bg-lp-paper text-lp-ink">
      <a href="#main" className="lp-focus sr-only z-50 rounded bg-lp-ink px-3 py-2 text-lp-paper focus:not-sr-only focus:fixed focus:left-3 focus:top-3">
        Skip to content
      </a>

      <header className="border-b border-lp-line">
        <div className="mx-auto flex w-full max-w-6xl items-center gap-4 px-4 py-3 sm:px-6">
          <Link href="/" className="font-mono text-[15px] font-semibold tracking-tight">
            relaybox<span className="text-lp-ok">_</span>
          </Link>
          <nav aria-label="Page" className="hidden flex-1 gap-5 text-sm text-lp-muted md:flex">
            <a href="#journey" className="hover:text-lp-ink">How it works</a>
            <a href="#demo" className="hover:text-lp-ink">Demo</a>
            <a href="#problems" className="hover:text-lp-ink">Hard parts</a>
            <a href={REPO} className="hover:text-lp-ink">GitHub</a>
          </nav>
          <div className="ml-auto flex items-center gap-2 text-sm">
            {signedIn ? (
              <Link href="/sources" className="inline-flex h-9 items-center rounded-md bg-lp-ink px-3.5 font-medium text-lp-paper hover:opacity-90">
                Open dashboard
              </Link>
            ) : (
              <>
                <Link href="/login" className="inline-flex h-9 items-center rounded-md px-3 font-medium hover:bg-lp-code">
                  Sign in
                </Link>
                <Link href="/register" className="inline-flex h-9 items-center rounded-md bg-lp-ink px-3.5 font-medium text-lp-paper hover:opacity-90">
                  Create account
                </Link>
              </>
            )}
          </div>
        </div>
      </header>

      <main id="main">
        <section className="mx-auto grid w-full max-w-6xl gap-10 px-4 pb-16 pt-12 sm:px-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] lg:items-center lg:pt-20">
          <div className="flex flex-col gap-6">
            <p className="font-mono text-xs uppercase tracking-[0.18em] text-lp-muted">Webhook relay and replay</p>
            <h1 className="text-4xl font-semibold leading-[1.05] tracking-tight sm:text-5xl">
              Your receiver went down. The webhook did not get lost.
            </h1>
            <p className="max-w-xl text-lg leading-relaxed text-lp-muted">
              Relaybox takes webhooks from Stripe, Paystack and GitHub, checks their signatures, stores them before it says
              yes, and forwards them to your services with signed requests, retries and a dead-letter list. When you fix the
              receiver, you replay the event.
            </p>
            <div className="flex flex-wrap gap-3">
              {signedIn ? (
                <Link href="/sources" className="inline-flex h-11 items-center rounded-md bg-lp-ink px-5 font-medium text-lp-paper hover:opacity-90">
                  Open dashboard
                </Link>
              ) : (
                <>
                  <Link href="/register" className="inline-flex h-11 items-center rounded-md bg-lp-ink px-5 font-medium text-lp-paper hover:opacity-90">
                    Create an account
                  </Link>
                  <Link href="/login" className="inline-flex h-11 items-center rounded-md border border-lp-line bg-lp-surface px-5 font-medium hover:border-lp-ink">
                    Sign in
                  </Link>
                </>
              )}
              <a href="#demo" className="inline-flex h-11 items-center px-2 font-medium text-lp-info underline underline-offset-4">
                Try the simulation
              </a>
            </div>
          </div>
          <div id="journey" className="scroll-mt-6">
            <JourneyLog />
          </div>
        </section>

        <section aria-labelledby="flow-title" className="border-y border-lp-line bg-lp-surface">
          <div className="mx-auto w-full max-w-6xl px-4 py-14 sm:px-6">
            <h2 id="flow-title" className="text-2xl font-semibold tracking-tight">What happens to a webhook</h2>
            <ol className="mt-8 grid gap-x-8 gap-y-6 md:grid-cols-2 lg:grid-cols-4">
              {[
                ["Received", "The provider posts to a source's ingest URL. The token in the URL picks the source; the body is read raw, up to 1 MiB."],
                ["Verified and stored", "The provider signature is checked, then the event and one pending delivery per matching destination commit in one transaction. Only then does Relaybox answer 200."],
                ["Delivered", "Each destination gets the original body, byte for byte, with a Relaybox-Signature header it can verify and a stable Idempotency-Key."],
                ["Retried or replayed", "Failures back off and retry; rate limits and a circuit breaker hold back a struggling receiver. Anything can be replayed from the dashboard."],
              ].map(([title, body], i) => (
                <li key={title} className="flex gap-4 md:flex-col md:gap-3">
                  <span className="font-mono text-sm text-lp-muted">0{i + 1}</span>
                  <div>
                    <h3 className="font-semibold">{title}</h3>
                    <p className="mt-1.5 text-[15px] leading-relaxed text-lp-muted">{body}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section id="demo" aria-labelledby="demo-title" className="mx-auto w-full max-w-6xl scroll-mt-6 px-4 py-16 sm:px-6">
          <div className="mb-6 flex flex-col gap-2">
            <h2 id="demo-title" className="text-2xl font-semibold tracking-tight">Break the receiver and watch</h2>
            <p className="max-w-2xl text-lp-muted">
              The same delivery rules, simulated: up to four attempts with growing gaps, then the dead-letter list. Delays are
              shortened to seconds here.
            </p>
          </div>
          <RelayDemo />
        </section>

        <section id="problems" aria-labelledby="problems-title" className="border-t border-lp-line bg-lp-surface">
          <div className="mx-auto w-full max-w-6xl px-4 py-16 sm:px-6">
            <h2 id="problems-title" className="text-2xl font-semibold tracking-tight">The hard parts, and their limits</h2>
            <div className="mt-8 divide-y divide-lp-line border-y border-lp-line">
              {PROBLEMS.map((p) => (
                <article key={p.tag} className="grid gap-3 py-7 md:grid-cols-[11rem_minmax(0,1fr)] md:gap-8">
                  <p className="font-mono text-sm text-lp-ok">{p.tag}</p>
                  <div className="max-w-3xl">
                    <h3 className="text-lg font-semibold">{p.title}</h3>
                    <p className="mt-2 leading-relaxed text-lp-muted">{p.body}</p>
                    <p className="mt-3 text-sm leading-relaxed">
                      <span className="font-semibold">Limit: </span>
                      <span className="text-lp-muted">{p.limit}</span>
                    </p>
                  </div>
                </article>
              ))}
            </div>
            <p className="mt-6 text-sm text-lp-muted">
              Each of these is covered by tests that run against a real Postgres database, including concurrency cases. The
              reasoning is written down in the{" "}
              <a href={`${REPO}/tree/main/docs/adr`} className="text-lp-info underline underline-offset-4">architecture decision records</a>.
            </p>
          </div>
        </section>

        <section aria-labelledby="shots-title" className="mx-auto w-full max-w-6xl px-4 py-16 sm:px-6">
          <h2 id="shots-title" className="text-2xl font-semibold tracking-tight">The dashboard</h2>
          <p className="mt-2 text-lp-muted">Screenshots of the real app, with made-up data.</p>
          <div className="mt-8 grid gap-8 lg:grid-cols-3">
            {SHOTS.map((shot) => (
              <figure key={shot.src} className="flex flex-col gap-3">
                <div className="overflow-hidden rounded-lg border border-lp-line bg-lp-surface">
                  <Image src={shot.src} alt={shot.alt} width={1280} height={800} sizes="(min-width: 1024px) 33vw, 100vw" className="h-auto w-full" />
                </div>
                <figcaption className="text-sm text-lp-muted">{shot.caption}</figcaption>
              </figure>
            ))}
          </div>
        </section>

        <section aria-labelledby="cta-title" className="border-t border-lp-line">
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-16 sm:px-6 md:flex-row md:items-center md:justify-between">
            <div>
              <h2 id="cta-title" className="text-2xl font-semibold tracking-tight">Point a webhook at it</h2>
              <p className="mt-2 max-w-xl text-lp-muted">
                Create a source, paste its ingest URL into Stripe, Paystack or GitHub, add a destination, and watch the first
                event arrive.
              </p>
            </div>
            <div className="flex flex-wrap gap-3">
              {signedIn ? (
                <Link href="/sources" className="inline-flex h-11 items-center rounded-md bg-lp-ink px-5 font-medium text-lp-paper hover:opacity-90">
                  Open dashboard
                </Link>
              ) : (
                <>
                  <Link href="/register" className="inline-flex h-11 items-center rounded-md bg-lp-ink px-5 font-medium text-lp-paper hover:opacity-90">
                    Create an account
                  </Link>
                  <Link href="/login" className="inline-flex h-11 items-center rounded-md border border-lp-line bg-lp-surface px-5 font-medium hover:border-lp-ink">
                    Sign in
                  </Link>
                </>
              )}
            </div>
          </div>
        </section>
      </main>

      <footer className="mt-auto border-t border-lp-line">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-2 px-4 py-6 text-sm text-lp-muted sm:flex-row sm:justify-between sm:px-6">
          <p>Relaybox. Next.js, TypeScript and Postgres. A portfolio project.</p>
          <p className="flex gap-4">
            <a href={REPO} className="hover:text-lp-ink">Source on GitHub</a>
            <a href={`${REPO}/blob/main/docs/api.md`} className="hover:text-lp-ink">API reference</a>
          </p>
        </div>
      </footer>
    </div>
  );
}
