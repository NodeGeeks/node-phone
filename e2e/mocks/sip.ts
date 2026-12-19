import { headerValue, parseSipMessage, type ParsedSipMessage, type SipHeader } from "../../shared/sip-wire";

export type { ParsedSipMessage, SipHeader };

export function parseSip(raw: string): ParsedSipMessage | null {
  return parseSipMessage(raw);
}

export function header(message: ParsedSipMessage, name: string): string | undefined {
  return headerValue(message.headers, name.toLowerCase());
}

export function headersNamed(message: ParsedSipMessage, name: string): string[] {
  const key = name.toLowerCase();
  return message.headers.filter((item) => item.name === key).map((item) => item.value);
}

export function sipUser(uri: string | undefined): string {
  if (!uri) return "";
  const match = /(?:sips?:)([^@;>\s]+)/i.exec(uri);
  return match?.[1] ? decodeURIComponent(match[1]) : "";
}

export function headerUser(value: string | undefined): string {
  if (!value) return "";
  const angled = /<([^>]+)>/.exec(value)?.[1] ?? value;
  return sipUser(angled);
}

export function headerTag(value: string | undefined): string {
  if (!value) return "";
  return /;\s*tag=([^;\s]+)/i.exec(value)?.[1] ?? "";
}

export function addTag(value: string, tag: string): string {
  if (headerTag(value)) return value;
  return `${value};tag=${tag}`;
}

export function cseqNumber(message: ParsedSipMessage): number {
  const cseq = header(message, "cseq") ?? "";
  const number = Number.parseInt(cseq, 10);
  return Number.isFinite(number) ? number : 0;
}

export function cseqMethod(message: ParsedSipMessage): string {
  const cseq = header(message, "cseq") ?? "";
  return cseq.split(/\s+/)[1]?.toUpperCase() ?? "";
}

export function contactUri(message: ParsedSipMessage): string {
  const contact = header(message, "contact") ?? "";
  return /<([^>]+)>/.exec(contact)?.[1] ?? contact.split(";")[0]?.trim() ?? "";
}

export function expiresOf(message: ParsedSipMessage): number {
  const contact = header(message, "contact") ?? "";
  const fromContact = /;\s*expires=(\d+)/i.exec(contact)?.[1];
  const fromHeader = header(message, "expires");
  const raw = fromContact ?? fromHeader ?? "3600";
  const value = Number.parseInt(raw, 10);
  return Number.isFinite(value) ? value : 3600;
}

export function eventPackage(message: ParsedSipMessage): string {
  return (header(message, "event") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
}

export function serialize(startLine: string, headers: Array<[string, string]>, body = ""): string {
  const lines = [startLine, ...headers.map(([name, value]) => `${name}: ${value}`), `Content-Length: ${Buffer.byteLength(body)}`, "", body];
  return lines.join("\r\n");
}

export function copyVias(message: ParsedSipMessage): Array<[string, string]> {
  return headersNamed(message, "via").map((value) => ["Via", value]);
}

export function randomToken(prefix = ""): string {
  return `${prefix}${Math.random().toString(16).slice(2)}${Date.now().toString(16)}`;
}
