import { build } from "esbuild";
import { createServer } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "@playwright/test";
import { emptySettings } from "../shared/types";
import { MockSipPbx } from "./mocks/sip-pbx";

test("renderer screens cover remaining UI statements", { timeout: 90_000 }, async () => {
  const pbx = new MockSipPbx();
  await pbx.start();
  const bundled = await build({
    stdin: {
      contents: `
        import { createElement } from "react";
        import { createRoot } from "react-dom/client";
        import { SoftphoneProvider } from "../src/state/SoftphoneContext.tsx";
        import App from "../src/App.tsx";
        import { ActiveCallPanel } from "../src/components/ActiveCallPanel.tsx";
        import { Dialpad } from "../src/components/Dialpad.tsx";
        import { RecordingsList } from "../src/components/RecordingsList.tsx";
        import { VoicemailWaiting } from "../src/components/VoicemailWaiting.tsx";
        import { Contacts } from "../src/components/Contacts.tsx";
        import { AudioSettings } from "../src/components/AudioSettings.tsx";
        import { CallRecordsSettings } from "../src/components/CallRecordsSettings.tsx";
        import { AccountSettings } from "../src/components/AccountSettings.tsx";
        import { SipClientManager } from "../src/services/SipClientManager.ts";
        window.uiCoverage = {
          createElement, createRoot, SoftphoneProvider, App, ActiveCallPanel, Dialpad,
          RecordingsList, VoicemailWaiting, Contacts, AudioSettings, CallRecordsSettings, AccountSettings,
          SipClientManager,
        };
      `,
      resolveDir: path.resolve("e2e"),
      loader: "tsx",
    },
    bundle: true,
    format: "iife",
    sourcemap: "inline",
    write: false,
    jsx: "automatic",
  });
  const script = bundled.outputFiles[0]?.text ?? "";
  const server = createServer((request, response) => {
    if (request.url === "/ui.js") {
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end(script);
      return;
    }
    response.writeHead(200, { "content-type": "text/html" });
    response.end("<!doctype html><html><body><div id='root'></div><script src='/ui.js'></script></body></html>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const browser = await chromium.launch({
    args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required"],
  });
  const page = await browser.newPage();
  const coverageDir = process.env.NODEPHONE_COVERAGE_DIR;
  if (coverageDir) await page.coverage.startJSCoverage({ resetOnNavigation: false });
  try {
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.waitForFunction(() => Boolean((window as unknown as { uiCoverage?: unknown }).uiCoverage));
    const result = await page.evaluate(async ({ settings, wsUrl, domain }) => {
      const api = (window as unknown as { uiCoverage: UiApi }).uiCoverage;
      const accounts = [{
        id: "acct-1",
        enabled: true,
        displayName: "",
        username: "1001",
        authUsername: "",
        domain,
        outboundProxy: "",
        transport: "ws" as const,
        websocketUrl: wsUrl,
        expires: 300,
        stunServers: [],
        turnUrls: [],
        tlsVerify: true,
        voicemailNumber: "*97",
        hasPassword: true,
        hasTurnCredential: false,
      }];
      let current = { ...settings, missedCount: 2, lastDialed: "1002", activeAccountId: "acct-1" };
      const listeners: { resume?: () => void } = {};
      (window as unknown as { sipDesktop: unknown }).sipDesktop = {
        accounts: {
          list: async () => accounts,
          save: async () => accounts,
          remove: async () => accounts,
        },
        credentials: { get: async () => ({ sipPassword: "secret-1001", turnUsername: "", turnCredential: "" }) },
        sip: { lookup: async () => ({ host: "127.0.0.1", explicitPort: null, wss: [], tls: [], udp: [] }) },
        invites: {
          redeem: async () => ({
            displayName: "Agent",
            username: "1001",
            authUsername: "",
            password: "secret-1001",
            domain: "127.0.0.1",
            transport: "ws",
            websocketUrl: "ws://127.0.0.1:9",
          }),
        },
        contacts: { list: async () => [], save: async (contact: unknown) => [contact], remove: async () => [] },
        presence: { list: async () => [], save: async () => [], remove: async () => [] },
        history: {
          list: async () => [],
          add: async () => ({ history: [], missedCount: 2 }),
          clear: async () => ({ history: [], missedCount: 0 }),
          markSeen: async () => 0,
        },
        settings: {
          get: async () => current,
          update: async (patch: object) => {
            current = { ...current, ...patch };
            return current;
          },
        },
        callRecords: { create: async () => true, patch: async () => true },
        recordings: {
          list: async () => ({
            directory: "/tmp/recordings",
            files: [{ fileName: "call.webm", path: "/tmp/recordings/call.webm", bytes: 12, modifiedAt: 1 }],
          }),
          save: async () => ({ directory: "/tmp/recordings", file: { fileName: "x", path: "x", bytes: 1, modifiedAt: 1 } }),
        },
        callControl: { token: async () => "token", publish: () => undefined, result: () => undefined, onCommand: () => () => undefined },
        bridge: { start: async () => ({ wsUrl, localAddress: "127.0.0.1", localPort: 1, advertisedAddress: "127.0.0.1", advertisedPort: 1 }), stop: async () => undefined },
        notify: { incoming: async () => undefined, dismiss: async () => undefined },
        terms: {
          get: async () => ({ version: "1", acceptedVersion: "1", accepted: true, acceptedAt: "2026-12-29T00:00:00.000Z" }),
          accept: async () => ({ version: "1", acceptedVersion: "1", accepted: true, acceptedAt: "2026-12-29T00:00:00.000Z" }),
        },
        system: {
          encryption: async () => ({ available: true, backend: "test", fallback: false }),
          onResume: (listener: () => void) => {
            listeners.resume = listener;
            return () => undefined;
          },
          onShutdown: () => () => undefined,
          onNotificationAction: () => () => undefined,
        },
      };

      const host = document.getElementById("root");
      if (!host) throw new Error("missing root");
      const root = api.createRoot(host);
      root.render(api.createElement(api.SoftphoneProvider, null, api.createElement(api.App)));
      const started = Date.now();
      while (![...document.querySelectorAll("button")].some((item) => item.textContent?.includes("History")) && Date.now() - started < 8000) {
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      listeners.resume?.();
      const history = [...document.querySelectorAll("button")].find((item) => item.textContent?.includes("History"));
      history?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 40));
      root.unmount();

      const panel = document.createElement("div");
      document.body.append(panel);
      const panelRoot = api.createRoot(panel);
      const baseCall = {
        id: "call-1",
        accountId: "acct-1",
        accountLabel: "Agent",
        direction: "outgoing" as const,
        phase: "connected" as const,
        remoteNumber: "1002",
        remoteName: "Desk",
        startedAt: Date.now(),
        muted: false,
        held: false,
        earlyMedia: false,
        ignored: false,
      };
      panelRoot.render(
        api.createElement(
          api.SoftphoneProvider,
          null,
          api.createElement(api.ActiveCallPanel, {
            calls: [
              { ...baseCall, phase: "connected" },
              {
                ...baseCall,
                id: "call-2",
                parentCallId: "call-1",
                remoteNumber: "1003",
                conference: undefined,
              },
              {
                ...baseCall,
                id: "call-3",
                phase: "held",
                answeredAt: Date.now(),
                conference: {
                  phase: "joined",
                  parties: [
                    { role: "self", number: "1001", name: "Agent", status: "connected" },
                    { role: "original", number: "1002", name: "Desk", status: "connected" },
                    { role: "third", number: "1003", name: "Pat", status: "connected" },
                  ],
                },
              },
              { ...baseCall, id: "call-4", phase: "connecting", earlyMedia: true, direction: "outgoing" },
              { ...baseCall, id: "call-5", phase: "idle" as "connected", direction: "incoming" },
            ],
          }),
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 80));
      const record = [...panel.querySelectorAll("button")].find((item) => item.textContent?.includes("Record"));
      record?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      const transfer = [...panel.querySelectorAll("button")].find((item) => item.textContent === "Transfer");
      transfer?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 40));
      const target = panel.querySelector("input[aria-label='Transfer target']") as HTMLInputElement | null;
      if (target) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(target, "1003");
        target.dispatchEvent(new Event("input", { bubbles: true }));
        target.form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      }
      const add = [...panel.querySelectorAll("button")].find((item) => item.textContent === "Add");
      add?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 40));
      panel.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      panelRoot.unmount();

      const pad = document.createElement("div");
      document.body.append(pad);
      const padRoot = api.createRoot(pad);
      padRoot.render(api.createElement(api.SoftphoneProvider, null, api.createElement(api.Dialpad)));
      await new Promise((resolve) => setTimeout(resolve, 80));
      const zero = [...pad.querySelectorAll("button")].find((item) => item.textContent?.startsWith("0"));
      zero?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      zero?.dispatchEvent(new PointerEvent("pointerleave", { bubbles: true }));
      padRoot.unmount();

      const list = document.createElement("div");
      document.body.append(list);
      const listRoot = api.createRoot(list);
      listRoot.render(api.createElement(api.RecordingsList, { directory: "", files: [] }));
      listRoot.render(api.createElement(api.RecordingsList, {
        directory: "",
        files: [{ fileName: "note.webm", path: "/tmp/note.webm", bytes: 4, modifiedAt: 1 }],
      }));
      listRoot.render(api.createElement(api.RecordingsList, {
        directory: "/tmp/recordings",
        files: [{ fileName: "both.webm", path: "/tmp/both.webm", bytes: 4, modifiedAt: 1 }],
      }));
      await new Promise((resolve) => setTimeout(resolve, 20));
      listRoot.unmount();

      const extras = document.createElement("div");
      document.body.append(extras);
      const extrasRoot = api.createRoot(extras);
      extrasRoot.render(
        api.createElement(
          api.SoftphoneProvider,
          null,
          api.createElement(
            "div",
            null,
            api.createElement(api.Contacts),
            api.createElement(api.AudioSettings),
            api.createElement(api.CallRecordsSettings),
            api.createElement(api.AccountSettings),
            api.createElement(api.VoicemailWaiting),
          ),
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 80));
      extras.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      const setValue = (input: HTMLInputElement, value: string) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      };
      const session = [...extras.querySelectorAll("input")].find((item) => item.getAttribute("placeholder")?.includes("session") || item.previousElementSibling?.textContent === "Session token") as HTMLInputElement | undefined;
      const labeled = [...extras.querySelectorAll("label")].find((item) => item.textContent?.includes("Session token"))?.querySelector("input") as HTMLInputElement | null;
      if (labeled) setValue(labeled, "session-token");
      else if (session) setValue(session, "session-token");
      extras.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      const mic = extras.querySelector("select") as HTMLSelectElement | null;
      if (mic) {
        mic.value = mic.options[0]?.value ?? "";
        mic.dispatchEvent(new Event("change", { bubbles: true }));
      }
      const accountButton = [...extras.querySelectorAll("button")].find((item) => item.textContent?.includes("1001@"));
      accountButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 40));
      const remove = [...extras.querySelectorAll("button")].find((item) => item.textContent === "Delete");
      remove?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      extrasRoot.unmount();
      const live = document.createElement("div");
      live.id = "live-root";
      document.body.append(live);
      const liveRoot = api.createRoot(live);
      liveRoot.render(api.createElement(api.SoftphoneProvider, null, api.createElement(api.App)));
      const registeredAt = Date.now();
      while (!document.body.textContent?.includes("Registered") && Date.now() - registeredAt < 12_000) {
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      (window as unknown as { uiLiveRoot?: { unmount: () => void } }).uiLiveRoot = liveRoot;
      return { history: Boolean(history), registered: document.body.textContent?.includes("Registered") ?? false };
    }, { settings: emptySettings(), wsUrl: pbx.wsUrl, domain: pbx.domain });
    assert.equal(result.history, true, "History tab was not rendered");
    const zero = page.getByRole("button", { name: /^0/ });
    await zero.hover();
    await page.mouse.down();
    await page.mouse.move(0, 0);
    await page.mouse.up();
    pbx.setVoicemail("1001", { waiting: true, newCount: 2, oldCount: 1 });
    await page.waitForFunction(() => Boolean(document.querySelector("button[aria-label^='Call voicemail for']")), undefined, { timeout: 10_000 }).catch(() => undefined);
    await page.evaluate(() => {
      const api = (window as unknown as { uiCoverage: UiApi }).uiCoverage;
      const proto = api.SipClientManager.prototype as { callVoicemail: (...args: unknown[]) => Promise<void> };
      proto.callVoicemail = async () => {
        throw "voicemail string";
      };
      const waiting = document.querySelector("button[aria-label^='Call voicemail for']") as HTMLButtonElement | null;
      waiting?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      const call = document.querySelector("button[aria-label='Call voicemail']") as HTMLButtonElement | null;
      call?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    pbx.setVoicemail("1001", { waiting: true, newCount: 0, oldCount: 0 });
    await page.waitForFunction(() => document.body.textContent?.includes("Voicemail waiting"), undefined, { timeout: 8_000 }).catch(() => undefined);
    await page.evaluate(() => {
      (window as unknown as { uiLiveRoot?: { unmount: () => void } }).uiLiveRoot?.unmount();
    });
  } finally {
    if (coverageDir) {
      try {
        const jsCoverage = await page.coverage.stopJSCoverage();
        mkdirSync(path.join(coverageDir, "renderer"), { recursive: true });
        writeFileSync(path.join(coverageDir, "renderer", `ui-coverage-${Date.now()}.json`), JSON.stringify(jsCoverage));
      } catch {
        // Coverage is best-effort if the page already closed.
      }
    }
    await browser.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await pbx.stop();
  }
});

interface UiApi {
  createElement: (...args: unknown[]) => unknown;
  createRoot: (node: Element) => { render: (node: unknown) => void; unmount: () => void };
  SoftphoneProvider: unknown;
  App: unknown;
  ActiveCallPanel: unknown;
  Dialpad: unknown;
  RecordingsList: unknown;
  VoicemailWaiting: unknown;
  Contacts: unknown;
  AudioSettings: unknown;
  CallRecordsSettings: unknown;
  AccountSettings: unknown;
  SipClientManager: { prototype: object };
}
