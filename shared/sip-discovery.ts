import { defaultSipPort } from "./sip-wire";
import type { RememberedConnection, SipAccount, SipEndpoint, SipLookupResult, SipTransport } from "./types";

export interface DiscoveryCandidate {
  transport: SipTransport;
  host: string;
  port: number;
  websocketUrl: string;
}

const AUTO_TRANSPORTS: SipTransport[] = ["wss", "tls", "udp"];

/** Build WSS, then TLS, then UDP candidates. A remembered success is tried first. */
export function discoveryCandidates(
  lookup: SipLookupResult,
  remembered?: RememberedConnection | null,
): DiscoveryCandidate[] {
  const ordered: DiscoveryCandidate[] = [];
  const seen = new Set<string>();
  const push = (candidate: DiscoveryCandidate) => {
    const key = `${candidate.transport}|${candidate.host}|${candidate.port}|${candidate.websocketUrl}`;
    if (seen.has(key)) return;
    seen.add(key);
    ordered.push(candidate);
  };
  const pushAll = (candidates: DiscoveryCandidate[]) => {
    for (const candidate of candidates) push(candidate);
  };

  if (remembered && AUTO_TRANSPORTS.includes(remembered.transport)) {
    const port = remembered.signalingPort || defaultSipPort(remembered.transport);
    const host = remembered.signalingHost.trim() || lookup.host;
    pushAll(wssCandidates(remembered.transport, host, port, remembered.websocketUrl));
    if (remembered.transport !== "wss") {
      push(candidateFor(remembered.transport, host, port, ""));
    }
  }

  for (const endpoint of wssEndpoints(lookup)) {
    pushAll(wssCandidates("wss", endpoint.host, endpoint.port, ""));
  }
  for (const endpoint of lookup.tls) {
    push(candidateFor("tls", endpoint.host, endpoint.port, ""));
  }
  for (const endpoint of lookup.udp) {
    push(candidateFor("udp", endpoint.host, endpoint.port, ""));
  }
  return ordered;
}

export function rememberedConnection(account: SipAccount): RememberedConnection | null {
  if (!account.autoDiscover) return null;
  const signalingPort = account.signalingPort ?? 0;
  if (signalingPort <= 0 && !account.websocketUrl.trim()) return null;
  return {
    transport: account.transport,
    signalingHost: account.signalingHost ?? "",
    signalingPort,
    websocketUrl: account.websocketUrl,
  };
}

export function applyCandidate(account: SipAccount, candidate: DiscoveryCandidate): SipAccount {
  return {
    ...account,
    transport: candidate.transport,
    signalingHost: candidate.host,
    signalingPort: candidate.port,
    websocketUrl: candidate.websocketUrl,
  };
}

export function fallbackLookup(domain: string): SipLookupResult {
  const parsed = parseLookupHost(domain);
  if (parsed.explicitPort) {
    return {
      host: parsed.host,
      explicitPort: parsed.explicitPort,
      wss: [{ host: parsed.host, port: parsed.explicitPort }],
      tls: [{ host: parsed.host, port: parsed.explicitPort }],
      udp: [{ host: parsed.host, port: parsed.explicitPort }],
    };
  }
  return {
    host: parsed.host,
    explicitPort: null,
    wss: [
      { host: parsed.host, port: 443 },
      { host: parsed.host, port: 8089 },
    ],
    tls: [{ host: parsed.host, port: 5061 }],
    udp: [{ host: parsed.host, port: 5060 }],
  };
}

export function parseLookupHost(domain: string): { host: string; explicitPort: number | null } {
  let rest = domain.trim();
  rest = rest.replace(/^sips?:/i, "");
  const at = rest.lastIndexOf("@");
  if (at !== -1) rest = rest.slice(at + 1);
  rest = rest.split(";")[0]?.split("/")[0]?.trim() ?? "";
  if (rest.startsWith("[")) {
    const end = rest.indexOf("]");
    const host = end === -1 ? rest : rest.slice(1, end);
    const portPart = end === -1 ? "" : rest.slice(end + 1);
    const port = portPart.startsWith(":") ? Number(portPart.slice(1)) : NaN;
    return { host, explicitPort: Number.isInteger(port) ? port : null };
  }
  const colon = rest.lastIndexOf(":");
  if (colon > 0 && /^\d+$/.test(rest.slice(colon + 1))) {
    return { host: rest.slice(0, colon), explicitPort: Number(rest.slice(colon + 1)) };
  }
  return { host: rest, explicitPort: null };
}

export function isIpAddress(host: string): boolean {
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return true;
  return host.includes(":");
}

function wssEndpoints(lookup: SipLookupResult): SipEndpoint[] {
  if (lookup.wss.length > 0) return lookup.wss;
  return fallbackLookup(lookup.host).wss;
}

function wssCandidates(
  transport: SipTransport,
  host: string,
  port: number,
  websocketUrl: string,
): DiscoveryCandidate[] {
  if (transport !== "wss" && transport !== "ws") return [];
  if (websocketUrl.trim()) return [candidateFor("wss", host, port, websocketUrl)];
  return [
    candidateFor("wss", host, port, `wss://${formatHost(host)}:${port}/ws`),
    candidateFor("wss", host, port, `wss://${formatHost(host)}:${port}`),
  ];
}

function candidateFor(transport: SipTransport, host: string, port: number, websocketUrl: string): DiscoveryCandidate {
  return { transport, host, port, websocketUrl: websocketUrl.trim() };
}

function formatHost(host: string): string {
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}
