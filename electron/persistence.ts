import { app } from "electron";
import Store from "electron-store";
import { randomBytes, randomUUID } from "node:crypto";
import {
  normalizeWatchedExtension,
  sameWatchedExtension,
  WATCHED_EXTENSION_LIMIT,
  type WatchedExtension,
} from "../shared/presence";
import { takeLeakedSecrets } from "../shared/secrets";
import {
  emptyCallControlSettings,
  emptyCallRecordsSettings,
  emptySettings,
  voicemailNumberOf,
  type AppSettings,
  type CallControlSettings,
  type CallLogEntry,
  type CallRecordsSettings,
  type Contact,
  type RememberedConnection,
  type SettingsPatch,
  type SipAccount,
  type SipAccountDraft,
  type SipTransport,
} from "../shared/types";
import { TERMS_VERSION, termsAccepted, type TermsStatus } from "../shared/terms";
import { normalizeTrustedCertificates } from "./certificate-trust";
import {
  decryptCallControlToken,
  decryptCallRecordsSecret,
  decryptSecret,
  encryptCallControlToken,
  encryptCallRecordsSecret,
  encryptSecret,
  type CallRecordsSecret,
} from "./credential-vault";

interface StoredAccount {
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
  trustedCertificatePem?: string;
  voicemailNumber?: string;
  signalingHost?: string;
  signalingPort?: number;
  autoDiscover?: boolean;
  hasPassword: boolean;
  hasTurnCredential: boolean;
}

interface Database {
  accounts: StoredAccount[];
  secrets: Record<string, string>;
  contacts: Contact[];
  watchedExtensions: WatchedExtension[];
  history: CallLogEntry[];
  settings: AppSettings;
  callRecordsSecret: string;
  callControlToken: string;
  termsAcceptedVersion: string;
  termsAcceptedAt: string;
}

const HISTORY_LIMIT = 500;

export class PhoneStore {
  private readonly store: Store<Database>;

  constructor() {
    this.store = new Store<Database>({
      name: "node-phone",
      cwd: app.getPath("userData"),
      defaults: {
        accounts: [],
        secrets: {},
        contacts: [],
        watchedExtensions: [],
        history: [],
        settings: emptySettings(),
        callRecordsSecret: "",
        callControlToken: "",
        termsAcceptedVersion: "",
        termsAcceptedAt: "",
      },
    });
    this.scrubPlaintextSecrets();
  }

  listAccounts(): SipAccount[] {
    const secrets = this.store.get("secrets");
    return this.store.get("accounts").map((account) => ({
      ...account,
      voicemailNumber: voicemailNumberOf(account.voicemailNumber),
      signalingHost: typeof account.signalingHost === "string" ? account.signalingHost : "",
      signalingPort: validPort(account.signalingPort) ? account.signalingPort : 0,
      autoDiscover: account.autoDiscover === true,
      tlsVerify: true,
      trustedCertificatePem: typeof account.trustedCertificatePem === "string" ? account.trustedCertificatePem : "",
      hasPassword: Boolean(secrets[account.id]) && account.hasPassword,
      hasTurnCredential: Boolean(secrets[account.id]) && account.hasTurnCredential,
    }));
  }

  async saveAccount(draft: SipAccountDraft): Promise<SipAccount[]> {
    const accounts = this.store.get("accounts");
    const existing = draft.id ? accounts.find((account) => account.id === draft.id) : undefined;
    if (!draft.username.trim() || !draft.domain.trim()) {
      throw new Error("Username and SIP domain are required.");
    }
    if ((draft.transport === "ws" || draft.transport === "wss") && draft.websocketUrl) {
      if (!/^wss?:\/\//i.test(draft.websocketUrl)) {
        throw new Error("WebSocket URL must start with ws:// or wss://.");
      }
    }
    const id = existing?.id ?? randomUUID();
    const secrets = { ...this.store.get("secrets") };
    const previous = secrets[id] ? (await decryptSecret(secrets[id])).secret : undefined;
    if (!previous?.sipPassword && !draft.password) {
      throw new Error("A SIP password is required.");
    }
    const nextSecret = {
      sipPassword: draft.password ?? previous?.sipPassword ?? "",
      turnUsername: draft.turnUsername ?? previous?.turnUsername ?? "",
      turnCredential: draft.turnCredential ?? previous?.turnCredential ?? "",
    };
    secrets[id] = await encryptSecret(nextSecret);
    const trustedCertificatePem =
      draft.trustedCertificatePem === undefined
        ? (existing?.trustedCertificatePem ?? "")
        : storedTrustedCertificate(draft.trustedCertificatePem);
    const stored: StoredAccount = {
      id,
      enabled: draft.enabled,
      displayName: draft.displayName.trim(),
      username: draft.username.trim(),
      authUsername: draft.authUsername.trim(),
      domain: draft.domain.trim(),
      outboundProxy: draft.outboundProxy.trim(),
      transport: draft.transport,
      websocketUrl: draft.websocketUrl.trim(),
      expires: draft.expires,
      stunServers: draft.stunServers,
      turnUrls: draft.turnUrls,
      tlsVerify: true,
      trustedCertificatePem,
      voicemailNumber: draft.voicemailNumber.trim(),
      signalingHost: (draft.signalingHost ?? "").trim(),
      signalingPort: validPort(draft.signalingPort) ? draft.signalingPort : 0,
      autoDiscover: draft.autoDiscover === true,
      hasPassword: Boolean(nextSecret.sipPassword),
      hasTurnCredential: Boolean(nextSecret.turnCredential),
    };
    const next = existing
      ? accounts.map((account) => (account.id === id ? stored : account))
      : [...accounts, stored];
    if (next.length > 20) throw new Error("Twenty accounts is the maximum.");
    this.store.set("secrets", secrets);
    this.store.set("accounts", next);
    return this.listAccounts();
  }

