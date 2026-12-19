import type { RecordingSession, SavedRecordingFile } from "../../shared/call-recording";
import type { ConferenceState } from "../../shared/conference";
import type { VoicemailIndicator } from "../../shared/mwi";
import type { ExtensionPresence } from "../../shared/presence";
import type {
  AppSettings,
  CallLogEntry,
  Contact,
  EncryptionStatus,
  SipAccount,
} from "../../shared/types";

export type CallPhase = "idle" | "ringing" | "connecting" | "connected" | "held";
export type LineState = "unregistered" | "registering" | "registered" | "auth-failed";

export interface LineStatus {
  accountId: string;
  state: LineState;
  detail: string;
}

export interface CallQuality {
  lossPct: number;
  jitterMs: number;
  rttMs: number;
}

export interface CallView {
  id: string;
  accountId: string;
  accountLabel: string;
  direction: "incoming" | "outgoing";
  phase: CallPhase;
  remoteNumber: string;
  remoteName: string;
  startedAt: number;
  answeredAt?: number;
  muted: boolean;
  held: boolean;
  earlyMedia: boolean;
  ignored: boolean;
  parentCallId?: string;
  consultCallId?: string;
  conference?: ConferenceState;
  quality?: CallQuality;
}

export interface DeviceOption {
  deviceId: string;
  label: string;
}

export interface SoftphoneSnapshot {
  ready: boolean;
  accounts: SipAccount[];
  lines: LineStatus[];
  voicemail: VoicemailIndicator[];
  extensions: ExtensionPresence[];
  calls: CallView[];
  contacts: Contact[];
  history: CallLogEntry[];
  settings: AppSettings;
  microphones: DeviceOption[];
  speakers: DeviceOption[];
  encryption: EncryptionStatus;
  recording: RecordingSession | null;
  recordings: SavedRecordingFile[];
  recordingsDirectory: string;
  error: string | null;
}
