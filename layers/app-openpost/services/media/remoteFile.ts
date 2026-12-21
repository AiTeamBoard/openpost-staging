import { lookup as dnsLookup } from "node:dns";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { Readable } from "node:stream";
import { Agent, fetch } from "undici";
import { WorkflowError } from "../workflow/contracts.js";

/** Downloads a file by a link somebody else gave us, without letting the link reach our own network. */

const blocked = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24],
  ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const) blocked.addSubnet(network, prefix, "ipv4");
// Inside the public 2000::/3: Teredo, documentation and 6to4 (it can wrap a private IPv4).
for (const [network, prefix] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16]] as const) blocked.addSubnet(network, prefix, "ipv6");
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, "ipv4");
  if (family === 6) return globalV6.check(address, "ipv6") && !blocked.check(address, "ipv6");
  return false;
}

/** Checked at connect time, so a name that changes its address between a check and the request gains nothing. */
const publicLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, "", 0);
    const list = addresses.filter((item) => isPublicAddress(item.address));
    if (!list.length) return callback(new Error("The host has no public address"), "", 0);
    if (options.all) return callback(null, list as never);
    callback(null, list[0]!.address, list[0]!.family);
  });
};

const dispatcher = new Agent({ connect: { lookup: publicLookup, timeout: 10_000 } });
const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 120_000;

const refuse = (message: string) => new WorkflowError("VALIDATION", message);

export function assertRemoteUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw refuse("The file link is not a URL");
  }
  // A literal address never goes through `lookup`, so it is refused here.
  if (url.protocol !== "https:" || url.port || url.username || url.password || isIP(url.hostname.replace(/^\[|\]$/g, ""))) {
    throw refuse("The file link must be a public https address");
  }
  return url;
}

export async function openRemoteFile(link: string): Promise<{ body: Readable; contentType: string }> {
  let url = assertRemoteUrl(link);
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await fetch(url, { dispatcher, redirect: "manual", signal }).catch(() => {
      throw refuse("Could not download the file");
    });
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel();
      url = assertRemoteUrl(new URL(location, url).href);
      continue;
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw refuse(`Could not download the file: HTTP ${response.status}`);
    }
    return {
      body: Readable.fromWeb(response.body as never),
      contentType: (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase(),
    };
  }
  throw refuse("Too many redirects");
}
