export interface InviteAccount {
  displayName: string;
  username: string;
  authUsername: string;
  password: string;
  domain: string;
  transport: "udp" | "tcp" | "tls" | "ws" | "wss";
  websocketUrl: string;
  trustedCertificatePem: string;
}

const TRANSPORTS = new Set(["udp", "tcp", "tls", "ws", "wss"]);

/** Accept a portal invite URL, a nodephone://invite link, or a bare https URL. */
export function parseInviteInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("Paste the invite link.");
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error("The invite link is not a valid URL.");
  }
  if (url.protocol === "nodephone:") {
    const nested = url.searchParams.get("url");
    if (!nested) throw new Error("The NodePhone invite link is missing the portal URL.");
    return parseInviteInput(nested);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("The invite link must be an http or https URL.");
  }
  const match = url.pathname.match(/\/i\/([^/]+)\/?$/);
  if (!match) throw new Error("The invite link must include /i/ and the one-time token.");
  return `${url.origin}/api/invites/${encodeURIComponent(decodeURIComponent(match[1]))}/redeem`;
}

export function parseInviteAccount(input: unknown): InviteAccount {
  if (!input || typeof input !== "object") throw new Error("The invite did not return an account.");
  const record = input as Record<string, unknown>;
  const username = stringField(record.username);
  const domain = stringField(record.domain);
  const password = stringField(record.password);
  if (!username || !domain || !password) throw new Error("The invite is missing SIP credentials.");
  const transport = typeof record.transport === "string" ? record.transport.toLowerCase() : "";
  if (!TRANSPORTS.has(transport)) throw new Error("The invite transport is not supported.");
  return {
    displayName: stringField(record.displayName) || username,
    username,
    authUsername: stringField(record.authUsername),
    password,
    domain,
    transport: transport as InviteAccount["transport"],
    websocketUrl: stringField(record.websocketUrl),
    trustedCertificatePem: inviteCertificates(record.trustedCertificatePem),
  };
}

function inviteCertificates(value: unknown): string {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value !== "string") throw new Error("The invite certificate is not valid.");
  if (value.length > 65_536) throw new Error("The invite certificate is too long.");
  const pems = value.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) ?? [];
  if (pems.length === 0) throw new Error("The invite certificate is not valid.");
  return pems.map((item) => item.trim()).join("\n");
}

function stringField(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}