  rememberConnection(id: string, remembered: RememberedConnection): SipAccount[] {
    const accounts = this.store.get("accounts");
    const existing = accounts.find((account) => account.id === id);
    if (!existing) throw new Error("That account is not on this phone.");
    const stored: StoredAccount = {
      ...existing,
      transport: remembered.transport,
      signalingHost: remembered.signalingHost.trim(),
      signalingPort: validPort(remembered.signalingPort) ? remembered.signalingPort : 0,
      websocketUrl: remembered.websocketUrl.trim(),
    };
    this.store.set(
      "accounts",
      accounts.map((account) => (account.id === id ? stored : account)),
    );
    return this.listAccounts();
  }

  removeAccount(id: string): SipAccount[] {
    this.store.set(
      "accounts",
      this.store.get("accounts").filter((account) => account.id !== id),
    );
    const secrets = { ...this.store.get("secrets") };
    delete secrets[id];
    this.store.set("secrets", secrets);
    this.store.set(
      "watchedExtensions",
      this.listWatchedExtensions().filter((item) => item.accountId !== id),
    );
    const settings = this.store.get("settings");
    if (settings.activeAccountId === id) {
      this.store.set("settings", { ...settings, activeAccountId: null });
    }
    return this.listAccounts();
  }

  async getSecret(accountId: string) {
    const encoded = this.store.get("secrets")[accountId];
    if (!encoded) return null;
    const decoded = await decryptSecret(encoded);
    if (decoded.shouldReEncrypt) {
      const secrets = { ...this.store.get("secrets") };
      secrets[accountId] = await encryptSecret(decoded.secret);
      this.store.set("secrets", secrets);
    }
    return decoded.secret;
  }

  listContacts(): Contact[] {
    return this.store.get("contacts");
  }

  saveContact(contact: Contact): Contact[] {
    const contacts = this.store.get("contacts");
    const next = contacts.some((item) => item.id === contact.id)
      ? contacts.map((item) => (item.id === contact.id ? contact : item))
      : [...contacts, contact];
    if (next.length > 1000) throw new Error("The contact book is full.");
    this.store.set("contacts", next);
    return next;
  }

  removeContact(id: string): Contact[] {
    const next = this.store.get("contacts").filter((contact) => contact.id !== id);
    this.store.set("contacts", next);
    return next;
  }

  listWatchedExtensions(): WatchedExtension[] {
    const raw = this.store.get("watchedExtensions");
    if (!Array.isArray(raw)) return [];
    return raw.filter(isWatchedExtension);
  }

  saveWatchedExtension(entry: WatchedExtension): WatchedExtension[] {
    const extension = normalizeWatchedExtension(entry.extension);
    if (!entry.id.trim() || !entry.accountId.trim()) throw new Error("Invalid extension.");
    if (!extension) throw new Error("Enter an extension or SIP URI.");
    if (!this.store.get("accounts").some((account) => account.id === entry.accountId)) {
      throw new Error("That account is not on this phone.");
    }
    const label = entry.label.trim();
    if (label.length > 80) throw new Error("Label is too long.");
    const current = this.listWatchedExtensions();
    const duplicate = current.some(
      (item) =>
        item.id !== entry.id &&
        item.accountId === entry.accountId &&
        sameWatchedExtension(item.extension, extension),
    );
    if (duplicate) throw new Error("That extension is already watched.");
    const stored: WatchedExtension = { id: entry.id.trim(), accountId: entry.accountId.trim(), extension, label };
    const next = current.some((item) => item.id === stored.id)
      ? current.map((item) => (item.id === stored.id ? stored : item))
      : [...current, stored];
    if (next.length > WATCHED_EXTENSION_LIMIT) {
      throw new Error("Sixty-four watched extensions is the maximum.");
    }
    this.store.set("watchedExtensions", next);
    return next;
  }

