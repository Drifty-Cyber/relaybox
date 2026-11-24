import type { Metadata } from "next";
import Link from "next/link";
import { Pager } from "@/components/pager";
import { Badge, btnCls, Empty, inputCls, TableWrap, tdCls, thCls } from "@/components/ui";
import { events, sources } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { loadPage } from "@/lib/session";
import { EVENT_STATUSES } from "@/lib/types";
import { isUuid } from "@/lib/validate";

export const metadata: Metadata = { title: "Events | Relaybox" };

type Search = { source?: string | string[]; type?: string | string[]; status?: string | string[]; cursor?: string | string[] };

function one(value: string | string[] | undefined, max: number): string | undefined {
  const v = Array.isArray(value) ? value[0] : value;
  return v ? v.slice(0, max) : undefined;
}

export default async function EventsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const sourceRaw = one(sp.source, 40);
  const source = isUuid(sourceRaw) ? sourceRaw : undefined;
  const type = one(sp.type, 200);
  const statusRaw = one(sp.status, 20);
  const status = EVENT_STATUSES.find((s) => s === statusRaw);
  const cursor = one(sp.cursor, 500);

  const [page, allSources] = await loadPage((token) =>
    Promise.all([events.list(token, { source, type, status, cursor }), sources.list(token)]),
  );

  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">Events</h1>
      <form method="get" className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm font-medium">
          Source
          <select name="source" defaultValue={source ?? ""} className={inputCls}>
            <option value="">All sources</option>
            {allSources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          Type
          <input name="type" defaultValue={type ?? ""} maxLength={200} placeholder="invoice.paid" className={inputCls} />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          Status
          <select name="status" defaultValue={status ?? ""} className={inputCls}>
            <option value="">Any status</option>
            {EVENT_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className={btnCls}>
          Filter
        </button>
      </form>

      {page.data.length === 0 ? (
        <Empty>No events match.</Empty>
      ) : (
        <TableWrap>
          <thead>
            <tr>
              <th className={thCls}>Received</th>
              <th className={thCls}>Source</th>
              <th className={thCls}>Type</th>
              <th className={thCls}>Deliveries</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-200 dark:divide-neutral-800">
            {page.data.map((e) => (
              <tr key={e.id}>
                <td className={tdCls}>
                  <Link href={`/events/${e.id}`} className="underline underline-offset-4">
                    {formatDate(e.received_at)}
                  </Link>
                </td>
                <td className={tdCls}>{e.source_name}</td>
                <td className={tdCls}>{e.event_type ?? "unknown"}</td>
                <td className={tdCls}>
                  <div className="flex flex-wrap gap-1">
                    <Badge tone="blue">pending {e.deliveries.pending}</Badge>
                    <Badge tone="amber">in flight {e.deliveries.in_flight}</Badge>
                    <Badge tone="green">delivered {e.deliveries.delivered}</Badge>
                    <Badge tone="red">dead {e.deliveries.dead}</Badge>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </TableWrap>
      )}
      <Pager path="/events" params={{ source, type, status }} meta={page.meta} />
    </>
  );
}
