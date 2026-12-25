import { afterEach, describe, expect, it, vi } from "vitest";
import { DELETE, GET as show, PATCH } from "@/app/api/v1/sources/[id]/route";
import { POST as rotate } from "@/app/api/v1/sources/[id]/rotate-token/route";
import { GET as index, POST as store } from "@/app/api/v1/sources/route";
import { db, t, useDatabase } from "@/test/db";
import { createDestination, createSource, createUser, ctx, req } from "@/test/factories";
import { decryptSecret } from "./crypto";
import { reencryptSecrets } from "./reencrypt";

 
useDatabase();
afterEach(() => {
  vi.unstubAllEnvs();
});

const url = "/api/v1/sources";
const create = (token: string, body: unknown) => store(req("POST", url, { token, body }));
const patch = (token: string, id: string, body: unknown) => PATCH(req("PATCH", `${url}/${id}`, { token, body }), ctx({ id }));
const valid = { name: "Stripe live", provider: "stripe", signing_secret: "whsec_supersecret" };

async function row(id: string) {
  const [source] = await db()<{ name: string; signing_secret: string; ingest_token: string }[]>`
    select name, signing_secret, ingest_token from ${t("sources")} where id = ${id}`;
  return source;
}

describe("sources", () => {
  it("creates a source with a random ingest URL and never returns the secret", async () => {
    const { token } = await createUser();
    const response = await create(token, valid);
    expect(response.status).toBe(201);
    const text = await response.text();
    const { data } = JSON.parse(text);
    expect(data.provider).toBe("stripe");
    expect(data.ingest_url).toMatch(/^http:\/\/localhost:3101\/api\/ingest\/[A-Za-z0-9]{40}$/);
    expect(text).not.toContain("whsec_supersecret");
    expect(Object.keys(data).sort()).toEqual(
      ["created_at", "events_received", "id", "ingest_url", "last_event_at", "name", "provider", "signatures_rejected"],
    );
  });

  it("encrypts the provider secret at rest", async () => {
    const { token } = await createUser();
    const { data } = await (await create(token, valid)).json();
    const stored = (await row(data.id)).signing_secret;
    expect(stored).not.toContain("whsec_supersecret");
    expect(decryptSecret(stored)).toBe("whsec_supersecret");
  });

  it("validates input", async () => {
    const { user, token } = await createUser();
    const response = await create(token, { name: "x", provider: "paypal", signing_secret: "short" });
    expect(response.status).toBe(422);
    expect(Object.keys((await response.json()).errors).sort()).toEqual(["provider", "signing_secret"]);
    expect((await create(token, { ...valid, name: "a\u0000b" })).status).toBe(422);

    const source = await createSource(user.id);
    for (const body of [{ name: null }, { name: "" }, { signing_secret: 12345678 }, { signing_secret: null }]) {
      expect((await patch(token, source.id, body)).status).toBe(422);
    }
  });

  it("limits each user to 50 sources, even with parallel creates", async () => {
    const { user, token } = await createUser();
    for (let i = 0; i < 48; i++) await createSource(user.id);
    const statuses = await Promise.all(Array.from({ length: 6 }, async () => (await create(token, valid)).status));
    expect(statuses.filter((s) => s === 201)).toHaveLength(2);
    expect(statuses.filter((s) => s === 422)).toHaveLength(4);
  });

  it("lists only the caller's sources", async () => {
    const mine = await createUser();
    const source = await createSource(mine.user.id);
    await createSource((await createUser()).user.id);

    const { data } = await (await index(req("GET", url, { token: mine.token }))).json();
    expect(data.map((s: { id: string }) => s.id)).toEqual([source.id]);
  });

  it("forbids reading, changing, rotating or deleting another user's source", async () => {
    const owner = await createUser();
    const { token } = await createUser();
    const source = await createSource(owner.user.id, { name: "Mine" });
    const { id } = source;

    expect((await show(req("GET", `${url}/${id}`, { token }), ctx({ id }))).status).toBe(403);
    expect((await patch(token, id, { name: "pwned" })).status).toBe(403);
    expect((await rotate(req("POST", `${url}/${id}/rotate-token`, { token }), ctx({ id }))).status).toBe(403);
    expect((await DELETE(req("DELETE", `${url}/${id}`, { token }), ctx({ id }))).status).toBe(403);
    expect(await row(id)).toMatchObject({ name: "Mine", ingest_token: source.ingest_token });
  });

  it("requires authentication and returns 404 for unknown or malformed ids", async () => {
    expect((await index(req("GET", url))).status).toBe(401);
    expect((await store(req("POST", url, { body: valid }))).status).toBe(401);
    const { token } = await createUser();
    for (const id of ["00000000-0000-4000-8000-000000000000", "1", "x' or 1=1--"]) {
      expect((await show(req("GET", `${url}/x`, { token }), ctx({ id }))).status).toBe(404);
    }
  });

  it("rotates the ingest token", async () => {
    const { user, token } = await createUser();
    const source = await createSource(user.id);
    const response = await rotate(req("POST", `${url}/${source.id}/rotate-token`, { token }), ctx({ id: source.id }));
    expect(response.status).toBe(200);
    const stored = await row(source.id);
    expect(stored.ingest_token).not.toBe(source.ingest_token);
    expect((await response.json()).data.ingest_url).toContain(stored.ingest_token);
  });

  it("updates the secret and deletes a source", async () => {
    const { user, token } = await createUser();
    const source = await createSource(user.id);
    const { id } = source;

    const updated = await patch(token, id, { signing_secret: "whsec_new_value" });
    expect(updated.status).toBe(200);
    expect(await updated.text()).not.toContain("whsec_new_value");
    expect(decryptSecret((await row(id)).signing_secret)).toBe("whsec_new_value");

    expect((await DELETE(req("DELETE", `${url}/${id}`, { token }), ctx({ id }))).status).toBe(204);
    expect(await row(id)).toBeUndefined();
  });

  it("is throttled per user", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(Math.floor(Date.now() / 60_000) * 60_000 + 1000));
    try {
      const { token } = await createUser();
      for (let i = 0; i < 300; i++) await index(req("GET", url, { token }));
      expect((await index(req("GET", url, { token }))).status).toBe(429);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("reencryptSecrets", () => {
  it("rewrites secrets under the current key, once", async () => {
    const { user } = await createUser();
    const source = await createSource(user.id, { secret: "whsec_rotate_me" });
    const destination = await createDestination(source.id);
    const oldKey = process.env.RELAYBOX_ENCRYPTION_KEY!;

    vi.stubEnv("RELAYBOX_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
    vi.stubEnv("RELAYBOX_PREVIOUS_ENCRYPTION_KEYS", oldKey);
    expect(await reencryptSecrets()).toEqual({ sources: 1, destinations: 1 });
    expect(await reencryptSecrets()).toEqual({ sources: 0, destinations: 0 });

    // Only the new key is needed from now on.
    vi.stubEnv("RELAYBOX_PREVIOUS_ENCRYPTION_KEYS", "");
    const [stored] = await db()<{ signing_secret: string }[]>`
      select signing_secret from ${t("destinations")} where id = ${destination.id}`;
    expect(decryptSecret((await row(source.id)).signing_secret)).toBe("whsec_rotate_me");
    expect(decryptSecret(stored.signing_secret)).toBe(destination.secret);
  });
});
