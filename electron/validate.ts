import { normalizeWatchedExtension, type WatchedExtension } from "../shared/presence";
import {
  DEFAULT_STUN,
  DEFAULT_VOICEMAIL_NUMBER,
  type AudioPrefs,
  type CallDisposition,
  type CallDirection,
  type CallLogEntry,
  type CallControlSettingsPatch,
  type CallRecordsSettingsPatch,
  type Contact,
  type SettingsPatch,
  type SipAccountDraft,
  type SipTransport,
} from "../shared/types";

const TRANSPORTS: SipTransport[] = ["udp", "tcp", "tls", "ws", "wss"];
const DIRECTIONS: CallDirection[] = ["incoming", "outgoing"];
const DISPOSITIONS: CallDisposition[] = ["answered", "missed", "declined", "cancelled"];

export function asAccountDraft(input: unknown): SipAccountDraft {
  const record = asRecord(input, "account");
  const transport = asString(record.transport ?? "wss", "transport", 8).toLowerCase();
  if (!TRANSPORTS.includes(transport as SipTransport)) {
    throw new Error("Transport must be UDP, TCP, TLS, WS, or WSS.");
  }
  const stunServers = asStringList(record.stunServers, "stunServers", 8, 256);
  const turnUrls = asStringList(record.turnUrls, "turnUrls", 4, 256);
  const expires = record.expires === undefined ? 300 : asNumber(record.expires, "expires");
  if (expires < 60 || expires > 86_400) throw new Error("Registration expiry must be between 60 and 86400 seconds.");
  const signalingPort = record.signalingPort === undefined || record.signalingPort === null || record.signalingPort === ""
    ? 0
    : asNumber(record.signalingPort, "signalingPort");
  if (signalingPort !== 0 && (!Number.isInteger(signalingPort) || signalingPort < 1 || signalingPort > 65535)) {
    throw new Error("Signaling port must be between 1 and 65535.");
  }
  return {
    id: optionalString(record.id, "id", 80),
    enabled: record.enabled !== false,
    displayName: asString(record.displayName ?? "", "displayName", 120),
    username: asString(record.username, "username", 120),
    authUsername: asString(record.authUsername ?? "", "authUsername", 120),
    domain: asString(record.domain, "domain", 253),
    outboundProxy: asString(record.outboundProxy ?? "", "outboundProxy", 253),
    transport: transport as SipTransport,
    websocketUrl: asString(record.websocketUrl ?? "", "websocketUrl", 2048),
    expires,
    stunServers: stunServers.length > 0 ? stunServers : [DEFAULT_STUN],
    turnUrls,
    tlsVerify: true,
    trustedCertificatePem: asTrustedCertificatePem(record.trustedCertificatePem),
    voicemailNumber: asVoicemailNumber(record.voicemailNumber),
    signalingHost: asString(record.signalingHost ?? "", "signalingHost", 253),
    signalingPort,
    autoDiscover: record.autoDiscover === true,
    password: optionalString(record.password, "password", 256),
    turnUsername: optionalString(record.turnUsername, "turnUsername", 256),
    turnCredential: optionalString(record.turnCredential, "turnCredential", 256),
  };
}

export function asContact(input: unknown): Contact {
  const record = asRecord(input, "contact");
  const id = asString(record.id, "id", 80);
  const name = asString(record.name, "name", 120);
  const number = asString(record.number, "number", 128);
  if (!name.trim() || !number.trim()) throw new Error("A contact needs a name and a number.");
  return {
    id,
    name: name.trim(),
    number: number.trim(),
    company: asString(record.company ?? "", "company", 120).trim(),
  };
}

export function asWatchedExtension(input: unknown): WatchedExtension {
  const record = asRecord(input, "extension");
  const id = asString(record.id, "id", 80).trim();
  const accountId = asString(record.accountId, "accountId", 80).trim();
  const extension = normalizeWatchedExtension(asString(record.extension, "extension", 128));
  const label = asString(record.label ?? "", "label", 80).trim();
  if (!id || !accountId) throw new Error("Invalid extension.");
  if (!extension) throw new Error("Enter an extension or SIP URI.");
  return { id, accountId, extension, label };
}

export function asCallLog(input: unknown): CallLogEntry {
  const record = asRecord(input, "call");
  const direction = asString(record.direction, "direction", 16);
  const disposition = asString(record.disposition, "disposition", 16);
  if (!DIRECTIONS.includes(direction as CallDirection)) throw new Error("Invalid call direction.");
  if (!DISPOSITIONS.includes(disposition as CallDisposition)) throw new Error("Invalid call disposition.");
  const startedAt = asNumber(record.startedAt, "startedAt");
  const endedAt = asNumber(record.endedAt, "endedAt");
  return {
    id: asString(record.id, "id", 80),
    direction: direction as CallDirection,
    disposition: disposition as CallDisposition,
    remoteNumber: asString(record.remoteNumber, "remoteNumber", 128),
    remoteName: asString(record.remoteName ?? "", "remoteName", 160),
    accountId: asString(record.accountId, "accountId", 80),
    accountLabel: asString(record.accountLabel ?? "", "accountLabel", 160),
    startedAt,
    answeredAt: record.answeredAt === undefined ? undefined : asNumber(record.answeredAt, "answeredAt"),
    endedAt,
    durationSec: Math.max(0, Math.min(86_400, Math.round(asNumber(record.durationSec ?? 0, "durationSec")))),
  };
}

