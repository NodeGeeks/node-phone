import type { CallControlCommand, CallControlResponse, CallControlState } from "./call-control";
import type { CreateCallBody, PatchCallBody } from "./call-records";
import type { RecordingList, RecordingSaveRequest, RecordingSaveResult } from "./call-recording";
import type { WatchedExtension } from "./presence";
import type {
  AccountSecret,
  AppSettings,
  BridgeStartRequest,
  BridgeStartResult,
  CallLogEntry,
  Contact,
  EncryptionStatus,
  HistoryAddResult,
  IncomingCallNotice,
  NotificationActionPayload,
  SettingsPatch,
  RememberedConnection,
  SipAccount,
  SipAccountDraft,
  SipLookupResult,
  TrustedCertificateSummary,
} from "./types";
import type { InviteAccount } from "./invite";
import type { TermsStatus } from "./terms";

export interface SipDesktopApi {
  accounts: {
    list: () => Promise<SipAccount[]>;
    save: (draft: SipAccountDraft) => Promise<SipAccount[]>;
    remove: (id: string) => Promise<SipAccount[]>;
    remember: (id: string, remembered: RememberedConnection) => Promise<SipAccount[]>;
  };
  sip: {
    lookup: (domain: string) => Promise<SipLookupResult>;
  };
  certificates: {
    choose: () => Promise<TrustedCertificateSummary | null>;
    describe: (pem: string) => Promise<TrustedCertificateSummary>;
  };
  invites: {
    redeem: (inviteUrl: string) => Promise<InviteAccount>;
  };
  credentials: {
    get: (accountId: string) => Promise<AccountSecret | null>;
  };
  contacts: {
    list: () => Promise<Contact[]>;
    save: (contact: Contact) => Promise<Contact[]>;
    remove: (id: string) => Promise<Contact[]>;
  };
  presence: {
    list: () => Promise<WatchedExtension[]>;
    save: (extension: WatchedExtension) => Promise<WatchedExtension[]>;
    remove: (id: string) => Promise<WatchedExtension[]>;
  };
  history: {
    list: () => Promise<CallLogEntry[]>;
    add: (entry: CallLogEntry) => Promise<HistoryAddResult>;
    clear: () => Promise<HistoryAddResult>;
    markSeen: () => Promise<number>;
  };
  settings: {
    get: () => Promise<AppSettings>;
    update: (patch: SettingsPatch) => Promise<AppSettings>;
  };
  callRecords: {
    create: (body: CreateCallBody) => Promise<boolean>;
    patch: (callId: string, body: PatchCallBody) => Promise<boolean>;
  };
  recordings: {
    list: () => Promise<RecordingList>;
    save: (input: RecordingSaveRequest) => Promise<RecordingSaveResult>;
  };
  callControl: {
    token: () => Promise<string>;
    publish: (state: CallControlState) => void;
    result: (id: string, response: CallControlResponse) => void;
    onCommand: (listener: (request: { id: string; command: CallControlCommand }) => void) => () => void;
  };
  bridge: {
    start: (request: BridgeStartRequest) => Promise<BridgeStartResult>;
    stop: (accountId: string) => Promise<void>;
  };
  notify: {
    incoming: (notice: IncomingCallNotice) => Promise<void>;
    dismiss: (callId: string) => Promise<void>;
  };
  terms: {
    get: () => Promise<TermsStatus>;
    accept: () => Promise<TermsStatus>;
  };
  system: {
    encryption: () => Promise<EncryptionStatus>;
    onResume: (listener: () => void) => () => void;
    onShutdown: (listener: () => void) => () => void;
    onNotificationAction: (listener: (payload: NotificationActionPayload) => void) => () => void;
    onProvision: (listener: (payload: string) => void) => () => void;
  };
}
