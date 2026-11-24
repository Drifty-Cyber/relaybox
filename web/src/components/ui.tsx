import type { ReactNode } from "react";

export const inputCls =
  "h-10 w-full rounded-md border border-neutral-300 bg-transparent px-3 text-sm dark:border-neutral-700";
export const labelCls = "text-sm font-medium";
export const btnCls =
  "inline-flex h-9 items-center justify-center rounded-md bg-neutral-900 px-3 text-sm font-medium text-white disabled:opacity-50 dark:bg-white dark:text-neutral-900";
export const btnSecondaryCls =
  "inline-flex h-9 items-center justify-center rounded-md border border-neutral-300 px-3 text-sm font-medium disabled:opacity-50 dark:border-neutral-700";
export const btnDangerCls =
  "inline-flex h-9 items-center justify-center rounded-md border border-red-300 px-3 text-sm font-medium text-red-700 disabled:opacity-50 dark:border-red-800 dark:text-red-400";
export const cardCls = "rounded-lg border border-neutral-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900";
export const thCls = "px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-neutral-500";
export const tdCls = "px-3 py-2 align-top text-sm";

type Tone = "neutral" | "green" | "red" | "amber" | "blue";

const tones: Record<Tone, string> = {
  neutral: "bg-neutral-100 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300",
  green: "bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300",
  red: "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300",
  amber: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300",
  blue: "bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300",
};

export function Badge({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${tones[tone]}`}>{children}</span>;
}

export function statusTone(status: string): Tone {
  switch (status) {
    case "delivered":
    case "success":
    case "closed":
      return "green";
    case "dead":
    case "open":
    case "http_error":
    case "network_error":
    case "blocked":
      return "red";
    case "in_flight":
    case "half_open":
    case "timeout":
      return "amber";
    case "pending":
      return "blue";
    default:
      return "neutral";
  }
}

export function StatusBadge({ status }: { status: string }) {
  return <Badge tone={statusTone(status)}>{status.replace("_", " ")}</Badge>;
}

export function TableWrap({ children }: { children: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-900">
      <table className="w-full divide-y divide-neutral-200 dark:divide-neutral-800">{children}</table>
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded-lg border border-dashed border-neutral-300 p-6 text-center text-sm text-neutral-500 dark:border-neutral-700">{children}</p>;
}

export function FieldError({ errors }: { errors?: string[] }) {
  if (!errors?.length) return null;
  return <p className="text-xs text-red-600 dark:text-red-400">{errors.join(" ")}</p>;
}
