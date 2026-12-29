import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, _electron as electron, type Browser, type ElectronApplication, type Page, type CDPSession } from "@playwright/test";
import { FarEndServer } from "./far-end-server";
import { MockCallRecordsApi } from "./mocks/call-records-api";
import { MockInvitePortal } from "./mocks/invite-portal";
import { MockSipPbx } from "./mocks/sip-pbx";

export interface FarEndHandle {
  page: Page;
  user: string;
}

const preloadSessions = new WeakMap<Page, CDPSession>();

async function startPreloadCoverage(page: Page): Promise<void> {
  try {
    const session = await page.context().newCDPSession(page);
    await session.send("Profiler.enable");
    await session.send("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
    preloadSessions.set(page, session);
  } catch {
    // Isolated-world coverage is best-effort if CDP is unavailable.
  }
}

async function stopPreloadCoverage(page: Page): Promise<unknown> {
  const session = preloadSessions.get(page);
  if (!session) return null;
  try {
    const taken = await session.send("Profiler.takePreciseCoverage");
    await session.send("Profiler.stopPreciseCoverage").catch(() => undefined);
    return taken.result;
  } catch {
    return null;
  }
}

export class E2eHarness {
  readonly pbx = new MockSipPbx();
  readonly records = new MockCallRecordsApi();
  readonly invites = new MockInvitePortal();
  readonly farEndServer = new FarEndServer();
  readonly userData = mkdtempSync(path.join(os.tmpdir(), "node-phone-e2e-"));
  electronApp?: ElectronApplication;
  page?: Page;
  browser?: Browser;
  readonly farEnds: FarEndHandle[] = [];

  async start(): Promise<void> {
    await this.pbx.start();
    await this.records.start();
    await this.invites.start();
    await this.farEndServer.start();
    this.browser = await chromium.launch({
      args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required"],
    });
  }

  async launchPhone(options?: { acceptTerms?: boolean }): Promise<Page> {
    const coverageDir = process.env.NODEPHONE_COVERAGE_DIR;
    if (coverageDir) mkdirSync(path.join(coverageDir, "electron-main"), { recursive: true });
    this.electronApp = await electron.launch({
      args: [
        "e2e/electron-boot.mjs",
        `--user-data-dir=${this.userData}`,
        "--use-fake-ui-for-media-stream",
        "--use-fake-device-for-media-stream",
        "--autoplay-policy=no-user-gesture-required",
      ],
      env: {
        ...process.env,
        ELECTRON_RENDERER_URL: "",
        ...(coverageDir ? { NODE_V8_COVERAGE: path.join(coverageDir, "electron-main") } : {}),
      },
    });
    this.page = await this.electronApp.firstWindow();
    this.page.on("console", (message) => {
      if (process.env.SIP_TRACE) console.error(`[phone] ${message.type()} ${message.text()}`);
    });
    if (coverageDir) {
      await this.page.coverage.startJSCoverage({ resetOnNavigation: false });
      await startPreloadCoverage(this.page);
      await this.electronApp.evaluate(async ({ BrowserWindow }) => {
        const contents = BrowserWindow.getAllWindows()[0]?.webContents;
        if (!contents) return;
        try {
          if (!contents.debugger.isAttached()) contents.debugger.attach("1.3");
          await contents.debugger.sendCommand("Profiler.enable");
          await contents.debugger.sendCommand("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
        } catch {
          // Debugger coverage is best-effort if Playwright already attached.
        }
      });
    }
    await this.page.getByText("SIP softphone", { exact: true }).waitFor({ timeout: 20_000 });
    if (options?.acceptTerms !== false) await acceptTerms(this.page);
    return this.page;
  }

  async addFarEnd(user: string, password: string, autoAnswer = true): Promise<FarEndHandle> {
    if (!this.browser) throw new Error("Harness is not started.");
    const page = await this.browser.newPage();
    page.on("console", (message) => {
      if (process.env.SIP_TRACE) console.error(`[far-end ${user}] ${message.type()} ${message.text()}`);
    });
    page.on("close", () => {
      if (process.env.SIP_TRACE) console.error(`[far-end ${user}] page closed`);
    });
    await page.goto(this.farEndServer.url);
    await page.waitForFunction(() => Boolean(window.farEnd));
    await page.evaluate(
      async ({ wsUrl, user: name, password: secret, domain, autoAnswer: answer }) => {
        await window.farEnd.start({ wsUrl, user: name, password: secret, domain, autoAnswer: answer });
      },
      { wsUrl: this.pbx.wsUrl, user, password, domain: this.pbx.domain, autoAnswer },
    );
    const started = Date.now();
    while (!this.pbx.registeredUsers().includes(user)) {
      if (Date.now() - started > 8000) {
        throw new Error(`Far-end ${user} did not register. Registered: ${this.pbx.registeredUsers().join(", ")}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const handle = { page, user };
    this.farEnds.push(handle);
    return handle;
  }

  async flushCoverage(): Promise<void> {
    const coverageDir = process.env.NODEPHONE_COVERAGE_DIR;
    if (!coverageDir || !this.page) return;
    try {
      const jsCoverage = await this.page.coverage.stopJSCoverage();
      mkdirSync(path.join(coverageDir, "renderer"), { recursive: true });
      writeFileSync(
        path.join(coverageDir, "renderer", `${Date.now()}-${Math.random().toString(16).slice(2)}.json`),
        JSON.stringify(jsCoverage),
      );
      const preloadCoverage = await stopPreloadCoverage(this.page);
      if (preloadCoverage) {
        writeFileSync(
          path.join(coverageDir, "renderer", `preload-${Date.now()}-${Math.random().toString(16).slice(2)}.json`),
          JSON.stringify(preloadCoverage),
        );
      }
      const debuggerCoverage = await this.electronApp?.evaluate(async ({ BrowserWindow }) => {
        const contents = BrowserWindow.getAllWindows()[0]?.webContents;
        if (!contents?.debugger.isAttached()) return null;
        try {
          const taken = await contents.debugger.sendCommand("Profiler.takePreciseCoverage");
          await contents.debugger.sendCommand("Profiler.stopPreciseCoverage").catch(() => undefined);
          return taken.result;
        } catch {
          return null;
        }
      }).catch(() => null);
      if (debuggerCoverage) {
        writeFileSync(
          path.join(coverageDir, "renderer", `preload-debugger-${Date.now()}-${Math.random().toString(16).slice(2)}.json`),
          JSON.stringify(debuggerCoverage),
        );
      }
    } catch {
      // Coverage is best-effort if the window already closed.
    }
    this.page = undefined;
  }

  async stop(): Promise<void> {
    await this.flushCoverage();
    for (const farEnd of this.farEnds) await farEnd.page.close().catch(() => undefined);
    this.farEnds.length = 0;
    await this.electronApp?.close().catch(() => undefined);
    await this.browser?.close().catch(() => undefined);
    await this.farEndServer.stop();
    await this.invites.stop();
    await this.records.stop();
    await this.pbx.stop();
    rmSync(this.userData, { recursive: true, force: true });
  }
}

export function inviteUrl(
  harness: E2eHarness,
  account: {
    username: string;
    password: string;
    displayName?: string;
    transport?: "WS" | "UDP";
    websocketUrl?: string;
    domain?: string;
    trustedCertificatePem?: string;
  },
): string {
  return harness.invites.issue({
    displayName: account.displayName ?? account.username,
    username: account.username,
    password: account.password,
    domain: account.domain ?? "127.0.0.1",
    transport: account.transport === "UDP" ? "udp" : "ws",
    websocketUrl: account.transport === "UDP" ? "" : (account.websocketUrl ?? ""),
    trustedCertificatePem: account.trustedCertificatePem ?? "",
  });
}

export async function acceptTerms(page: Page): Promise<void> {
  const agree = page.getByRole("button", { name: "Agree and continue" });
  if ((await agree.count()) === 0) return;
  await page.getByLabel("I agree to the terms of service").check();
  await agree.click();
  await agree.waitFor({ state: "hidden", timeout: 10_000 });
}

export async function registerAccount(
  page: Page,
  harness: E2eHarness,
  account: { username: string; password: string; displayName?: string; transport?: "WS" | "UDP"; websocketUrl?: string; domain?: string },
): Promise<void> {
  const firstRun = await page.getByLabel("Invite link or QR payload").count();
  if (!firstRun) {
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Add" }).click();
  }
  await page.getByLabel("Invite link or QR payload").fill(inviteUrl(harness, account));
  await page.getByRole("button", { name: "Use invite" }).click();
  await page.getByTitle(/Registered/).or(page.getByText(/Registered ·/)).first().waitFor({ timeout: 20_000 });
  await page.getByRole("button", { name: "Phone" }).waitFor({ timeout: 20_000 });
}

declare global {
  interface Window {
    farEnd: {
      start(options: { wsUrl: string; user: string; password: string; domain: string; autoAnswer?: boolean; earlyMedia?: boolean; answerDelayMs?: number }): Promise<void>;
      dial(target: string): Promise<void>;
      hangup(): Promise<void>;
      answer(): Promise<void>;
      earlyMedia(): Promise<void>;
      state(): string;
    };
  }
}
