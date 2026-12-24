import { describe, expect, it } from "vitest";
import { connectionConfig } from "../../db/connection.mjs";

describe("connectionConfig", () => {
  it("verifies TLS for a Neon pooled URL and drops parameters postgres.js would forward to the server", () => {
    const { url, ssl } = connectionConfig(
      "postgresql://app:pw@ep-cool-name-a1b2c3d4-pooler.eu-central-1.aws.neon.tech/relaybox?sslmode=require&channel_binding=require",
      {},
    );
    expect(ssl).toBe("verify-full");
    expect(url).not.toContain("sslmode");
    expect(url).not.toContain("channel_binding");
    expect(url).toContain("-pooler.eu-central-1.aws.neon.tech/relaybox");
  });

  it("upgrades a weaker sslmode on remote hosts to full verification", () => {
    for (const mode of ["require", "prefer", "allow", "verify-ca"]) {
      expect(connectionConfig(`postgres://u@db.example.com/x?sslmode=${mode}`, {}).ssl).toBe("verify-full");
    }
    expect(connectionConfig("postgres://u@db.example.com/x", {}).ssl).toBe("verify-full");
  });

  it("refuses to disable TLS for a remote host", () => {
    expect(() => connectionConfig("postgres://u@db.example.com/x?sslmode=disable", {})).toThrow(/remote/);
    expect(() => connectionConfig("postgres://u@db.example.com/x", { RELAYBOX_DB_SSL: "disable" })).toThrow(/remote/);
  });

  it("uses plain TCP for local development unless TLS is asked for", () => {
    expect(connectionConfig("postgres://postgres@127.0.0.1:5432/relaybox_next", {}).ssl).toBe(false);
    expect(connectionConfig("postgres://postgres@localhost/x?sslmode=disable", {}).ssl).toBe(false);
    expect(connectionConfig("postgres://postgres@localhost/x?sslmode=verify-full", {}).ssl).toBe("verify-full");
  });

  it("rejects URLs that are not Postgres URLs", () => {
    expect(() => connectionConfig("mysql://u@h/x", {})).toThrow(/postgres/);
    expect(() => connectionConfig("not a url", {})).toThrow(/valid URL/);
  });
});
