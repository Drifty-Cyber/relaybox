import type { Metadata } from "next";
import Link from "next/link";
import { CopyButton } from "@/components/copy-button";
import { CreateSourceForm } from "@/components/create-source-form";
import { Badge, Empty, TableWrap, tdCls, thCls } from "@/components/ui";
import { sources } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { loadPage } from "@/lib/session";

export const metadata: Metadata = { title: "Sources | Relaybox" };

export default async function SourcesPage() {
  const list = await loadPage((token) => sources.list(token));

  return (
    <>
      <h1 className="text-2xl font-semibold tracking-tight">Sources</h1>
      {list.length === 0 ? (
        <Empty>No sources yet. Create one below.</Empty>
      ) : (
        <TableWrap>
          <thead>
            <tr>
              <th className={thCls}>Name</th>
              <th className={thCls}>Provider</th>
              <th className={thCls}>Ingest URL</th>
              <th className={thCls}>Events</th>
              <th className={thCls}>Rejected</th>
              <th className={thCls}>Last event</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-200 dark:divide-neutral-800">
            {list.map((s) => (
              <tr key={s.id}>
                <td className={tdCls}>
                  <Link href={`/sources/${s.id}`} className="font-medium underline underline-offset-4">
                    {s.name}
                  </Link>
                </td>
                <td className={tdCls}>
                  <Badge>{s.provider}</Badge>
                </td>
                <td className={tdCls}>
                  <div className="flex items-center gap-2">
                    <code className="max-w-xs truncate font-mono text-xs">{s.ingest_url}</code>
                    <CopyButton value={s.ingest_url} />
                  </div>
                </td>
                <td className={tdCls}>{s.events_received}</td>
                <td className={tdCls}>{s.signatures_rejected}</td>
                <td className={tdCls}>{formatDate(s.last_event_at)}</td>
              </tr>
            ))}
          </tbody>
        </TableWrap>
      )}
      <CreateSourceForm />
    </>
  );
}
