export const Ipc = {
  accountsList: "accounts:list",
  accountsSave: "accounts:save",
  accountsRemove: "accounts:remove",
  credentialsGet: "credentials:get",
  contactsList: "contacts:list",
  contactsSave: "contacts:save",
  contactsRemove: "contacts:remove",
  historyList: "history:list",
  historyAdd: "history:add",
  historyClear: "history:clear",
  historyMarkSeen: "history:mark-seen",
  settingsGet: "settings:get",
  settingsUpdate: "settings:update",
  bridgeStart: "bridge:start",
  bridgeStop: "bridge:stop",
  notifyIncoming: "notify:incoming",
  notifyDismiss: "notify:dismiss",
  encryptionStatus: "system:encryption",
  callRecordsCreate: "call-records:create",
  callRecordsPatch: "call-records:patch",
} as const;

export const IpcEvent = {
  resume: "system:resume",
  shutdown: "system:shutdown",
  notificationAction: "call:notification-action",
} as const;
