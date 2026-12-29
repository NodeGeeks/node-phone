import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  Notification,
  powerMonitor,
  session,
  Tray,
  ipcMain,
  type Certificate,
} from "electron";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseCallControlState, type CallControlCommand, type CallControlResponse, type CallControlState } from "../shared/call-control";
import { resolveCallRecordsConfig } from "./call-records-config";
import { CallControlServer } from "./call-control-server";
import { CallRecordsSync } from "./call-records-sync";
import { encryptionStatus } from "./credential-vault";
import { listCallRecordings, parseRecordingSave, recordingsFolder, saveCallRecording } from "./recordings";
import { phoneIcon } from "./icon";
import { PhoneStore } from "./persistence";
import { SipTransportBridge } from "./sip-transport-bridge";
import {
  normalizeTrustedCertificates,
  peerMatchesTrust,
  summarizeTrustedCertificates,
  trustedPemsForHostname,
} from "./certificate-trust";
import { lookupSipServer } from "./sip-dns";
import { redeemInvite } from "./invite";
import {
  asAccountDraft,
  asCallLog,
  asContact,
  asId,
  asLookupDomain,
  asRememberedConnection,
  asSettingsPatch,
  asWatchedExtension,
} from "./validate";
import { Ipc, IpcEvent } from "../shared/ipc";
import { TERMS_BLOCKED_MESSAGE } from "../shared/terms";
import type { BridgeStartRequest, IncomingCallNotice, SipTransport } from "../shared/types";

const hasLock = app.requestSingleInstanceLock();
if (!hasLock) {
  app.quit();
} else {
  void boot();
}

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let store: PhoneStore | null = null;
let callRecords: CallRecordsSync | null = null;
let callControl: CallControlServer | null = null;
let callControlPort = -1;
let callControlToken = "";
let phoneState: CallControlState | null = null;
const callControlWaiters = new Map<string, { timer: ReturnType<typeof setTimeout>; resolve: (result: CallControlResponse) => void }>();
let allowQuit = false;
let quitScheduled = false;
let missedCount = 0;
let pendingProvision = "";
const bridges = new Map<string, SipTransportBridge>();
const notices = new Map<string, Notification>();

async function boot(): Promise<void> {
  app.setName("node-phone");
  app.setAppUserModelId("com.nodephone.desktop");
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: "Edit",
        submenu: [
          { role: "undo" },
          { role: "redo" },
          { type: "separator" },
          { role: "cut" },
          { role: "copy" },
          { role: "paste" },
          { role: "selectAll" },
        ],
      },
    ]),
  );

  await app.whenReady();
  if (process.defaultApp) {
    if (process.argv.length >= 2) app.setAsDefaultProtocolClient("nodephone", process.execPath, [path.resolve(process.argv[1] ?? "")]);
  } else {
    app.setAsDefaultProtocolClient("nodephone");
  }
  store = new PhoneStore();
  installCertificateTrust();
  callRecords = new CallRecordsSync(async () => {
    if (!store) return null;
    return resolveCallRecordsConfig(
      store.getSettings().callRecords,
      await store.getCallRecordsSecret(),
      process.env,
    );
  });
  missedCount = store.getSettings().missedCount;
  installPermissions();
  installIpc();
  if (store.hasAcceptedCurrentTerms()) await syncCallControl();
  createWindow();
  createTray();
  powerMonitor.on("resume", () => broadcast(IpcEvent.resume));
  app.on("activate", () => showWindow());
  app.on("second-instance", (_event, argv) => {
    showWindow();
    const payload = Array.isArray(argv)
      ? argv.find((item) => /^nodephone:/i.test(item) || /^https?:\/\//i.test(item))
      : undefined;
    if (payload) deliverProvision(payload);
  });
  app.on("open-url", (event, url) => {
    event.preventDefault();
    deliverProvision(url);
  });
  const launched = process.argv.find((item) => /^nodephone:/i.test(item));
  if (launched) pendingProvision = launched;
  app.on("before-quit", (event) => {
    if (allowQuit) return;
    event.preventDefault();
    requestQuit();
  });
}

