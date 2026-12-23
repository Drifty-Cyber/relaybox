import { describe, expect, it } from "vitest";
import { useDatabase, db, t } from "@/test/db";
import { decryptSecret, encryptSecret, hashPassword, randomAlphanumeric, safeEqual, verifyPassword } from "./crypto";
import { hit } from "./rate-limit";

useDatabase();

describe("schema", () => {
  it("lives in the configured schema with RLS on every table", async () => {
    const rows = await db()<{ tablename: string; rowsecurity: boolean }[]>`
      select tablename, rowsecurity from pg_tables where schemaname = ${process.env.RELAYBOX_DB_SCHEMA!}`;
    expect(rows.length).toBeGreaterThanOrEqual(10);
    expect(rows.filter((r) => !r.rowsecurity)).toEqual([]);
  });

  it("escapes schema-qualified identifiers", async () => {
    const [row] = await db()<{ n: number }[]>`select count(*)::int as n from ${t("users")}`;
    expect(row.n).toBe(0);
    expect(() => t("users; drop table x")).toThrow();
  });
});

describe("crypto", () => {
  it("encrypts secrets with AES-256-GCM, unique IVs, and detects tampering", () => {
    const a = encryptSecret("whsec_value");
    const b = encryptSecret("whsec_value");
    expect(a).not.toBe(b);
    expect(a).not.toContain("whsec_value");
    expect(decryptSecret(a)).toBe("whsec_value");

    const parts = a.split(":");
    parts[4] = Buffer.from("tampered!").toString("base64");
    expect(() => decryptSecret(parts.join(":"))).toThrow();
  });

  it("decrypts with a previous key after rotation", () => {
    const old = encryptSecret("rotate-me");
    const previous = process.env.RELAYBOX_ENCRYPTION_KEY!;
    process.env.RELAYBOX_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
    try {
      expect(() => decryptSecret(old)).toThrow(/PREVIOUS/);
      process.env.RELAYBOX_PREVIOUS_ENCRYPTION_KEYS = previous;
      expect(decryptSecret(old)).toBe("rotate-me");
    } finally {
      process.env.RELAYBOX_ENCRYPTION_KEY = previous;
      delete process.env.RELAYBOX_PREVIOUS_ENCRYPTION_KEYS;
    }
  });

  it("hashes passwords with scrypt and verifies in constant time", async () => {
    const hash = await hashPassword("correct-horse-battery");
    expect(hash.startsWith("scrypt$32768$8$1$")).toBe(true);
    expect(await verifyPassword("correct-horse-battery", hash)).toBe(true);
    expect(await verifyPassword("wrong-password", hash)).toBe(false);
    expect(await verifyPassword("x", "garbage")).toBe(false);
  });

  it("generates unbiased CSPRNG tokens and compares safely", () => {
    const token = randomAlphanumeric(40);
    expect(token).toMatch(/^[A-Za-z0-9]{40}$/);
    expect(randomAlphanumeric(40)).not.toBe(token);
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });
});

describe("rate limits", () => {
  it("counts atomically across concurrent callers", async () => {
    const limit = { key: "test:concurrent", max: 10, windowSeconds: 60 };
    const now = new Date("2026-12-23T10:00:05Z");
    const results = await Promise.all(Array.from({ length: 25 }, () => hit(limit, now)));

    expect(results.filter((r) => r.allowed)).toHaveLength(10);
    expect(new Set(results.map((r) => r.hits)).size).toBe(25);
    expect(results[0].retryAfter).toBe(55);
  });

  it("starts a fresh window", async () => {
    const limit = { key: "test:window", max: 1, windowSeconds: 60 };
    expect((await hit(limit, new Date("2026-12-23T10:00:00Z"))).allowed).toBe(true);
    expect((await hit(limit, new Date("2026-12-23T10:00:30Z"))).allowed).toBe(false);
    expect((await hit(limit, new Date("2026-12-23T10:01:00Z"))).allowed).toBe(true);
  });
});
