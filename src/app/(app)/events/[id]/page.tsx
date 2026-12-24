import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ReplayForm } from "@/components/replay-form";
import { cardCls, Empty, StatusBadge, TableWrap, tdCls, thCls } from "@/components/ui";
import { destinations, events } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { formatPayload } from "@/lib/payload";
import { loadPage } from "@/lib/session";
import { isUuid, newIdempotencyKey } from "@/lib/validate";

export const metadata: Metadata = { title: "Event" };

function headerValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(String).join(", ");
  return JSON.stringify(value);
}

export default async function EventPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();

  const { event, dests } = await loadPage(async (token) => {
    const event = await events.get(token, id);
    const dests = await destinations.list(token, event.source_id);
    return { event, dests };
  });

  const payload = formatPayload(event.payload ?? "");
  const headerEntries = Object.entries(event.headers ?? {});
  const idempotencyKey = newIdempotencyKey();

  return (
    <>
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{event.event_type ?? "Event"}</h1>
        <p className="text-sm break-words text-neutral-500">
          {event.source_name} ({event.provider}) | received {formatDate(event.received_at)}
          {event.provider_event_id ? ` | provider id ${event.provider_event_id}` : ""}
        </p>
      </div>

      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Deliveries</h2>
        {event.deliveries_list.length === 0 ? (
          <Empty>No deliveries for this event.</Empty>
        ) : (
          <TableWrap>
            <thead>
              <tr>
                <th className={thCls}>Destination</th>
                <th className={thCls}>Kind</th>
                <th className={thCls}>Status</th>
                <th className={thCls}>Attempts</th>
                <th className={thCls}>Last code</th>
                <th className={thCls}>Created</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-200 dark:divide-neutral-800">
              {event.deliveries_list.map((d) => (
                <tr key={d.id}>
                  <td className={tdCls}>
                    <Link href={`/deliveries/${d.id}`} className="underline underline-offset-4">
                      {d.destination_name}
                    </Link>
                  </td>
                  <td className={tdCls}>{d.kind}</td>
                  <td className={tdCls}>
                    <StatusBadge status={d.status} />
                  </td>
                  <td className={tdCls}>
                    {d.attempts}/{d.max_attempts}
                  </td>
                  <td className={tdCls}>{d.last_status_code ?? "n/a"}</td>
                  <td className={tdCls}>{formatDate(d.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        )}
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Replay</h2>
        <ReplayForm eventId={event.id} idempotencyKey={idempotencyKey} destinations={dests} />
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Payload{payload.kind === "text" ? " (raw text)" : ""}</h2>
        <pre className={`${cardCls} max-h-[32rem] overflow-auto whitespace-pre-wrap break-all font-mono text-xs`}>
          {payload.text}
        </pre>
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Headers</h2>
        {headerEntries.length === 0 ? (
          <Empty>No headers recorded.</Empty>
        ) : (
          <TableWrap>
            <tbody className="divide-y divide-neutral-200 dark:divide-neutral-800">
              {headerEntries.map(([name, value]) => (
                <tr key={name}>
                  <td className={`${tdCls} font-mono text-xs font-medium`}>{name}</td>
                  <td className={`${tdCls} break-all font-mono text-xs`}>{headerValue(value)}</td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        )}
      </section>
    </>
  );
}
