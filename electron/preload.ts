import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type { SipDesktopApi } from "../shared/desktop-api";
import { Ipc, IpcEvent } from "../shared/ipc";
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
  },
  credentials: {
    get: (accountId) => ipcRenderer.invoke(Ipc.credentialsGet, accountId),
  },
  contacts: {
    list: () => ipcRenderer.invoke(Ipc.contactsList),
    save: (contact) => ipcRenderer.invoke(Ipc.contactsSave, contact),
    remove: (id) => ipcRenderer.invoke(Ipc.contactsRemove, id),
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
  bridge: {
    start: (request) => ipcRenderer.invoke(Ipc.bridgeStart, request),
    stop: (accountId) => ipcRenderer.invoke(Ipc.bridgeStop, accountId),
  },
  notify: {
    incoming: (notice) => ipcRenderer.invoke(Ipc.notifyIncoming, notice),
    dismiss: (callId) => ipcRenderer.invoke(Ipc.notifyDismiss, callId),
  },
  system: {
    encryption: () => ipcRenderer.invoke(Ipc.encryptionStatus),
    onResume: (listener) => listen(IpcEvent.resume, () => listener()),
    onShutdown: (listener) => listen(IpcEvent.shutdown, () => listener()),
    onNotificationAction: (listener) =>
      listen(IpcEvent.notificationAction, (payload) => listener(payload as NotificationActionPayload)),
  },
};

contextBridge.exposeInMainWorld("sipDesktop", sipDesktop);
