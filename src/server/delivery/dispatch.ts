import "server-only";
import { after } from "next/server";

/**
 * Immediate delivery attempts after ingest or replay. The deliveries table is
 * the source of truth; this is only a latency optimisation, and the cron pump
 * recovers anything that does not run here (ADR 0003, ADR 0009).
 *
 * In tests (RELAYBOX_ENV=test) ids are collected instead, so tests decide
 * when attempts run: call flushScheduled().
 */

const scheduled: string[] = [];

export function scheduleAttempts(deliveryIds: string[]): void {
  if (deliveryIds.length === 0) return;
  if (process.env.RELAYBOX_ENV === "test") {
    scheduled.push(...deliveryIds);
    return;
  }
  try {
    after(async () => {
      const { processMany } = await import("./processor");
      await processMany(deliveryIds);
    });
  } catch (error) {
    // Outside a request scope; the pump will pick these up.
    console.warn("delivery.schedule_failed", error instanceof Error ? error.message : error);
  }
}

/** Test helper: run every scheduled attempt now. */
export async function flushScheduled(): Promise<string[]> {
  const ids = scheduled.splice(0);
  if (ids.length > 0) {
    const { processMany } = await import("./processor");
    await processMany(ids);
  }
  return ids;
}

export function clearScheduled(): void {
  scheduled.splice(0);
}
