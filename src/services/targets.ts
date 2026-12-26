import { defaultSipPort, endpointFromUri } from "../../shared/sip-wire";
import type { SipAccount } from "../../shared/types";

export function signalingTarget(account: SipAccount): { host: string; port: number } {
  const rememberedPort = account.signalingPort ?? 0;
  const fallback = rememberedPort > 0 ? rememberedPort : defaultSipPort(account.transport);
  const source = account.outboundProxy.trim() || (account.signalingHost ?? "").trim() || account.domain.trim();
  const uri = /^sips?:/i.test(source) ? source : `sip:${source}`;
  const endpoint = endpointFromUri(uri, fallback);
  if (!endpoint) throw new Error("Enter a SIP domain or outbound proxy.");
  if (rememberedPort > 0 && !hasExplicitPort(source)) {
    return { host: endpoint.host, port: rememberedPort };
  }
  return endpoint;
}

export function webSocketUrl(account: SipAccount): string {
  const explicit = account.websocketUrl.trim();
  if (explicit) {
    if (!/^wss?:\/\//i.test(explicit)) throw new Error("WebSocket URL must start with ws:// or wss://.");
    return explicit;
  }
  const target = signalingTarget(account);
  const proto = account.transport === "ws" ? "ws" : "wss";
  return `${proto}://${target.host}:${target.port}`;
}

function hasExplicitPort(source: string): boolean {
  const trimmed = source.trim().replace(/^sips?:/i, "");
  const host = trimmed.includes("@") ? trimmed.slice(trimmed.lastIndexOf("@") + 1) : trimmed;
  if (host.startsWith("[")) return /\]:\d+/.test(host);
  return /:\d+$/.test(host.split(";")[0] ?? "");
}

export function dialUri(input: string, domain: string): string | null {
  const trimmed = input.trim();
  if (!trimmed || !domain.trim()) return null;
  if (/^sips?:/i.test(trimmed)) return trimmed;
  const compact = trimmed.replace(/[\s().-]/g, "");
  if (!/^[A-Za-z0-9+*#._~-]+$/.test(compact)) return null;
  const user = compact
    .split("")
    .map((character) => (/[A-Za-z0-9+*._~-]/.test(character) ? character : encodeURIComponent(character)))
    .join("");
  return `sip:${user}@${domain.trim()}`;
}

export function accountLabel(account: { displayName: string; username: string; domain: string }): string {
  return account.displayName.trim() || `${account.username}@${account.domain}`;
}
