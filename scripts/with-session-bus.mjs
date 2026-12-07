import { spawn } from "node:child_process";
import { existsSync, mkdirSync, unlinkSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { clearTimeout, setTimeout } from "node:timers";

// Chromium aborts if libdbus runs `dbus-launch` (it closes file descriptors the
// sandbox owns: "Crashing due to FD ownership violation"). Desktops that have
// no session bus export DBUS_SESSION_BUS_ADDRESS=autolaunch:, which is exactly
// that path. The window is created with show:false and never reaches
// ready-to-show because the process dies first. Start our own bus instead.

const command = process.argv.slice(2);
if (command.length === 0) {
  process.stderr.write("usage: with-session-bus.mjs <command> [args...]\n");
  process.exit(1);
}

const env = { ...process.env };
const daemon = await ensureSessionBus(env);
const child = spawn(command[0], command.slice(1), { stdio: "inherit", env });

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    if (child.exitCode === null && child.signalCode === null) child.kill(signal);
  });
}

child.on("exit", (code, signal) => {
  if (daemon && daemon.exitCode === null && daemon.signalCode === null) daemon.kill();
  process.exit(code ?? (signal ? 1 : 0));
});

async function ensureSessionBus(target) {
  if (await usable(target.DBUS_SESSION_BUS_ADDRESS)) return null;
  const directory = path.join(os.tmpdir(), `node-phone-bus-${process.getuid?.() ?? "user"}`);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const socketPath = path.join(directory, "bus");
  if (await connectable(socketPath)) {
    target.DBUS_SESSION_BUS_ADDRESS = `unix:path=${socketPath}`;
    return null;
  }
  if (existsSync(socketPath)) {
    try {
      unlinkSync(socketPath);
    } catch {
      // A live socket that refused once will fail the bind below; fall through.
    }
  }
  let started;
  try {
    started = spawn(
      "dbus-daemon",
      ["--session", "--nofork", "--print-address=1", `--address=unix:path=${socketPath}`],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
  } catch {
    clearAutolaunch(target);
    return null;
  }
  try {
    const address = await readAddress(started);
    target.DBUS_SESSION_BUS_ADDRESS = address;
    return started;
  } catch {
    if (started.exitCode === null && started.signalCode === null) started.kill();
    clearAutolaunch(target);
    return null;
  }
}

function clearAutolaunch(target) {
  const address = target.DBUS_SESSION_BUS_ADDRESS ?? "";
  if (address === "" || address.startsWith("autolaunch:")) delete target.DBUS_SESSION_BUS_ADDRESS;
}

async function usable(address) {
  if (!address || address.startsWith("autolaunch:")) return false;
  const socketPath = unixPath(address);
  if (socketPath) return connectable(socketPath);
  return address.startsWith("unix:abstract=") || address.startsWith("tcp:");
}

function unixPath(address) {
  const match = /(?:^|,)unix:path=([^,]+)/.exec(address);
  return match ? decodeURIComponent(match[1]) : "";
}

function connectable(socketPath) {
  return new Promise((resolve) => {
    if (!existsSync(socketPath)) {
      resolve(false);
      return;
    }
    const socket = net.createConnection(socketPath);
    const finish = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(300, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

function readAddress(child) {
  return new Promise((resolve, reject) => {
    let data = "";
    const timer = setTimeout(() => reject(new Error("dbus-daemon did not print an address")), 2000);
    const fail = (error) => {
      clearTimeout(timer);
      reject(error);
    };
    child.once("error", fail);
    child.once("exit", (code) => fail(new Error(`dbus-daemon exited ${code}`)));
    child.stdout.on("data", (chunk) => {
      data += chunk.toString();
      const line = data.split("\n")[0]?.trim();
      if (!line) return;
      clearTimeout(timer);
      resolve(line);
    });
  });
}
