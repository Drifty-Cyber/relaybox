import Link from "next/link";
import { formatDate } from "@/lib/format";
import type { DeliveryWithCircuit } from "@/lib/types";

type Props = {
  delivery: Pick<DeliveryWithCircuit, "status" | "destination_id" | "destination_name" | "source_id" | "circuit_open_until">;
};

/** Says why a retry is not sent at once: the destination's circuit is open (ADR 0005). */
export function CircuitNotice({ delivery: d }: Props) {
  if (!d.circuit_open_until || (d.status !== "dead" && d.status !== "pending")) return null;
  const until = formatDate(d.circuit_open_until);

  return (
    <p role="status" className="max-w-prose text-sm text-amber-800 dark:text-amber-300">
      The circuit for {d.destination_name} is open after repeated failures.{" "}
      {d.status === "dead"
        ? `A retry only queues until the circuit closes, not before ${until}.`
        : `This delivery is queued and will be sent when the circuit closes, not before ${until}.`}{" "}
      To send sooner, use{" "}
      <Link href={`/sources/${d.source_id}#destination-${d.destination_id}`} className="underline underline-offset-4">
        Reset circuit
      </Link>
      .
    </p>
  );
}
