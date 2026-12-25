import type { ReactNode } from "react";

export type CodeTone = "accent" | "ok" | "fail" | "muted";

const codeClasses: Record<CodeTone, string> = {
  accent: "bg-lp-accent-soft text-lp-accent",
  ok: "bg-lp-ok-soft text-lp-ok",
  fail: "bg-lp-fail-soft text-lp-fail",
  muted: "bg-lp-code text-lp-muted",
};

const nodeClasses: Record<CodeTone, string> = {
  accent: "border-lp-accent bg-lp-accent",
  ok: "border-lp-ok bg-lp-paper",
  fail: "border-lp-fail bg-lp-paper",
  muted: "border-lp-muted bg-lp-paper",
};

/**
 * One moment in the sample webhook's life. The page is a stack of these: a rail runs
 * through the node column, so consecutive entries draw one continuous timeline.
 */
export function LogEntry({
  id,
  time,
  code,
  tone = "accent",
  label,
  first = false,
  last = false,
  labelledBy,
  children,
}: {
  id?: string;
  time: string;
  code: string;
  tone?: CodeTone;
  label: string;
  first?: boolean;
  last?: boolean;
  labelledBy?: string;
  children: ReactNode;
}) {
  const meta = (
    <>
      <span className="tabular-nums text-lp-ink">{time}</span>
      <span className={`rounded px-1.5 py-0.5 font-semibold ${codeClasses[tone]}`}>{code}</span>
      <span className="text-lp-muted">{label}</span>
    </>
  );

  return (
    <section
      id={id}
      aria-labelledby={labelledBy}
      className="relative grid scroll-mt-4 grid-cols-[1.5rem_minmax(0,1fr)] gap-x-4 sm:gap-x-6 lg:grid-cols-[9.5rem_1.5rem_minmax(0,1fr)]"
    >
      <div className="hidden pt-[0.15rem] text-right font-mono text-[13px] lg:flex lg:flex-col lg:items-end lg:gap-1.5">{meta}</div>
      <div
        aria-hidden
        className={`relative flex justify-center before:absolute before:left-1/2 before:w-px before:-translate-x-1/2 before:bg-lp-line ${
          first ? "before:top-2" : "before:top-0"
        } ${last ? "before:h-2" : "before:bottom-0"}`}
      >
        <span className={`relative mt-1 h-3.5 w-3.5 rounded-full border-[3px] ${nodeClasses[tone]}`} />
      </div>
      <div className={`min-w-0 ${last ? "pb-0" : "pb-20 sm:pb-24 lg:pb-28"}`}>
        <p className="mb-4 flex flex-wrap items-center gap-2 font-mono text-[13px] lg:hidden">{meta}</p>
        {children}
      </div>
    </section>
  );
}

/** A small mono artifact that sits beside an entry's prose. */
export function Artifact({ title, children }: { title: string; children: ReactNode }) {
  return (
    <figure className="overflow-hidden rounded-md border border-lp-line bg-lp-surface">
      <figcaption className="border-b border-lp-line px-4 py-2 font-mono text-xs text-lp-muted">{title}</figcaption>
      <pre className="relative overflow-x-auto px-4 py-3 font-mono text-[12.5px] leading-relaxed text-lp-ink">{children}</pre>
    </figure>
  );
}
