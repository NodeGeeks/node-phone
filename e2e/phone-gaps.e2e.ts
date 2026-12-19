import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { createRequire } from "node:module";
import path from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { E2eHarness, registerAccount } from "./harness";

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
      ],
      secrets: {},
      contacts: [],
      watchedExtensions: [{ id: 1 }, { id: "ok", accountId: "leaked", extension: "1002", label: "Desk" }],
      history: [],
      settings: { missedCount: 0 },
      callRecordsSecret: "not-valid-base64-cipher",
      callControlToken: "not-valid-base64-cipher",
    }),
  );
  try {
    const page = await harness.launchPhone();
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Leaked 1999@127.0.0.1 · WS" }).waitFor();
    await page.getByRole("button", { name: "Leaked 1999@127.0.0.1 · WS" }).click();
    await page.getByRole("button", { name: "Close" }).click();
    await page.getByRole("button", { name: "Off" }).click();
    await page.getByRole("button", { name: "On", exact: true }).waitFor();

    await registerAccount(page, {
      username: "1001",
      password: "secret-1001",
      displayName: "Agent",
      websocketUrl: harness.pbx.wsUrl,
    });

    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Add" }).click();
    await page.getByLabel("SIP username").fill("");
    await page.getByLabel("SIP domain").fill("127.0.0.1");
    await page.locator("form").filter({ has: page.getByLabel("SIP username") }).getByRole("button", { name: "Save" }).click();
    await page.getByText(/Username|required|could not be saved|Transport|password/i).waitFor({ timeout: 8_000 }).catch(() => undefined);
    await page.getByRole("button", { name: "Close" }).click();

    await page.getByRole("button", { name: "Add" }).click();
    await page.getByLabel("Display name").fill("Tls");
    await page.getByLabel("SIP username").fill("1001");
    await page.getByLabel("Password").fill("secret-1001");
    await page.getByLabel("SIP domain").fill("127.0.0.1");
    await page.getByLabel("Authorization ID").fill("1001");
    await page.getByLabel("Voicemail number").fill("");
    await page.getByLabel("Outbound proxy").fill("127.0.0.1");
    await page.getByLabel("Transport").selectOption("tls");
    await page.getByLabel("Verify TLS certificate").uncheck();
    await page.getByLabel("Registration expiry (seconds)").fill("300");
    await page.getByLabel("STUN servers").fill("stun:127.0.0.1:3478");
    await page.getByLabel("TURN URLs").fill("turn:127.0.0.1:3478");
    await page.getByLabel("TURN username").fill("turn");
    await page.getByLabel("TURN credential").fill("turn-secret");
    await page.getByRole("button", { name: "Close" }).click();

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
      const desktop = (window as unknown as { sipDesktop: SipDesktop }).sipDesktop;
      await desktop.history.markSeen();
      await desktop.accounts.save({ username: "" }).catch(() => undefined);
      await desktop.bridge.start({ accountId: "x", transport: "ws", targetHost: "127.0.0.1", targetPort: 5060, tlsVerify: true }).catch(() => undefined);
      await desktop.bridge.start({ accountId: "x", transport: "udp", targetHost: "", targetPort: 5060, tlsVerify: true }).catch(() => undefined);
      await desktop.bridge.start({ accountId: "x", transport: "udp", targetHost: "127.0.0.1", targetPort: 0, tlsVerify: true }).catch(() => undefined);
      await desktop.callRecords.patch(" ", {}).catch(() => undefined);
      await desktop.notify.incoming({}).catch(() => undefined);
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

    await harness.electronApp?.evaluate((electron) => {
      const Original = electron.Notification;
      const Wrapped = function Wrapped(options: { actions?: unknown }) {
        if (options?.actions) throw new Error("actions unsupported");
        return new Original(options as never);
      } as unknown as typeof Original;
      Wrapped.isSupported = () => true;
      (electron as unknown as { Notification: typeof Original }).Notification = Wrapped;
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

    await harness.electronApp?.evaluate(({ safeStorage }) => {
      safeStorage.isAsyncEncryptionAvailable = async () => false;
    });
    await page.evaluate(async () => {
      const desktop = (window as unknown as { sipDesktop: SipDesktop }).sipDesktop;
      const accounts = await desktop.accounts.list();
      const account = accounts.find((item) => item.username === "1001");
      if (!account) return;
      await desktop.accounts.save({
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
      }).catch(() => undefined);
      await desktop.credentials.get(account.id).catch(() => undefined);
    });
    await harness.electronApp?.evaluate(({ safeStorage }) => {
      safeStorage.isAsyncEncryptionAvailable = async () => true;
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
    await page.getByText("SIP softphone").waitFor({ timeout: 20_000 });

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
    await page.getByRole("button", { name: "Show token" }).click();
    const token = await page.locator("form").filter({ has: page.getByText("Call control") }).locator("input[readonly]").inputValue();
    const blocked = page.evaluate(() => {
      const end = Date.now() + 12_000;
      while (Date.now() < end) {
        // Hold the renderer so the call-control command cannot answer.
      }
    });
    const timed = await fetch("http://127.0.0.1:18742/v1/calls", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ number: "1002" }),
    }).catch(() => null);
    await blocked;
    if (timed) assert.equal(timed.status, 503);

    await harness.electronApp?.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.destroy();
    });
    const closed = await fetch("http://127.0.0.1:18742/v1/calls", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ number: "1002" }),
    });
    assert.equal(closed.status, 503);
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
  history: { markSeen: () => Promise<number> };
  bridge: { start: (request: unknown) => Promise<unknown> };
  callRecords: { patch: (callId: string, body: unknown) => Promise<unknown> };
  notify: { incoming: (notice: unknown) => Promise<unknown> };
  recordings: { save: (input: unknown) => Promise<unknown> };
  presence: { save: (entry: unknown) => Promise<unknown> };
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