  removeWatchedExtension(id: string): WatchedExtension[] {
    const next = this.listWatchedExtensions().filter((item) => item.id !== id);
    this.store.set("watchedExtensions", next);
    return next;
  }

  listHistory(): CallLogEntry[] {
    return this.store.get("history");
  }

  addHistory(entry: CallLogEntry): { history: CallLogEntry[]; missedCount: number } {
    const history = [entry, ...this.store.get("history")].slice(0, HISTORY_LIMIT);
    this.store.set("history", history);
    const settings = this.store.get("settings");
    const missedCount =
      entry.disposition === "missed" ? Math.min(999, settings.missedCount + 1) : settings.missedCount;
    this.store.set("settings", { ...settings, missedCount });
    return { history, missedCount };
  }

  clearHistory(): { history: CallLogEntry[]; missedCount: number } {
    this.store.set("history", []);
    const settings = this.store.get("settings");
    this.store.set("settings", { ...settings, missedCount: 0 });
    return { history: [], missedCount: 0 };
  }

  markHistorySeen(): number {
    const settings = this.store.get("settings");
    this.store.set("settings", { ...settings, missedCount: 0 });
    return 0;
  }

  getTermsStatus(): TermsStatus {
    const acceptedVersion = typeof this.store.get("termsAcceptedVersion") === "string" ? this.store.get("termsAcceptedVersion") : "";
    const acceptedAt = typeof this.store.get("termsAcceptedAt") === "string" ? this.store.get("termsAcceptedAt") : "";
    return {
      version: TERMS_VERSION,
      acceptedVersion,
      accepted: termsAccepted(acceptedVersion),
      acceptedAt,
    };
  }

  hasAcceptedCurrentTerms(): boolean {
    return this.getTermsStatus().accepted;
  }

  acceptCurrentTerms(): TermsStatus {
    this.store.set("termsAcceptedVersion", TERMS_VERSION);
    this.store.set("termsAcceptedAt", new Date().toISOString());
    return this.getTermsStatus();
  }

  getSettings(): AppSettings {
    const stored = this.store.get("settings");
    const audio = { ...emptySettings().audio, ...(stored.audio ?? {}) };
    return {
      activeAccountId: stored.activeAccountId ?? null,
      missedCount: stored.missedCount ?? 0,
      lastDialed: stored.lastDialed ?? "",
      audio,
      callRecords: publicCallRecords(stored.callRecords),
      callControl: publicCallControl(stored.callControl),
    };
  }

  async getCallControlToken(): Promise<string> {
    const encoded = this.store.get("callControlToken");
    if (!encoded) return "";
    try {
      const decoded = await decryptCallControlToken(encoded);
      if (decoded.shouldReEncrypt && decoded.token) {
        this.store.set("callControlToken", await encryptCallControlToken(decoded.token));
      }
      return decoded.token;
    } catch {
      return "";
    }
  }

  async getCallRecordsSecret(): Promise<CallRecordsSecret> {
    const encoded = this.store.get("callRecordsSecret");
    if (!encoded) return { secretAccessKey: "", sessionToken: "" };
    try {
      const decoded = await decryptCallRecordsSecret(encoded);
      if (decoded.shouldReEncrypt) {
        this.store.set("callRecordsSecret", await encryptCallRecordsSecret(decoded.secret));
      }
      return decoded.secret;
    } catch {
      return { secretAccessKey: "", sessionToken: "" };
    }
  }

