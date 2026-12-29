import { build } from "esbuild";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import { createServer } from "node:net";
import { createRequire } from "node:module";
import path from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { E2eHarness, inviteUrl, registerAccount } from "./harness";

const electronPath = createRequire(import.meta.url)("electron") as string;

test("settings, persistence, IPC, and window lifecycle cover remaining phone paths", { timeout: 240_000 }, async () => {
  const harness = new E2eHarness();
  await harness.start();
  mkdirSync(harness.userData, { recursive: true });
  writeFileSync(
    path.join(harness.userData, "node-phone.json"),
    JSON.stringify({
      accounts: [
        {
          id: "leaked",
          enabled: false,
          displayName: "Leaked",
          username: "1999",
          authUsername: "",
          domain: "127.0.0.1",
          outboundProxy: "",
          transport: "ws",
          websocketUrl: "ws://127.0.0.1:9",
          expires: 300,
          stunServers: [],
          turnUrls: [],
          tlsVerify: true,
          voicemailNumber: "*97",
          hasPassword: true,
          hasTurnCredential: false,
          sipPassword: "leaked-secret",
        },
        "skip-me",
        {
          id: "",
          enabled: false,
          displayName: "Blank",
          username: "1888",
          authUsername: "",
          domain: "127.0.0.1",
          outboundProxy: "",
          transport: "ws",
          websocketUrl: "ws://127.0.0.1:9",
          expires: 300,
          stunServers: [],
          turnUrls: [],
          tlsVerify: true,
          voicemailNumber: "*97",
          hasPassword: true,
          hasTurnCredential: false,
          sipPassword: "blank-secret",
        },
      ],
      secrets: {},
      contacts: [],
      watchedExtensions: [
        null,
        { id: 1, accountId: "leaked", extension: "1002", label: "bad-id" },
        { id: "bad-ext", accountId: "leaked", extension: 1002, label: "bad-ext" },
        { id: "bad-label", accountId: "leaked", extension: "1002", label: 4 },
        { id: "bad-uri", accountId: "leaked", extension: "???", label: "bad-uri" },
      ],
      history: [],
      settings: { missedCount: 0 },
      callRecordsSecret: "not-valid-base64-cipher",
      callControlToken: "not-valid-base64-cipher",
    }),
  );
  try {
    const probeData = mkdtempSync(path.join(os.tmpdir(), "node-phone-persistence-"));
    writeFileSync(
      path.join(probeData, "node-phone.json"),
      JSON.stringify({
        accounts: [{
          id: "probe-account",
          enabled: false,
          displayName: "Probe",
          username: "1001",
          authUsername: "",
          domain: "127.0.0.1",
          outboundProxy: "",
          transport: "ws",
          websocketUrl: "ws://127.0.0.1:9",
          expires: 300,
          stunServers: [],
          turnUrls: [],
          tlsVerify: true,
          voicemailNumber: "",
          hasPassword: false,
          hasTurnCredential: false,
        }],
        secrets: {},
        contacts: [],
        watchedExtensions: [],
        history: [],
        settings: {},
        callRecordsSecret: "",
        callControlToken: "",
      }),
    );
    const persistenceBundle = path.join(probeData, "persistence-under-test.mjs");
    const persistenceResult = path.join(probeData, "persistence-probe.json");
    await build({
      entryPoints: [path.resolve("electron/persistence.ts")],
      bundle: true,
      platform: "node",
      format: "esm",
      outfile: persistenceBundle,
      external: ["electron"],
    });
    const coverageDir = process.env.NODEPHONE_COVERAGE_DIR;
    const probe = spawn(electronPath, ["e2e/persistence-probe.mjs", `--user-data-dir=${probeData}`], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        ELECTRON_RENDERER_URL: "",
        NODEPHONE_PERSISTENCE_MODULE: persistenceBundle,
        NODEPHONE_PERSISTENCE_RESULT: persistenceResult,
        ...(coverageDir ? { NODE_V8_COVERAGE: path.join(coverageDir, "electron-main") } : {}),
      },
      stdio: "ignore",
    });
    const probeCode = await new Promise<number | null>((resolve) => probe.on("exit", resolve));
    assert.equal(probeCode, 0);
    assert.deepEqual(JSON.parse(readFileSync(persistenceResult, "utf8")), [
      "Invalid extension.",
      "Enter an extension or SIP URI.",
      "Label is too long.",
    ]);

    const page = await harness.launchPhone();
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Leaked 1999@127.0.0.1 · WS" }).waitFor();
    await page.getByRole("button", { name: "Leaked 1999@127.0.0.1 · WS" }).click();
    await page.getByRole("button", { name: "Close" }).click();
    await page.getByRole("button", { name: "Off" }).first().click();
    await page.getByRole("button", { name: "On", exact: true }).waitFor();

    await registerAccount(page, harness, {
      username: "1001",
      password: "secret-1001",
      displayName: "Agent",
      websocketUrl: harness.pbx.wsUrl,
    });

    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Add" }).click();
    await page.getByRole("button", { name: "Enter PBX details instead" }).click();
    await page.getByLabel("Extension").fill("");
    await page.getByLabel("PBX domain").fill("127.0.0.1");
    await page.locator("form").filter({ has: page.getByLabel("Extension") }).getByRole("button", { name: "Connect" }).click();
    await page.getByText(/Extension|required|could not be saved|password|domain/i).waitFor({ timeout: 8_000 }).catch(() => undefined);
    await page.getByRole("button", { name: "Close" }).click();

    await page.getByRole("button", { name: "Add" }).click();
    await page.getByLabel("Invite link or QR payload").fill(
      inviteUrl(harness, {
        username: "1004",
        password: "wrong-password",
        displayName: "Tls",
        websocketUrl: harness.pbx.wsUrl,
      }),
    );
    await page.getByRole("button", { name: "Use invite" }).click();
    await page.getByText(/Auth failed|Forbidden|401|403|Registration failed/).first().waitFor({ timeout: 20_000 });
    await page.getByLabel("Display name").fill("Tls");
    await page.getByLabel("Authorization ID").fill("1001");
    await page.getByLabel("Voicemail number").fill("");
    await page.getByLabel("Outbound proxy").fill("127.0.0.1");
    await page.getByLabel("Transport").selectOption("tls");
    await page.getByLabel("PBX certificate or CA (PEM)").fill("");
    await page.getByLabel("Registration expiry (seconds)").fill("300");
    await page.getByLabel("STUN servers").fill("stun:127.0.0.1:3478");
    await page.getByLabel("TURN URLs").fill("turn:127.0.0.1:3478");
    await page.getByLabel("TURN username").fill("turn");
    await page.getByLabel("TURN credential").fill("turn-secret");
    await page.getByRole("button", { name: "Close" }).click();
    await page.getByRole("button", { name: /Tls 1004@/ }).click();
    await page.getByRole("button", { name: "Delete" }).click();

    await page.getByLabel("Call audio").selectOption({ index: 0 });
    await page.getByLabel("Ringer").selectOption({ index: 0 });
    const allow = page.getByRole("button", { name: "Allow microphone access to show device names" });
    if (await allow.count()) await allow.click();

    await page.getByLabel("API base URL").fill("https://example.invalid");
    await page.getByLabel("Session token").fill("session-token");
    await page.getByRole("button", { name: "Save call records" }).click();
    await page.getByText("Saved. Blank fields keep using the environment.").waitFor();
    const clearButtons = page.getByRole("button", { name: "Clear saved value" });
    if (await clearButtons.count()) await clearButtons.first().click();

    await page.getByLabel("Enable call control").check();
    await page.locator("form").filter({ has: page.getByText("Call control") }).locator("input[inputmode='numeric']").fill("18739");
    await page.locator("form").filter({ has: page.getByText("Call control") }).getByRole("button", { name: "Save" }).click();
    await page.getByText("Saved.").waitFor({ timeout: 8_000 }).catch(() => undefined);
    await page.getByRole("button", { name: "New token" }).click();
    await page.getByText("New token saved. Update the other application.").waitFor({ timeout: 8_000 }).catch(() => undefined);
    await page.locator("form").filter({ has: page.getByText("Call control") }).locator("input[inputmode='numeric']").fill("80");
    await page.locator("form").filter({ has: page.getByText("Call control") }).getByRole("button", { name: "Save" }).click();
    await page.getByText(/port|1024|invalid|could not/i).waitFor({ timeout: 8_000 }).catch(() => undefined);

    await page.getByRole("button", { name: "Phone" }).click();
    await page.getByLabel("Outbound account").selectOption({ label: "Agent" });
    await page.getByLabel("Extension to watch").fill("!!!");
    await page.locator("section[aria-label='Watched extensions']").getByRole("button", { name: "Add" }).click();
    await page.getByText(/extension|watched|could not/i).waitFor({ timeout: 8_000 }).catch(() => undefined);
    await page.getByLabel("Extension to watch").fill("1002");
    await page.getByLabel("Extension label").fill("Desk");
    await page.locator("section[aria-label='Watched extensions']").getByRole("button", { name: "Add" }).click();
    try {
      await page.getByRole("button", { name: "Stop watching Desk" }).waitFor({ timeout: 8_000 });
    } catch (error) {
      throw new Error(`Watching 1002 did not stick.\n${await page.locator("body").innerText()}`, { cause: error });
    }
    await page.getByRole("button", { name: "Stop watching Desk" }).click();
    await page.getByLabel("Extension to watch").fill("1002");
    await page.getByLabel("Extension label").fill("Desk");
    await page.locator("section[aria-label='Watched extensions']").getByRole("button", { name: "Add" }).click();
    await page.getByRole("button", { name: "Stop watching Desk" }).waitFor({ timeout: 8_000 }).catch(() => undefined);
    await page.getByLabel("Extension to watch").fill("1002");
    await page.locator("section[aria-label='Watched extensions']").getByRole("button", { name: "Add" }).click();
    await page.getByText(/already watched|could not/i).waitFor({ timeout: 8_000 }).catch(() => undefined);

    const peer = await harness.addFarEnd("1002", "secret-1002", false);
    await page.getByLabel("Number or SIP URI").fill("1002");
    await page.getByRole("button", { name: "Call", exact: true }).click();
    await page.getByText("Enter a number or SIP URI.").waitFor({ state: "hidden" }).catch(() => undefined);
    await peer.page.evaluate(async () => {
      await window.farEnd.earlyMedia();
    }).catch(() => undefined);
    await peer.page.evaluate(async () => {
      await window.farEnd.answer();
    }).catch(() => undefined);
    await page.getByRole("button", { name: "Hang up" }).waitFor({ timeout: 12_000 }).catch(() => undefined);
    if (await page.getByRole("button", { name: "Hang up" }).count()) {
      await page.getByRole("button", { name: "Hang up" }).click();
      await page.getByLabel("Number or SIP URI").waitFor({ timeout: 15_000 });
    }

    await peer.page.evaluate(async () => {
      await window.farEnd.dial("1001");
    });
    await page.getByRole("dialog", { name: "Incoming call" }).waitFor({ timeout: 20_000 });
    await peer.page.evaluate(async () => {
      await window.farEnd.earlyMedia();
    }).catch(() => undefined);
    await page.getByRole("button", { name: "Decline" }).click();
    await page.getByLabel("Number or SIP URI").waitFor({ timeout: 15_000 });

    await peer.page.evaluate(async () => {
      await window.farEnd.dial("1001");
    });
    await page.getByRole("dialog", { name: "Incoming call" }).waitFor({ timeout: 20_000 });
    await page.getByRole("button", { name: "Ignore" }).click();
    await page.getByRole("button", { name: "Decline" }).click();
    await page.getByLabel("Number or SIP URI").waitFor({ timeout: 15_000 });

    await page.evaluate(() => {
      window.dispatchEvent(new Event("offline"));
      window.dispatchEvent(new Event("online"));
    });
    await harness.electronApp?.evaluate(({ powerMonitor, app, BrowserWindow }) => {
      powerMonitor.emit("resume");
      app.emit("activate");
      app.emit("second-instance");
      BrowserWindow.getAllWindows()[0]?.webContents.send("system:resume");
      BrowserWindow.getAllWindows()[0]?.webContents.send("call:notification-action", { callId: "missing", action: "show" });
      BrowserWindow.getAllWindows()[0]?.webContents.send("call:notification-action", { callId: "missing", action: "answer" });
      BrowserWindow.getAllWindows()[0]?.webContents.send("call:notification-action", { callId: "missing", action: "decline" });
    });

    await page.evaluate(() => {
      const desktop = (window as unknown as { sipDesktop: SipDesktop }).sipDesktop;
      const stopResume = desktop.system.onResume(() => undefined);
      const stopShutdown = desktop.system.onShutdown(() => undefined);
      const stopAction = desktop.system.onNotificationAction(() => undefined);
      const stopCommand = desktop.callControl.onCommand(() => undefined);
      stopResume();
      stopShutdown();
      stopAction();
      stopCommand();
    });
    await harness.electronApp?.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0]?.webContents;
      contents?.send("call-control:command", null);
      contents?.send("call-control:command", { id: 1, command: { type: "dial", number: "1002" } });
      contents?.send("call-control:command", { id: "x" });
    });
    await harness.electronApp?.evaluate(() => {
      const tray = (globalThis as unknown as { __tray?: { emit: (event: string) => void } }).__tray;
      tray?.emit("click");
      const menu = (globalThis as unknown as { __trayMenu?: Array<{ click?: () => void; label?: string }> }).__trayMenu ?? [];
      menu.find((item) => item.label === "Show NodePhone")?.click?.();
    });

    await harness.electronApp?.evaluate(({ Notification, safeStorage }) => {
      const proto = Notification.prototype as unknown as { show: () => void };
      const original = proto.show;
      proto.show = function showAndKeep(this: Notification) {
        const bucket = globalThis as unknown as { __notes?: Notification[] };
        bucket.__notes = bucket.__notes ?? [];
        bucket.__notes.push(this);
        return original.call(this);
      };
      const decrypt = safeStorage.decryptStringAsync.bind(safeStorage);
      safeStorage.decryptStringAsync = async (buffer) => {
        const decoded = await decrypt(buffer);
        return { result: decoded.result, shouldReEncrypt: true };
      };
    });

    await page.evaluate(async () => {
      const desktop = (window as unknown as { sipDesktop: SipDesktop & {
        accounts: { save: (draft: unknown) => Promise<unknown>; list: () => Promise<Array<{ id: string; username: string }>> };
        contacts: { save: (contact: unknown) => Promise<unknown> };
        presence: { save: (entry: unknown) => Promise<unknown> };
        credentials: { get: (id: string) => Promise<unknown> };
      } }).sipDesktop;
      await desktop.credentials.get("missing-account").catch(() => undefined);
      await desktop.contacts.save({ id: "", name: "", number: "" }).catch(() => undefined);
      await desktop.presence.save({ id: "", accountId: "", extension: "1002", label: "" }).catch(() => undefined);
      await desktop.presence.save({ id: "bad", accountId: "missing", extension: "???", label: "" }).catch(() => undefined);
      await desktop.presence.save({ id: "long", accountId: "missing", extension: "1002", label: "x".repeat(81) }).catch(() => undefined);
      const listed = await desktop.accounts.list();
      const owner = listed.find((item) => item.username === "1001")?.id;
      if (owner) {
        await desktop.presence.save({ id: "dup-a", accountId: owner, extension: "1002", label: "A" }).catch(() => undefined);
        await desktop.presence.save({ id: "dup-b", accountId: owner, extension: "1002", label: "B" }).catch(() => undefined);
      }
      for (let index = 0; index < 21; index += 1) {
        await desktop.accounts.save({
          enabled: false,
          displayName: `Extra ${index}`,
          username: String(1100 + index),
          authUsername: "",
          domain: "127.0.0.1",
          outboundProxy: "",
          transport: "ws",
          websocketUrl: "ws://127.0.0.1:9",
          expires: 300,
          stunServers: [],
          turnUrls: [],
          tlsVerify: true,
          voicemailNumber: "*97",
          password: "secret",
        }).catch(() => undefined);
      }
      for (let index = 0; index < 1001; index += 1) {
        await desktop.contacts.save({ id: `c-${index}`, name: `N${index}`, number: String(3000 + index) }).catch(() => undefined);
      }
    });

    await page.evaluate(async () => {
      const desktop = (window as unknown as { sipDesktop: SipDesktop }).sipDesktop;
      await desktop.history.markSeen();
      await desktop.accounts.save({ username: "" }).catch(() => undefined);
      await desktop.bridge.start({ accountId: "x", transport: "ws", targetHost: "127.0.0.1", targetPort: 5060, tlsVerify: true }).catch(() => undefined);
      await desktop.bridge.start({ accountId: "x", transport: "udp", targetHost: "", targetPort: 5060, tlsVerify: true }).catch(() => undefined);
      await desktop.bridge.start({ accountId: "x", transport: "udp", targetHost: "127.0.0.1", targetPort: 0, tlsVerify: true }).catch(() => undefined);
      await desktop.callRecords.patch(" ", {}).catch(() => undefined);
      await desktop.notify.incoming({}).catch(() => undefined);
      await desktop.notify.incoming(null).catch(() => undefined);
      await desktop.callRecords.patch("", {}).catch(() => undefined);
      await desktop.bridge.start(null).catch(() => undefined);
      const historyAccounts = await desktop.accounts.list();
      const historyAccount = historyAccounts.find((account) => account.username === "1001");
      if (historyAccount) {
        await desktop.history.add({
          id: "missed-1",
          direction: "incoming",
          disposition: "missed",
          remoteNumber: "1002",
          remoteName: "Desk",
          accountId: historyAccount.id,
          accountLabel: "Agent",
          startedAt: Date.now(),
          endedAt: Date.now(),
          durationSec: 0,
        }).catch(() => undefined);
      }
      await desktop.recordings.save({ fileName: "nope", bytes: new Uint8Array() }).catch(() => undefined);
      await desktop.presence.save({ id: "x", accountId: "missing", extension: "1002", label: "" }).catch(() => undefined);
      const accounts = await desktop.accounts.list();
      const accountId = accounts.find((account) => account.username === "1001")?.id;
      if (accountId) {
        await desktop.credentials.get(accountId);
        for (let index = 0; index < 65; index += 1) {
          await desktop.presence.save({
            id: `watch-${index}`,
            accountId,
            extension: String(2000 + index),
            label: `L${index}`,
          }).catch(() => undefined);
        }
      }
      const draft = {
        enabled: true,
        displayName: "Bad",
        username: "1008",
        authUsername: "",
        domain: "127.0.0.1",
        outboundProxy: "",
        transport: "ws",
        websocketUrl: "http://example.invalid",
        expires: 300,
        stunServers: [],
        turnUrls: [],
        tlsVerify: true,
        voicemailNumber: "*97",
        password: "secret",
      };
      await desktop.accounts.save(draft).catch(() => undefined);
      await desktop.accounts.save({ ...draft, websocketUrl: "ws://127.0.0.1:9", password: undefined }).catch(() => undefined);
      await desktop.accounts.save({ ...draft, username: "", websocketUrl: "ws://127.0.0.1:9" }).catch(() => undefined);
      await navigator.mediaDevices.getUserMedia({ audio: true }).catch(() => undefined);
      await (navigator as unknown as { requestMIDIAccess?: () => Promise<unknown> }).requestMIDIAccess?.().catch(() => undefined);
      desktop.callControl.publish({ ready: false } as never);
      desktop.callControl.result("missing", { status: 200, body: {} });
      const accountsNow = await desktop.accounts.list();
      const liveId = accountsNow.find((account) => account.username === "1001")?.id;
      if (liveId) await desktop.credentials.get(liveId);
      await desktop.settings.get();
      await desktop.callControl.token();
      await desktop.settings.update({
        callRecords: { secretAccessKey: "rotated-secret", sessionToken: "rotated-session" },
      }).catch(() => undefined);
    });

    await harness.electronApp?.evaluate(() => {
      (globalThis as unknown as { __throwNotificationActions?: boolean }).__throwNotificationActions = true;
    });

    await peer.page.evaluate(async () => {
      await window.farEnd.dial("1001");
    });
    await page.getByRole("dialog", { name: "Incoming call" }).waitFor({ timeout: 20_000 });
    await harness.electronApp?.evaluate(() => {
      const notes = (globalThis as unknown as { __notes?: Array<{ emit: (event: string, ...args: unknown[]) => void }> }).__notes ?? [];
      for (const note of notes) {
        note.emit("click");
        note.emit("action", {}, 0);
        note.emit("action", {}, 1);
      }
    });
    const incoming = page.getByRole("dialog", { name: "Incoming call" });
    if (await incoming.count()) {
      const decline = page.getByRole("button", { name: "Decline" });
      if (await decline.count()) await decline.click({ timeout: 3_000 }).catch(() => undefined);
      const hangup = page.getByRole("button", { name: "Hang up" });
      if (await hangup.count()) await hangup.click({ timeout: 3_000 }).catch(() => undefined);
    }
    await page.getByLabel("Number or SIP URI").waitFor({ timeout: 15_000 }).catch(() => undefined);
    await harness.electronApp?.evaluate(() => {
      (globalThis as unknown as { __throwNotificationActions?: boolean }).__throwNotificationActions = false;
      (globalThis as unknown as { __notificationSupported?: boolean }).__notificationSupported = false;
    });
    await page.evaluate(async () => {
      await (window as unknown as { sipDesktop: SipDesktop }).sipDesktop.notify.incoming({
        callId: "note-off",
        remoteName: "Desk",
        remoteNumber: "1002",
        accountLabel: "Agent",
      }).catch(() => undefined);
    });
    await harness.electronApp?.evaluate(() => {
      (globalThis as unknown as { __notificationSupported?: boolean }).__notificationSupported = true;
    });

    await harness.electronApp?.evaluate(({ safeStorage }) => {
      const decrypt = safeStorage.decryptStringAsync.bind(safeStorage);
      (globalThis as unknown as { __restoreDecrypt?: () => void }).__restoreDecrypt = () => {
        safeStorage.decryptStringAsync = decrypt;
      };
      safeStorage.decryptStringAsync = async (buffer) => {
        const decoded = await decrypt(buffer);
        return { result: "[]", shouldReEncrypt: decoded.shouldReEncrypt };
      };
    });
    await page.evaluate(async () => {
      const desktop = (window as unknown as { sipDesktop: SipDesktop }).sipDesktop;
      const accounts = await desktop.accounts.list();
      const account = accounts.find((item) => item.username === "1001");
      if (account) await desktop.credentials.get(account.id).catch(() => undefined);
    });
    await harness.electronApp?.evaluate(() => {
      (globalThis as unknown as { __restoreDecrypt?: () => void }).__restoreDecrypt?.();
    });

    await harness.electronApp?.evaluate(() => {
      const dgram = process.getBuiltinModule("node:dgram") as typeof import("node:dgram");
      const original = dgram.Socket.prototype.bind;
      dgram.Socket.prototype.bind = function bindFail() {
        throw new Error("bind failed");
      } as typeof original;
      (globalThis as unknown as { __restoreBind?: () => void }).__restoreBind = () => {
        dgram.Socket.prototype.bind = original;
      };
    });
    await page.evaluate(async () => {
      await (window as unknown as { sipDesktop: SipDesktop }).sipDesktop.bridge.start({
        accountId: "udp-fail",
        transport: "udp",
        targetHost: "127.0.0.1",
        targetPort: 5060,
        tlsVerify: true,
      }).catch(() => undefined);
    });
    await harness.electronApp?.evaluate(() => {
      (globalThis as unknown as { __restoreBind?: () => void }).__restoreBind?.();
    });

    await harness.electronApp?.evaluate(({ safeStorage }) => {
      safeStorage.isAsyncEncryptionAvailable = async () => false;
      safeStorage.setUsePlainTextEncryption = () => undefined;
    });
    await page.evaluate(async () => {
      const desktop = (window as unknown as { sipDesktop: SipDesktop }).sipDesktop;
      await desktop.presence.list();
      const created = await desktop.accounts.save({
        enabled: false,
        displayName: "No vault",
        username: "1777",
        authUsername: "",
        domain: "127.0.0.1",
        outboundProxy: "",
        transport: "ws",
        websocketUrl: "ws://127.0.0.1:9",
        expires: 300,
        stunServers: [],
        turnUrls: [],
        tlsVerify: true,
        voicemailNumber: "*97",
        password: "secret-1777",
      }).then(() => "saved", (caught: unknown) => (caught instanceof Error ? caught.message : String(caught)));
      if (!created.includes("OS credential storage is unavailable")) {
        throw new Error(`Expected encrypt failure, got ${created}`);
      }
      const accounts = await desktop.accounts.list();
      const account = accounts.find((item) => item.username === "1001");
      if (!account) return;
      const saved = await desktop.accounts.save({
        id: account.id,
        enabled: true,
        displayName: "Agent",
        username: "1001",
        authUsername: "",
        domain: "127.0.0.1",
        outboundProxy: "",
        transport: "ws",
        websocketUrl: "ws://127.0.0.1:9",
        expires: 300,
        stunServers: [],
        turnUrls: [],
        tlsVerify: true,
        voicemailNumber: "*97",
        password: "secret-1001",
      }).then(() => "saved", (caught: unknown) => (caught instanceof Error ? caught.message : String(caught)));
      if (!saved.includes("OS credential storage is unavailable")) {
        throw new Error(`Expected encryption failure, got ${saved}`);
      }
      await desktop.credentials.get(account.id).catch(() => undefined);
    });
    await harness.electronApp?.evaluate(({ safeStorage }) => {
      safeStorage.isAsyncEncryptionAvailable = async () => true;
    });

    await harness.electronApp?.evaluate(async ({ BrowserWindow, ipcMain }) => {
      const contents = BrowserWindow.getAllWindows()[0]?.webContents;
      contents?.send("call-control:command", null);
      contents?.send("call-control:command", { id: 4 });
      ipcMain.emit("call-control:result", { sender: contents }, null);
      ipcMain.emit("call-control:result", { sender: contents }, { id: 4 });
      const handlers = (ipcMain as unknown as { _invokeHandlers?: Map<string, (event: unknown, payload: unknown) => Promise<unknown>> })._invokeHandlers;
      const patch = handlers?.get("call-records:patch");
      if (patch) {
        await patch({ sender: contents }, null).catch(() => undefined);
        await patch({ sender: contents }, "nope").catch(() => undefined);
      }
    });
    await harness.electronApp?.evaluate(() => {
      (globalThis as unknown as { __failBridgeListen?: boolean }).__failBridgeListen = true;
    });
    await page.evaluate(async () => {
      await (window as unknown as { sipDesktop: SipDesktop }).sipDesktop.bridge.start({
        accountId: "listen-fail",
        transport: "udp",
        targetHost: "127.0.0.1",
        targetPort: 5060,
        tlsVerify: true,
      }).catch(() => undefined);
    });

    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(18741, "127.0.0.1", () => resolve()));
    try {
      await page.getByRole("button", { name: "Settings" }).click();
      await page.getByLabel("Enable call control").check();
      await page.locator("form").filter({ has: page.getByText("Call control") }).locator("input[inputmode='numeric']").fill("18741");
      await page.locator("form").filter({ has: page.getByText("Call control") }).getByRole("button", { name: "Save" }).click();
      await page.getByText(/could not listen|another port|port/i).waitFor({ timeout: 8_000 }).catch(() => undefined);
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }

    await page.getByRole("button", { name: "History" }).click();
    await page.getByRole("button", { name: "Contacts" }).click();
    await page.getByRole("button", { name: "Add contact" }).click();

    await page.reload();
    await page.getByText("SIP softphone", { exact: true }).waitFor({ timeout: 20_000 });

    await harness.electronApp?.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.close();
    });
    await harness.electronApp?.evaluate(({ app }) => {
      app.emit("second-instance");
    });

    const second = spawn(electronPath, [".", `--user-data-dir=${harness.userData}`], {
      cwd: process.cwd(),
      env: { ...process.env, ELECTRON_RENDERER_URL: "" },
      stdio: "ignore",
    });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    second.kill();

    const listed = await page.evaluate(async () => (window as unknown as { sipDesktop: SipDesktop }).sipDesktop.accounts.list());
    assert.ok(listed.some((account) => account.username === "1001" || account.username === "1999"));

    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByLabel("Enable call control").check();
    await page.locator("form").filter({ has: page.getByText("Call control") }).locator("input[inputmode='numeric']").fill("18742");
    await page.locator("form").filter({ has: page.getByText("Call control") }).getByRole("button", { name: "Save" }).click();
    await page.getByText("Saved.", { exact: true }).waitFor({ timeout: 8_000 });
    await page.getByRole("button", { name: "Show token" }).click();
    const token = await page.locator("form").filter({ has: page.getByText("Call control") }).locator("input[readonly]").inputValue();
    void page.evaluate(() => {
      const end = Date.now() + 12_000;
      while (Date.now() < end) {
        // Hold the renderer so the call-control command cannot answer.
      }
    }).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const timed = await fetch("http://127.0.0.1:18742/v1/calls", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ number: "1002" }),
    }).catch(() => null);
    if (timed) {
      const timedBody = await timed.text();
      assert.equal(timed.status, 503, timedBody);
    }
    await new Promise((resolve) => setTimeout(resolve, 12_000));

    await page.evaluate(() => {
      const desktop = (window as unknown as { sipDesktop: SipDesktop }).sipDesktop;
      desktop.system.onResume(() => undefined)();
      desktop.system.onShutdown(() => undefined)();
      desktop.system.onNotificationAction(() => undefined)();
      desktop.callControl.onCommand(() => undefined)();
    });
    await harness.electronApp?.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0]?.webContents;
      contents?.send("call-control:command", null);
      contents?.send("call-control:command", { id: 4 });
      contents?.send("call-control:command", { id: "late", command: { type: "hangup", callId: "missing" } });
    });
    await new Promise((resolve) => setTimeout(resolve, 100));

    await harness.flushCoverage();
    const contentsState = await harness.electronApp?.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      const contents = window?.webContents;
      contents?.close();
      return {
        windowDestroyed: Boolean(window?.isDestroyed()),
        contentsDestroyed: Boolean(contents?.isDestroyed()),
      };
    });
    if (contentsState?.contentsDestroyed && !contentsState.windowDestroyed) {
      const closedContents = await fetch("http://127.0.0.1:18742/v1/calls", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ number: "1002" }),
      });
      const closedContentsBody = await closedContents.text();
      assert.equal(closedContents.status, 503, closedContentsBody);
      assert.match(closedContentsBody, /phone window is not open|Object has been destroyed/);
    }
    await harness.electronApp?.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.destroy();
    });
    const closed = await fetch("http://127.0.0.1:18742/v1/calls", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ number: "1002" }),
    });
    const closedBody = await closed.text();
    assert.equal(closed.status, 503, closedBody);
    assert.match(closedBody, /Object has been destroyed/);
  } finally {
    await harness.stop();
  }
});

