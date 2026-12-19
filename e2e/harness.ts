import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, _electron as electron, type Browser, type ElectronApplication, type Page } from "@playwright/test";
import { FarEndServer } from "./far-end-server";
import { MockCallRecordsApi } from "./mocks/call-records-api";
import { MockSipPbx } from "./mocks/sip-pbx";

export interface FarEndHandle {
  page: Page;
  user: string;
}

export class E2eHarness {
  readonly pbx = new MockSipPbx();
  readonly records = new MockCallRecordsApi();
  readonly farEndServer = new FarEndServer();
  readonly userData = mkdtempSync(path.join(os.tmpdir(), "node-phone-e2e-"));
  electronApp?: ElectronApplication;
  page?: Page;
  browser?: Browser;
  readonly farEnds: FarEndHandle[] = [];

  async start(): Promise<void> {
    await this.pbx.start();
    await this.records.start();
    await this.farEndServer.start();
    this.browser = await chromium.launch({
      args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required"],
    });
  }

  async launchPhone(): Promise<Page> {
    const coverageDir = process.env.NODEPHONE_COVERAGE_DIR;
    if (coverageDir) mkdirSync(path.join(coverageDir, "electron-main"), { recursive: true });
    this.electronApp = await electron.launch({
      args: [
        ".",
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
    }
    await this.page.getByText("SIP softphone").waitFor({ timeout: 20_000 });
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

  async stop(): Promise<void> {
    const coverageDir = process.env.NODEPHONE_COVERAGE_DIR;
    if (coverageDir && this.page) {
      try {
        const jsCoverage = await this.page.coverage.stopJSCoverage();
        mkdirSync(path.join(coverageDir, "renderer"), { recursive: true });
        writeFileSync(
          path.join(coverageDir, "renderer", `${Date.now()}-${Math.random().toString(16).slice(2)}.json`),
          JSON.stringify(jsCoverage),
        );
      } catch {
        // Coverage is best-effort if the window already closed.
      }
    }
    for (const farEnd of this.farEnds) await farEnd.page.close().catch(() => undefined);
    this.farEnds.length = 0;
    await this.electronApp?.close().catch(() => undefined);
    await this.browser?.close().catch(() => undefined);
    await this.farEndServer.stop();
    await this.records.stop();
    await this.pbx.stop();
    rmSync(this.userData, { recursive: true, force: true });
  }
}

export async function registerAccount(
  page: Page,
  account: { username: string; password: string; displayName?: string; transport?: "WS" | "UDP"; websocketUrl?: string; domain?: string },
): Promise<void> {
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Add" }).click();
  await page.getByLabel("Display name").fill(account.displayName ?? account.username);
  await page.getByLabel("SIP username").fill(account.username);
  await page.getByLabel("Password").fill(account.password);
  await page.getByLabel("SIP domain").fill(account.domain ?? "127.0.0.1");
  await page.getByLabel("Transport").selectOption(account.transport === "UDP" ? "udp" : "ws");
  if (account.transport !== "UDP") {
    await page.getByLabel("WebSocket URL").fill(account.websocketUrl ?? "");
  }
  await page.getByLabel("STUN servers").fill("");
  await page.locator("form").filter({ has: page.getByLabel("SIP username") }).getByRole("button", { name: "Save" }).click();
  const lamp = account.transport === "UDP" ? "Registered · UDP" : "Registered · WS";
  await page.getByText(lamp).waitFor({ timeout: 20_000 });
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
