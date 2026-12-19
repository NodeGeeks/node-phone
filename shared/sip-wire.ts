/**
 * Minimal SIP message tools for the local WebSocket ↔ UDP/TCP/TLS bridge.
 * Messages are treated as Latin-1 so Content-Length matches bytes.
 */

export interface Endpoint {
  host: string;
  port: number;
}

export interface SipHeader {
  name: string;
  rawName: string;
  value: string;
}

export interface ParsedSipMessage {
  startLine: string;
  headers: SipHeader[];
  body: string;
  isRequest: boolean;
  method?: string;
  requestUri?: string;
  statusCode?: number;
}

export interface AdvertiseTarget {
  viaHost: string;
  viaPort: number;
  contactHost: string;
  contactPort: number;
  transport: "udp" | "tcp" | "tls";
}

export interface PreparedClientMessage {
  raw: string;
  isRequest: boolean;
  branch?: string;
  originalVia?: string;
  originalContacts?: string[];
}

export interface PreparedServerMessage {
  raw: string;
  isRequest: boolean;
  branch?: string;
  statusCode?: number;
}

const COMPACT: Record<string, string> = {
  v: "via",
  f: "from",
  t: "to",
  i: "call-id",
  m: "contact",
  c: "content-type",
  l: "content-length",
  e: "content-encoding",
  k: "supported",
  s: "subject",
};

const CANONICAL: Record<string, string> = {
  via: "Via",
  from: "From",
  to: "To",
  "call-id": "Call-ID",
  cseq: "CSeq",
  contact: "Contact",
  route: "Route",
  "record-route": "Record-Route",
  "max-forwards": "Max-Forwards",
  "content-type": "Content-Type",
  "content-length": "Content-Length",
  expires: "Expires",
  authorization: "Authorization",
  "proxy-authorization": "Proxy-Authorization",
  "www-authenticate": "WWW-Authenticate",
  "proxy-authenticate": "Proxy-Authenticate",
  supported: "Supported",
  allow: "Allow",
  "user-agent": "User-Agent",
};

const HEADER_SEP = new Uint8Array([13, 10, 13, 10]);

export function defaultSipPort(transport: string): number {
  switch (transport) {
    case "tls":
      return 5061;
    case "wss":
      return 443;
    case "ws":
      return 80;
    default:
      return 5060;
  }
}

export function formatSipHost(host: string): string {
  const bare = host.replace(/^\[|\]$/g, "");
  return bare.includes(":") ? `[${bare}]` : bare;
}

export function bareHost(host: string): string {
  return host.replace(/^\[|\]$/g, "");
}

export function endpointFromUri(uri: string, fallbackPort: number): Endpoint | null {
  let rest = uri.trim();
  if (!rest) return null;
  rest = rest.replace(/^<(sips?:[^>]+)>/i, "$1");
  rest = rest.replace(/^sips?:/i, "");
  const at = rest.lastIndexOf("@");
  if (at !== -1) rest = rest.slice(at + 1);
  rest = rest.split(";")[0]?.split("?")[0]?.trim() ?? "";
  if (!rest) return null;
  if (rest.startsWith("[")) {
    const end = rest.indexOf("]");
    if (end === -1) return null;
    const host = rest.slice(1, end);
    const portPart = rest.slice(end + 1);
    const port = portPart.startsWith(":") ? Number(portPart.slice(1)) : fallbackPort;
    if (!host || !Number.isFinite(port)) return null;
    return { host, port };
  }
  const colon = rest.lastIndexOf(":");
  if (colon > 0 && /^\d+$/.test(rest.slice(colon + 1))) {
    const host = rest.slice(0, colon);
    const port = Number(rest.slice(colon + 1));
    if (!host || !Number.isFinite(port)) return null;
    return { host, port };
  }
  return { host: rest, port: fallbackPort };
}

