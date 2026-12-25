import "server-only";
import { randomUUID } from "node:crypto";
import { createDestination, createSource, createUser } from "@/test/factories";
import { db, t } from "../db";
import { setResolver } from "./url-guard";

/** Raw-SQL fixtures for the delivery engine tests. */

export type DestinationAttrs = Parameters<typeof createDestination>[1];

export async function makeDestination(attrs: DestinationAttrs = {}) {
  const { user } = await createUser();
  const source = await createSource(user.id);
  const destination = await createDestination(source.id, attrs);
  return { ...destination, sourceId: source.id };
}

export type TestDestination = Awaited<ReturnType<typeof makeDestination>>;

/** A stored event with one pending delivery that has been due for an hour. */
export async function insertDelivery(
  destination: TestDestination,
  opts: { maxAttempts?: number; eventType?: string; nextAttemptAt?: Date } = {},
) {
  const eventType = opts.eventType ?? "charge.succeeded";
  const payload = `{"id":"evt","type":${JSON.stringify(eventType)},"amount":100}`;
  const [event] = await db()<{ id: string }[]>`
    insert into ${t("webhook_events")}
      (source_id, provider, provider_event_id, event_type, headers, payload, payload_sha256, received_at)
    values (${destination.sourceId}, 'stripe', ${`evt_${randomUUID()}`}, ${eventType},
            ${db().json({ "content-type": "application/json" })}, ${payload}, ${"0".repeat(64)}, ${new Date()})
    returning id`;
  const [delivery] = await db()<{ id: string }[]>`
    insert into ${t("deliveries")} (event_id, destination_id, kind, status, max_attempts, next_attempt_at)
    select ${event.id}::uuid, x.id, 'initial', 'pending', coalesce(${opts.maxAttempts ?? null}::smallint, x.max_attempts),
           ${opts.nextAttemptAt ?? new Date(Date.now() - 3_600_000)}::timestamptz
    from ${t("destinations")} x where x.id = ${destination.id}
    returning id`;
  return { id: delivery.id, eventId: event.id, payload };
}

export async function pendingDelivery(attrs: DestinationAttrs = {}) {
  const destination = await makeDestination(attrs);
  return { ...(await insertDelivery(destination)), destination };
}

export type DeliveryRow = {
  status: string;
  attempts: number;
  next_attempt_at: Date | null;
  last_status_code: number | null;
  last_error: string | null;
  dead_at: Date | null;
  lease_token: string | null;
};

export async function deliveryRow(id: string): Promise<DeliveryRow> {
  const [row] = await db()<DeliveryRow[]>`select * from ${t("deliveries")} where id = ${id}`;
  return row;
}

export async function attemptRows(deliveryId?: string) {
  return db()<{ attempt_number: number; outcome: string; error: string | null; response_excerpt: string | null }[]>`
    select attempt_number, outcome, error, response_excerpt from ${t("delivery_attempts")}
    ${deliveryId ? db()`where delivery_id = ${deliveryId}` : db()``}
    order by created_at, attempt_number`;
}

export async function circuitRow(destinationId: string) {
  const [row] = await db()<
    { circuit_state: string; consecutive_failures: number; circuit_open_count: number; circuit_opened_until: Date | null }[]
  >`select circuit_state, consecutive_failures, circuit_open_count, circuit_opened_until
    from ${t("destinations")} where id = ${destinationId}`;
  return row;
}

/** Scripted DNS. Each call consumes one answer; the last one repeats. */
export function fakeDns() {
  const table = new Map<string, string[][]>([["receiver.example.com", [["93.184.216.34"]]]]);
  setResolver({
    async resolve(host) {
      const answers = table.get(host);
      if (!answers) return [];
      return answers.length > 1 ? answers.shift()! : answers[0];
    },
  });
  return {
    set(host: string, ...answers: string[][]) {
      table.set(host, answers);
    },
  };
}
