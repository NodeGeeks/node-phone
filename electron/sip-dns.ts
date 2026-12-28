import { promises as dns } from "node:dns";
import { fallbackLookup, isIpAddress, parseLookupHost } from "../shared/sip-discovery";
import type { SipEndpoint, SipLookupResult } from "../shared/types";

export interface SipDnsResolver {
  resolveNaptr(hostname: string): Promise<Array<{ flags: string; service: string; replacement: string; order: number; preference: number }>>;
  resolveSrv(hostname: string): Promise<Array<{ name: string; port: number; priority: number; weight: number }>>;
  resolve4(hostname: string): Promise<string[]>;
  resolve6(hostname: string): Promise<string[]>;
}

const defaultResolver: SipDnsResolver = {
  resolveNaptr: (hostname) => dns.resolveNaptr(hostname),
  resolveSrv: (hostname) => dns.resolveSrv(hostname),
  resolve4: (hostname) => dns.resolve4(hostname),
  resolve6: (hostname) => dns.resolve6(hostname),
};

/** RFC 3263 lookup, plus WSS hosts derived from the same names. */
export async function lookupSipServer(domain: string, resolver: SipDnsResolver = defaultResolver): Promise<SipLookupResult> {
  const parsed = parseLookupHost(domain);
  if (!parsed.host) throw new Error("Enter a PBX domain.");
  if (parsed.explicitPort || isIpAddress(parsed.host) || parsed.host === "localhost") {
    return fallbackLookup(domain);
  }

  const naptr = await safe(() => resolver.resolveNaptr(parsed.host));
  const tlsNames = namesFor(naptr, ["SIPS+D2T", "SIP+D2T"], `_sips._tcp.${parsed.host}`);
  const udpNames = namesFor(naptr, ["SIP+D2U"], `_sip._udp.${parsed.host}`);
  const tls = await srvTargets(resolver, tlsNames, 5061);
  const udp = await srvTargets(resolver, udpNames, 5060);
  const hosts = uniqueHosts([parsed.host, ...tls.map((item) => item.host), ...udp.map((item) => item.host)]);
  const reachable = await hostsWithAddress(resolver, hosts);
  const fallback = fallbackLookup(parsed.host);
  return {
    host: parsed.host,
    explicitPort: null,
    wss: wssFor(reachable.length > 0 ? reachable : [parsed.host]),
    tls: tls.length > 0 ? tls : fallback.tls,
    udp: udp.length > 0 ? udp : fallback.udp,
  };
}

function namesFor(
  naptr: Array<{ flags: string; service: string; replacement: string; order: number; preference: number }> | null,
  services: string[],
  fallback: string,
): string[] {
  if (!naptr || naptr.length === 0) return [fallback];
  const matched = naptr
    .filter((record) => services.includes(record.service.toUpperCase()) && record.replacement)
    .sort((left, right) => left.order - right.order || left.preference - right.preference)
    .map((record) => record.replacement.replace(/\.$/, ""));
  return matched.length > 0 ? matched : [fallback];
}

async function srvTargets(resolver: SipDnsResolver, names: string[], fallbackPort: number): Promise<SipEndpoint[]> {
  const endpoints: SipEndpoint[] = [];
  for (const name of names) {
    const records = await safe(() => resolver.resolveSrv(name));
    if (!records || records.length === 0) continue;
    const sorted = [...records].sort((left, right) => left.priority - right.priority || right.weight - left.weight);
    for (const record of sorted) {
      const host = record.name.replace(/\.$/, "");
      if (!host || host === ".") continue;
      endpoints.push({ host, port: record.port || fallbackPort });
    }
  }
  return endpoints;
}

async function hostsWithAddress(resolver: SipDnsResolver, hosts: string[]): Promise<string[]> {
  const found: string[] = [];
  for (const host of hosts) {
    const v4 = await safe(() => resolver.resolve4(host));
    const v6 = v4 && v4.length > 0 ? v4 : await safe(() => resolver.resolve6(host));
    if (v6 && v6.length > 0) found.push(host);
  }
  return found;
}

function wssFor(hosts: string[]): SipEndpoint[] {
  const endpoints: SipEndpoint[] = [];
  for (const host of hosts) {
    endpoints.push({ host, port: 443 });
    endpoints.push({ host, port: 8089 });
  }
  return endpoints;
}

function uniqueHosts(hosts: string[]): string[] {
  return [...new Set(hosts.filter(Boolean))];
}

async function safe<T>(work: () => Promise<T>): Promise<T | null> {
  try {
    return await work();
  } catch {
    return null;
  }
}
