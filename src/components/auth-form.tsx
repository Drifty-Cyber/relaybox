"use client";

import { useActionState } from "react";
import type { ActionState } from "@/lib/action-state";
import { btnCls, FieldError, inputCls, labelCls } from "./ui";

type Field = { name: string; label: string; type: string; autoComplete: string };

export function AuthForm({
  action,
  fields,
  submitLabel,
  next,
}: {
  action: (prev: ActionState, formData: FormData) => Promise<ActionState>;
  fields: Field[];
  submitLabel: string;
  next?: string;
}) {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(action, {});

  return (
    <form action={formAction} className="flex flex-col gap-4">
      {next !== undefined && <input type="hidden" name="next" value={next} />}
      {fields.map((f) => (
        <div key={f.name} className="flex flex-col gap-1.5">
          <label htmlFor={f.name} className={labelCls}>
            {f.label}
          </label>
          <input
            id={f.name}
            name={f.name}
            type={f.type}
            required
            autoComplete={f.autoComplete}
            defaultValue={f.type === "password" ? undefined : state.values?.[f.name]}
            className={inputCls}
          />
          <FieldError errors={state.fieldErrors?.[f.name]} />
        </div>
      ))}
      {state.error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {state.error}
        </p>
      )}
      <button type="submit" disabled={pending} className={`${btnCls} h-11`}>
        {pending ? "Please wait..." : submitLabel}
      </button>
    </form>
  );
}