function createWindow(): void {
  const window = new BrowserWindow({
    width: 420,
    height: 760,
    minWidth: 380,
    minHeight: 640,
    show: false,
    title: "NodePhone",
    backgroundColor: "#10141f",
    autoHideMenuBar: true,
    icon: phoneIcon(128),
    webPreferences: {
      preload: preloadScript(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow = window;
  window.once("ready-to-show", () => {
    window.show();
    if (pendingProvision) {
      deliverProvision(pendingProvision);
      pendingProvision = "";
    }
  });
  window.on("close", (event) => {
    if (allowQuit) return;
    event.preventDefault();
    window.hide();
  });
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (devUrl) void window.loadURL(devUrl);
  else void window.loadFile(path.join(__dirname, "../renderer/index.html"));
}

function createTray(): void {
  tray = new Tray(phoneIcon(32, missedCount > 0));
  tray.setToolTip(trayTip());
  tray.on("click", () => showWindow());
  refreshTrayMenu();
}

function refreshTrayMenu(): void {
  tray?.setImage(phoneIcon(32, missedCount > 0));
  tray?.setToolTip(trayTip());
  tray?.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Show NodePhone", click: () => showWindow() },
      { label: missedCount > 0 ? `Missed calls (${missedCount})` : "No missed calls", enabled: false },
      { type: "separator" },
      { label: "Quit", click: () => requestQuit() },
    ]),
  );
  try {
    app.setBadgeCount(missedCount);
  } catch {
    // Badge counts are desktop-environment specific.
  }
}

function trayTip(): string {
  if (missedCount > 0) return `NodePhone — ${missedCount} missed`;
  return "NodePhone";
}

function showWindow(): void {
  if (!mainWindow) createWindow();
  mainWindow?.show();
  mainWindow?.focus();
}

function deliverProvision(payload: string): void {
  const trimmed = payload.trim();
  if (!trimmed) return;
  if (!store?.hasAcceptedCurrentTerms() || !mainWindow || mainWindow.webContents.isDestroyed()) {
    pendingProvision = trimmed;
    return;
  }
  showWindow();
  mainWindow.webContents.send(IpcEvent.provision, trimmed);
}

function requestQuit(): void {
  if (quitScheduled) return;
  quitScheduled = true;
  broadcast(IpcEvent.shutdown);
  setTimeout(() => {
    allowQuit = true;
    void Promise.all([stopBridges(), callControl?.stop()]).finally(() => app.quit());
  }, 1200);
}

function broadcast(channel: string, payload?: unknown): void {
  for (const window of BrowserWindow.getAllWindows()) {
    window.webContents.send(channel, payload);
  }
}

function installCertificateTrust(): void {
  session.defaultSession.setCertificateVerifyProc((request, callback) => {
    if (request.errorCode === 0) {
      callback(-3);
      return;
    }
    const trusted = trustedPemsForHostname(request.hostname, store?.listAccounts() ?? []);
    if (trusted && electronCertificateTrusted(request.hostname, request.certificate, trusted)) {
      callback(0);
      return;
    }
    callback(-3);
  });
  app.on("certificate-error", (event, _webContents, url, _error, certificate, callback) => {
    let hostname: string;
    try {
      hostname = new URL(url).hostname;
    } catch {
      callback(false);
      return;
    }
    const trusted = trustedPemsForHostname(hostname, store?.listAccounts() ?? []);
    if (trusted && electronCertificateTrusted(hostname, certificate, trusted)) {
      event.preventDefault();
      callback(true);
      return;
    }
    callback(false);
  });
}

function electronCertificateTrusted(hostname: string, certificate: Certificate, trustedPem: string): boolean {
  const leafPem = certificate.data;
  if (!leafPem) return false;
  return peerMatchesTrust(hostname, leafPem, issuerPems(certificate), trustedPem);
}

function issuerPems(certificate: Certificate): string[] {
  const pems: string[] = [];
  const seen = new Set<string>();
  let current = certificate.issuerCert;
  while (current?.data) {
    const key = current.fingerprint || current.data;
    if (seen.has(key)) break;
    seen.add(key);
    pems.push(current.data);
    if (!current.issuerCert || current.issuerCert === current) break;
    current = current.issuerCert;
  }
  return pems;
}

async function chooseTrustedCertificate(): Promise<ReturnType<typeof summarizeTrustedCertificates> | null> {
  const picked = await dialog.showOpenDialog({
    title: "Choose the PBX certificate or its CA",
    properties: ["openFile"],
    filters: [{ name: "Certificates", extensions: ["pem", "crt", "cer", "cert"] }],
  });
  const file = picked.filePaths[0];
  if (picked.canceled || !file) return null;
  return summarizeTrustedCertificates(readFileSync(file));
}

function asCertificateText(input: unknown): string {
  if (typeof input !== "string") throw new Error("Paste a PEM certificate.");
  if (input.length > 65_536) throw new Error("The certificate is too long.");
  return input;
}

function installPermissions(): void {
  const allowed = new Set(["media", "camera", "mediaKeySystem", "notifications", "audioCapture", "speaker-selection"]);
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(allowed.has(permission));
  });
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => allowed.has(permission));
  if (!process.env.ELECTRON_RENDERER_URL) {
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          "Content-Security-Policy": [
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self' ws://127.0.0.1:* wss: https: stun: turn: turns:; worker-src 'self' blob:",
          ],
        },
      });
    });
  }
}

