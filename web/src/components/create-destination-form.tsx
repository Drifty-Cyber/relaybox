"use client";

import { useActionState } from "react";
import { createDestination } from "@/app/(app)/actions";
import type { ActionState } from "@/lib/action-state";
import { SecretNoticeBox } from "./secret-notice";
import { btnCls, cardCls, FieldError, inputCls, labelCls } from "./ui";

function Field({
  name,
  label,
  state,
  ...rest
}: {
  name: string;
  label: string;
  state: ActionState;
  type?: string;
  placeholder?: string;
  required?: boolean;
  min?: number;
  max?: number;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={`dest-${name}`} className={labelCls}>
        {label}
      </label>
      <input id={`dest-${name}`} name={name} defaultValue={state.values?.[name]} className={inputCls} {...rest} />
      <FieldError errors={state.fieldErrors?.[name]} />
    </div>
  );
}

export function CreateDestinationForm({ sourceId }: { sourceId: string }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(createDestination, {});

  return (
    <form action={action} className={`${cardCls} flex flex-col gap-3`}>
      <h2 className="text-base font-semibold">New destination</h2>
      <input type="hidden" name="source_id" value={sourceId} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field name="name" label="Name" state={state} required />
        <Field name="url" label="URL" state={state} type="url" placeholder="https://example.com/hooks" required />
      </div>
      <Field
        name="event_types"
        label="Event types (comma separated, blank for all)"
        state={state}
        placeholder="invoice.paid, charge.succeeded"
      />
      <div className="grid gap-3 sm:grid-cols-3">
        <Field name="max_attempts" label="Max attempts (1-20)" state={state} type="number" min={1} max={20} />
        <Field name="rate_limit_per_minute" label="Rate limit per minute (1-6000)" state={state} type="number" min={1} max={6000} />
        <Field name="timeout_seconds" label="Timeout seconds (1-30)" state={state} type="number" min={1} max={30} />
      </div>
      {state.error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {state.error}
        </p>
      )}
      {state.message && <p className="text-sm text-green-700 dark:text-green-400">{state.message}</p>}
      {state.secret && <SecretNoticeBox notice={state.secret} />}
      <div>
        <button type="submit" disabled={pending} className={btnCls}>
          {pending ? "Creating..." : "Create destination"}
        </button>
      </div>
    </form>
  );
}
