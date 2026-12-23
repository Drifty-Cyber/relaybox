import "server-only";
import { NextResponse } from "next/server";

/** An error with an HTTP status that route handlers turn into Laravel-shaped JSON. */
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public headers: Record<string, string> = {},
  ) {
    super(message);
  }
}

/** 422 with `{ message, errors: { field: [..] } }`, like Laravel's ValidationException. */
export class ValidationError extends HttpError {
  constructor(public errors: Record<string, string[]>) {
    const first = Object.values(errors)[0]?.[0] ?? "The given data was invalid.";
    super(422, first);
  }

  static field(field: string, message: string): ValidationError {
    return new ValidationError({ [field]: [message] });
  }
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): NextResponse {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

export function errorResponse(error: unknown): NextResponse {
  if (error instanceof ValidationError) {
    return json({ message: error.message, errors: error.errors }, 422);
  }
  if (error instanceof HttpError) {
    return json({ message: error.message }, error.status, error.headers);
  }
  console.error("unhandled", error instanceof Error ? error.stack : error);
  return json({ message: "Server error." }, 500);
}

/** Wrap a route handler so thrown HttpErrors become JSON responses. */
export function route<A extends unknown[]>(handler: (...args: A) => Promise<Response>) {
  return async (...args: A): Promise<Response> => {
    try {
      return await handler(...args);
    } catch (error) {
      return errorResponse(error);
    }
  };
}

/** Read a request body up to `maxBytes`, refusing larger bodies without buffering them. */
export async function readBody(request: Request, maxBytes: number): Promise<Buffer> {
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) throw new HttpError(413, "Payload too large.");
  if (!request.body) return Buffer.alloc(0);

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new HttpError(413, "Payload too large.");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** Parse a JSON object body (max 64 KiB) for the dashboard API. */
export async function readJson(request: Request, maxBytes = 64 * 1024): Promise<Record<string, unknown>> {
  const raw = await readBody(request, maxBytes);
  if (raw.length === 0) return {};
  try {
    const value = JSON.parse(raw.toString("utf8"));
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {
    /* fall through */
  }
  throw new HttpError(400, "Body must be a JSON object.");
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 404 for anything that is not a UUID, before it reaches a query. */
export function uuidParam(value: string): string {
  if (!UUID_RE.test(value)) throw new HttpError(404, "Not found.");
  return value.toLowerCase();
}
