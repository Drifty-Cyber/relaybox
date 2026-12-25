import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";
import { Artifact, LogEntry } from "@/components/landing/log-entry";
import { RelayDemo } from "@/components/landing/relay-demo";
import { readSession } from "@/lib/session";

const REPO = "https://github.com/Drifty-Cyber/relaybox";

export const metadata: Metadata = {
  title: { absolute: "Relaybox: webhook relay and replay" },
  description:
    "Relaybox receives Stripe, Paystack and GitHub webhooks, verifies their signatures, stores them before acknowledging, delivers them with retries, and lets you replay any event.",
};

const h2 = "font-grotesk text-3xl font-semibold leading-[1.08] tracking-[-0.02em] sm:text-4xl lg:text-[2.75rem]";
const prose = "text-[17px] leading-relaxed text-lp-muted";

function Limit({ children }: { children: ReactNode }) {
  return (
    <p className="mt-5 border-l-2 border-lp-accent pl-4 text-[15px] leading-relaxed">
      <span className="font-semibold text-lp-ink">Limit. </span>
      <span className="text-lp-muted">{children}</span>
    </p>
  );
}

function Actions({ signedIn, size = "lg" }: { signedIn: boolean; size?: "lg" | "sm" }) {
  const h = size === "lg" ? "h-12 px-6 text-[15px]" : "h-9 px-3.5 text-sm";
  const primary = `inline-flex ${h} items-center rounded-md bg-lp-accent font-semibold text-lp-on-accent hover:opacity-90`;
  const secondary = `inline-flex ${h} items-center rounded-md border border-lp-ink/80 font-semibold text-lp-ink hover:bg-lp-code`;
  if (signedIn) {
    return (
      <Link href="/sources" className={primary}>
        Open dashboard
      </Link>
    );
  }
  return (
    <>
      <Link href="/register" className={primary}>
        Create an account
      </Link>
      <Link href="/login" className={secondary}>
        Sign in
      </Link>
    </>
  );
}

/** A real screenshot: a wide crop for tablets and up, a narrow, readable crop for phones (or none). */
function Shot({ desktop, mobile, alt, w, h, mw, mh, sizes }: { desktop: string; mobile?: string; alt: string; w: number; h: number; mw?: number; mh?: number; sizes: string }) {
  return (
    <div className="overflow-hidden rounded-md border border-lp-line bg-white shadow-[0_1px_0_var(--lp-line)]">
      <Image src={desktop} alt={alt} width={w} height={h} sizes={sizes} className="hidden h-auto w-full md:block" />
      {mobile && mw && mh && <Image src={mobile} alt={alt} width={mw} height={mh} sizes="100vw" className="h-auto w-full md:hidden" />}
    </div>
  );
}

