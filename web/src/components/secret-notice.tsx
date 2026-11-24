import { SECRET_WARNING, type SecretNotice } from "@/lib/secret";
import { CopyButton } from "./copy-button";

export function SecretNoticeBox({ notice }: { notice: SecretNotice }) {
  return (
    <div role="status" className="flex flex-col gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-700 dark:bg-amber-950">
      <p className="font-medium">{notice.title}</p>
      <p>{SECRET_WARNING}</p>
      <div className="flex items-center gap-2">
        <code className="break-all rounded bg-white px-2 py-1 font-mono text-xs dark:bg-neutral-900">{notice.secret}</code>
        <CopyButton value={notice.secret} />
      </div>
    </div>
  );
}
