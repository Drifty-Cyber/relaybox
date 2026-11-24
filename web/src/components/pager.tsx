import Link from "next/link";
import type { PageMeta } from "@/lib/types";
import { btnSecondaryCls } from "./ui";

export function pageHref(path: string, params: Record<string, string | undefined>, cursor: string | null): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) qs.set(k, v);
  if (cursor) qs.set("cursor", cursor);
  const s = qs.toString();
  return s ? `${path}?${s}` : path;
}

export function Pager({
  path,
  params,
  meta,
}: {
  path: string;
  params: Record<string, string | undefined>;
  meta: PageMeta;
}) {
  if (!meta.next_cursor && !meta.prev_cursor) return null;
  return (
    <div className="flex gap-2">
      {meta.prev_cursor && (
        <Link href={pageHref(path, params, meta.prev_cursor)} className={btnSecondaryCls}>
          Previous
        </Link>
      )}
      {meta.next_cursor && (
        <Link href={pageHref(path, params, meta.next_cursor)} className={btnSecondaryCls}>
          Next
        </Link>
      )}
    </div>
  );
}
