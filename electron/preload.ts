import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type { SipDesktopApi } from "../shared/desktop-api";
import { Ipc, IpcEvent } from "../shared/ipc";
import type { CallControlCommand, CallControlResponse, CallControlState } from "../shared/call-control";
import type { NotificationActionPayload } from "../shared/types";

function listen(channel: string, listener: (payload?: unknown) => void): () => void {
  const wrapped = (_event: IpcRendererEvent, payload?: unknown) => listener(payload);
  ipcRenderer.on(channel, wrapped);
  return () => {
    ipcRenderer.removeListener(channel, wrapped);
  };
}

const sipDesktop: SipDesktopApi = {
  accounts: {
    list: () => ipcRenderer.invoke(Ipc.accountsList),
    save: (draft) => ipcRenderer.invoke(Ipc.accountsSave, draft),
    remove: (id) => ipcRenderer.invoke(Ipc.accountsRemove, id),
    remember: (id, remembered) => ipcRenderer.invoke(Ipc.accountsRemember, { id, ...remembered }),
  },
  sip: {
    lookup: (domain) => ipcRenderer.invoke(Ipc.sipLookup, domain),
  },
  certificates: {
    choose: () => ipcRenderer.invoke(Ipc.certificatesChoose),
    describe: (pem) => ipcRenderer.invoke(Ipc.certificatesDescribe, pem),
  },
  invites: {
    redeem: (inviteUrl) => ipcRenderer.invoke(Ipc.invitesRedeem, inviteUrl),
  },
  credentials: {
    get: (accountId) => ipcRenderer.invoke(Ipc.credentialsGet, accountId),
  },
  contacts: {
    list: () => ipcRenderer.invoke(Ipc.contactsList),
    save: (contact) => ipcRenderer.invoke(Ipc.contactsSave, contact),
    remove: (id) => ipcRenderer.invoke(Ipc.contactsRemove, id),
  },
  presence: {
    list: () => ipcRenderer.invoke(Ipc.presenceList),
    save: (extension) => ipcRenderer.invoke(Ipc.presenceSave, extension),
    remove: (id) => ipcRenderer.invoke(Ipc.presenceRemove, id),
  },
  history: {
    list: () => ipcRenderer.invoke(Ipc.historyList),
    add: (entry) => ipcRenderer.invoke(Ipc.historyAdd, entry),
    clear: () => ipcRenderer.invoke(Ipc.historyClear),
    markSeen: () => ipcRenderer.invoke(Ipc.historyMarkSeen),
  },
  settings: {
    get: () => ipcRenderer.invoke(Ipc.settingsGet),
    update: (patch) => ipcRenderer.invoke(Ipc.settingsUpdate, patch),
  },
  callRecords: {
    create: (body) => ipcRenderer.invoke(Ipc.callRecordsCreate, body),
    patch: (callId, body) => ipcRenderer.invoke(Ipc.callRecordsPatch, { callId, body }),
  },
  recordings: {
    list: () => ipcRenderer.invoke(Ipc.recordingsList),
    save: (input) => ipcRenderer.invoke(Ipc.recordingsSave, input),
  },
  callControl: {
    token: () => ipcRenderer.invoke(Ipc.callControlToken),
    publish: (state: CallControlState) => ipcRenderer.send(Ipc.callControlState, state),
    result: (id: string, response: CallControlResponse) => ipcRenderer.send(Ipc.callControlResult, { id, ...response }),
    onCommand: (listener) =>
      listen(IpcEvent.callControlCommand, (payload) => {
        if (!payload || typeof payload !== "object") return;
        const record = payload as { id?: unknown; command?: CallControlCommand };
        if (typeof record.id !== "string" || !record.command) return;
        listener({ id: record.id, command: record.command });
      }),
  },
  bridge: {
    start: (request) => ipcRenderer.invoke(Ipc.bridgeStart, request),
    stop: (accountId) => ipcRenderer.invoke(Ipc.bridgeStop, accountId),
  },
  notify: {
    incoming: (notice) => ipcRenderer.invoke(Ipc.notifyIncoming, notice),
    dismiss: (callId) => ipcRenderer.invoke(Ipc.notifyDismiss, callId),
  },
  terms: {
    get: () => ipcRenderer.invoke(Ipc.termsGet),
    accept: () => ipcRenderer.invoke(Ipc.termsAccept),
  },
  system: {
    encryption: () => ipcRenderer.invoke(Ipc.encryptionStatus),
    onResume: (listener) => listen(IpcEvent.resume, () => listener()),
    onShutdown: (listener) => listen(IpcEvent.shutdown, () => listener()),
    onNotificationAction: (listener) =>
      listen(IpcEvent.notificationAction, (payload) => listener(payload as NotificationActionPayload)),
    onProvision: (listener) =>
      listen(IpcEvent.provision, (payload) => {
        if (typeof payload === "string" && payload.trim()) listener(payload);
      }),
  },
};

contextBridge.exposeInMainWorld("sipDesktop", sipDesktop);
