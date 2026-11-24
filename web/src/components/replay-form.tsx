"use client";

import { useActionState } from "react";
import { replayEvent } from "@/app/(app)/actions";
import type { ActionState } from "@/lib/action-state";
import type { Destination } from "@/lib/types";
import { btnCls, cardCls } from "./ui";

/** The key arrives from the server render, so a double submit sends the same key twice. */
export function ReplayForm({
  eventId,
  idempotencyKey,
  destinations,
}: {
  eventId: string;
  idempotencyKey: string;
  destinations: Pick<Destination, "id" | "name" | "url" | "enabled">[];
}) {
  const [state, action, pending] = useActionState<ActionState, FormData>(replayEvent, {});

  if (destinations.length === 0) {
    return <p className="text-sm text-neutral-500">This source has no destinations to replay to.</p>;
  }

  return (
    <form action={action} className={`${cardCls} flex flex-col gap-3`}>
      <input type="hidden" name="event_id" value={eventId} />
      <input type="hidden" name="idempotency_key" value={idempotencyKey} />
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">Replay to</legend>
        {destinations.map((d) => (
          <label key={d.id} className="flex items-start gap-2 text-sm">
            <input type="checkbox" name="destination_ids" value={d.id} defaultChecked className="mt-1" />
            <span>
              {d.name} <span className="break-all text-neutral-500">({d.url})</span>
              {!d.enabled && <span className="ml-1 text-xs text-amber-600">disabled</span>}
            </span>
          </label>
        ))}
      </fieldset>
      {state.error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {state.error}
        </p>
      )}
      {state.message && (
        <p role="status" className={`text-sm ${state.replayed ? "text-amber-700 dark:text-amber-400" : "text-green-700 dark:text-green-400"}`}>
          {state.message}
        </p>
      )}
      <div>
        <button type="submit" disabled={pending} className={btnCls}>
          {pending ? "Replaying..." : "Replay event"}
        </button>
      </div>
    </form>
  );
}