function installIpc(): void {
  const phone = () => {
    if (!store) throw new Error("Storage is not ready.");
    return store;
  };
  handle(Ipc.accountsList, () => phone().listAccounts());
  handle(Ipc.accountsSave, (payload) => phone().saveAccount(asAccountDraft(payload)));
  handle(Ipc.accountsRemove, async (payload) => {
    const id = asId(payload);
    await stopBridge(id);
    return phone().removeAccount(id);
  });
  handle(Ipc.accountsRemember, (payload) => {
    const parsed = asRememberedConnection(payload);
    return phone().rememberConnection(parsed.id, parsed.remembered);
  });
  handle(Ipc.sipLookup, (payload) => lookupSipServer(asLookupDomain(payload)));
  handle(Ipc.certificatesChoose, () => chooseTrustedCertificate());
  handle(Ipc.certificatesDescribe, (payload) => summarizeTrustedCertificates(asCertificateText(payload)));
  handle(Ipc.invitesRedeem, (payload) => redeemInvite(payload));
  handle(Ipc.credentialsGet, (payload) => phone().getSecret(asId(payload)));
  handle(Ipc.contactsList, () => phone().listContacts());
  handle(Ipc.contactsSave, (payload) => phone().saveContact(asContact(payload)));
  handle(Ipc.contactsRemove, (payload) => phone().removeContact(asId(payload)));
  handle(Ipc.presenceList, () => phone().listWatchedExtensions());
  handle(Ipc.presenceSave, (payload) => phone().saveWatchedExtension(asWatchedExtension(payload)));
  handle(Ipc.presenceRemove, (payload) => phone().removeWatchedExtension(asId(payload)));
  handle(Ipc.historyList, () => phone().listHistory());
  handle(Ipc.historyAdd, (payload) => {
    const result = phone().addHistory(asCallLog(payload));
    missedCount = result.missedCount;
    refreshTrayMenu();
    return result;
  });
  handle(Ipc.historyClear, () => {
    const result = phone().clearHistory();
    missedCount = 0;
    refreshTrayMenu();
    return result;
  });
  handle(Ipc.historyMarkSeen, () => {
    missedCount = phone().markHistorySeen();
    refreshTrayMenu();
    return missedCount;
  });
  handle(Ipc.settingsGet, () => phone().getSettings());
  handle(Ipc.settingsUpdate, async (payload) => {
    const settings = await phone().updateSettings(asSettingsPatch(payload));
    await syncCallControl();
    return settings;
  });
  handle(Ipc.callControlToken, () => phone().getCallControlToken());
  ipcMain.on(Ipc.callControlState, (_event, payload: unknown) => {
    const state = parseCallControlState(payload);
    if (!state) return;
    phoneState = state;
    callControl?.publish(state);
  });
  ipcMain.on(Ipc.callControlResult, (_event, payload: unknown) => {
    if (!payload || typeof payload !== "object") return;
    const record = payload as { id?: unknown; status?: unknown; body?: unknown };
    if (typeof record.id !== "string") return;
    const waiter = callControlWaiters.get(record.id);
    if (!waiter) return;
    clearTimeout(waiter.timer);
    callControlWaiters.delete(record.id);
    const body =
      record.body && typeof record.body === "object" && !Array.isArray(record.body)
        ? (record.body as Record<string, unknown>)
        : { error: "The phone returned an empty result." };
    waiter.resolve({ status: typeof record.status === "number" ? record.status : 500, body });
  });
  handle(Ipc.recordingsList, () => listCallRecordings(recordingsFolder(app.getPath("userData"))));
  handle(Ipc.recordingsSave, (payload) => {
    const message = parseRecordingSave(payload);
    return saveCallRecording(recordingsFolder(app.getPath("userData")), message.fileName, message.bytes);
  });
  handle(Ipc.callRecordsCreate, (payload) => records().create(payload));
  handle(Ipc.callRecordsPatch, (payload) => {
    const message = asCallRecordPatch(payload);
    return records().patch(message.callId, message.body);
  });
  handle(Ipc.bridgeStart, (payload) => startBridge(asBridgeRequest(payload)));
  handle(Ipc.bridgeStop, (payload) => stopBridge(asId(payload)));
  handle(Ipc.notifyIncoming, (payload) => {
    showIncoming(asNotice(payload));
  });
  handle(Ipc.notifyDismiss, (payload) => {
    dismissIncoming(asId(payload));
  });
  handle(Ipc.encryptionStatus, () => encryptionStatus());
  handle(Ipc.termsGet, () => phone().getTermsStatus(), { allowBeforeTerms: true });
  handle(Ipc.termsAccept, async () => {
    const status = phone().acceptCurrentTerms();
    await syncCallControl();
    if (pendingProvision) {
      const payload = pendingProvision;
      pendingProvision = "";
      deliverProvision(payload);
    }
    return status;
  }, { allowBeforeTerms: true });
}

