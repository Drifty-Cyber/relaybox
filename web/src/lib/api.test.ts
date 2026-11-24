import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, buildUrl, destinations, events, request, sources } from "./api";

const UUID = "123e4567-e89b-42d3-a456-426614174000";
const TOKEN = "tok_1234567890";

function mockFetch(status: number, body: unknown, headers: Record<string, string> = {}) {
  const fn = vi.fn(
    async () =>
      new Response(status === 204 ? null : JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json", ...headers },
      }),
  );
  vi.stubGlobal("fetch", fn);
  return fn;
}

function lastCall(fn: ReturnType<typeof vi.fn>): [string, RequestInit] {
  return fn.mock.calls[0] as unknown as [string, RequestInit];
}

beforeEach(() => {
  delete process.env.RELAYBOX_API_URL;
});
afterEach(() => vi.unstubAllGlobals());

describe("buildUrl", () => {
  it("uses the default base and appends /api/v1", () => {
    expect(buildUrl(["sources"])).toBe("http://127.0.0.1:8000/api/v1/sources");
  });

  it("honours RELAYBOX_API_URL and trims trailing slashes", () => {
    process.env.RELAYBOX_API_URL = "https://api.example.com//";
    expect(buildUrl(["me"])).toBe("https://api.example.com/api/v1/me");
  });

  it("encodes every path segment", () => {
    expect(buildUrl(["sources", "a/b?c#d"])).toContain("/sources/a%2Fb%3Fc%23d");
  });

  it("rejects dot segments and empty segments", () => {
    expect(() => buildUrl(["sources", ".."])).toThrow();
    expect(() => buildUrl(["sources", "."])).toThrow();
    expect(() => buildUrl(["sources", ""])).toThrow();
  });

  it("encodes query values and skips empty ones", () => {
    const url = buildUrl(["events"], { type: "a&b=c", status: "", cursor: undefined });
    expect(url.endsWith("/events?type=a%26b%3Dc")).toBe(true);
  });
});

describe("request", () => {
  it("attaches the bearer token and JSON headers", async () => {
    const fetchMock = mockFetch(200, { data: [] });
    await request(["sources"], { token: TOKEN });
    const [, init] = lastCall(fetchMock);
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(headers.Accept).toBe("application/json");
    expect(init.cache).toBe("no-store");
  });

  it("sends no Authorization header without a token", async () => {
    const fetchMock = mockFetch(200, {});
    await request(["auth", "login"], { method: "POST", body: { a: 1 } });
    const [, init] = lastCall(fetchMock);
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
    expect(init.body).toBe('{"a":1}');
  });

  it("throws ApiError with status 401 so callers can end the session", async () => {
    mockFetch(401, { message: "Unauthenticated." });
    const error = await request(["me"], { token: TOKEN }).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(401);
  });

  it("parses 422 field errors", async () => {
    mockFetch(422, { message: "Invalid.", errors: { url: ["Blocked."] } });
    const error = await request(["x"]).catch((e) => e);
    expect(error.status).toBe(422);
    expect(error.fieldErrors).toEqual({ url: ["Blocked."] });
  });

  it("parses Retry-After on 429", async () => {
    mockFetch(429, { message: "Slow down." }, { "Retry-After": "42" });
    const error = await request(["x"]).catch((e) => e);
    expect(error.status).toBe(429);
    expect(error.retryAfter).toBe(42);
  });

  it("falls back to a generic message for non-JSON errors", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>boom</html>", { status: 500 })));
    const error = await request(["x"]).catch((e) => e);
    expect(error.status).toBe(500);
    expect(error.message).toMatch(/something went wrong/i);
  });

  it("maps network failures to ApiError status 0", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("fetch failed"))));
    const error = await request(["x"]).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(0);
  });

  it("handles 204 with no body", async () => {
    mockFetch(204, null);
    const res = await request(["sources", UUID], { method: "DELETE", token: TOKEN });
    expect(res.status).toBe(204);
    expect(res.data).toBeUndefined();
  });
});

describe("endpoint helpers", () => {
  it("rejects traversal ids without calling the API", async () => {
    const fetchMock = mockFetch(200, { data: {} });
    await expect(sources.get(TOKEN, "..")).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns the signing secret on destination create", async () => {
    mockFetch(201, { data: { id: UUID }, signing_secret: "rbx_abcdefghij" });
    const res = await destinations.create(TOKEN, UUID, { name: "n", url: "https://x.test" });
    expect(res.signing_secret).toBe("rbx_abcdefghij");
  });

  it("sends the Idempotency-Key and reports idempotent repeats", async () => {
    const fetchMock = mockFetch(200, { data: { deliveries: [] } }, { "Idempotent-Replayed": "true" });
    const res = await events.replay(TOKEN, UUID, "key-12345678", [UUID]);
    const [url, init] = lastCall(fetchMock);
    expect(url).toContain(`/events/${UUID}/replay`);
    expect((init.headers as Record<string, string>)["Idempotency-Key"]).toBe("key-12345678");
    expect(init.body).toBe(JSON.stringify({ destination_ids: [UUID] }));
    expect(res.replayed).toBe(true);
  });

  it("reports a fresh replay as not repeated", async () => {
    mockFetch(201, { data: { deliveries: [{ id: UUID }] } });
    const res = await events.replay(TOKEN, UUID, "key-12345678", [UUID]);
    expect(res.replayed).toBe(false);
    expect(res.deliveries).toHaveLength(1);
  });
});
