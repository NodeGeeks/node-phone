import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { TERMS_BLOCKED_MESSAGE, TERMS_VERSION } from "../shared/terms";
import { acceptTerms, E2eHarness } from "./harness";

test("the phone stays blocked until the current terms are accepted", { timeout: 90_000 }, async () => {
  const harness = new E2eHarness();
  await harness.start();
  try {
    const page = await harness.launchPhone({ acceptTerms: false });
    await page.getByRole("heading", { name: "Agree to the terms to use NodePhone" }).waitFor();
    await page.getByText("The majority of NodePhone was developed by Grok.").waitFor();
    await page.getByText("cannot be sued or held accountable").waitFor();
    await page.getByText("local and federal laws").waitFor();
    assert.equal(await page.getByLabel("Invite link or QR payload").count(), 0);
    assert.equal(await page.getByLabel("Number or SIP URI").count(), 0);
    assert.equal(await page.getByRole("button", { name: "Agree and continue" }).isDisabled(), true);

    const blocked = await page.evaluate(async () => {
      const desktop = (window as unknown as { sipDesktop: SipDesktop }).sipDesktop;
      const attempts = await Promise.allSettled([
        desktop.accounts.list(),
        desktop.invites.redeem("http://127.0.0.1/i/blocked"),
        desktop.settings.get(),
        desktop.credentials.get("missing"),
      ]);
      return attempts.map((result) => (result.status === "rejected" ? String(result.reason) : "opened"));
    });
    assert.deepEqual(
      blocked.map((item) => item.includes(TERMS_BLOCKED_MESSAGE)),
      [true, true, true, true],
    );
    assert.equal(harness.pbx.registeredUsers().includes("1001"), false);

    await page.reload();
    await page.getByRole("heading", { name: "Agree to the terms to use NodePhone" }).waitFor();
    assert.equal(await page.getByLabel("Invite link or QR payload").count(), 0);

    await acceptTerms(page);
    await page.getByLabel("Invite link or QR payload").waitFor();
    const status = await page.evaluate(async () => (window as unknown as { sipDesktop: SipDesktop }).sipDesktop.terms.get());
    assert.equal(status.accepted, true);
    assert.equal(status.acceptedVersion, TERMS_VERSION);

    await page.getByRole("button", { name: "Terms" }).waitFor();

    await harness.electronApp?.close();
    const relaunched = await harness.launchPhone({ acceptTerms: false });
    assert.equal(await relaunched.getByRole("heading", { name: "Agree to the terms to use NodePhone" }).count(), 0);
    await relaunched.getByLabel("Invite link or QR payload").waitFor();
    await relaunched.getByRole("button", { name: "Terms" }).click();
    await relaunched.locator("#terms-title").waitFor();
    await relaunched.getByText("These terms can change.").waitFor();
    await relaunched.getByRole("button", { name: "Close" }).click();
    await relaunched.getByLabel("Invite link or QR payload").waitFor();

    await harness.electronApp?.close();
    const storePath = path.join(harness.userData, "node-phone.json");
    const stored = JSON.parse(readFileSync(storePath, "utf8")) as { termsAcceptedVersion?: string };
    stored.termsAcceptedVersion = "0";
    writeFileSync(storePath, JSON.stringify(stored));
    const versioned = await harness.launchPhone({ acceptTerms: false });
    await versioned.getByRole("heading", { name: "Agree to the terms to use NodePhone" }).waitFor();
    assert.equal(await versioned.getByLabel("Invite link or QR payload").count(), 0);
    const stale = await versioned.evaluate(async () => {
      try {
        await (window as unknown as { sipDesktop: SipDesktop }).sipDesktop.accounts.list();
        return "opened";
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    });
    assert.match(stale, /Accept the terms of service/);
  } finally {
    await harness.stop();
  }
});

interface SipDesktop {
  accounts: { list: () => Promise<unknown> };
  invites: { redeem: (url: string) => Promise<unknown> };
  settings: { get: () => Promise<unknown> };
  credentials: { get: (id: string) => Promise<unknown> };
  terms: { get: () => Promise<{ accepted: boolean; acceptedVersion: string }> };
}
