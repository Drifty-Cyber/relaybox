import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/action-form";
import { CircuitNotice } from "@/components/circuit-notice";
import { cardCls, Empty, StatusBadge, TableWrap, tdCls, thCls } from "@/components/ui";
import { deliveries } from "@/lib/api";
import { formatDate, formatDuration } from "@/lib/format";
import { loadPage } from "@/lib/session";
import { isUuid } from "@/lib/validate";
import { retryDelivery } from "../../actions";

export const metadata: Metadata = { title: "Delivery" };

export default async function DeliveryPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();

  const d = await loadPage((token) => deliveries.get(token, id));

  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">Delivery to {d.destination_name}</h1>
        <StatusBadge status={d.status} />
      </div>

      <section className={`${cardCls} flex flex-col gap-3`}>
        <dl className="grid gap-3 text-sm sm:grid-cols-4">
          <div>
            <dt className="text-neutral-500">Event</dt>
            <dd>
              <Link href={`/events/${d.event_id}`} className="underline underline-offset-4">
                View event
              </Link>
            </dd>
          </div>
          <div>
            <dt className="text-neutral-500">Kind</dt>
            <dd>{d.kind}</dd>
          </div>
          <div>
            <dt className="text-neutral-500">Attempts</dt>
            <dd>
              {d.attempts}/{d.max_attempts}
            </dd>
          </div>
          <div>
            <dt className="text-neutral-500">Last status code</dt>
            <dd>{d.last_status_code ?? "n/a"}</dd>
          </div>
          <div>
            <dt className="text-neutral-500">Created</dt>
            <dd>{formatDate(d.created_at)}</dd>
          </div>
          <div>
            <dt className="text-neutral-500">Next attempt</dt>
            <dd>{d.next_attempt_at ? formatDate(d.next_attempt_at) : "none"}</dd>
          </div>
          <div>
            <dt className="text-neutral-500">Delivered</dt>
            <dd>{d.delivered_at ? formatDate(d.delivered_at) : "no"}</dd>
          </div>
          <div>
            <dt className="text-neutral-500">Dead</dt>
            <dd>{d.dead_at ? formatDate(d.dead_at) : "no"}</dd>
          </div>
        </dl>
        {d.last_error && <p className="break-all text-sm text-red-700 dark:text-red-400">Last error: {d.last_error}</p>}
        <CircuitNotice delivery={d} />
        {d.status === "dead" && (
          <div>
            <ActionForm action={retryDelivery} fields={{ id: d.id }} label="Retry" variant="primary" />
          </div>
        )}
      </section>

      <h2 className="text-lg font-semibold">Attempts</h2>
      {d.attempts_list.length === 0 ? (
        <Empty>No attempts yet.</Empty>
      ) : (
        <TableWrap>
          <thead>
            <tr>
              <th className={thCls}>#</th>
              <th className={thCls}>Time</th>
              <th className={thCls}>Duration</th>
              <th className={thCls}>Status code</th>
              <th className={thCls}>Outcome</th>
              <th className={thCls}>Error</th>
              <th className={thCls}>Response excerpt</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-200 dark:divide-neutral-800">
            {d.attempts_list.map((a) => (
              <tr key={a.id}>
                <td className={tdCls}>{a.attempt_number}</td>
                <td className={tdCls}>{formatDate(a.started_at)}</td>
                <td className={tdCls}>{formatDuration(a.duration_ms)}</td>
                <td className={tdCls}>{a.status_code ?? "n/a"}</td>
                <td className={tdCls}>
                  <StatusBadge status={a.outcome} />
                </td>
                <td className={`${tdCls} break-all`}>{a.error ?? ""}</td>
                <td className={tdCls}>
                  <pre className="max-w-md whitespace-pre-wrap break-all font-mono text-xs">{a.response_excerpt ?? ""}</pre>
                </td>
              </tr>
            ))}
          </tbody>
        </TableWrap>
      )}
    </>
  );
}
