import "server-only";
import { config } from "./config";
import { encryptSecret, randomAlphanumeric } from "./crypto";
import { db, t, type Db } from "./db";
import { HttpError } from "./http";
import { Validator } from "./validation";

export const MAX_SOURCES_PER_USER = 50;
export const PROVIDERS = ["stripe", "paystack", "github"] as const;

export type SourceRow = {
  id: string;
  user_id: string;
  name: string;
  provider: (typeof PROVIDERS)[number];
  ingest_token: string;
  events_received: string;
  signatures_rejected: string;
  last_event_at: Date | null;
  created_at: Date;
};

/** Laravel's toIso8601String(): whole seconds with a numeric offset. */
export function iso(date: Date | null): string | null {
  return date ? date.toISOString().replace(/\.\d{3}Z$/, "+00:00") : null;
}

/** Postgres text cannot hold NUL, so refuse it as bad input instead of failing the query. */
export function rejectNul(v: Validator, field: string, value: string | undefined): void {
  if (value?.includes("\u0000")) v.fail(field, `The ${field.replace(/_/g, " ")} field format is invalid.`);
}

/** The signing secret is never part of the output. */
function sourceResource(row: SourceRow) {
  return {
    id: row.id,
    name: row.name,
    provider: row.provider,
    ingest_url: `${config.appUrl()}/api/ingest/${row.ingest_token}`,
    events_received: Number(row.events_received),
    signatures_rejected: Number(row.signatures_rejected),
    last_event_at: iso(row.last_event_at),
    created_at: iso(row.created_at),
  };
}

/** Load a source the user owns: 404 if it does not exist, 403 if it is someone else's. */
export async function ownedSource(userId: number, id: string, sql: Db = db()): Promise<SourceRow> {
  const [row] = await sql<SourceRow[]>`
    select id, user_id, name, provider, ingest_token, events_received, signatures_rejected, last_event_at, created_at
    from ${t("sources")} where id = ${id}`;
  if (!row) throw new HttpError(404, "Not found.");
  if (Number(row.user_id) !== userId) throw new HttpError(403, "This action is unauthorized.");
  return row;
}

export async function listSources(userId: number) {
  const rows = await db()<SourceRow[]>`
    select id, user_id, name, provider, ingest_token, events_received, signatures_rejected, last_event_at, created_at
    from ${t("sources")} where user_id = ${userId} order by created_at desc, id desc limit 200`;
  return rows.map(sourceResource);
}

export async function createSource(userId: number, input: Record<string, unknown>) {
  const v = new Validator(input);
  const name = v.string("name", { required: true, max: 100 });
  const provider = v.oneOf("provider", PROVIDERS);
  const secret = v.string("signing_secret", { required: true, min: 8, max: 500 });
  rejectNul(v, "name", name);
  v.validate();

  const row = await db().begin(async (tx) => {
    // Serialises this user's creates so parallel requests cannot pass the limit together.
    await tx`select id from ${t("users")} where id = ${userId} for no key update`;
    const [{ count }] = await tx<{ count: number }[]>`
      select count(*)::int as count from ${t("sources")} where user_id = ${userId}`;
    if (count >= MAX_SOURCES_PER_USER) throw new HttpError(422, "Source limit reached.");

    const [created] = await tx<SourceRow[]>`
      insert into ${t("sources")} (user_id, name, provider, ingest_token, signing_secret)
      values (${userId}, ${name!}, ${provider!}, ${randomAlphanumeric(40)}, ${encryptSecret(secret!)})
      returning *`;
    return created;
  });
  return sourceResource(row);
}

export async function getSource(userId: number, id: string) {
  return sourceResource(await ownedSource(userId, id));
}

export async function updateSource(userId: number, id: string, input: Record<string, unknown>) {
  await ownedSource(userId, id);

  const v = new Validator(input);
  const name = v.has("name") ? v.string("name", { required: true, max: 100 }) : undefined;
  const secret = v.has("signing_secret") ? v.string("signing_secret", { required: true, min: 8, max: 500 }) : undefined;
  rejectNul(v, "name", name);
  v.validate();

  const [row] = await db()<SourceRow[]>`
    update ${t("sources")} set
      name = coalesce(${name ?? null}, name),
      signing_secret = coalesce(${secret === undefined ? null : encryptSecret(secret)}, signing_secret),
      updated_at = now()
    where id = ${id} and user_id = ${userId}
    returning *`;
  if (!row) throw new HttpError(404, "Not found.");
  return sourceResource(row);
}

export async function deleteSource(userId: number, id: string): Promise<void> {
  await ownedSource(userId, id);
  await db()`delete from ${t("sources")} where id = ${id} and user_id = ${userId}`;
}

/** The old ingest URL stops working as soon as this commits. */
export async function rotateToken(userId: number, id: string) {
  await ownedSource(userId, id);
  const [row] = await db()<SourceRow[]>`
    update ${t("sources")} set ingest_token = ${randomAlphanumeric(40)}, updated_at = now()
    where id = ${id} and user_id = ${userId}
    returning *`;
  if (!row) throw new HttpError(404, "Not found.");
  return sourceResource(row);
}
