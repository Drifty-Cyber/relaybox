"use client";

import { useActionState } from "react";
import { createSource } from "@/app/(app)/actions";
import type { ActionState } from "@/lib/action-state";
import { PROVIDERS } from "@/lib/types";
import { btnCls, cardCls, FieldError, inputCls, labelCls } from "./ui";

export function CreateSourceForm() {
  const [state, action, pending] = useActionState<ActionState, FormData>(createSource, {});

  return (
    <form action={action} className={`${cardCls} flex flex-col gap-3`}>
      <h2 className="text-base font-semibold">New source</h2>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="src-name" className={labelCls}>
            Name
          </label>
          <input id="src-name" name="name" required maxLength={120} defaultValue={state.values?.name} className={inputCls} />
          <FieldError errors={state.fieldErrors?.name} />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="src-provider" className={labelCls}>
            Provider
          </label>
          <select id="src-provider" name="provider" defaultValue={state.values?.provider ?? "stripe"} className={inputCls}>
            {PROVIDERS.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
          <FieldError errors={state.fieldErrors?.provider} />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="src-secret" className={labelCls}>
            Signing secret
          </label>
          <input
            id="src-secret"
            name="signing_secret"
            type="password"
            required
            autoComplete="off"
            className={inputCls}
          />
          <FieldError errors={state.fieldErrors?.signing_secret} />
        </div>
      </div>
      {state.error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {state.error}
        </p>
      )}
      {state.message && <p className="text-sm text-green-700 dark:text-green-400">{state.message}</p>}
      <div>
        <button type="submit" disabled={pending} className={btnCls}>
          {pending ? "Creating..." : "Create source"}
        </button>
      </div>
    </form>
  );
}
