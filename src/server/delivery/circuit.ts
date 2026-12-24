import "server-only";
import { config } from "../config";
import { db, t } from "../db";

/**
 * Per-destination circuit breaker (ADR 0005). State lives on the destination
 * row and every transition is a conditional update, so concurrent workers
 * need no extra locking.
 */

/** `last_error` of a delivery that was put back because the circuit was open. */
export const CIRCUIT_OPEN = "Circuit open";

export type CircuitDecision =
  | { allowed: true; probe: boolean; deferUntil: null }
  | { allowed: false; probe: false; deferUntil: Date };

const allow: CircuitDecision = { allowed: true, probe: false, deferUntil: null };
const probe: CircuitDecision = { allowed: true, probe: true, deferUntil: null };
const defer = (deferUntil: Date): CircuitDecision => ({ allowed: false, probe: false, deferUntil });

type CircuitRow = { circuit_state: "closed" | "open" | "half_open"; circuit_opened_until: Date | null; timeout_seconds: number };

const after = (now: Date, seconds: number) => new Date(now.getTime() + seconds * 1000);

async function read(destinationId: string): Promise<CircuitRow | undefined> {
  const [row] = await db()<CircuitRow[]>`
    select circuit_state, circuit_opened_until, timeout_seconds from ${t("destinations")} where id = ${destinationId}`;
  return row;
}

export async function decide(destinationId: string, now = new Date()): Promise<CircuitDecision> {
  const row = await read(destinationId);
  if (!row || row.circuit_state === "closed") return allow;

  const until = row.circuit_opened_until ?? now;
  if (until > now) return defer(until);

  // Cooldown over (or a previous probe's worker vanished): try to become the single probe.
  const probeUntil = after(now, row.timeout_seconds + config.delivery.leaseGraceSeconds);
  const won = await db()`
    update ${t("destinations")}
    set circuit_state = 'half_open', circuit_opened_until = ${probeUntil}, updated_at = ${now}
    where id = ${destinationId} and circuit_state in ('open', 'half_open') and circuit_opened_until <= ${now}
    returning id`;
  if (won.length === 1) return probe;

  const fresh = await read(destinationId);
  if (!fresh || fresh.circuit_state === "closed") return allow;
  return defer(fresh.circuit_opened_until ?? after(now, 5));
}

export async function recordSuccess(destinationId: string, now = new Date()): Promise<void> {
  await db()`
    update ${t("destinations")}
    set circuit_state = 'closed', consecutive_failures = 0, circuit_open_count = 0, circuit_opened_until = null, updated_at = ${now}
    where id = ${destinationId}`;
}

export function cooldown(openCount: number): number {
  const exp = Math.min(Math.max(openCount, 1) - 1, 20);
  return Math.min(config.circuit.maxCooldownSeconds, config.circuit.baseCooldownSeconds * 2 ** exp);
}

export async function recordFailure(destinationId: string, wasProbe: boolean, now = new Date()): Promise<void> {
  if (wasProbe) {
    await db().begin(async (tx) => {
      const [row] = await tx<{ circuit_open_count: number }[]>`
        update ${t("destinations")}
        set consecutive_failures = consecutive_failures + 1, circuit_open_count = circuit_open_count + 1,
            circuit_state = 'open', updated_at = ${now}
        where id = ${destinationId}
        returning circuit_open_count`;
      if (!row) return;
      await tx`
        update ${t("destinations")} set circuit_opened_until = ${after(now, cooldown(row.circuit_open_count))}
        where id = ${destinationId}`;
    });
    return;
  }

  const [row] = await db()<{ consecutive_failures: number }[]>`
    update ${t("destinations")}
    set consecutive_failures = consecutive_failures + 1, updated_at = ${now}
    where id = ${destinationId}
    returning consecutive_failures`;

  if (row && row.consecutive_failures >= config.circuit.failureThreshold) {
    await db()`
      update ${t("destinations")}
      set circuit_state = 'open', circuit_open_count = 1, circuit_opened_until = ${after(now, cooldown(1))}
      where id = ${destinationId} and circuit_state = 'closed'`;
  }
}

/** A probe that never reached the receiver (rate limited, blocked) gives the slot back. */
export async function releaseProbe(destinationId: string, now = new Date()): Promise<void> {
  await db()`
    update ${t("destinations")} set circuit_state = 'open', circuit_opened_until = ${now}
    where id = ${destinationId} and circuit_state = 'half_open'`;
}
