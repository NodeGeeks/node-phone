import { X509Certificate } from "node:crypto";
import { isIP } from "node:net";
import tls, { type DetailedPeerCertificate, type TLSSocket } from "node:tls";

export interface CertificateSummary {
  pem: string;
  subject: string;
  fingerprint: string;
}

const PEM_CERT = /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g;
const MAX_PEM_BYTES = 64 * 1024;
const MAX_CERTIFICATES = 8;

/** Normalize PEM or DER certificate material. Private keys are dropped. */
export function normalizeTrustedCertificates(input: string | Buffer): string {
  const buffer = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  if (buffer.length === 0) throw new Error("Choose a PBX certificate or CA file.");
  if (buffer.length > MAX_PEM_BYTES) throw new Error("The certificate file is too large.");
  const text = buffer.toString("utf8");
  const pems = text.includes("BEGIN CERTIFICATE") ? extractPems(text) : derCertificatePem(buffer);
  if (pems.length === 0) throw new Error("The file does not contain a certificate.");
  if (pems.length > MAX_CERTIFICATES) throw new Error("The certificate file has too many certificates.");
  for (const pem of pems) parseCertificate(pem);
  return pems.join("\n");
}

export function summarizeTrustedCertificates(input: string | Buffer): CertificateSummary {
  const pem = normalizeTrustedCertificates(input);
  const cert = parseCertificate(extractPems(pem)[0] ?? pem);
  return {
    pem,
    subject: cert.subject.replace(/\n/g, ", "),
    fingerprint: formatFingerprint(cert.fingerprint256),
  };
}

export function extractPems(input: string): string[] {
  return (input.match(PEM_CERT) ?? []).map((item) => item.trim());
}

/**
 * True when the peer certificate is one the user imported, or is issued by an
 * imported CA, and the certificate names this host. Dates must still be valid.
 */
export function peerMatchesTrust(
  hostname: string,
  leafPem: string,
  issuerPems: string[],
  trustedPem: string,
): boolean {
  if (!hostname.trim() || !trustedPem.trim()) return false;
  let trusted: X509Certificate[];
  let leaf: X509Certificate;
  try {
    trusted = extractPems(normalizeTrustedCertificates(trustedPem)).map(parseCertificate);
    leaf = parseCertificate(leafPem);
  } catch {
    return false;
  }
  if (!certificateInDate(leaf) || !hostMatches(leaf, hostname)) return false;
  if (trusted.some((item) => item.fingerprint256 === leaf.fingerprint256)) return true;
  const chain = [leaf, ...issuerCertificates(issuerPems)];
  return trusted.some((anchor) => chainIssuedBy(chain, anchor));
}

export function tlsTrustOptions(hostname: string, trustedPem: string): tls.ConnectionOptions {
  const extra = trustedPem.trim() ? extractPems(safeNormalize(trustedPem)) : [];
  return {
    servername: isIP(hostname) ? undefined : hostname,
    // Handshake errors are inspected immediately. The socket is not used unless
    // the system CAs or the imported PBX certificate accept the peer.
    rejectUnauthorized: false,
    ca: extra.length > 0 ? [...tls.rootCertificates, ...extra] : undefined,
  };
}

export function verifyTlsSocket(socket: TLSSocket, hostname: string, trustedPem: string): void {
  if (socket.authorized) return;
  const peer = socket.getPeerCertificate(true);
  if (!peer?.raw) {
    throw untrustedCertificateError();
  }
  const leafPem = derToPem(peer.raw);
  if (!peerMatchesTrust(hostname, leafPem, issuerPemsFromPeer(peer), trustedPem)) {
    throw untrustedCertificateError();
  }
}

export function untrustedCertificateError(): Error {
  return new Error("The server certificate is not trusted. Import the PBX certificate or its CA.");
}

export function derToPem(der: Buffer): string {
  const body = der.toString("base64").match(/.{1,64}/g)?.join("\n") ?? "";
  return `-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----`;
}

export function hostsFromAccount(account: {
  domain: string;
  outboundProxy?: string;
  signalingHost?: string;
  websocketUrl?: string;
}): string[] {
  const hosts = new Set<string>();
  addHost(hosts, account.domain);
  addHost(hosts, account.signalingHost ?? "");
  addHost(hosts, account.outboundProxy ?? "");
  addHost(hosts, hostFromUrl(account.websocketUrl ?? ""));
  return [...hosts];
}

