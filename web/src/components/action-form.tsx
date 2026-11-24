"use client";

import { useActionState } from "react";
import type { ActionState } from "@/lib/action-state";
import { SecretNoticeBox } from "./secret-notice";
import { btnCls, btnDangerCls, btnSecondaryCls } from "./ui";

type Props = {
  action: (prev: ActionState, formData: FormData) => Promise<ActionState>;
  fields: Record<string, string>;
  label: string;
  pendingLabel?: string;
  variant?: "primary" | "secondary" | "danger";
  confirmText?: string;
};

/** A single-button form that calls a server action and shows its result inline. */
export function ActionForm({ action, fields, label, pendingLabel, variant = "secondary", confirmText }: Props) {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(action, {});
  const cls = variant === "primary" ? btnCls : variant === "danger" ? btnDangerCls : btnSecondaryCls;

  return (
    <form
      action={formAction}
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        if (confirmText && !window.confirm(confirmText)) event.preventDefault();
      }}
    >
      {Object.entries(fields).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <button type="submit" disabled={pending} className={cls}>
        {pending ? (pendingLabel ?? `${label}...`) : label}
      </button>
      {state.error && (
        <p role="alert" className="text-xs text-red-600 dark:text-red-400">
          {state.error}
        </p>
      )}
      {state.message && <p className="text-xs text-green-700 dark:text-green-400">{state.message}</p>}
      {state.secret && <SecretNoticeBox notice={state.secret} />}
    </form>
  );
}
