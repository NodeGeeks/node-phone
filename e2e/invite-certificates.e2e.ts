import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import type { Page } from "@playwright/test";
import { E2eHarness, inviteUrl } from "./harness";

test("an invite saves certificates for that PBX account only", { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "node-phone-invite-cert-"));
  const certA = writeCert(dir, "pbx-a");
  const certB = writeCert(dir, "pbx-b");
  const harness = new E2eHarness();
  await harness.start();
  try {
    const page = await harness.launchPhone();
    await redeem(page, inviteUrl(harness, {
      username: "1001",
      password: "secret-1001",
      displayName: "PBX A",
      domain: "127.0.0.1",
      websocketUrl: harness.pbx.wsUrl,
      trustedCertificatePem: certA,
    }));
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Add" }).click();
    await redeem(page, inviteUrl(harness, {
      username: "1002",
      password: "secret-1002",
      displayName: "PBX B",
      domain: "pbx-b.example",
      websocketUrl: harness.pbx.wsUrl,
      trustedCertificatePem: certB,
    }));

    const accounts = await page.evaluate(async () => {
      const desktop = (window as unknown as {
        sipDesktop: { accounts: { list: () => Promise<Array<{ username: string; domain: string; trustedCertificatePem?: string }>> } };
      }).sipDesktop;
      return desktop.accounts.list();
    });
    const first = accounts.find((item) => item.username === "1001");
    const second = accounts.find((item) => item.username === "1002");
    assert.ok(first?.trustedCertificatePem?.includes(certA.trim()));
    assert.equal(first?.trustedCertificatePem?.includes(certB.trim()), false);
    assert.ok(second?.trustedCertificatePem?.includes(certB.trim()));
    assert.equal(second?.trustedCertificatePem?.includes(certA.trim()), false);
    assert.equal(first?.domain, "127.0.0.1");
    assert.equal(second?.domain, "pbx-b.example");
  } finally {
    await harness.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

async function redeem(page: Page, url: string): Promise<void> {
  await page.getByLabel("Invite link or QR payload").fill(url);
  await page.getByRole("button", { name: "Use invite" }).click();
  await page.getByTitle(/Registered/).or(page.getByText(/Registered ·/)).first().waitFor({ timeout: 20_000 });
}

function writeCert(dir: string, name: string): string {
  const key = path.join(dir, `${name}.key`);
  const cert = path.join(dir, `${name}.crt`);
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-keyout",
      key,
      "-out",
      cert,
      "-days",
      "1",
      "-nodes",
      "-subj",
      `/CN=${name}.local`,
      "-addext",
      `subjectAltName=DNS:${name}.local,IP:127.0.0.1`,
    ],
    { stdio: "ignore" },
  );
  return readFileSync(cert, "utf8");
}
