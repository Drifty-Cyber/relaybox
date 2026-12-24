import "server-only";
import { decryptSecret, encryptSecret, isCurrentKey } from "./crypto";
import { db, t } from "./db";

const BATCH = 200;
const FIRST_ID = "00000000-0000-0000-0000-000000000000";

async function reencryptTable(table: "sources" | "destinations"): Promise<number> {
  let after = FIRST_ID;
  let rewritten = 0;
  for (;;) {
    const rows = await db()<{ id: string; signing_secret: string }[]>`
      select id, signing_secret from ${t(table)} where id > ${after} order by id limit ${BATCH}`;
    if (rows.length === 0) return rewritten;
    for (const row of rows) {
      if (isCurrentKey(row.signing_secret)) continue;
      // Matching the old ciphertext means a secret changed in the meantime is never overwritten.
      const result = await db()`
        update ${t(table)} set signing_secret = ${encryptSecret(decryptSecret(row.signing_secret))}
        where id = ${row.id} and signing_secret = ${row.signing_secret}`;
      rewritten += result.count;
    }
    after = rows[rows.length - 1].id;
  }
}

/**
 * Rewrite every stored secret under the current RELAYBOX_ENCRYPTION_KEY. The old
 * key must still be in RELAYBOX_PREVIOUS_ENCRYPTION_KEYS. Safe to run again.
 */
export async function reencryptSecrets(): Promise<{ sources: number; destinations: number }> {
  return { sources: await reencryptTable("sources"), destinations: await reencryptTable("destinations") };
}
