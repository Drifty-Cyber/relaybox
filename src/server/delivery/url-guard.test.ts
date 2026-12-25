import { afterEach, describe, expect, it } from "vitest";
import { BlockedDestination, checkUrl, isPublicIp, setResolver } from "./url-guard";

function scripted(map: Record<string, string[]>) {
  setResolver({ resolve: async (host) => map[host] ?? [] });
}

afterEach(() => {
  setResolver(null);
  delete process.env.RELAYBOX_ALLOW_HTTP;
  delete process.env.RELAYBOX_SSRF_ALLOW_PRIVATE;
  process.env.RELAYBOX_ALLOW_HTTP = "false";
  process.env.RELAYBOX_SSRF_ALLOW_PRIVATE = "false";
});

describe("checkUrl", () => {
  it("allows a public https host and returns the checked IP to pin", async () => {
    scripted({ "hooks.example.com": ["93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946"] });
    const target = await checkUrl("https://hooks.example.com/in?x=1");
    expect(target).toMatchObject({ host: "hooks.example.com", port: 443, ip: "93.184.216.34", family: 4 });
  });

  it.each([
    "127.0.0.1", "127.255.255.254", "10.0.0.5", "172.16.0.1", "172.31.255.255", "192.168.1.1",
    "169.254.169.254", "100.64.0.1", "0.0.0.0", "192.0.0.1", "192.0.2.10", "198.18.0.1",
    "198.51.100.7", "203.0.113.9", "224.0.0.1", "240.0.0.1", "255.255.255.255",
  ])("blocks the IPv4 literal %s", async (ip) => {
    await expect(checkUrl(`https://${ip}/hook`)).rejects.toThrow(BlockedDestination);
  });

  it.each([
    "::1", "::", "fe80::1", "fc00::1", "fd12:3456::1", "ff02::1", "2001:db8::1",
    "::ffff:127.0.0.1", "::ffff:169.254.169.254", "::ffff:10.0.0.1", "64:ff9b::a9fe:a9fe", "::127.0.0.1",
  ])("blocks the IPv6 literal %s", async (ip) => {
    await expect(checkUrl(`https://[${ip}]/hook`)).rejects.toThrow(BlockedDestination);
  });

  it.each(["2130706433", "0x7f000001", "0177.0.0.1", "127.1", "0x7f.0.0.1", "example.123"])(
    "blocks the numeric host form %s",
    async (host) => {
      await expect(checkUrl(`https://${host}/hook`)).rejects.toThrow(BlockedDestination);
    },
  );

  it("blocks a hostname if any resolved address is private", async () => {
    scripted({ "mixed.example.com": ["93.184.216.34", "10.0.0.8"] });
    await expect(checkUrl("https://mixed.example.com/")).rejects.toThrow(/private or reserved/);
  });

  it("blocks unresolvable hosts", async () => {
    scripted({});
    await expect(checkUrl("https://nowhere.invalid/")).rejects.toThrow(/does not resolve/);
  });

  it.each(["http://hooks.example.com/", "ftp://hooks.example.com/", "file:///etc/passwd", "gopher://x.example.com/", "javascript:alert(1)"])(
    "refuses the scheme in %s",
    async (url) => {
      scripted({ "hooks.example.com": ["93.184.216.34"] });
      await expect(checkUrl(url)).rejects.toThrow(BlockedDestination);
    },
  );

  it.each([
    "https://user:pass@hooks.example.com/",
    "https://hooks.example.com:22/",
    "https://hooks.example.com:6379/",
    "https://hooks.example.com/\r\nHost: evil",
    "https://hooks.example.com\\@127.0.0.1/",
  ])("refuses credentials, odd ports and control characters: %s", async (url) => {
    scripted({ "hooks.example.com": ["93.184.216.34"] });
    await expect(checkUrl(url)).rejects.toThrow(BlockedDestination);
  });

  it("allows http and private targets only when enabled outside production", async () => {
    scripted({ localhost: ["127.0.0.1"] });
    process.env.RELAYBOX_ALLOW_HTTP = "true";
    process.env.RELAYBOX_SSRF_ALLOW_PRIVATE = "true";
    expect((await checkUrl("http://localhost:8080/")).ip).toBe("127.0.0.1");

    const env = process.env as Record<string, string | undefined>;
    const prev = env.RELAYBOX_ENV;
    const prevNode = env.NODE_ENV;
    env.RELAYBOX_ENV = "production";
    env.NODE_ENV = "production";
    try {
      await expect(checkUrl("http://localhost:8080/")).rejects.toThrow(BlockedDestination);
      await expect(checkUrl("https://127.0.0.1/")).rejects.toThrow(BlockedDestination);
    } finally {
      env.RELAYBOX_ENV = prev;
      env.NODE_ENV = prevNode;
    }
  });
});

describe("isPublicIp", () => {
  it("classifies addresses", () => {
    expect(isPublicIp("8.8.8.8")).toBe(true);
    expect(isPublicIp("2606:4700:4700::1111")).toBe(true);
    expect(isPublicIp("::ffff:8.8.8.8")).toBe(true);
    expect(isPublicIp("not-an-ip")).toBe(false);
  });
});
