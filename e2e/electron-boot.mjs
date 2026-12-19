import { register } from "node:module";
import net from "node:net";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

register(pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "electron-loader.mjs")).href);

const electron = await import("electron");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
if (process.env.NODEPHONE_MISSING_PRELOAD === "1") globalThis.__missingPreload = true;

const Tray = electron.Tray ?? electron.default?.Tray;
const Menu = electron.Menu ?? electron.default?.Menu;
const trayOn = Tray.prototype.on;
electron.Tray.prototype.on = function on(event, listener) {
  globalThis.__tray = this;
  return trayOn.call(this, event, listener);
};

const buildFromTemplate = Menu.buildFromTemplate.bind(Menu);
Menu.buildFromTemplate = (template) => {
  globalThis.__trayMenu = template;
  return buildFromTemplate(template);
};

const originalListen = net.Server.prototype.listen;
net.Server.prototype.listen = function listen(...args) {
  if (globalThis.__failBridgeListen) {
    globalThis.__failBridgeListen = false;
    process.nextTick(() => this.emit("error", new Error("listen failed")));
    return this;
  }
  return originalListen.apply(this, args);
};

await import(pathToFileURL(path.join(root, "out/main/main.js")).href);
