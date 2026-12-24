"use client";

import { useCallback, useEffect, useReducer, useRef, useState } from "react";

/*
 * A simulation of Relaybox's delivery rules that runs entirely in the browser on
 * sample data. It makes no network requests and touches no database.
 */

const MAX_ATTEMPTS = 4;
/** Backoff before attempt n+1, shortened to seconds so the demo is watchable. */
const BACKOFF_SECONDS = [2, 4, 6];
const DEMO_SECRET = "whsec_demo_only";

type Tone = "info" | "ok" | "warn" | "fail";
type LogLine = { id: number; t: number; tone: Tone; stage: string; text: string };
type Delivery = {
  id: string;
  eventId: string;
  kind: "initial" | "replay";
  status: "pending" | "delivered" | "dead";
  attempts: number;
  nextAt: number | null;
};
type SimEvent = { id: string; providerId: string };

type State = { events: SimEvent[]; deliveries: Delivery[]; log: LogLine[]; seq: number; lineSeq: number; startedAt: number };

type Action =
  | { type: "log"; tone: Tone; stage: string; text: string }
  | { type: "event"; event: SimEvent }
  | { type: "delivery"; delivery: Delivery }
  | { type: "update"; id: string; patch: Partial<Delivery> }
  | { type: "reset" };

const initial = (): State => ({ events: [], deliveries: [], log: [], seq: 0, lineSeq: 0, startedAt: Date.now() });

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case "log": {
      const line = { id: state.lineSeq + 1, t: Date.now() - state.startedAt, tone: action.tone, stage: action.stage, text: action.text };
      return { ...state, lineSeq: line.id, log: [...state.log, line].slice(-40) };
    }
    case "event":
      return { ...state, seq: state.seq + 1, events: [...state.events, action.event] };
    case "delivery":
      return { ...state, deliveries: [...state.deliveries, action.delivery] };
    case "update":
      return { ...state, deliveries: state.deliveries.map((d) => (d.id === action.id ? { ...d, ...action.patch } : d)) };
    case "reset":
      return initial();
  }
}

