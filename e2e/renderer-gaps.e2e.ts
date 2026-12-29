import { build } from "esbuild";
import { createServer } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "@playwright/test";
import { emptySettings } from "../shared/types";

test("renderer provider, call-control adapter, and UI error paths run in Chromium", { timeout: 60_000 }, async () => {
  const bundled = await build({
    stdin: {
      contents: `
        import { createElement } from "react";
        import { createRoot } from "react-dom/client";
        import { SoftphoneProvider, useSoftphone } from "../src/state/SoftphoneContext.tsx";
        import { controlPhone, executeCallControl, projectCallControl } from "../src/services/call-control.ts";
        import { SipClientManager } from "../src/services/SipClientManager.ts";
        import { AccountSettings } from "../src/components/AccountSettings.tsx";
        import { CallControlSettings } from "../src/components/CallControlSettings.tsx";
        import { CallRecordsSettings } from "../src/components/CallRecordsSettings.tsx";
        import { ExtensionPresence } from "../src/components/ExtensionPresence.tsx";
        import { VoicemailWaiting } from "../src/components/VoicemailWaiting.tsx";
        import { ActiveCallPanel } from "../src/components/ActiveCallPanel.tsx";
        window.rendererGaps = {
          createElement, createRoot, SoftphoneProvider, useSoftphone, controlPhone, executeCallControl,
          projectCallControl, SipClientManager, AccountSettings, CallControlSettings, CallRecordsSettings,
          ExtensionPresence, VoicemailWaiting, ActiveCallPanel,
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
    if (request.url === "/gaps.js") {
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end(script);
      return;
    }
    response.writeHead(200, { "content-type": "text/html" });
    response.end("<!doctype html><html><body><div id='root'></div><script src='/gaps.js'></script></body></html>");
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
    await page.waitForFunction(() => Boolean((window as unknown as { rendererGaps?: unknown }).rendererGaps));
    const result = await page.evaluate(async (settings) => {
      const api = (window as unknown as { rendererGaps: RendererApi }).rendererGaps;
      const listeners: {
        resume?: () => void;
        shutdown?: () => void;
        action?: (payload: { callId: string; action: string }) => void;
        command?: (request: { id: string; command: { type: "dial"; number: string } }) => void;
      } = {};
      const accounts = [{
        id: "acct-1",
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
        hasPassword: true,
        hasTurnCredential: false,
      }];
      (window as unknown as { sipDesktop: unknown }).sipDesktop = {
        accounts: { list: async () => accounts, save: async () => accounts, remove: async () => accounts },
        credentials: { get: async () => ({ sipPassword: "x", turnUsername: "", turnCredential: "" }) },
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
        presence: {
          list: async () => [{ id: "w1", accountId: "acct-1", extension: "1002", label: "Desk" }],
          save: async () => [{ id: "w1", accountId: "acct-1", extension: "1002", label: "Desk" }],
          remove: async () => [],
        },
        history: { list: async () => [], add: async () => ({ history: [], missedCount: 0 }), clear: async () => ({ history: [], missedCount: 0 }), markSeen: async () => 0 },
        settings: { get: async () => settings, update: async (patch: object) => ({ ...settings, ...patch }) },
        callRecords: { create: async () => true, patch: async () => true },
        recordings: { list: async () => ({ directory: "", files: [] }), save: async () => ({ directory: "", file: { fileName: "x", path: "x", bytes: 1, modifiedAt: 1 } }) },
        callControl: {
          token: async () => "token",
          publish: () => undefined,
          result: () => undefined,
          onCommand: (listener: (request: { id: string; command: { type: "dial"; number: string } }) => void) => {
            listeners.command = listener;
            return () => {
              listeners.command = undefined;
            };
          },
        },
        bridge: { start: async () => ({ wsUrl: "ws://127.0.0.1:9", localAddress: "127.0.0.1", localPort: 1, advertisedAddress: "127.0.0.1", advertisedPort: 1 }), stop: async () => undefined },
        notify: { incoming: async () => undefined, dismiss: async () => undefined },
        terms: {
          get: async () => ({ version: "1", acceptedVersion: "1", accepted: true, acceptedAt: "2026-12-29T00:00:00.000Z" }),
          accept: async () => ({ version: "1", acceptedVersion: "1", accepted: true, acceptedAt: "2026-12-29T00:00:00.000Z" }),
        },
        system: {
          encryption: async () => ({ available: true, backend: "test", fallback: true }),
          onResume: (listener: () => void) => {
            listeners.resume = listener;
            return () => {
              listeners.resume = undefined;
            };
          },
          onShutdown: (listener: () => void) => {
            listeners.shutdown = listener;
            return () => {
              listeners.shutdown = undefined;
            };
          },
          onNotificationAction: (listener: (payload: { callId: string; action: string }) => void) => {
            listeners.action = listener;
            return () => {
              listeners.action = undefined;
            };
          },
        },
      };

      const proto = api.SipClientManager.prototype as {
        answer: (...args: unknown[]) => Promise<void>;
        decline: (...args: unknown[]) => Promise<void>;
      };
      proto.answer = async () => {
        throw "answer string";
      };
      proto.decline = async () => {
        throw "decline string";
      };

      const host = document.getElementById("root");
      if (!host) throw new Error("missing root");
      const root = api.createRoot(host);
      function Probe() {
        const { snapshot } = api.useSoftphone();
        return api.createElement("p", null, snapshot.ready ? "ready" : "booting");
      }
      root.render(api.createElement(api.SoftphoneProvider, null, api.createElement(Probe)));
      const started = Date.now();
      while (!document.body.textContent?.includes("ready") && Date.now() - started < 8000) {
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      listeners.resume?.();
      listeners.action?.({ callId: "missing", action: "show" });
      listeners.action?.({ callId: "missing", action: "answer" });
      listeners.action?.({ callId: "missing", action: "decline" });
      listeners.command?.({ id: "cmd-1", command: { type: "dial", number: "1002" } });
      window.dispatchEvent(new Event("offline"));
      window.dispatchEvent(new Event("online"));
      await new Promise((resolve) => setTimeout(resolve, 100));
      root.unmount();
      listeners.shutdown?.();

      const ui = document.createElement("div");
      document.body.append(ui);
      const uiRoot = api.createRoot(ui);
      const desktop = (window as unknown as {
        sipDesktop: {
          accounts: { save: (draft: unknown) => Promise<unknown> };
          settings: { update: (patch: unknown) => Promise<unknown> };
          callControl: { token: () => Promise<string> };
          presence: { save: (entry: unknown) => Promise<unknown>; remove: (id: string) => Promise<unknown> };
        };
      }).sipDesktop;
      desktop.accounts.save = async () => {
        throw "save failed";
      };
      desktop.settings.update = async () => {
        throw "settings failed";
      };
      desktop.callControl.token = async () => {
        throw "token failed";
      };
      const later = api.SipClientManager.prototype as {
        dial: (...args: unknown[]) => Promise<string>;
        watchExtension: (...args: unknown[]) => Promise<void>;
        unwatchExtension: (...args: unknown[]) => Promise<void>;
      };
      later.dial = async () => {
        throw "dial string";
      };
      later.watchExtension = async () => {
        throw "watch string";
      };
      later.unwatchExtension = async () => {
        throw "unwatch string";
      };
      desktop.presence.save = async () => {
        throw "watch failed";
      };
      desktop.presence.remove = async () => {
        throw "unwatch failed";
      };
      uiRoot.render(
        api.createElement(
          api.SoftphoneProvider,
          null,
          api.createElement(
            "div",
            null,
            api.createElement(api.AccountSettings),
            api.createElement(api.CallControlSettings),
            api.createElement(api.CallRecordsSettings),
            api.createElement(api.ExtensionPresence),
            api.createElement(api.VoicemailWaiting),
            api.createElement(api.ActiveCallPanel, { calls: [] }),
          ),
        ),
      );
      const uiStarted = Date.now();
      while (!document.body.textContent?.includes("Accounts") && Date.now() - uiStarted < 8000) {
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      const click = (label: string) => {
        const button = [...document.querySelectorAll("button")].find((item) => item.textContent === label);
        button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      };
      click("Add");
      await new Promise((resolve) => setTimeout(resolve, 40));
      document.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      click("Show token");
      const forms = [...document.querySelectorAll("form")];
      for (const form of forms) form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      const setValue = (input: HTMLInputElement, value: string) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      };
      const extension = document.querySelector("input[aria-label='Extension to watch']") as HTMLInputElement | null;
      if (extension) {
        setValue(extension, "1002");
        extension.form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      }
      const callDesk = [...document.querySelectorAll("button")].find((item) => item.getAttribute("aria-label") === "Call Desk");
      callDesk?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      const stopDesk = [...document.querySelectorAll("button")].find((item) => item.getAttribute("aria-label") === "Stop watching Desk");
      stopDesk?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 80));
      uiRoot.unmount();

      let outside = "";
      const stray = document.createElement("div");
      document.body.append(stray);
      const strayRoot = api.createRoot(stray);
      function Outside() {
        try {
          api.useSoftphone();
        } catch (error) {
          outside = error instanceof Error ? error.message : "outside";
        }
        return null;
      }
      strayRoot.render(api.createElement(Outside));
      await new Promise((resolve) => setTimeout(resolve, 20));
      strayRoot.unmount();

      delete (window as unknown as { sipDesktop?: unknown }).sipDesktop;
      const bare = document.createElement("div");
      document.body.append(bare);
      const bareRoot = api.createRoot(bare);
      bareRoot.render(api.createElement(api.SoftphoneProvider, null, api.createElement("span", null, "bare")));
      await new Promise((resolve) => setTimeout(resolve, 20));
      bareRoot.unmount();

      const phone = new api.SipClientManager() as {
        getSnapshot: () => unknown;
      };
      const controlled = api.controlPhone(phone);
      const projected = api.projectCallControl(phone.getSnapshot());
      const executed = await api.executeCallControl(controlled, { type: "dial", number: "1002" });
      return {
        ready: document.body.textContent?.includes("ready") ?? false,
        outside,
        accounts: controlled.accountIds.size,
        calls: controlled.callIds.size,
        projected: projected.ready,
        executed: executed.status,
      };
    }, emptySettings());
    assert.equal(result.outside, "useSoftphone must be used inside SoftphoneProvider.");
    assert.equal(result.executed, 503);
    assert.equal(result.accounts, 0);
  } finally {
    if (coverageDir) {
      try {
        const jsCoverage = await page.coverage.stopJSCoverage();
        mkdirSync(path.join(coverageDir, "renderer"), { recursive: true });
        writeFileSync(path.join(coverageDir, "renderer", `renderer-gaps-${Date.now()}.json`), JSON.stringify(jsCoverage));
      } catch {
        // Coverage is best-effort if the page already closed.
      }
    }
    await browser.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

interface RendererApi {
  createElement: (...args: unknown[]) => unknown;
  createRoot: (node: Element) => { render: (node: unknown) => void; unmount: () => void };
  SoftphoneProvider: unknown;
  useSoftphone: () => { snapshot: { ready: boolean } };
  controlPhone: (phone: unknown) => { accountIds: Set<string>; callIds: Set<string> };
  executeCallControl: (phone: unknown, command: unknown) => Promise<{ status: number }>;
  projectCallControl: (snapshot: unknown) => { ready: boolean };
  SipClientManager: new () => unknown;
  AccountSettings: unknown;
  CallControlSettings: unknown;
  CallRecordsSettings: unknown;
  ExtensionPresence: unknown;
  VoicemailWaiting: unknown;
  ActiveCallPanel: unknown;
}
