import "server-only";
import * as authService from "@/server/auth";
import * as deliveryService from "@/server/deliveries";
import * as destinationService from "@/server/destinations";
import * as eventService from "@/server/events";
import { HttpError, ValidationError } from "@/server/http";
import { enforce } from "@/server/rate-limit";
import { replayEvent } from "@/server/replay";
import * as sourceService from "@/server/sources";
import type {
  Delivery,
  DeliveryDetail,
  DeliveryWithCircuit,
  Destination,
  EventDetail,
  EventSummary,
  Paged,
  Provider,
  Source,
} from "./types";

/**
 * The dashboard's data layer. It used to call the Laravel API over HTTP; it
 * now calls the same services the /api/v1 routes use, in process, with the
 * user resolved from the session token. Errors keep the ApiError shape the
 * pages and actions already handle.
 */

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

function toApiError(error: unknown): never {
  if (error instanceof ValidationError) throw new ApiError(422, error.message, error.errors);
  if (error instanceof HttpError) {
    const retry = Number(error.headers["Retry-After"]);
    throw new ApiError(error.status, error.message, undefined, Number.isFinite(retry) && retry > 0 ? retry : undefined);
  }
  throw error;
}

async function call<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    toApiError(error);
  }
}

/** Resolve the session user and apply the same per-user limit as the JSON API. */
async function asUser<T>(token: string, fn: (user: authService.User) => Promise<T>): Promise<T> {
  return call(async () => {
    const user = await authService.userFromToken(token);
    if (!user) throw new HttpError(401, "Unauthenticated.");
    await enforce([{ key: `api:user:${user.id}`, max: 300, windowSeconds: 60 }]);
    return fn(user);
  });
}

type Auth = { user: { id: number; name: string; email: string }; token: string };

export const auth = {
  login: (email: string, password: string, ip: string | null) =>
    call(async () => ({ data: (await authService.login({ email, password }, ip)) as Auth })),
  register: (body: { name: string; email: string; password: string; password_confirmation: string }, ip: string | null) =>
    call(async () => ({ data: (await authService.register(body, ip)) as Auth })),
  logout: (token: string) => call(() => authService.logout(token)),
};

type Cursor = { cursor?: string | null };

export const sources = {
  list: (token: string) => asUser(token, async (u) => (await sourceService.listSources(u.id)) as Source[]),
  get: (token: string, id: string) => asUser(token, async (u) => (await sourceService.getSource(u.id, id)) as Source),
  create: (token: string, body: { name: string; provider: Provider; signing_secret: string }) =>
    asUser(token, async (u) => (await sourceService.createSource(u.id, body)) as Source),
  remove: (token: string, id: string) => asUser(token, (u) => sourceService.deleteSource(u.id, id)),
  rotateToken: (token: string, id: string) => asUser(token, async (u) => (await sourceService.rotateToken(u.id, id)) as Source),
};

export const destinations = {
  list: (token: string, sourceId: string) =>
    asUser(token, async (u) => (await destinationService.listDestinations(u.id, sourceId)) as Destination[]),
  create: (token: string, sourceId: string, body: Record<string, unknown>) =>
    asUser(token, async (u) => (await destinationService.createDestination(u.id, sourceId, body)) as { data: Destination; signing_secret?: string }),
  update: (token: string, id: string, body: Record<string, unknown>) =>
    asUser(token, async (u) => (await destinationService.updateDestination(u.id, id, body)) as Destination),
  remove: (token: string, id: string) => asUser(token, (u) => destinationService.deleteDestination(u.id, id)),
  rotateSecret: (token: string, id: string) =>
    asUser(token, async (u) => (await destinationService.rotateSecret(u.id, id)) as { data: Destination; signing_secret?: string }),
  resetCircuit: (token: string, id: string) =>
    asUser(token, async (u) => (await destinationService.resetCircuit(u.id, id)) as Destination),
};

export const events = {
  list: (token: string, query: { source?: string; type?: string; status?: string } & Cursor) =>
    asUser(token, async (u) => (await eventService.listEvents(u, query)) as Paged<EventSummary>),
  get: (token: string, id: string) => asUser(token, async (u) => (await eventService.showEvent(u, id)) as EventDetail),
  replay: (token: string, id: string, idempotencyKey: string, destinationIds: string[]) =>
    asUser(token, async (u) => {
      const result = await replayEvent(u, id, idempotencyKey, { destination_ids: destinationIds });
      return { deliveries: result.response.deliveries as Delivery[], replayed: result.replayed };
    }),
};

export const deliveries = {
  list: (token: string, query: { status?: string } & Cursor) =>
    asUser(token, async (u) => (await deliveryService.listDeliveries(u, query)) as Paged<DeliveryWithCircuit>),
  get: (token: string, id: string) => asUser(token, async (u) => (await deliveryService.showDelivery(u, id)) as DeliveryDetail),
  retry: (token: string, id: string) => asUser(token, async (u) => (await deliveryService.retryDelivery(u, id)) as DeliveryWithCircuit),
};