export function trustedPemsForHostname(
  hostname: string,
  accounts: Array<{
    domain: string;
    outboundProxy?: string;
    signalingHost?: string;
    websocketUrl?: string;
    trustedCertificatePem?: string;
  }>,
): string {
  const needle = hostname.trim().toLowerCase();
  if (!needle) return "";
  const pems: string[] = [];
  for (const account of accounts) {
    const trusted = account.trustedCertificatePem?.trim() ?? "";
    if (!trusted) continue;
    if (hostsFromAccount(account).some((host) => host.toLowerCase() === needle)) {
      pems.push(trusted);
    }
  }
  return pems.join("\n");
}

function safeNormalize(input: string): string {
  try {
    return normalizeTrustedCertificates(input);
  } catch {
    return "";
  }
}

function derCertificatePem(buffer: Buffer): string[] {
  try {
    return [derToPem(parseCertificate(buffer).raw)];
  } catch {
    return [];
  }
}

function parseCertificate(input: string | Buffer): X509Certificate {
  return new X509Certificate(input);
}

function certificateInDate(cert: X509Certificate): boolean {
  const now = Date.now();
  const from = Date.parse(cert.validFrom);
  const to = Date.parse(cert.validTo);
  return Number.isFinite(from) && Number.isFinite(to) && now >= from && now <= to;
}

function hostMatches(cert: X509Certificate, hostname: string): boolean {
  const host = hostname.trim().replace(/^\[|\]$/g, "");
  if (!host) return false;
  if (isIP(host)) return Boolean(cert.checkIP(host));
  return Boolean(cert.checkHost(host));
}

function issuerCertificates(issuerPems: string[]): X509Certificate[] {
  const certs: X509Certificate[] = [];
  for (const pem of issuerPems) {
    try {
      certs.push(parseCertificate(pem));
    } catch {
      // Ignore a malformed issuer in the presented chain.
    }
  }
  return certs;
}

function chainIssuedBy(chain: X509Certificate[], anchor: X509Certificate): boolean {
  if (!anchor.ca && chain[0]?.fingerprint256 !== anchor.fingerprint256) return false;
  for (const cert of chain) {
    if (!certificateInDate(cert) && cert.fingerprint256 !== chain[0]?.fingerprint256) continue;
    if (cert.fingerprint256 === anchor.fingerprint256) return true;
    if (cert.checkIssued(anchor) && cert.verify(anchor.publicKey)) return true;
  }
  return false;
}

function issuerPemsFromPeer(peer: DetailedPeerCertificate): string[] {
  const pems: string[] = [];
  const seen = new Set<string>();
  let current: DetailedPeerCertificate | undefined = peer.issuerCertificate;
  while (current?.raw) {
    const fingerprint = current.fingerprint256 ?? current.fingerprint ?? current.raw.toString("hex");
    if (seen.has(fingerprint)) break;
    seen.add(fingerprint);
    pems.push(derToPem(current.raw));
    if (!current.issuerCertificate || current.issuerCertificate === current) break;
    current = current.issuerCertificate;
  }
  return pems;
}

function formatFingerprint(value: string): string {
  return value.replace(/:/g, "").toUpperCase().match(/.{1,2}/g)?.join(":") ?? value.toUpperCase();
}

function addHost(hosts: Set<string>, value: string): void {
  const host = hostFromTarget(value);
  if (host) hosts.add(host);
}

function hostFromUrl(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  try {
    return new URL(trimmed).hostname;
  } catch {
    return "";
  }
}

function hostFromTarget(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (/^wss?:\/\//i.test(trimmed)) return hostFromUrl(trimmed);
  const withoutScheme = trimmed.replace(/^sips?:/i, "");
  const hostPort = withoutScheme.includes("@") ? withoutScheme.slice(withoutScheme.lastIndexOf("@") + 1) : withoutScheme;
  const host = hostPort.split(";")[0] ?? "";
  if (host.startsWith("[")) {
    const end = host.indexOf("]");
    return end > 1 ? host.slice(1, end) : "";
  }
  return host.replace(/:\d+$/, "");
}
