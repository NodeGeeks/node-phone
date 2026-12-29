export type SipTransport = "udp" | "tcp" | "tls" | "ws" | "wss";

export interface SipAccount {
  id: string;
  enabled: boolean;
  displayName: string;
  username: string;
  authUsername: string;
  domain: string;
  outboundProxy: string;
  transport: SipTransport;
  websocketUrl: string;
  expires: number;
  stunServers: string[];
  turnUrls: string[];
  tlsVerify: boolean;
  /** PEM for the PBX certificate or its CA. Empty or omitted means system trust only. */
  trustedCertificatePem?: string;
  /** Dialed to check voicemail. Empty means the indicator is shown and nothing is dialed. */
  voicemailNumber: string;
  /** Last successful signaling host. Empty means the SIP domain or outbound proxy. */
  signalingHost?: string;
  /** Last successful signaling port. Zero means the transport default. */
  signalingPort?: number;
  /** When true, registration looks up SIP DNS and tries WSS, then TLS, then UDP. */
  autoDiscover?: boolean;
  hasPassword: boolean;
  hasTurnCredential: boolean;
}

/** Fields written by the settings form. Passwords are write-only. */
export interface SipAccountDraft {
  id?: string;
  enabled: boolean;
  displayName: string;
  username: string;
  authUsername: string;
  domain: string;
  outboundProxy: string;
  transport: SipTransport;
  websocketUrl: string;
  expires: number;
  stunServers: string[];
  turnUrls: string[];
  tlsVerify: boolean;
  trustedCertificatePem?: string;
  voicemailNumber: string;
  signalingHost?: string;
  signalingPort?: number;
  autoDiscover?: boolean;
  password?: string;
  turnUsername?: string;
  turnCredential?: string;
}

export interface SipEndpoint {
  host: string;
  port: number;
}

/** Result of an RFC 3263 lookup plus WSS candidates for the same domain. */
export interface SipLookupResult {
  host: string;
  explicitPort: number | null;
  wss: SipEndpoint[];
  tls: SipEndpoint[];
  udp: SipEndpoint[];
}

export interface RememberedConnection {
  transport: SipTransport;
  signalingHost: string;
  signalingPort: number;
  websocketUrl: string;
}

export interface AccountSecret {
  sipPassword: string;
  turnUsername: string;
  turnCredential: string;
}

export interface Contact {
  id: string;
  name: string;
  number: string;
  company: string;
}

export type CallDirection = "incoming" | "outgoing";
export type CallDisposition = "answered" | "missed" | "declined" | "cancelled";

export interface CallLogEntry {
  id: string;
  direction: CallDirection;
  disposition: CallDisposition;
  remoteNumber: string;
  remoteName: string;
  accountId: string;
  accountLabel: string;
  startedAt: number;
  answeredAt?: number;
  endedAt: number;
  durationSec: number;
}

export interface AudioPrefs {
  microphoneId: string;
  speakerId: string;
  ringerId: string;
}

/** Non-secret call records settings. Signing keys stay in the credential store. */
export interface CallRecordsSettings {
  apiBaseUrl: string;
  region: string;
  accessKeyId: string;
  hasSecretAccessKey: boolean;
  hasSessionToken: boolean;
}

/** `null` clears a saved secret. Omit a secret field to keep the saved value. */
export interface CallRecordsSettingsPatch {
  apiBaseUrl?: string;
  region?: string;
  accessKeyId?: string;
  secretAccessKey?: string | null;
  sessionToken?: string | null;
}

/** Localhost call-control API. The bearer token stays in the credential store. */
export interface CallControlSettings {
  enabled: boolean;
  port: number;
  hasToken: boolean;
}

export interface CallControlSettingsPatch {
  enabled?: boolean;
  port?: number;
  /** Generate a new bearer token. The previous token stops working. */
  rotateToken?: boolean;
}

export const DEFAULT_CALL_CONTROL_PORT = 4738;

export interface AppSettings {
  activeAccountId: string | null;
  missedCount: number;
  lastDialed: string;
  audio: AudioPrefs;
  callRecords: CallRecordsSettings;
  callControl: CallControlSettings;
}

export interface SettingsPatch {
  activeAccountId?: string | null;
  missedCount?: number;
  lastDialed?: string;
  audio?: AudioPrefs;
  callRecords?: CallRecordsSettingsPatch;
  callControl?: CallControlSettingsPatch;
}

export interface BridgeStartRequest {
  accountId: string;
  transport: "udp" | "tcp" | "tls";
  targetHost: string;
  targetPort: number;
  tlsVerify: boolean;
  trustedCertificatePem?: string;
  stunServer?: string;
}

export interface TrustedCertificateSummary {
  pem: string;
  subject: string;
  fingerprint: string;
}

export interface BridgeStartResult {
  wsUrl: string;
  localAddress: string;
  localPort: number;
  advertisedAddress: string;
  advertisedPort: number;
}

export interface IncomingCallNotice {
  callId: string;
  remoteName: string;
  remoteNumber: string;
  accountLabel: string;
}

export interface EncryptionStatus {
  available: boolean;
  backend: string;
  fallback: boolean;
}

export interface NotificationActionPayload {
  callId: string;
  action: "answer" | "decline" | "show";
}

export interface HistoryAddResult {
  history: CallLogEntry[];
  missedCount: number;
}

export const DEFAULT_STUN = "stun:stun.l.google.com:19302";

/** Feature code the voicemail field starts with. Clear it to show the indicator without dialing. */
export const DEFAULT_VOICEMAIL_NUMBER = "*97";

/** Missing stored values use the default. A saved blank string stays blank. */
export function voicemailNumberOf(value: string | undefined): string {
  return typeof value === "string" ? value.trim() : DEFAULT_VOICEMAIL_NUMBER;
}

export function emptyCallRecordsSettings(): CallRecordsSettings {
  return {
    apiBaseUrl: "",
    region: "",
    accessKeyId: "",
    hasSecretAccessKey: false,
    hasSessionToken: false,
  };
}

export function emptyCallControlSettings(): CallControlSettings {
  return { enabled: false, port: DEFAULT_CALL_CONTROL_PORT, hasToken: false };
}

export function emptySettings(): AppSettings {
  return {
    activeAccountId: null,
    missedCount: 0,
    lastDialed: "",
    audio: { microphoneId: "", speakerId: "", ringerId: "" },
    callRecords: emptyCallRecordsSettings(),
    callControl: emptyCallControlSettings(),
  };
}
