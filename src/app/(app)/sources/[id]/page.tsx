import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/action-form";
import { CopyButton } from "@/components/copy-button";
import { CreateDestinationForm } from "@/components/create-destination-form";
import { Badge, cardCls, Empty, StatusBadge } from "@/components/ui";
import { destinations, sources } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { loadPage } from "@/lib/session";
import { isUuid } from "@/lib/validate";
import {
  deleteDestination,
  deleteSource,
  resetCircuit,
  rotateDestinationSecret,
  rotateSourceToken,
  setDestinationEnabled,
} from "../../actions";

export const metadata: Metadata = { title: "Source" };

export default async function SourcePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();

  const [source, dests] = await loadPage((token) =>
    Promise.all([sources.get(token, id), destinations.list(token, id)]),
  );

  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">{source.name}</h1>
        <Badge>{source.provider}</Badge>
      </div>

      <section className={`${cardCls} flex flex-col gap-3`}>
        <dl className="grid gap-3 text-sm sm:grid-cols-4">
          <div>
            <dt className="text-neutral-500">Events received</dt>
            <dd>{source.events_received}</dd>
          </div>
          <div>
            <dt className="text-neutral-500">Signatures rejected</dt>
            <dd>{source.signatures_rejected}</dd>
          </div>
          <div>
            <dt className="text-neutral-500">Last event</dt>
            <dd>{formatDate(source.last_event_at)}</dd>
          </div>
          <div>
            <dt className="text-neutral-500">Created</dt>
            <dd>{formatDate(source.created_at)}</dd>
          </div>
        </dl>
        <div className="flex flex-col gap-1 text-sm">
          <span className="text-neutral-500">Ingest URL</span>
          <div className="flex items-center gap-2">
            <code className="break-all font-mono text-xs">{source.ingest_url}</code>
            <CopyButton value={source.ingest_url} />
          </div>
        </div>
        <div className="flex flex-wrap items-start gap-3">
          <ActionForm
            action={rotateSourceToken}
            fields={{ id: source.id }}
            label="Rotate ingest token"
            confirmText="Rotating invalidates the current ingest URL. Continue?"
          />
          <ActionForm
            action={deleteSource}
            fields={{ id: source.id }}
            label="Delete source"
            variant="danger"
            confirmText="Delete this source with its destinations, events and delivery history? This cannot be undone."
          />
        </div>
      </section>

      <h2 className="text-lg font-semibold">Destinations</h2>
      {dests.length === 0 ? (
        <Empty>No destinations yet.</Empty>
      ) : (
        <ul className="flex flex-col gap-3">
          {dests.map((d) => (
            <li key={d.id} id={`destination-${d.id}`} className={`${cardCls} scroll-mt-4 flex flex-col gap-3`}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{d.name}</span>
                <Badge tone={d.enabled ? "green" : "neutral"}>{d.enabled ? "enabled" : "disabled"}</Badge>
                <StatusBadge status={d.circuit_state} />
                <span className="text-xs text-neutral-500">{d.consecutive_failures} consecutive failures</span>
              </div>
              <p className="break-all font-mono text-xs">{d.url}</p>
              <p className="text-xs text-neutral-500">
                Types: {d.event_types?.length ? d.event_types.join(", ") : "all"} | max attempts {d.max_attempts} | {d.rate_limit_per_minute}/min | timeout {d.timeout_seconds}s
                {d.circuit_opened_until ? ` | circuit open until ${formatDate(d.circuit_opened_until)}` : ""}
              </p>
              <div className="flex flex-wrap items-start gap-2">
                <ActionForm action={rotateDestinationSecret} fields={{ id: d.id }} label="Rotate secret" confirmText="Rotate this signing secret? Receivers must be updated." />
                <ActionForm action={resetCircuit} fields={{ id: d.id }} label="Reset circuit" />
                <ActionForm
                  action={setDestinationEnabled}
                  fields={{ id: d.id, enabled: d.enabled ? "false" : "true" }}
                  label={d.enabled ? "Disable" : "Enable"}
                />
                <ActionForm
                  action={deleteDestination}
                  fields={{ id: d.id }}
                  label="Delete"
                  variant="danger"
                  confirmText="Delete this destination?"
                />
              </div>
            </li>
          ))}
        </ul>
      )}
      <CreateDestinationForm sourceId={source.id} />
    </>
  );
}