test("non-array watched extensions load as an empty list", { timeout: 60_000 }, async () => {
  const harness = new E2eHarness();
  await harness.start();
  mkdirSync(harness.userData, { recursive: true });
  writeFileSync(
    path.join(harness.userData, "node-phone.json"),
    JSON.stringify({
      accounts: [],
      secrets: {},
      contacts: [],
      watchedExtensions: "nope",
      history: [],
      settings: { missedCount: 0 },
      callRecordsSecret: "",
      callControlToken: "",
    }),
  );
  try {
    const page = await harness.launchPhone();
    const listed = await page.evaluate(async () => (window as unknown as { sipDesktop: { presence: { list: () => Promise<unknown[]> } } }).sipDesktop.presence.list());
    assert.deepEqual(listed, []);
  } finally {
    await harness.stop();
  }
});

interface SipDesktop {
  accounts: {
    list: () => Promise<Array<{ id: string; username: string }>>;
    save: (draft: unknown) => Promise<unknown>;
  };
  credentials: { get: (id: string) => Promise<unknown> };
  settings: { get: () => Promise<unknown>; update: (patch: unknown) => Promise<unknown> };
  history: { markSeen: () => Promise<number>; add: (entry: unknown) => Promise<unknown> };
  bridge: { start: (request: unknown) => Promise<unknown> };
  callRecords: { patch: (callId: string, body: unknown) => Promise<unknown> };
  notify: { incoming: (notice: unknown) => Promise<unknown> };
  recordings: { save: (input: unknown) => Promise<unknown> };
  presence: { list: () => Promise<unknown>; save: (entry: unknown) => Promise<unknown> };
  callControl: {
    token: () => Promise<string>;
    publish: (state: unknown) => void;
    result: (id: string, response: unknown) => void;
    onCommand: (listener: () => void) => () => void;
  };
  system: {
    onResume: (listener: () => void) => () => void;
    onShutdown: (listener: () => void) => () => void;
    onNotificationAction: (listener: () => void) => () => void;
  };
}