export function parseSipMessage(raw: string): ParsedSipMessage | null {
  const crlf = raw.indexOf("\r\n\r\n");
  const lf = raw.indexOf("\n\n");
  let sep: number;
  let sepLen: number;
  if (crlf !== -1 && (lf === -1 || crlf <= lf)) {
    sep = crlf;
    sepLen = 4;
  } else if (lf !== -1) {
    sep = lf;
    sepLen = 2;
  } else {
    return null;
  }

  const head = raw.slice(0, sep).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const rest = raw.slice(sep + sepLen);
  const lines = unfold(head);
  if (lines.length === 0) return null;

  const startLine = lines[0]?.trim() ?? "";
  const headers: SipHeader[] = [];
  for (const line of lines.slice(1)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const rawName = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    const lower = rawName.toLowerCase();
    headers.push({ name: COMPACT[lower] ?? lower, rawName, value });
  }

  const lengthHeader = headerValue(headers, "content-length");
  let body = rest;
  if (lengthHeader !== undefined) {
    const length = Number.parseInt(lengthHeader, 10);
    if (Number.isFinite(length) && length >= 0) body = rest.slice(0, length);
  }

  const response = /^SIP\/2\.0\s+(\d+)/i.exec(startLine);
  const request = /^([A-Za-z]+)\s+(\S+)\s+SIP\/2\.0/i.exec(startLine);
  return {
    startLine,
    headers,
    body,
    isRequest: Boolean(request) && !response,
    method: request?.[1]?.toUpperCase(),
    requestUri: request?.[2],
    statusCode: response ? Number(response[1]) : undefined,
  };
}

export function serializeSipMessage(message: ParsedSipMessage): string {
  const headers = message.headers.filter((header) => header.name !== "content-length");
  headers.push({
    name: "content-length",
    rawName: "Content-Length",
    value: String(message.body.length),
  });
  const head = headers
    .map((header) => `${displayName(header)}: ${header.value}`)
    .join("\r\n");
  return `${message.startLine}\r\n${head}\r\n\r\n${message.body}`;
}

export function headerValue(headers: SipHeader[], name: string): string | undefined {
  return headers.find((header) => header.name === name)?.value;
}

export function topViaBranch(message: ParsedSipMessage): string | undefined {
  const via = headerValue(message.headers, "via");
  if (!via) return undefined;
  return /;\s*branch=([^;\s]+)/i.exec(via)?.[1];
}

export function rewriteTopVia(
  message: ParsedSipMessage,
  transport: "UDP" | "TCP" | "TLS",
  host: string,
  port: number,
): string | null {
  const header = message.headers.find((item) => item.name === "via");
  if (!header) return null;
  const original = header.value;
  const match = /^SIP\/2\.0\/[A-Za-z]+\s+[^\s;]+(.*)$/i.exec(original);
  let params = match?.[1] ?? "";
  if (!/;\s*rport\b/i.test(params)) params = `;rport${params}`;
  header.value = `SIP/2.0/${transport} ${formatSipHost(host)}:${port}${params}`;
  header.rawName = "Via";
  return original;
}

export function restoreTopVia(message: ParsedSipMessage, original: string): void {
  const header = message.headers.find((item) => item.name === "via");
  if (!header) return;
  header.value = original;
  header.rawName = "Via";
}

export function rewriteContacts(
  message: ParsedSipMessage,
  host: string,
  port: number,
  transport: "udp" | "tcp" | "tls",
): void {
  const advertised = `${formatSipHost(host)}:${port}`;
  for (const header of message.headers) {
    if (header.name !== "contact" || header.value.trim() === "*") continue;
    header.value = header.value.replace(/<sip:([^@>;]+)@[^>;]+([^>]*)>/gi, (_all, user: string, rest: string) => {
      const cleaned = rest.replace(/;transport=[^;>]*/gi, "");
      return `<sip:${user}@${advertised};transport=${transport}${cleaned}>`;
    });
  }
}

export function prepareClientMessage(raw: string, target: AdvertiseTarget): PreparedClientMessage | null {
  const message = parseSipMessage(raw);
  if (!message) return null;
  let originalVia: string | undefined;
  let branch: string | undefined;
  if (message.isRequest) {
    const proto = target.transport.toUpperCase() as "UDP" | "TCP" | "TLS";
    originalVia = rewriteTopVia(message, proto, target.viaHost, target.viaPort) ?? undefined;
    branch = topViaBranch(message);
  }
  const originalContacts = message.headers.filter((header) => header.name === "contact").map((header) => header.value);
  rewriteContacts(message, target.contactHost, target.contactPort, target.transport);
  return {
    raw: serializeSipMessage(message),
    isRequest: message.isRequest,
    branch,
    originalVia,
    originalContacts: originalContacts.length > 0 ? originalContacts : undefined,
  };
}

