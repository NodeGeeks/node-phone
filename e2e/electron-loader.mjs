import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

export async function resolve(specifier, context, nextResolve) {
  if (specifier === "electron") {
    return { url: "nodephone:electron", shortCircuit: true };
  }
  if (specifier === "node:fs" || specifier === "fs") {
    return { url: "nodephone:fs", shortCircuit: true };
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url === "nodephone:electron") {
    return { format: "module", shortCircuit: true, source: electronSource() };
  }
  if (url === "nodephone:fs") {
    return { format: "module", shortCircuit: true, source: fsSource() };
  }
  return nextLoad(url, context);
}

function electronSource() {
  const names = [
    "BrowserWindow",
    "Menu",
    "Tray",
    "app",
    "ipcMain",
    "nativeImage",
    "powerMonitor",
    "safeStorage",
    "session",
    "dialog",
    "shell",
    "clipboard",
    "nativeTheme",
    "screen",
    "systemPreferences",
    "webContents",
    "protocol",
    "net",
    "globalShortcut",
    "ipcRenderer",
    "contextBridge",
    "crashReporter",
    "desktopCapturer",
    "MessageChannelMain",
    "Notification",
  ];
  const lines = [
    'import { createRequire } from "node:module";',
    `const require = createRequire(${JSON.stringify(import.meta.url)});`,
    'const electron = require("electron");',
    "class Notification extends electron.Notification {",
    "  constructor(options) {",
    "    if (globalThis.__throwNotificationActions && options && options.actions) {",
    '      throw new Error("actions unsupported");',
    "    }",
    "    super(options);",
    "  }",
    "  static isSupported() {",
    "    if (globalThis.__notificationSupported === false) return false;",
    "    return electron.Notification.isSupported();",
    "  }",
    "}",
    "export { Notification };",
    "export default electron;",
  ];
  for (const name of names) {
    if (name === "Notification") continue;
    lines.push(`export const ${name} = electron[${JSON.stringify(name)}];`);
  }
  return lines.join("\n");
}

function fsSource() {
  const fs = require("node:fs");
  const names = Object.keys(fs).filter((name) => name !== "default" && name !== "existsSync");
  const lines = [
    'import { createRequire } from "node:module";',
    `const require = createRequire(${JSON.stringify(import.meta.url)});`,
    'const fs = require("node:fs");',
    "export function existsSync(candidate) {",
    '  if (globalThis.__missingPreload && String(candidate).includes("preload")) return false;',
    "  return fs.existsSync(candidate);",
    "}",
    "export default fs;",
  ];
  for (const name of names) {
    if (!/^[A-Za-z_$][\w$]*$/.test(name)) continue;
    lines.push(`export const ${name} = fs[${JSON.stringify(name)}];`);
  }
  return lines.join("\n");
}