const TERMS_OPEN = new Set<string>([Ipc.termsGet, Ipc.termsAccept]);

function handle(channel: string, fn: (payload: unknown) => unknown, options?: { allowBeforeTerms?: boolean }): void {
  ipcMain.handle(channel, async (_event, payload: unknown) => {
    try {
      if (!options?.allowBeforeTerms && !TERMS_OPEN.has(channel) && !store?.hasAcceptedCurrentTerms()) {
        throw new Error(TERMS_BLOCKED_MESSAGE);
      }
      return await fn(payload);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Request failed.";
      throw new Error(message, { cause: error });
    }
  });
}

async function startBridge(request: BridgeStartRequest) {
  await stopBridge(request.accountId);
  const bridge = new SipTransportBridge();
  try {
    const result = await bridge.start(request);
    bridges.set(request.accountId, bridge);
    return result;
  } catch (error) {
    await bridge.stop().catch(() => undefined);
    throw error;
  }
}

async function stopBridge(accountId: string): Promise<void> {
  const bridge = bridges.get(accountId);
  bridges.delete(accountId);
  if (bridge) await bridge.stop();
}

async function stopBridges(): Promise<void> {
  const running = [...bridges.values()];
  bridges.clear();
  await Promise.all(running.map((bridge) => bridge.stop().catch(() => undefined)));
}

function showIncoming(notice: IncomingCallNotice): void {
  mainWindow?.flashFrame(true);
  tray?.setToolTip(`Incoming call from ${notice.remoteName || notice.remoteNumber}`);
  if (!Notification.isSupported()) return;
  const body = [notice.remoteName || notice.remoteNumber, notice.accountLabel].filter(Boolean).join(" · ");
  let notification: Notification;
  try {
    notification = new Notification({
      title: "Incoming call",
      body,
      urgency: "critical",
      actions: [
        { type: "button", text: "Answer" },
        { type: "button", text: "Decline" },
      ],
    });
  } catch {
    notification = new Notification({ title: "Incoming call", body, urgency: "critical" });
  }
  notification.on("click", () => {
    showWindow();
    broadcast(IpcEvent.notificationAction, { callId: notice.callId, action: "show" });
  });
  notification.on("action", (_event, index) => {
    showWindow();
    broadcast(IpcEvent.notificationAction, {
      callId: notice.callId,
      action: index === 0 ? "answer" : "decline",
    });
  });
  notification.show();
  notices.set(notice.callId, notification);
}

function dismissIncoming(callId: string): void {
  notices.get(callId)?.close();
  notices.delete(callId);
  mainWindow?.flashFrame(false);
  refreshTrayMenu();
}

