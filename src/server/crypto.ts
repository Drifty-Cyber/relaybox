import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";

/* ---------- Random values (CSPRNG) ---------- */

const ALPHANUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** Unbiased alphanumeric string from crypto.randomBytes (rejection sampling). */
export function randomAlphanumeric(length: number): string {
  let out = "";
  while (out.length < length) {
    for (const byte of randomBytes(length * 2)) {
      if (byte < 248 && out.length < length) out += ALPHANUM[byte % 62];
    }
  }
  return out;
}

export const randomHex = (bytes: number) => randomBytes(bytes).toString("hex");
export const sha256Hex = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  // Compare equal-length digests so the length of a secret does not leak through timing.
  return timingSafeEqual(createHash("sha256").update(ab).digest(), createHash("sha256").update(bb).digest()) && ab.length === bb.length;
}

/* ---------- Passwords (scrypt) ---------- */

const SCRYPT = { N: 1 << 16, r: 8, p: 2, keylen: 64, maxmem: 160 * 1024 * 1024 };

function scryptAsync(password: string, salt: Buffer, params = SCRYPT): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, params.keylen, { N: params.N, r: params.r, p: params.p, maxmem: params.maxmem }, (err, key) =>
      err ? reject(err) : resolve(key),
    );
  });
}

/** Format: scrypt$N$r$p$salt(base64)$hash(base64). */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt);
  return ["scrypt", SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString("base64"), key.toString("base64")].join("$");
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, n, r, p, salt, hash] = parts;
  const expected = Buffer.from(hash, "base64");
  const params = { ...SCRYPT, N: Number(n), r: Number(r), p: Number(p), keylen: expected.length };
  if (!Number.isInteger(params.N) || params.N > 1 << 20 || params.N < 2) return false;
  const actual = await scryptAsync(password, Buffer.from(salt, "base64"), params);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

let dummyHash: Promise<string> | null = null;
/** A real hash to check against when the account does not exist, so timing does not reveal it. */
export const dummyPasswordHash = () => (dummyHash ??= hashPassword(randomHex(16)));

/* ---------- Secrets at rest (AES-256-GCM) ---------- */

type Key = { id: string; key: Buffer };

function parseKey(raw: string): Key {
  const value = raw.trim().replace(/^base64:/, "");
  const key = Buffer.from(value, "base64");
  if (key.length !== 32) throw new Error("Encryption keys must be 32 bytes, base64 encoded");
  return { id: sha256Hex(key).slice(0, 8), key };
}

function keys(): { current: Key; all: Map<string, Key> } {
  const raw = process.env.RELAYBOX_ENCRYPTION_KEY;
  if (!raw) throw new Error("RELAYBOX_ENCRYPTION_KEY is not set");
  const current = parseKey(raw);
  const all = new Map([[current.id, current]]);
  for (const prev of (process.env.RELAYBOX_PREVIOUS_ENCRYPTION_KEYS || "").split(",").filter((s) => s.trim())) {
    const k = parseKey(prev);
    all.set(k.id, k);
  }
  return { current, all };
}

/** Format: v1:<key id>:<iv>:<tag>:<ciphertext>, base64 parts. */
export function encryptSecret(plaintext: string): string {
  const { current } = keys();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", current.key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return ["v1", current.id, iv.toString("base64"), cipher.getAuthTag().toString("base64"), ct.toString("base64")].join(":");
}

export function decryptSecret(stored: string): string {
  const [version, keyId, iv, tag, ct] = stored.split(":");
  if (version !== "v1" || !ct) throw new Error("Unrecognised ciphertext");
  const key = keys().all.get(keyId);
  if (!key) throw new Error("No key available for this ciphertext (set RELAYBOX_PREVIOUS_ENCRYPTION_KEYS)");
  const decipher = createDecipheriv("aes-256-gcm", key.key, Buffer.from(iv, "base64"), { authTagLength: 16 });
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(ct, "base64")), decipher.final()]).toString("utf8");
}

export function isCurrentKey(stored: string): boolean {
  return stored.split(":")[1] === keys().current.id;
}
