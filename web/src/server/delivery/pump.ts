import "server-only";
import { pruneSessions } from "../auth";
import { config } from "../config";
import { db, t } from "../db";
import { pruneRateLimits } from "../rate-limit";
import { processDelivery } from "./processor";

/**
 * Safety net for at-least-once delivery (ADR 0003, ADR 0009): finds deliveries
 * that are due or whose worker died mid-flight (expired lease) and processes
 * them within a time budget. Overlapping pumps are harmless because claiming is
 * atomic.
 */

export type PumpOptions = { now?: Date; budgetMs?: number; batch?: number; maxRounds?: number };

export type PumpResult = {
  found: number;
  processed: number;
  failed: number;
  left: number;
  rounds: number;
  pruned_rate_limits: number;
  pruned_sessions: number;
};

const CONCURRENCY = 4;
/** An attempt may finish this long after the budget, which stays under the route's maxDuration. */
const OVERRUN_MS = 10_000;
/** At the start of a run any timeout is accepted, so slow destinations are never starved. */
const START_WINDOW_MS = 1_000;
/** Most due deliveries taken from one destination per round. */
const PER_DESTINATION = 10;
/** Upper bound on rounds per run, whatever the budget. */
const MAX_ROUNDS = 100;

/**
 * The scheduler may call this only every 15 minutes (or later, if GitHub's schedule
 * slips), so one run works in rounds: select a fair batch, process it, and select again
 * until nothing new is due or the time budget is spent. Rows already handled in this run
 * are never selected twice, so deferred or failing deliveries cannot loop.
 */
export async function pump({ now, budgetMs, batch, maxRounds }: PumpOptions = {}): Promise<PumpResult> {
  const startedAt = Date.now();
  const budget = budgetMs ?? config.delivery.pumpBudgetMs();
  const limit = Math.max(1, batch ?? config.delivery.pumpBatch());
  const roundsCap = Math.max(1, maxRounds ?? MAX_ROUNDS);
  const clock = () => now ?? new Date();

  const prunedRateLimits = await pruneRateLimits(clock());
  const prunedSessions = await pruneSessions(clock());

  const seen = new Set<string>();
  let found = 0;
  let processed = 0;
  let failed = 0;
  let left = 0;
  let rounds = 0;

  // The first round always runs, so an exhausted budget still reports what is due.
  while (rounds < roundsCap && (rounds === 0 || Date.now() - startedAt < budget)) {
    const at = clock();
    const exclude = [...seen];
    // Fairness: skip paused destinations and circuits still cooling down (they would only be
    // deferred again), and take at most PER_DESTINATION rows per destination per round, so one
    // tenant's backlog cannot crowd out the others. Expired leases are always recovered.
    const queue = await db()<{ id: string; timeout_seconds: number }[]>`
      select id, timeout_seconds from (
        select d.id, x.timeout_seconds, d.next_attempt_at,
               row_number() over (partition by d.destination_id order by d.next_attempt_at) as rn
        from ${t("deliveries")} d
        join ${t("destinations")} x on x.id = d.destination_id
        where ((d.status = 'pending' and d.next_attempt_at <= ${at} and x.enabled
               and not (x.circuit_state <> 'closed' and x.circuit_opened_until > ${at}))
           or (d.status = 'in_flight' and d.lease_expires_at < ${at}))
          ${exclude.length ? db()`and d.id <> all(${exclude}::uuid[])` : db()``}
      ) due
      where rn <= ${PER_DESTINATION}
      order by next_attempt_at
      limit ${limit}`;

    if (queue.length === 0) break;
    rounds++;
    found += queue.length;
    for (const row of queue) seen.add(row.id);

    const due = [...queue];
    const worker = async () => {
      for (let item = due.shift(); item !== undefined; item = due.shift()) {
        const elapsed = Date.now() - startedAt;
        const fits = elapsed < START_WINDOW_MS || elapsed + item.timeout_seconds * 1000 <= budget + OVERRUN_MS;
        if (elapsed >= budget || !fits) {
          left++;
          continue;
        }
        try {
          if (await processDelivery(item.id, now)) processed++;
        } catch (error) {
          failed++;
          console.error("delivery.process_failed", item.id, error instanceof Error ? error.message : error);
        }
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  }

  return { found, processed, failed, left, rounds, pruned_rate_limits: prunedRateLimits, pruned_sessions: prunedSessions };
}
