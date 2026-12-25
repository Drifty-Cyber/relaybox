import "server-only";
import { promises as dns } from "node:dns";
import { BlockList, isIP } from "node:net";
import { config } from "../config";

/** SSRF guard for destination URLs (ADR 0004). Returns the exact address that passed, so the sender can pin it. */

export class BlockedDestination extends Error {}

export type ResolvedTarget = { url: URL; host: string; port: number; ip: string; family: 4 | 6 };

export interface DnsResolver {
  resolve(host: string): Promise<string[]>;
}

/** A and AAAA records plus the system resolver (hosts file), so every address a connect could use is checked. */
/** A slow or silent nameserver must not hold a worker past its lease. */
const DNS_DEADLINE_MS = 3_000;

function withDeadline<T>(promise: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("DNS timeout")), DNS_DEADLINE_MS);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export const systemResolver: DnsResolver = {
  async resolve(host) {
    const settled = await Promise.allSettled(
      [dns.resolve4(host), dns.resolve6(host), dns.lookup(host, { all: true, verbatim: true })].map((p) => withDeadline<unknown>(p)),
    );
    const ips = new Set<string>();
    for (const result of settled) {
      if (result.status !== "fulfilled") continue;
      for (const entry of result.value as (string | { address: string })[]) {
        ips.add(typeof entry === "string" ? entry : entry.address);
      }
    }
    return [...ips];
  },
};

let resolver: DnsResolver = systemResolver;
/** Tests swap in a scripted resolver (for example to simulate DNS rebinding). */
export function setResolver(next: DnsResolver | null): void {
  resolver = next ?? systemResolver;
}

const BLOCKED_V4 = [
  "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12",
  "192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24", "192.168.0.0/16", "198.18.0.0/15",
  "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/4", "240.0.0.0/4",
];
const BLOCKED_V6 = [
  "::/128", "::1/128", "::/96", "64:ff9b::/96", "64:ff9b:1::/48", "100::/64", "2001::/23",
  "2001:db8::/32", "2002::/16", "fc00::/7", "fe80::/10", "fec0::/10", "ff00::/8",
];

const blocklist = new BlockList();
for (const cidr of BLOCKED_V4) {
  const [net, bits] = cidr.split("/");
  blocklist.addSubnet(net, Number(bits), "ipv4");
}
for (const cidr of BLOCKED_V6) {
  const [net, bits] = cidr.split("/");
  blocklist.addSubnet(net, Number(bits), "ipv6");
}

function expandV6(ip: string): number[] | null {
  // Returns 8 16-bit groups, handling "::" and an embedded dotted IPv4 tail.
  let text = ip.toLowerCase();
  const v4 = text.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) {
    const o = v4[1].split(".").map(Number);
    text = text.slice(0, -v4[1].length) + `${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`;
  }
  const [head, tail] = text.split("::");
  const h = head ? head.split(":") : [];
  const tl = tail !== undefined ? (tail ? tail.split(":") : []) : null;
  const groups = tl === null ? h : [...h, ...Array(8 - h.length - tl.length).fill("0"), ...tl];
  if (groups.length !== 8) return null;
  return groups.map((g) => parseInt(g || "0", 16));
}

export function isPublicIp(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return !blocklist.check(ip, "ipv4");
  if (family !== 6) return false;

  const groups = expandV6(ip);
  if (!groups) return false;
  // IPv4-mapped (::ffff:a.b.c.d): judge the embedded IPv4 address.
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    const v4 = `${groups[6] >> 8}.${groups[6] & 255}.${groups[7] >> 8}.${groups[7] & 255}`;
    return isPublicIp(v4);
  }
  return !blocklist.check(ip, "ipv6");
}

export async function checkUrl(raw: string): Promise<ResolvedTarget> {
  if (raw.length > 2048 || /[\x00-\x20\x7f\\]/.test(raw)) throw new BlockedDestination("URL contains invalid characters.");

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BlockedDestination("URL must be absolute.");
  }

  const allowHttp = config.ssrf.allowHttp();
  if (url.protocol !== "https:" && !(url.protocol === "http:" && allowHttp)) {
    throw new BlockedDestination(allowHttp ? "Only http and https are allowed." : "Only https is allowed.");
  }
  if (url.username || url.password) throw new BlockedDestination("Credentials in the URL are not allowed.");

  const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
  if (!config.ssrf.allowedPorts().includes(port)) throw new BlockedDestination("Port is not allowed.");

  let host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  if (!host) throw new BlockedDestination("URL must have a host.");

  // Reject numeric host forms before WHATWG normalisation can hide them (2130706433, 0x7f000001, 0177.0.0.1, 127.1).
  const rawHost = raw.replace(/^[a-z]+:\/\//i, "").split(/[/?#]/)[0].replace(/^.*@/, "").replace(/:\d+$/, "").replace(/\.$/, "");
  if (!rawHost.startsWith("[") && isIP(rawHost) === 0) {
    const last = rawHost.split(".").pop() ?? "";
    if (/^\d+$/.test(last) || /^0x/i.test(last)) throw new BlockedDestination("Ambiguous numeric host.");
  }

  let ips: string[];
  if (isIP(host)) {
    ips = [host];
  } else {
    if (!/^[a-z0-9.-]+$/.test(host)) throw new BlockedDestination("Host name is not valid.");
    ips = await resolver.resolve(host);
    if (ips.length === 0) throw new BlockedDestination("Host does not resolve.");
  }

  if (!config.ssrf.allowPrivate()) {
    for (const ip of ips) {
      if (!isPublicIp(ip)) throw new BlockedDestination("Host resolves to a private or reserved address.");
    }
  }

  // Prefer IPv4 for predictability on hosts without IPv6 egress.
  const ip = ips.find((a) => isIP(a) === 4) ?? ips[0];
  return { url, host, port, ip, family: isIP(ip) === 6 ? 6 : 4 };
}