function asBridgeRequest(input: unknown): BridgeStartRequest {
  if (!input || typeof input !== "object") throw new Error("Invalid bridge request.");
  const record = input as Record<string, unknown>;
  const transport = record.transport;
  if (transport !== "udp" && transport !== "tcp" && transport !== "tls") {
    throw new Error("The bridge supports UDP, TCP, and TLS.");
  }
  const targetHost = requiredText(record.targetHost, "target host");
  const targetPort = record.targetPort;
  if (typeof targetPort !== "number" || targetPort < 1 || targetPort > 65535) {
    throw new Error("Target port is invalid.");
  }
  const stunServer = typeof record.stunServer === "string" ? record.stunServer : undefined;
  return {
    accountId: requiredText(record.accountId, "account id"),
    transport: transport as Exclude<SipTransport, "ws" | "wss">,
    targetHost,
    targetPort,
    tlsVerify: true,
    trustedCertificatePem: trustedCertificateForBridge(record),
    stunServer,
  };
}

function trustedCertificateForBridge(record: Record<string, unknown>): string {
  const accountId = typeof record.accountId === "string" ? record.accountId : "";
  const saved = store?.listAccounts().find((account) => account.id === accountId);
  if (saved?.trustedCertificatePem) return saved.trustedCertificatePem;
  if (typeof record.trustedCertificatePem === "string" && record.trustedCertificatePem.trim()) {
    return normalizeTrustedCertificates(record.trustedCertificatePem);
  }
  return "";
}

function records(): CallRecordsSync {
  if (!callRecords) throw new Error("Call records are not ready.");
  return callRecords;
}

async function syncCallControl(): Promise<void> {
  if (!store) return;
  if (!store.hasAcceptedCurrentTerms()) {
    callControlPort = -1;
    await callControl?.stop();
    callControl = null;
    return;
  }
  const settings = store.getSettings().callControl;
  callControlToken = await store.getCallControlToken();
  if (!settings.enabled || !callControlToken) {
    callControlPort = -1;
    await callControl?.stop();
    callControl = null;
    return;
  }
  if (callControl && callControlPort === settings.port) {
    if (phoneState) callControl.publish(phoneState);
    return;
  }
  await callControl?.stop();
  callControl = new CallControlServer({
    token: () => callControlToken,
    handle: askPhone,
    log: (line) => console.info(`call-control ${line}`),
  });
  try {
    callControlPort = await callControl.start(settings.port);
    if (phoneState) callControl.publish(phoneState);
  } catch (error) {
    await callControl.stop();
    callControl = null;
    callControlPort = -1;
    console.info("call-control listen failed");
    throw new Error("Call control could not listen on that port. Choose another port and save again.", { cause: error });
  }
}

function askPhone(command: CallControlCommand): Promise<CallControlResponse> {
  if (!store?.hasAcceptedCurrentTerms()) {
    return Promise.resolve({ status: 503, body: { error: TERMS_BLOCKED_MESSAGE } });
  }
  if (!mainWindow || mainWindow.webContents.isDestroyed()) {
    return Promise.resolve({ status: 503, body: { error: "The phone window is not open." } });
  }
  const id = randomUUID();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      callControlWaiters.delete(id);
      resolve({ status: 503, body: { error: "The phone did not answer." } });
    }, 10_000);
    callControlWaiters.set(id, { timer, resolve });
    mainWindow?.webContents.send(IpcEvent.callControlCommand, { id, command });
  });
}

function asCallRecordPatch(input: unknown): { callId: string; body: unknown } {
  if (!input || typeof input !== "object") throw new Error("Invalid call record update.");
  const record = input as Record<string, unknown>;
  if (typeof record.callId !== "string" || !record.callId.trim() || record.callId.length > 128) {
    throw new Error("Invalid call id.");
  }
  return { callId: record.callId, body: record.body };
}

function asNotice(input: unknown): IncomingCallNotice {
  if (!input || typeof input !== "object") throw new Error("Invalid call notification.");
  const record = input as Record<string, unknown>;
  return {
    callId: requiredText(record.callId, "call id"),
    remoteName: text(record.remoteName),
    remoteNumber: text(record.remoteNumber),
    accountLabel: text(record.accountLabel),
  };
}

function requiredText(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim() || value.length > 253) {
    throw new Error(`Invalid ${label}.`);
  }
  return value.trim();
}

function text(value: unknown): string {
  return typeof value === "string" ? value.slice(0, 180) : "";
}

function preloadScript(): string {
  const directory = path.join(__dirname, "../preload");
  for (const name of ["preload.cjs", "index.js", "preload.js", "index.mjs", "preload.mjs"]) {
    const candidate = path.join(directory, name);
    if (existsSync(candidate)) return candidate;
  }
  return path.join(directory, "index.js");
}
