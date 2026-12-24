export type Provider = "stripe" | "paystack" | "github";
export const PROVIDERS: Provider[] = ["stripe", "paystack", "github"];

export type CircuitState = "closed" | "open" | "half_open";
export type DeliveryStatus = "pending" | "in_flight" | "delivered" | "dead";
export type EventStatusFilter = "pending" | "delivered" | "dead";
export const EVENT_STATUSES: EventStatusFilter[] = ["pending", "delivered", "dead"];

export type Source = {
  id: string;
  name: string;
  provider: Provider;
  ingest_url: string;
  events_received: number;
  signatures_rejected: number;
  last_event_at: string | null;
  created_at: string;
};

export type Destination = {
  id: string;
  source_id: string;
  name: string;
  url: string;
  event_types: string[] | null;
  enabled: boolean;
  max_attempts: number;
  rate_limit_per_minute: number;
  timeout_seconds: number;
  circuit_state: CircuitState;
  consecutive_failures: number;
  circuit_opened_until: string | null;
  created_at: string;
};

export type DeliveryCounts = { pending: number; in_flight: number; delivered: number; dead: number };

export type EventSummary = {
  id: string;
  source_id: string;
  source_name: string;
  provider: Provider;
  provider_event_id: string | null;
  event_type: string | null;
  received_at: string;
  deliveries: DeliveryCounts;
};

export type Delivery = {
  id: string;
  event_id: string;
  destination_id: string;
  destination_name: string;
  kind: "initial" | "replay";
  status: DeliveryStatus;
  attempts: number;
  max_attempts: number;
  next_attempt_at: string | null;
  last_status_code: number | null;
  last_error: string | null;
  delivered_at: string | null;
  dead_at: string | null;
  created_at: string;
};

/** `circuit_open_until` is set while the destination's circuit holds deliveries back. */
export type DeliveryWithCircuit = Delivery & { source_id: string; circuit_open_until: string | null };

export type EventDetail = EventSummary & {
  headers: Record<string, unknown>;
  payload: string;
  deliveries_list: Delivery[];
};

export type Attempt = {
  id: string;
  attempt_number: number;
  started_at: string;
  duration_ms: number | null;
  status_code: number | null;
  outcome: "success" | "http_error" | "network_error" | "timeout" | "blocked";
  error: string | null;
  response_excerpt: string | null;
};

export type DeliveryDetail = DeliveryWithCircuit & { attempts_list: Attempt[] };

export type PageMeta = { next_cursor: string | null; prev_cursor: string | null; per_page: number };
export type Paged<T> = { data: T[]; meta: PageMeta };
