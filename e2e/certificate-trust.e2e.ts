import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { WebSocketServer } from "ws";
import { E2eHarness, registerAccount } from "./harness";

test("WSS trusts an imported PBX certificate and still rejects it beforehand", { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "node-phone-wss-e2e-"));
  const keyPath = path.join(dir, "key.pem");
  const certPath = path.join(dir, "cert.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "1",
      "-nodes",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1,DNS:localhost",
    ],
    { stdio: "ignore" },
  );
  const cert = readFileSync(certPath, "utf8");
  const httpsServer = createServer({ key: readFileSync(keyPath), cert });
  const wss = new WebSocketServer({
    server: httpsServer,
    handleProtocols: (protocols) => (protocols.has("sip") ? "sip" : false),
  });
  await new Promise<void>((resolve) => httpsServer.listen(0, "127.0.0.1", () => resolve()));
  const port = (httpsServer.address() as { port: number }).port;
  const wssUrl = `wss://127.0.0.1:${port}`;

  const harness = new E2eHarness();
  await harness.start();
  try {
    const page = await harness.launchPhone();
    await registerAccount(page, harness, {
      username: "1001",
      password: "secret-1001",
      displayName: "Agent",
      websocketUrl: harness.pbx.wsUrl,
    });

    assert.equal(await probeWss(page, wssUrl), "error");

    await page.evaluate(async (pem) => {
      const desktop = (window as unknown as { sipDesktop: SipDesktop }).sipDesktop;
      const account = (await desktop.accounts.list())[0];
      if (!account) throw new Error("missing account");
      await desktop.accounts.save({
        ...account,
        tlsVerify: true,
        trustedCertificatePem: pem,
        autoDiscover: false,
      });
    }, cert);

    const listed = await page.evaluate(async () => {
      const desktop = (window as unknown as { sipDesktop: SipDesktop }).sipDesktop;
      return (await desktop.accounts.list())[0]?.trustedCertificatePem ?? "";
    });
    assert.match(listed, /BEGIN CERTIFICATE/);
    assert.equal(await probeWss(page, wssUrl), "open");
  } finally {
    await harness.stop();
    wss.close();
    await new Promise<void>((resolve) => httpsServer.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

interface SipDesktop {
  accounts: {
    list: () => Promise<Array<Record<string, unknown> & { trustedCertificatePem?: string }>>;
    save: (draft: Record<string, unknown>) => Promise<unknown>;
  };
}

async function probeWss(page: { evaluate: (fn: (url: string) => Promise<string>, url: string) => Promise<string> }, url: string): Promise<string> {
  return page.evaluate(
    (target) =>
      new Promise<string>((resolve) => {
        const socket = new WebSocket(target, "sip");
        const timer = window.setTimeout(() => {
          socket.close();
          resolve("timeout");
        }, 4000);
        socket.addEventListener("open", () => {
          window.clearTimeout(timer);
          socket.close();
          resolve("open");
        });
        socket.addEventListener("error", () => {
          window.clearTimeout(timer);
          resolve("error");
        });
      }),
    url,
  );
}
