import "server-only";
import type {
  Delivery,
  DeliveryDetail,
  Destination,
  EventDetail,
  EventSummary,
  Paged,
  Provider,
  Source,
} from "./types";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public fieldErrors?: Record<string, string[]>,
    public retryAfter?: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export function apiBaseUrl(): string {
  const origin = (process.env.RELAYBOX_API_URL || "http://127.0.0.1:8000").replace(/\/+$/, "");
  return `${origin}/api/v1`;
}

/** Encodes every segment, and refuses ones that could change the path. */
export function buildUrl(segments: readonly string[], query?: Record<string, string | null | undefined>): string {
  const path = segments
    .map((segment) => {
      if (segment === "" || segment === "." || segment === "..") {
        throw new Error("Invalid path segment");
      }
      return encodeURIComponent(segment);
    })
    .join("/");

  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== null && value !== undefined && value !== "") params.set(key, value);
  }
  const qs = params.toString();
  return `${apiBaseUrl()}/${path}${qs ? `?${qs}` : ""}`;
}

export type RequestOptions = {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  token?: string;
  body?: unknown;
  query?: Record<string, string | null | undefined>;
  headers?: Record<string, string>;
};

export type ApiResponse<T> = { status: number; data: T; headers: Headers };

export async function request<T>(segments: readonly string[], options: RequestOptions = {}): Promise<ApiResponse<T>> {
  const headers: Record<string, string> = { Accept: "application/json", ...options.headers };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers["Content-Type"] = "application/json";

  let response: Response;
  try {
    response = await fetch(buildUrl(segments, options.query), {
      method: options.method ?? "GET",
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new ApiError(0, "Could not reach the Relaybox API. Try again shortly.");
  }

  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as {
      message?: unknown;
      errors?: Record<string, string[]>;
    };
    const retry = Number(response.headers.get("Retry-After"));
    throw new ApiError(
      response.status,
      typeof body.message === "string" && body.message ? body.message : "Something went wrong. Please try again.",
      body.errors && typeof body.errors === "object" ? body.errors : undefined,
      Number.isFinite(retry) && retry > 0 ? retry : undefined,
    );
  }

  const data = response.status === 204 ? undefined : await response.json().catch(() => undefined);
  return { status: response.status, data: data as T, headers: response.headers };
}

type Auth = { user?: { id: string; name: string; email: string }; token: string };

export const auth = {
  login: (email: string, password: string, clientIp: string | null) =>
    request<Auth>(["auth", "login"], {
      method: "POST",
      body: { email, password },
      headers: clientIp ? { "X-Forwarded-For": clientIp } : undefined,
    }),
  register: (
    body: { name: string; email: string; password: string; password_confirmation: string },
    clientIp: string | null,
  ) =>
    request<Auth>(["auth", "register"], {
      method: "POST",
      body,
      headers: clientIp ? { "X-Forwarded-For": clientIp } : undefined,
    }),
  logout: (token: string) => request<void>(["auth", "logout"], { method: "POST", token }),
};

type Cursor = { cursor?: string | null };

export const sources = {
  list: async (token: string) => (await request<{ data: Source[] }>(["sources"], { token })).data.data,
  get: async (token: string, id: string) => (await request<{ data: Source }>(["sources", id], { token })).data.data,
  create: async (token: string, body: { name: string; provider: Provider; signing_secret: string }) =>
    (await request<{ data: Source }>(["sources"], { method: "POST", token, body })).data.data,
  remove: (token: string, id: string) => request<void>(["sources", id], { method: "DELETE", token }),
  rotateToken: async (token: string, id: string) =>
    (await request<{ data: Source }>(["sources", id, "rotate-token"], { method: "POST", token })).data.data,
};

export const destinations = {
  list: async (token: string, sourceId: string) =>
    (await request<{ data: Destination[] }>(["sources", sourceId, "destinations"], { token })).data.data,
  create: async (token: string, sourceId: string, body: Record<string, unknown>) =>
    (
      await request<{ data: Destination; signing_secret?: string }>(["sources", sourceId, "destinations"], {
        method: "POST",
        token,
        body,
      })
    ).data,
  update: async (token: string, id: string, body: Record<string, unknown>) =>
    (await request<{ data: Destination }>(["destinations", id], { method: "PATCH", token, body })).data.data,
  remove: (token: string, id: string) => request<void>(["destinations", id], { method: "DELETE", token }),
  rotateSecret: async (token: string, id: string) =>
    (
      await request<{ data: Destination; signing_secret?: string }>(["destinations", id, "rotate-secret"], {
        method: "POST",
        token,
      })
    ).data,
  resetCircuit: async (token: string, id: string) =>
    (await request<{ data: Destination }>(["destinations", id, "reset-circuit"], { method: "POST", token })).data.data,
};

export const events = {
  list: async (token: string, query: { source?: string; type?: string; status?: string } & Cursor) =>
    (await request<Paged<EventSummary>>(["events"], { token, query })).data,
  get: async (token: string, id: string) => (await request<{ data: EventDetail }>(["events", id], { token })).data.data,
  replay: async (token: string, id: string, idempotencyKey: string, destinationIds: string[]) => {
    const res = await request<{ data: { deliveries: Delivery[] } }>(["events", id, "replay"], {
      method: "POST",
      token,
      body: { destination_ids: destinationIds },
      headers: { "Idempotency-Key": idempotencyKey },
    });
    return {
      deliveries: res.data.data.deliveries,
      replayed: res.headers.get("Idempotent-Replayed") === "true",
    };
  },
};

export const deliveries = {
  list: async (token: string, query: { status?: string } & Cursor) =>
    (await request<Paged<Delivery>>(["deliveries"], { token, query })).data,
  get: async (token: string, id: string) =>
    (await request<{ data: DeliveryDetail }>(["deliveries", id], { token })).data.data,
  retry: async (token: string, id: string) =>
    (await request<{ data: Delivery }>(["deliveries", id, "retry"], { method: "POST", token })).data.data,
};