export function prepareServerMessage(
  raw: string,
  originalViaByBranch: ReadonlyMap<string, string>,
  originalContactsByBranch: ReadonlyMap<string, string[]> = new Map(),
): PreparedServerMessage | null {
  const message = parseSipMessage(raw);
  if (!message) return null;
  const branch = topViaBranch(message);
  if (!message.isRequest && branch) {
    const original = originalViaByBranch.get(branch);
    if (original) restoreTopVia(message, original);
    const contacts = originalContactsByBranch.get(branch);
    if (contacts && cseqMethod(message) === "REGISTER") restoreContacts(message, contacts);
  }
  return {
    raw: serializeSipMessage(message),
    isRequest: message.isRequest,
    branch,
    statusCode: message.statusCode,
  };
}

function cseqMethod(message: ParsedSipMessage): string {
  const cseq = headerValue(message.headers, "cseq") ?? "";
  return cseq.split(/\s+/)[1]?.toUpperCase() ?? "";
}

function restoreContacts(message: ParsedSipMessage, originals: string[]): void {
  const contacts = message.headers.filter((header) => header.name === "contact");
  if (contacts.length === 0) {
    for (const value of originals) {
      message.headers.push({ name: "contact", rawName: "Contact", value });
    }
    return;
  }
  contacts.forEach((header, index) => {
    const original = originals[index] ?? originals[0];
    if (!original) return;
    const expires = /;\s*expires=\d+/i.exec(header.value)?.[0] ?? "";
    header.value = expires && !/;\s*expires=/i.test(original) ? `${original}${expires}` : original;
    header.rawName = "Contact";
  });
}

export function firstRouteHop(message: ParsedSipMessage, fallbackPort: number): Endpoint | null {
  const route = headerValue(message.headers, "route");
  if (!route) return null;
  const uri = /<?(sips?:[^>\s,]+)>?/i.exec(route)?.[1];
  if (!uri) return null;
  return endpointFromUri(uri, fallbackPort);
}

export function requestUriHop(message: ParsedSipMessage, fallbackPort: number): Endpoint | null {
  if (!message.requestUri) return null;
  return endpointFromUri(message.requestUri, fallbackPort);
}

export function redactSip(raw: string): string {
  return raw
    .replace(/^((?:proxy-)?authorization)\s*:\s*.*$/gim, "$1: [redacted]")
    .replace(/(password=)[^;\s"]+/gi, "$1[redacted]");
}

export function extractSipFrames(input: Uint8Array): { messages: Uint8Array[]; rest: Uint8Array } {
  let data = input;
  const messages: Uint8Array[] = [];
  while (data.length > 0) {
    if (data.length >= 2 && data[0] === 13 && data[1] === 10) {
      data = data.subarray(2);
      continue;
    }
    const idx = indexOfBytes(data, HEADER_SEP);
    if (idx === -1) break;
    const head = latin1(data.subarray(0, idx));
    const match = /(?:^|\r\n)(?:content-length|l)\s*:\s*(\d+)/i.exec(head);
    const length = match ? Number.parseInt(match[1], 10) : 0;
    const total = idx + 4 + (Number.isFinite(length) ? length : 0);
    if (data.length < total) break;
    messages.push(data.slice(0, total));
    data = data.subarray(total);
  }
  return { messages, rest: data.slice() };
}

export function isStunPacket(packet: Uint8Array): boolean {
  if (packet.length < 20) return false;
  const marker = (packet[4] << 24) | (packet[5] << 16) | (packet[6] << 8) | packet[7];
  return (packet[0] & 0xc0) === 0 && marker === 0x2112a442;
}

function unfold(head: string): string[] {
  const lines: string[] = [];
  for (const line of head.split("\n")) {
    if ((line.startsWith(" ") || line.startsWith("\t")) && lines.length > 0) {
      lines[lines.length - 1] += ` ${line.trim()}`;
    } else if (line.trim() !== "") {
      lines.push(line.trim());
    }
  }
  return lines;
}

function displayName(header: SipHeader): string {
  if (header.name === "content-length") return "Content-Length";
  return CANONICAL[header.name] ?? header.rawName;
}

function indexOfBytes(haystack: Uint8Array, needle: Uint8Array): number {
  if (needle.length === 0 || haystack.length < needle.length) return -1;
  outer: for (let i = 0; i <= haystack.length - needle.length; i += 1) {
    for (let j = 0; j < needle.length; j += 1) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function latin1(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return text;
}
