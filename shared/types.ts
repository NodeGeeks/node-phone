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
  password?: string;
  turnUsername?: string;
  turnCredential?: string;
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

export interface AppSettings {
  activeAccountId: string | null;
  missedCount: number;
  lastDialed: string;
  audio: AudioPrefs;
  callRecords: CallRecordsSettings;
}

export interface SettingsPatch {
  activeAccountId?: string | null;
  missedCount?: number;
  lastDialed?: string;
  audio?: AudioPrefs;
  callRecords?: CallRecordsSettingsPatch;
}

export interface BridgeStartRequest {
  accountId: string;
  transport: "udp" | "tcp" | "tls";
  targetHost: string;
  targetPort: number;
  tlsVerify: boolean;
  stunServer?: string;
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

export function emptyCallRecordsSettings(): CallRecordsSettings {
  return {
    apiBaseUrl: "",
    region: "",
    accessKeyId: "",
    hasSecretAccessKey: false,
    hasSessionToken: false,
  };
}

export function emptySettings(): AppSettings {
  return {
    activeAccountId: null,
    missedCount: 0,
    lastDialed: "",
    audio: { microphoneId: "", speakerId: "", ringerId: "" },
    callRecords: emptyCallRecordsSettings(),
  };
}