async function demoSignature(timestamp: number, body: string): Promise<string> {
  try {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(DEMO_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${body}`));
    return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return "unavailable";
  }
}

const toneText: Record<Tone, string> = { info: "text-lp-info", ok: "text-lp-ok", warn: "text-lp-warn", fail: "text-lp-fail" };
const statusChip: Record<Delivery["status"], string> = {
  pending: "bg-lp-warn-soft text-lp-warn",
  delivered: "bg-lp-ok-soft text-lp-ok",
  dead: "bg-lp-fail-soft text-lp-fail",
};

function formatT(ms: number): string {
  const s = ms / 1000;
  return `t+${s.toFixed(1).padStart(5, " ")}s`;
}

export function RelayDemo() {
  const [state, dispatch] = useReducer(reducer, undefined, initial);
  const [receiverUp, setReceiverUp] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const receiverRef = useRef(receiverUp);
  const timers = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const stateRef = useRef(state);
  const logRef = useRef<HTMLOListElement>(null);

  receiverRef.current = receiverUp;
  stateRef.current = state;

  const later = useCallback((ms: number, fn: () => void) => {
    const id = setTimeout(() => {
      timers.current.delete(id);
      fn();
    }, ms);
    timers.current.add(id);
  }, []);

  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach(clearTimeout);
  }, []);

  // A clock for the "next retry in" column, only while something is waiting.
  const waiting = state.deliveries.some((d) => d.nextAt !== null);
  useEffect(() => {
    if (!waiting) return;
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [waiting]);

  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [state.log.length]);

  const attempt = useCallback(
    function run(deliveryId: string) {
      const delivery = stateRef.current.deliveries.find((d) => d.id === deliveryId);
      if (!delivery || delivery.status !== "pending") return;
      const n = delivery.attempts + 1;
      const label = delivery.kind === "replay" ? `replay ${n}` : `attempt ${n}`;

      if (receiverRef.current) {
        dispatch({ type: "update", id: deliveryId, patch: { attempts: n, status: "delivered", nextAt: null } });
        dispatch({ type: "log", tone: "ok", stage: label, text: `200 from receiver, Idempotency-Key ${delivery.eventId}` });
        return;
      }
      if (n >= MAX_ATTEMPTS) {
        dispatch({ type: "update", id: deliveryId, patch: { attempts: n, status: "dead", nextAt: null } });
        dispatch({ type: "log", tone: "fail", stage: label, text: `503 from receiver; ${MAX_ATTEMPTS} of ${MAX_ATTEMPTS} attempts used, moved to dead letters` });
        return;
      }
      const wait = BACKOFF_SECONDS[n - 1] ?? BACKOFF_SECONDS[BACKOFF_SECONDS.length - 1];
      dispatch({ type: "update", id: deliveryId, patch: { attempts: n, nextAt: Date.now() + wait * 1000 } });
      dispatch({ type: "log", tone: "fail", stage: label, text: `503 from receiver; retry ${n + 1} in ${wait} s (backoff, shortened for the demo)` });
      later(wait * 1000, () => run(deliveryId));
    },
    [later],
  );

  const enqueue = useCallback(
    (eventId: string, kind: Delivery["kind"]) => {
      const id = `dlv_${Math.random().toString(36).slice(2, 8)}`;
      dispatch({ type: "delivery", delivery: { id, eventId, kind, status: "pending", attempts: 0, nextAt: null } });
      later(700, () => attempt(id));
    },
    [attempt, later],
  );

  async function send() {
    const n = stateRef.current.seq + 1;
    const event: SimEvent = { id: `evt_sim_${String(n).padStart(3, "0")}`, providerId: `evt_3Qx${n}demo` };
    const body = JSON.stringify({ id: event.providerId, type: "charge.succeeded", data: { amount: 4200 } });
    const ts = Math.floor(Date.now() / 1000);
    dispatch({ type: "event", event });
    dispatch({ type: "log", tone: "info", stage: "received", text: `POST /api/ingest/…  stripe  charge.succeeded  (${body.length} bytes)` });
    const sig = await demoSignature(ts, body);
    dispatch({ type: "log", tone: "ok", stage: "verified", text: `Stripe-Signature t=${ts} v1=${sig.slice(0, 12)}… matches` });
    dispatch({ type: "log", tone: "ok", stage: "stored", text: `${event.id} and 1 delivery committed; 200 {"duplicate":false}` });
    enqueue(event.id, "initial");
  }

  function resend() {
    const last = stateRef.current.events.at(-1);
    if (!last) return;
    dispatch({ type: "log", tone: "info", stage: "received", text: `same Stripe event ${last.providerId} again (provider retry)` });
    dispatch({ type: "log", tone: "ok", stage: "deduped", text: `already stored as ${last.id}; 200 {"duplicate":true}, no new delivery` });
  }

  function replay(eventId: string) {
    dispatch({ type: "log", tone: "info", stage: "replay", text: `${eventId} replayed: new delivery, kind=replay, same outbound Idempotency-Key` });
    enqueue(eventId, "replay");
  }

  function toggleReceiver() {
    const next = !receiverUp;
    setReceiverUp(next);
    dispatch({ type: "log", tone: next ? "ok" : "warn", stage: "receiver", text: next ? "receiver is back up (returns 200)" : "receiver is down (returns 503)" });
  }

  function reset() {
    timers.current.forEach(clearTimeout);
    timers.current.clear();
    dispatch({ type: "reset" });
  }

  const btn =
    "inline-flex h-10 items-center justify-center rounded-md border px-3.5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50";
  const primary = `${btn} border-lp-ink bg-lp-ink text-lp-paper hover:opacity-90`;
  const secondary = `${btn} border-lp-line bg-lp-surface text-lp-ink hover:border-lp-ink`;

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
      <div className="flex flex-col gap-4 rounded-lg border border-lp-line bg-lp-surface p-4">
        <p className="rounded-md bg-lp-warn-soft px-3 py-2 text-xs font-medium text-lp-warn">
          Simulation. It runs in your browser on sample data; nothing is sent anywhere.
        </p>

        <div className="flex flex-col gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-lp-muted">Receiver</span>
          <button type="button" role="switch" aria-checked={receiverUp} onClick={toggleReceiver} className="inline-flex h-10 items-center justify-between gap-3 rounded-md border border-lp-line bg-lp-surface px-3.5 text-sm font-medium text-lp-ink transition-colors hover:border-lp-ink">
            <span>{receiverUp ? "Up: returns 200" : "Down: returns 503"}</span>
            <span aria-hidden className={`h-2.5 w-2.5 rounded-full ${receiverUp ? "bg-lp-ok" : "bg-lp-fail"}`} />
          </button>
        </div>

        <div className="flex flex-col gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-lp-muted">Provider</span>
          <button type="button" onClick={send} className={primary}>
            Send a sample webhook
          </button>
          <button type="button" onClick={resend} disabled={state.events.length === 0} className={secondary}>
            Send it again (duplicate)
          </button>
        </div>

        <ol className="text-sm text-lp-muted">
          <li>1. The receiver starts down. Send a webhook.</li>
          <li>2. Watch the retries back off.</li>
          <li>3. Bring the receiver up, or let it dead-letter.</li>
          <li>4. Replay the event.</li>
        </ol>

        <button type="button" onClick={reset} className={`${secondary} mt-auto`}>
          Reset
        </button>
      </div>

      <div className="flex min-w-0 flex-col gap-4">
        <div className="overflow-hidden rounded-lg border border-lp-line bg-lp-surface">
          <div className="border-b border-lp-line px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-lp-muted">Deliveries</div>
          {state.deliveries.length === 0 ? (
            <p className="px-4 py-4 text-sm text-lp-muted">No deliveries yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[30rem] text-left font-mono text-xs">
                <thead className="text-lp-muted">
                  <tr>
                    <th scope="col" className="px-4 py-2 font-medium">Event</th>
                    <th scope="col" className="px-4 py-2 font-medium">Kind</th>
                    <th scope="col" className="px-4 py-2 font-medium">Status</th>
                    <th scope="col" className="px-4 py-2 font-medium">Attempts</th>
                    <th scope="col" className="px-4 py-2 font-medium">Next</th>
                    <th scope="col" className="px-4 py-2 font-medium"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-lp-line/70">
                  {state.deliveries.map((d) => (
                    <tr key={d.id}>
                      <td className="px-4 py-2 text-lp-ink">{d.eventId}</td>
                      <td className="px-4 py-2 text-lp-muted">{d.kind}</td>
                      <td className="px-4 py-2">
                        <span className={`rounded px-1.5 py-0.5 ${statusChip[d.status]}`}>{d.status}</span>
                      </td>
                      <td className="px-4 py-2 tabular-nums text-lp-ink">
                        {d.attempts}/{MAX_ATTEMPTS}
                      </td>
                      <td className="px-4 py-2 tabular-nums text-lp-muted">
                        {d.nextAt ? `${Math.max(0, Math.ceil((d.nextAt - now) / 1000))} s` : "none"}
                      </td>
                      <td className="px-4 py-2 text-right">
                        {d.status !== "pending" && (
                          <button type="button" onClick={() => replay(d.eventId)} className="rounded border border-lp-line px-2 py-1 font-sans text-xs font-medium text-lp-ink hover:border-lp-ink">
                            Replay
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="overflow-hidden rounded-lg border border-lp-line bg-lp-surface">
          <div className="border-b border-lp-line px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-lp-muted">Log</div>
          <ol ref={logRef} role="log" aria-live="polite" aria-label="Simulation log" className="h-72 overflow-y-auto px-4 py-3 font-mono text-[12px] leading-6">
            {state.log.length === 0 && <li className="text-lp-muted">Waiting for a webhook.</li>}
            {state.log.map((line) => (
              <li key={line.id} className="lp-enter grid grid-cols-[4.75rem_5.5rem_1fr] gap-x-2 max-sm:grid-cols-[4.75rem_1fr]">
                <span className="whitespace-pre text-lp-muted tabular-nums">{formatT(line.t)}</span>
                <span className={toneText[line.tone]}>{line.stage}</span>
                <span className="break-words text-lp-ink max-sm:col-span-2 max-sm:pl-[5.25rem] max-sm:-mt-1">{line.text}</span>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </div>
  );
}