export function asSettingsPatch(input: unknown): SettingsPatch {
  const record = asRecord(input, "settings");
  const patch: SettingsPatch = {};
  if ("activeAccountId" in record) {
    patch.activeAccountId =
      record.activeAccountId === null ? null : asString(record.activeAccountId, "activeAccountId", 80);
  }
  if ("missedCount" in record) {
    patch.missedCount = Math.max(0, Math.min(999, Math.round(asNumber(record.missedCount, "missedCount"))));
  }
  if ("lastDialed" in record) patch.lastDialed = asString(record.lastDialed ?? "", "lastDialed", 128);
  if ("audio" in record) patch.audio = asAudio(record.audio);
  if ("callRecords" in record) patch.callRecords = asCallRecords(record.callRecords);
  if ("callControl" in record) patch.callControl = asCallControl(record.callControl);
  return patch;
}

function asCallControl(input: unknown): CallControlSettingsPatch {
  const record = asRecord(input, "call control");
  const patch: CallControlSettingsPatch = {};
  if ("enabled" in record) patch.enabled = record.enabled === true;
  if ("port" in record) {
    const port = asNumber(record.port, "port");
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      throw new Error("Call control port must be between 1024 and 65535.");
    }
    patch.port = port;
  }
  if (record.rotateToken === true) patch.rotateToken = true;
  return patch;
}

function asCallRecords(input: unknown): CallRecordsSettingsPatch {
  const record = asRecord(input, "call records");
  const patch: CallRecordsSettingsPatch = {};
  if ("apiBaseUrl" in record) {
    const apiBaseUrl = asString(record.apiBaseUrl ?? "", "apiBaseUrl", 2048).trim();
    if (apiBaseUrl && !/^https?:\/\//i.test(apiBaseUrl)) {
      throw new Error("Call records API base URL must start with https:// or http://.");
    }
    patch.apiBaseUrl = apiBaseUrl;
  }
  if ("region" in record) {
    const region = asString(record.region ?? "", "region", 32).trim();
    if (region && !/^[A-Za-z0-9-]+$/.test(region)) throw new Error("Call records region is invalid.");
    patch.region = region;
  }
  if ("accessKeyId" in record) patch.accessKeyId = asString(record.accessKeyId ?? "", "accessKeyId", 128).trim();
  if ("secretAccessKey" in record) patch.secretAccessKey = nullableSecret(record.secretAccessKey, "secretAccessKey", 256);
  if ("sessionToken" in record) patch.sessionToken = nullableSecret(record.sessionToken, "sessionToken", 4096);
  return patch;
}

export function asId(input: unknown): string {
  return asString(input, "id", 80);
}

export function asLookupDomain(input: unknown): string {
  return asString(input, "domain", 253).trim();
}

export function asRememberedConnection(input: unknown): {
  id: string;
  remembered: { transport: SipTransport; signalingHost: string; signalingPort: number; websocketUrl: string };
} {
  const record = asRecord(input, "connection");
  const transport = asString(record.transport, "transport", 8).toLowerCase();
  if (!TRANSPORTS.includes(transport as SipTransport)) {
    throw new Error("Transport must be UDP, TCP, TLS, WS, or WSS.");
  }
  const signalingPort = asNumber(record.signalingPort, "signalingPort");
  if (!Number.isInteger(signalingPort) || signalingPort < 0 || signalingPort > 65535) {
    throw new Error("Signaling port must be between 0 and 65535.");
  }
  return {
    id: asId(record.id),
    remembered: {
      transport: transport as SipTransport,
      signalingHost: asString(record.signalingHost ?? "", "signalingHost", 253),
      signalingPort,
      websocketUrl: asString(record.websocketUrl ?? "", "websocketUrl", 2048),
    },
  };
}

function asAudio(input: unknown): AudioPrefs {
  const record = asRecord(input, "audio");
  return {
    microphoneId: asString(record.microphoneId ?? "", "microphoneId", 256),
    speakerId: asString(record.speakerId ?? "", "speakerId", 256),
    ringerId: asString(record.ringerId ?? "", "ringerId", 256),
  };
}

function asRecord(input: unknown, label: string): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error(`Invalid ${label}.`);
  }
  return input as Record<string, unknown>;
}

function asTrustedCertificatePem(input: unknown): string {
  if (input === undefined || input === null || input === "") return "";
  if (typeof input !== "string") throw new Error("trustedCertificatePem must be text.");
  if (input.length > 65_536) throw new Error("The certificate is too long.");
  return input.trim();
}

function asVoicemailNumber(input: unknown): string {
  if (input === undefined || input === null) return DEFAULT_VOICEMAIL_NUMBER;
  const value = asString(input, "voicemailNumber", 64).trim();
  if (!value) return "";
  if (!/^[A-Za-z0-9+*#._~-]+$/.test(value)) {
    throw new Error("Voicemail number can only contain letters, digits, *, #, +, and .");
  }
  return value;
}

function asString(input: unknown, label: string, max: number): string {
  if (typeof input !== "string") throw new Error(`${label} must be text.`);
  if (input.length > max) throw new Error(`${label} is too long.`);
  return input;
}

function optionalString(input: unknown, label: string, max: number): string | undefined {
  if (input === undefined || input === null || input === "") return undefined;
  return asString(input, label, max);
}

function nullableSecret(input: unknown, label: string, max: number): string | null {
  if (input === null) return null;
  return asString(input ?? "", label, max);
}

function asNumber(input: unknown, label: string): number {
  if (typeof input !== "number" || !Number.isFinite(input)) throw new Error(`${label} must be a number.`);
  return input;
}

function asStringList(input: unknown, label: string, maxItems: number, maxLength: number): string[] {
  if (input === undefined) return [];
  if (!Array.isArray(input)) throw new Error(`${label} must be a list.`);
  if (input.length > maxItems) throw new Error(`${label} has too many entries.`);
  return input.map((item, index) => asString(item, `${label}[${index}]`, maxLength).trim()).filter(Boolean);
}
