type Tone = "info" | "ok" | "warn" | "fail" | "muted";

type Row = { at: string; stage: string; tone: Tone; detail: string; note?: string };

/** One sample webhook, from arrival to replay, as the log a developer would read. */
const ROWS: Row[] = [
  { at: "10:24:07.112", stage: "received", tone: "info", detail: "POST /api/ingest/7Kq…f3  stripe  charge.succeeded", note: "raw body kept byte for byte" },
  { at: "+4 ms", stage: "verified", tone: "ok", detail: "Stripe-Signature t=1798021447 v1 matches", note: "HMAC-SHA256, timestamp within 300 s" },
  { at: "+11 ms", stage: "stored", tone: "ok", detail: "event + 1 delivery committed, 200 sent to Stripe", note: "dedupe key evt_3QX…" },
  { at: "+0.3 s", stage: "attempt 1", tone: "fail", detail: "POST https://orders.example.com/hooks  503", note: "receiver down" },
  { at: "+9 s", stage: "attempt 2", tone: "warn", detail: "retried after backoff with jitter  503" },
  { at: "+15 min", stage: "attempt 3", tone: "ok", detail: "200 in 182 ms  Relaybox-Signature verified by receiver" },
  { at: "+2 h", stage: "replayed", tone: "info", detail: "same Idempotency-Key, kind=replay  200", note: "receiver dedupes it" },
];

const toneClasses: Record<Tone, { dot: string; chip: string }> = {
  info: { dot: "bg-lp-info", chip: "bg-lp-info-soft text-lp-info" },
  ok: { dot: "bg-lp-ok", chip: "bg-lp-ok-soft text-lp-ok" },
  warn: { dot: "bg-lp-warn", chip: "bg-lp-warn-soft text-lp-warn" },
  fail: { dot: "bg-lp-fail", chip: "bg-lp-fail-soft text-lp-fail" },
  muted: { dot: "bg-lp-muted", chip: "bg-lp-code text-lp-muted" },
};

export function JourneyLog() {
  return (
    <figure className="overflow-hidden rounded-lg border border-lp-line bg-lp-surface shadow-[0_1px_0_var(--lp-line)]">
      <div className="flex items-center justify-between border-b border-lp-line px-4 py-2.5 font-mono text-xs text-lp-muted">
        <span>event 7b69…c702e</span>
        <span>sample log</span>
      </div>
      <ol className="divide-y divide-lp-line/70 font-mono text-[12.5px] leading-relaxed">
        {ROWS.map((row) => {
          const tone = toneClasses[row.tone];
          return (
            <li key={row.stage} className="grid grid-cols-[5.5rem_1fr] gap-x-3 px-4 py-2.5 sm:grid-cols-[6.5rem_6.5rem_1fr]">
              <span className="text-lp-muted tabular-nums">{row.at}</span>
              <span className="flex items-start gap-2 sm:col-auto">
                <span aria-hidden className={`mt-[0.45rem] h-2 w-2 shrink-0 rounded-full ${tone.dot}`} />
                <span className={`rounded px-1.5 ${tone.chip}`}>{row.stage}</span>
              </span>
              <span className="col-span-2 mt-1 break-words text-lp-ink sm:col-span-1 sm:mt-0">
                {row.detail}
                {row.note && <span className="block text-lp-muted">{row.note}</span>}
              </span>
            </li>
          );
        })}
      </ol>
      <figcaption className="border-t border-lp-line px-4 py-2.5 text-xs text-lp-muted">
        Illustrative entries in the shape the dashboard records them. Retries run when the scheduler fires, so real gaps vary.
      </figcaption>
    </figure>
  );
}
