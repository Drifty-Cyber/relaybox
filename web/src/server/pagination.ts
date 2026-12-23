import "server-only";
import { HttpError, UUID_RE } from "./http";

/**
 * Opaque keyset cursors over (timestamp, id), newest first, like Laravel's
 * cursorPaginate. The timestamp travels as Postgres text so microseconds
 * round-trip exactly. Decoding is strict: anything malformed is a 422.
 */
export type Cursor = { dir: "next" | "prev"; at: string; id: string };

export const PER_PAGE = 25;

const TS_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?[+-]\d{2}(:\d{2})?$/;

export function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify([cursor.dir === "next" ? "n" : "p", cursor.at, cursor.id])).toString("base64url");
}

export function decodeCursor(raw: string | null | undefined): Cursor | null {
  if (!raw) return null;
  try {
    if (raw.length > 200 || !/^[A-Za-z0-9_-]+$/.test(raw)) throw new Error();
    const value = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (!Array.isArray(value) || value.length !== 3) throw new Error();
    const [d, at, id] = value;
    if ((d !== "n" && d !== "p") || typeof at !== "string" || !TS_RE.test(at) || typeof id !== "string" || !UUID_RE.test(id)) {
      throw new Error();
    }
    return { dir: d === "n" ? "next" : "prev", at, id };
  } catch {
    throw new HttpError(422, "The cursor is invalid.");
  }
}

/**
 * Given up to PER_PAGE + 1 rows fetched in the cursor's direction, return the
 * page in newest-first order with next and prev cursors.
 */
export function pageOf<T extends { cursor_at: string; id: string }>(rows: T[], cursor: Cursor | null) {
  const hasMore = rows.length > PER_PAGE;
  let page = rows.slice(0, PER_PAGE);
  if (cursor?.dir === "prev") page = page.reverse();

  const first = page[0];
  const last = page[page.length - 1];
  const morePrev = cursor?.dir === "prev" ? hasMore : cursor !== null;
  const moreNext = cursor?.dir === "prev" ? true : hasMore;

  return {
    page,
    meta: {
      next_cursor: moreNext && last ? encodeCursor({ dir: "next", at: last.cursor_at, id: last.id }) : null,
      prev_cursor: morePrev && first ? encodeCursor({ dir: "prev", at: first.cursor_at, id: first.id }) : null,
      per_page: PER_PAGE,
    },
  };
}