  async updateSettings(patch: SettingsPatch): Promise<AppSettings> {
    const current = this.getSettings();
    const next: AppSettings = {
      activeAccountId: patch.activeAccountId === undefined ? current.activeAccountId : patch.activeAccountId,
      missedCount: patch.missedCount === undefined ? current.missedCount : patch.missedCount,
      lastDialed: patch.lastDialed === undefined ? current.lastDialed : patch.lastDialed,
      audio: patch.audio ?? current.audio,
      callRecords: current.callRecords,
      callControl: current.callControl,
    };
    if (patch.callRecords) {
      const existing = await this.getCallRecordsSecret();
      const secretAccessKey =
        patch.callRecords.secretAccessKey === undefined
          ? existing.secretAccessKey
          : patch.callRecords.secretAccessKey ?? "";
      const sessionToken =
        patch.callRecords.sessionToken === undefined ? existing.sessionToken : patch.callRecords.sessionToken ?? "";
      if (secretAccessKey || sessionToken) {
        this.store.set("callRecordsSecret", await encryptCallRecordsSecret({ secretAccessKey, sessionToken }));
      } else {
        this.store.set("callRecordsSecret", "");
      }
      next.callRecords = {
        apiBaseUrl: (patch.callRecords.apiBaseUrl ?? current.callRecords.apiBaseUrl).trim(),
        region: (patch.callRecords.region ?? current.callRecords.region).trim(),
        accessKeyId: (patch.callRecords.accessKeyId ?? current.callRecords.accessKeyId).trim(),
        hasSecretAccessKey: Boolean(secretAccessKey),
        hasSessionToken: Boolean(sessionToken),
      };
    }
    if (patch.callControl) {
      const existing = await this.getCallControlToken();
      const token =
        patch.callControl.rotateToken || (patch.callControl.enabled && !existing)
          ? randomBytes(32).toString("hex")
          : existing;
      this.store.set("callControlToken", token ? await encryptCallControlToken(token) : "");
      const port = patch.callControl.port ?? current.callControl.port;
      next.callControl = {
        enabled: patch.callControl.enabled ?? current.callControl.enabled,
        port,
        hasToken: Boolean(token),
      };
    }
    this.store.set("settings", {
      activeAccountId: next.activeAccountId,
      missedCount: next.missedCount,
      lastDialed: next.lastDialed,
      audio: next.audio,
      callRecords: {
        apiBaseUrl: next.callRecords.apiBaseUrl,
        region: next.callRecords.region,
        accessKeyId: next.callRecords.accessKeyId,
        hasSecretAccessKey: next.callRecords.hasSecretAccessKey,
        hasSessionToken: next.callRecords.hasSessionToken,
      },
      callControl: {
        enabled: next.callControl.enabled,
        port: next.callControl.port,
        hasToken: next.callControl.hasToken,
      },
    });
    return this.getSettings();
  }

  private scrubPlaintextSecrets(): void {
    const raw = this.store.get("accounts") as unknown[];
    let changed = false;
    const accounts: StoredAccount[] = [];
    const leakedById = new Map<string, ReturnType<typeof takeLeakedSecrets>>();
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const leaked = takeLeakedSecrets(item as Record<string, unknown>);
      if (leaked.sipPassword || leaked.turnCredential || leaked.turnUsername) {
        leakedById.set(String(leaked.record.id ?? ""), leaked);
        changed = true;
      }
      accounts.push(leaked.record as unknown as StoredAccount);
    }
    if (changed) this.store.set("accounts", accounts);
    if (leakedById.size === 0) return;
    void this.absorbLeaked(leakedById);
  }

  private async absorbLeaked(leakedById: Map<string, ReturnType<typeof takeLeakedSecrets>>): Promise<void> {
    const secrets = { ...this.store.get("secrets") };
    for (const [id, leaked] of leakedById) {
      if (!id) continue;
      const previous = secrets[id] ? (await decryptSecret(secrets[id])).secret : undefined;
      secrets[id] = await encryptSecret({
        sipPassword: leaked.sipPassword ?? previous?.sipPassword ?? "",
        turnUsername: leaked.turnUsername ?? previous?.turnUsername ?? "",
        turnCredential: leaked.turnCredential ?? previous?.turnCredential ?? "",
      });
    }
    this.store.set("secrets", secrets);
  }
}

function storedTrustedCertificate(value: string | undefined): string {
  const trimmed = (value ?? "").trim();
  if (!trimmed) return "";
  return normalizeTrustedCertificates(trimmed);
}

function isWatchedExtension(value: unknown): value is WatchedExtension {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== "string" || typeof record.accountId !== "string") return false;
  if (typeof record.extension !== "string" || typeof record.label !== "string") return false;
  return Boolean(normalizeWatchedExtension(record.extension));
}

function publicCallControl(value: Partial<CallControlSettings> | undefined): CallControlSettings {
  const defaults = emptyCallControlSettings();
  const port = value?.port;
  return {
    enabled: value?.enabled === true,
    port: typeof port === "number" && port >= 1024 && port <= 65535 ? port : defaults.port,
    hasToken: value?.hasToken === true,
  };
}

function validPort(value: number | undefined): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 65535;
}

function publicCallRecords(value: Partial<CallRecordsSettings> | undefined): CallRecordsSettings {
  const defaults = emptyCallRecordsSettings();
  return {
    apiBaseUrl: typeof value?.apiBaseUrl === "string" ? value.apiBaseUrl : defaults.apiBaseUrl,
    region: typeof value?.region === "string" ? value.region : defaults.region,
    accessKeyId: typeof value?.accessKeyId === "string" ? value.accessKeyId : defaults.accessKeyId,
    hasSecretAccessKey: value?.hasSecretAccessKey === true,
    hasSessionToken: value?.hasSessionToken === true,
  };
}