export default async function Landing() {
  // A cookie check only: no database call, so this page stays fast even when the database sleeps.
  const signedIn = (await readSession()) !== null;

  return (
    <div className="lp flex min-h-full flex-col bg-lp-paper font-grotesk text-lp-ink">
      <a href="#main" className="lp-focus sr-only z-50 rounded bg-lp-ink px-3 py-2 text-lp-paper focus:not-sr-only focus:fixed focus:left-3 focus:top-3">
        Skip to content
      </a>

      <header className="border-b border-lp-line">
        <div className="mx-auto flex w-full max-w-6xl items-center gap-6 px-4 py-3.5 sm:px-6">
          <Link href="/" className="font-mono text-[15px] font-bold tracking-tight">
            relaybox
          </Link>
          <nav aria-label="Page" className="hidden flex-1 gap-6 text-sm font-medium text-lp-muted md:flex">
            <a href="#verified" className="hover:text-lp-ink">How it works</a>
            <a href="#attempt-1" className="hover:text-lp-ink">Simulation</a>
            <a href="#delivered" className="hover:text-lp-ink">Dashboard</a>
            <a href={REPO} className="hover:text-lp-ink">GitHub</a>
          </nav>
          <div className="ml-auto flex items-center gap-2">
            <Actions signedIn={signedIn} size="sm" />
          </div>
        </div>
      </header>

      <main id="main" className="mx-auto w-full max-w-6xl px-4 pt-14 sm:px-6 lg:pt-20">
        <LogEntry first time="10:24:07.112" code="POST" label="received" labelledBy="hero-title">
          <p className="font-mono text-xs uppercase tracking-[0.2em] text-lp-muted">Webhook relay and replay</p>
          <h1 id="hero-title" className="mt-5 max-w-4xl font-grotesk text-[2.75rem] font-bold leading-[0.98] tracking-[-0.035em] sm:text-6xl lg:text-[5.25rem]">
            Your receiver went down. The webhook did not get lost.
          </h1>
          <p className={`mt-7 max-w-2xl ${prose} sm:text-lg`}>
            Relaybox takes webhooks from Stripe, Paystack and GitHub, checks each signature, stores the event before it answers,
            and forwards it to your services with signed requests, retries and a dead-letter list. When the receiver is fixed,
            you replay the event.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <Actions signedIn={signedIn} />
            <a href={REPO} className="inline-flex h-12 items-center px-2 text-[15px] font-semibold text-lp-accent underline underline-offset-4">
              Read the code
            </a>
          </div>
          <div className="mt-12 max-w-3xl">
            <Artifact title="The sample request this page follows">
{`POST /api/ingest/7Kq…f3 HTTP/1.1
content-type: application/json
stripe-signature: t=1798021447,v1=5f2c…a91e
user-agent: Stripe/1.0

{"id":"evt_3QX…","type":"charge.succeeded","data":{…}}`}
            </Artifact>
            <p className="mt-3 text-sm text-lp-muted">
              Each section below is a moment in this one webhook&apos;s life. Times and codes are illustrative.
            </p>
          </div>
        </LogEntry>

        <LogEntry id="verified" time="+4 ms" code="HMAC ok" tone="ok" label="verified" labelledBy="verified-title">
          <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_23rem] lg:items-start">
            <div>
              <h2 id="verified-title" className={h2}>Checked before anything is stored</h2>
              <p className={`mt-5 ${prose}`}>
                Stripe&apos;s timestamped HMAC-SHA256 (rejected outside 300 seconds), Paystack&apos;s HMAC-SHA512 and GitHub&apos;s
                X-Hub-Signature-256 are computed over the raw bytes and compared in constant time. A bad signature gets a 401
                and is counted; its body is never stored.
              </p>
              <Limit>GitHub signs only the body, so a captured GitHub request resent with a new delivery id is stored as a new event.</Limit>
            </div>
            <Artifact title="stripe">
{`expected = hmac_sha256(secret,
             "1798021447." + raw_body)
match    = timing_safe_equal(expected, v1)
fresh    = |now - 1798021447| <= 300 s`}
            </Artifact>
          </div>
        </LogEntry>

        <LogEntry time="+11 ms" code="200" tone="ok" label="stored" labelledBy="stored-title">
          <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_23rem] lg:items-start">
            <div>
              <h2 id="stored-title" className={h2}>Stored once, then acknowledged</h2>
              <p className={`mt-5 ${prose}`}>
                The event and one pending delivery per matching destination commit in a single transaction, and only then does
                Stripe get its 200. Providers retry, so the unique key per provider event makes the copies collapse: ten
                concurrent copies of one event leave one row.
              </p>
              <Limit>Paystack sends no event id, so its key is the event name, the data id and a hash of the body. A retry with different bytes is relayed again.</Limit>
            </div>
            <Artifact title="postgres">
{`insert into webhook_events (…)
values (…)
on conflict (source_id,
             provider_event_id)
do nothing
returning id;`}
            </Artifact>
          </div>
        </LogEntry>

        <LogEntry id="attempt-1" time="+0.3 s" code="503" tone="fail" label="attempt 1" labelledBy="demo-title">
          <h2 id="demo-title" className={`${h2} max-w-3xl`}>The receiver answered 503. Take it from here.</h2>
          <p className={`mt-5 max-w-2xl ${prose}`}>
            This is a simulation of the same rules: up to four attempts with growing gaps, then the dead-letter list. Bring
            the receiver back, or let it fail, then replay the event.
          </p>
          <div className="mt-8">
            <RelayDemo />
          </div>
        </LogEntry>

        <LogEntry time="+9 s" code="503" tone="fail" label="attempt 2" labelledBy="retries-title">
          <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_23rem] lg:items-start">
            <div>
              <h2 id="retries-title" className={h2}>Retried by whoever holds the lease</h2>
              <p className={`mt-5 ${prose}`}>
                A worker claims a delivery with a lease token, and only that token can record the result, so a stalled worker
                cannot overwrite a newer one. If a worker dies mid-flight, the lease expires and the next run takes over.
                Failures back off exponentially with jitter and dead-letter after the destination&apos;s limit.
              </p>
              <Limit>
                Retries run when the scheduler fires, every 15 minutes on the free setup, so they can be late. Delivery is at
                least once: receivers should dedupe on Idempotency-Key.
              </Limit>
            </div>
            <Artifact title="delivery engine">
{`delay(n) = random(0,
             min(3600 s, 10 s × 2^(n-1)))

claim:  set lease_token = $t
        where due or lease expired
record: update … where lease_token = $t`}
            </Artifact>
          </div>
        </LogEntry>

        <LogEntry time="+15 min" code="pinned" tone="accent" label="address checked" labelledBy="ssrf-title">
          <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_23rem] lg:items-start">
            <div>
              <h2 id="ssrf-title" className={h2}>It only connects where it checked</h2>
              <p className={`mt-5 ${prose}`}>
                Before every attempt the destination is resolved again, and every address must be public: private, loopback,
                link-local, cloud metadata and IPv4-mapped ranges are refused. The socket then connects to the exact address
                that passed, so DNS cannot change underneath it, and redirects are never followed.
              </p>
              <Limit>Receivers on private networks are not supported in production, by design.</Limit>
            </div>
            <Artifact title="attempt 3">
{`resolve  orders.example.com
         -> 93.184.216.34   public
connect  93.184.216.34:443
         SNI orders.example.com
redirect not followed`}
            </Artifact>
          </div>
        </LogEntry>

        <LogEntry id="delivered" time="+15 min" code="200" tone="ok" label="delivered" labelledBy="shots-title">
          <h2 id="shots-title" className={`${h2} max-w-3xl`}>Every attempt is on the record</h2>
          <p className={`mt-5 max-w-2xl ${prose}`}>The real dashboard, with made-up data: one event, its deliveries, and the replay form.</p>
          <figure className="mt-8">
            <Shot
              desktop="/screenshots/event-desktop.png"
              mobile="/screenshots/event-mobile.png"
              alt="Event detail in the Relaybox dashboard: an invoice.paid event with deliveries to two destinations, one dead after three attempts with status 500 and one delivered with 200, two replay deliveries, and the replay form"
              w={2304}
              h={1096}
              mw={1120}
              mh={668}
              sizes="(min-width: 1152px) 60rem, 100vw"
            />
            <figcaption className="mt-3 text-sm text-lp-muted">One event: deliveries by destination, status, attempts and the replay form.</figcaption>
          </figure>
          <div className="mt-12 grid grid-cols-1 gap-12">
            <figure>
              <Shot
                desktop="/screenshots/attempts-desktop.png"
                mobile="/screenshots/attempts-mobile.png"
                alt="Attempts table for a dead delivery: three attempts, each with time, duration, status code 500, outcome and response excerpt"
                w={2304}
                h={456}
                mw={1200}
                mh={456}
                sizes="(min-width: 1152px) 60rem, 100vw"
              />
              <figcaption className="mt-3 text-sm text-lp-muted">A dead delivery: every attempt with its status code and response excerpt.</figcaption>
            </figure>
            <figure className="hidden md:block">
              <Shot
                desktop="/screenshots/events-desktop.png"
                alt="Events list showing Stripe, Paystack and GitHub events with delivery counts by status"
                w={2304}
                h={704}
                sizes="(min-width: 1152px) 60rem, 100vw"
              />
              <figcaption className="mt-3 text-sm text-lp-muted">Events from three providers, with delivery counts by status.</figcaption>
            </figure>
          </div>
        </LogEntry>

        <LogEntry last time="+2 h" code="200" tone="ok" label="replayed" labelledBy="cta-title">
          <h2 id="cta-title" className={`${h2} max-w-3xl`}>Fixed the receiver? Replay it.</h2>
          <p className={`mt-5 max-w-2xl ${prose}`}>
            Create a source, paste its ingest URL into Stripe, Paystack or GitHub, add a destination, and watch the first event
            arrive. Replays carry the same Idempotency-Key, so a receiver that already has the event can ignore it.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Actions signedIn={signedIn} />
          </div>
          <p className="mt-8 max-w-2xl text-sm leading-relaxed text-lp-muted">
            A portfolio project in Next.js, TypeScript and Postgres. Every rule above is covered by tests against a real
            database, including concurrency cases; the reasoning is in the{" "}
            <a href={`${REPO}/tree/main/docs/adr`} className="font-medium text-lp-accent underline underline-offset-4">decision records</a>.
          </p>
        </LogEntry>
      </main>

      <footer className="mt-24 border-t border-lp-line">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-2 px-4 py-6 font-mono text-xs text-lp-muted sm:flex-row sm:justify-between sm:px-6">
          <p>relaybox: end of log</p>
          <p className="flex gap-5">
            <a href={REPO} className="hover:text-lp-ink">Source on GitHub</a>
            <a href={`${REPO}/blob/main/docs/api.md`} className="hover:text-lp-ink">API reference</a>
          </p>
        </div>
      </footer>
    </div>
  );
}
