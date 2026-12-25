import type { Metadata } from "next";
import Link from "next/link";
import { ActionForm } from "@/components/action-form";
import { CircuitNotice } from "@/components/circuit-notice";
import { Pager } from "@/components/pager";
import { Empty, TableWrap, tdCls, thCls } from "@/components/ui";
import { deliveries } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { loadPage } from "@/lib/session";
import { retryDelivery } from "../actions";

export const metadata: Metadata = { title: "Dead letters" };

export default async function DeadLettersPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string | string[] }>;
}) {
  const { cursor: raw } = await searchParams;
  const cursor = (Array.isArray(raw) ? raw[0] : raw)?.slice(0, 500);
  const page = await loadPage((token) => deliveries.list(token, { status: "dead", cursor }));

  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">Dead letters</h1>
      {page.data.length === 0 ? (
        <Empty>Nothing is dead. All deliveries are healthy.</Empty>
      ) : (
        <TableWrap>
          <thead>
            <tr>
              <th className={thCls}>Destination</th>
              <th className={thCls}>Attempts</th>
              <th className={thCls}>Last code</th>
              <th className={thCls}>Last error</th>
              <th className={thCls}>Died</th>
              <th className={thCls}></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-200 dark:divide-neutral-800">
            {page.data.map((d) => (
              <tr key={d.id}>
                <td className={tdCls}>
                  <Link href={`/deliveries/${d.id}`} className="underline underline-offset-4">
                    {d.destination_name}
                  </Link>
                </td>
                <td className={tdCls}>
                  {d.attempts}/{d.max_attempts}
                </td>
                <td className={tdCls}>{d.last_status_code ?? "n/a"}</td>
                <td className={`${tdCls} max-w-xs break-all`}>{d.last_error ?? ""}</td>
                <td className={tdCls}>{formatDate(d.dead_at)}</td>
                <td className={tdCls}>
                  <ActionForm action={retryDelivery} fields={{ id: d.id }} label="Retry" />
                  <CircuitNotice delivery={d} />
                </td>
              </tr>
            ))}
          </tbody>
        </TableWrap>
      )}
      <Pager path="/dead-letters" params={{}} meta={page.meta} />
    </>
  );
}
