import assert from "node:assert/strict";
import test from "node:test";
import { E2eHarness, registerAccount } from "./harness";

const CONTROL_PORT = 18738;

test("registers, places calls, and covers recording, voicemail, conference, presence, records, and call control", { timeout: 180_000 }, async () => {
  const harness = new E2eHarness();
  await harness.start();
  try {
    const page = await harness.launchPhone();
    await registerAccount(page, {
      username: "1001",
      password: "secret-1001",
      displayName: "Agent",
      websocketUrl: harness.pbx.wsUrl,
    });
    assert.ok(harness.pbx.registeredUsers().includes("1001"));

    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByLabel("API base URL").fill(harness.records.url);
    await page.getByLabel("Region").fill(harness.records.identity.region);
    await page.getByLabel("Access key ID").fill(harness.records.identity.accessKeyId);
    await page.getByLabel("Secret access key").fill(harness.records.identity.secretAccessKey);
    await page.getByRole("button", { name: "Save call records" }).click();
    await page.getByText("Saved. Blank fields keep using the environment.").waitFor();

    await page.getByLabel("Enable call control").check();
    await page.locator("form").filter({ has: page.getByText("Call control") }).locator("input[inputmode='numeric']").fill(String(CONTROL_PORT));
    await page.locator("form").filter({ has: page.getByText("Call control") }).getByRole("button", { name: "Save" }).click();
    await page.getByRole("button", { name: "Show token" }).click();
    const token = await page.locator("form").filter({ has: page.getByText("Call control") }).locator("input[readonly]").inputValue();
    assert.ok(token.length > 8);

    const peer = await harness.addFarEnd("1002", "secret-1002");
    const third = await harness.addFarEnd("1003", "secret-1003");
    await harness.addFarEnd("*97", "secret-voicemail");

    await page.getByRole("button", { name: "Phone" }).click();
    await page.getByLabel("Extension to watch").fill("1002");
    await page.getByLabel("Extension label").fill("Desk");
    await page.locator("section[aria-label='Watched extensions']").getByRole("button", { name: "Add" }).click();
    await page.getByText("Desk").waitFor();
    harness.pbx.setPresence("1002", "idle");
    await page.getByText("Idle").waitFor({ timeout: 10_000 });

    await page.getByLabel("Number or SIP URI").fill("1002");
    await page.getByRole("button", { name: "Call", exact: true }).click();
    await page.getByRole("button", { name: "Hang up" }).waitFor({ timeout: 20_000 });
    await page.getByText("00:").waitFor({ timeout: 20_000 });

    await page.getByRole("button", { name: "Mute" }).click();
    await page.getByRole("button", { name: "Unmute" }).waitFor();
    await page.getByRole("button", { name: "Unmute" }).click();
    await page.getByRole("button", { name: "Hold" }).click();
    await page.getByRole("button", { name: "Resume" }).waitFor({ timeout: 10_000 });
    await page.getByRole("button", { name: "Resume" }).click();
    await page.getByRole("button", { name: "Hold" }).waitFor({ timeout: 10_000 });

    await page.getByRole("button", { name: "Keypad" }).click();
    await page.getByRole("button", { name: "1", exact: true }).click();

    await page.getByRole("button", { name: "Record" }).click();
    await page.getByRole("button", { name: "Stop recording" }).waitFor({ timeout: 10_000 });
    await page.waitForTimeout(800);
    await page.getByRole("button", { name: "Stop recording" }).click();
    await page.getByText("Saved on this computer").waitFor({ timeout: 10_000 });

    await page.getByRole("button", { name: "Add", exact: true }).nth(1).click();
    await page.getByLabel("Third party number").fill("1003");
    await page.getByRole("button", { name: "Add to call" }).click();
    await page.getByLabel("Conference").waitFor({ timeout: 20_000 });
    await page.getByRole("button", { name: /Drop / }).click();
    await page.getByRole("button", { name: "Hang up" }).click();
    await page.getByLabel("Number or SIP URI").waitFor({ timeout: 15_000 });

    await peer.page.evaluate(async () => {
      await window.farEnd.dial("1001");
    });
    await page.getByRole("dialog", { name: "Incoming call" }).waitFor({ timeout: 20_000 });
    await page.getByRole("button", { name: "Answer" }).click();
    await page.getByRole("button", { name: "Hang up" }).waitFor({ timeout: 15_000 });
    await page.getByRole("button", { name: "Hang up" }).click();
    await page.getByLabel("Number or SIP URI").waitFor({ timeout: 15_000 });

    await peer.page.evaluate(async () => {
      await window.farEnd.dial("1001");
    });
    await page.getByRole("dialog", { name: "Incoming call" }).waitFor({ timeout: 20_000 });
    await page.getByRole("button", { name: "Decline" }).click();
    await page.getByLabel("Number or SIP URI").waitFor({ timeout: 15_000 });

    harness.pbx.setVoicemail("1001", { waiting: true, newCount: 2, oldCount: 1 });
    await page.getByText("2 new, 1 old").waitFor({ timeout: 10_000 });
    await page.getByRole("button", { name: "Call voicemail", exact: true }).click();
    try {
      await page.getByRole("button", { name: "Hang up" }).waitFor({ timeout: 20_000 });
    } catch (error) {
      throw new Error(`Voicemail call did not connect.\n${await page.locator("body").innerText()}`, { cause: error });
    }
    await page.getByRole("button", { name: "Hang up" }).click();
    await page.getByLabel("Number or SIP URI").waitFor({ timeout: 15_000 });
    harness.pbx.setVoicemail("1001", { waiting: false, newCount: 0, oldCount: 1 });
    await page.getByText("2 new, 1 old").waitFor({ state: "hidden", timeout: 10_000 });

    harness.pbx.setPresence("1002", "on-call");
    await page.getByText("On a call").waitFor({ timeout: 10_000 });

    await page.getByRole("button", { name: "Contacts" }).click();
    await page.getByLabel("Contact name").fill("Desk");
    await page.getByLabel("Contact number").fill("1002");
    await page.getByRole("button", { name: "Add contact" }).click();
    await page.getByText("Desk").waitFor();

    await page.getByRole("button", { name: "History" }).click();
    await page.getByText("outgoing").first().waitFor();

    const phoneState = await fetch(`http://127.0.0.1:${CONTROL_PORT}/v1/phone`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(phoneState.status, 200);
    const snapshot = (await phoneState.json()) as { ready: boolean; accounts: Array<{ username: string }> };
    assert.equal(snapshot.ready, true);
    assert.equal(snapshot.accounts[0]?.username, "1001");

    const dialed = await fetch(`http://127.0.0.1:${CONTROL_PORT}/v1/calls`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ number: "1002" }),
    });
    assert.equal(dialed.status, 201);
    const created = (await dialed.json()) as { callId: string };
    await page.getByRole("button", { name: "Phone" }).click();
    await page.getByRole("button", { name: "Hang up" }).waitFor({ timeout: 20_000 });
    const hung = await fetch(`http://127.0.0.1:${CONTROL_PORT}/v1/calls/${created.callId}/hangup`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(hung.status, 200);
    await page.getByLabel("Number or SIP URI").waitFor({ timeout: 15_000 });

    await waitForRecords(harness, 1);
    const stored = harness.records.snapshot();
    assert.ok(stored.length >= 1);
    assert.ok(stored.some((item) => item.body.extension === "1001"));
    assert.ok(harness.records.requests.some((item) => item.method === "POST" && item.status === 201));
    assert.ok(harness.records.requests.every((item) => item.status !== 403));

    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Mic meter" }).click();
    await page.getByRole("button", { name: "Play speaker test" }).click();
    await page.getByRole("button", { name: "Stop meter" }).click();

    void third;
  } finally {
    await harness.stop();
  }
});

test("a wrong SIP password is reported and UDP registration uses the transport bridge", { timeout: 90_000 }, async () => {
  const harness = new E2eHarness();
  await harness.start();
  try {
    const page = await harness.launchPhone();
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Add" }).click();
    await page.getByLabel("Display name").fill("Bad");
    await page.getByLabel("SIP username").fill("1001");
    await page.getByLabel("Password").fill("wrong-password");
    await page.getByLabel("SIP domain").fill("127.0.0.1");
    await page.getByLabel("Transport").selectOption("ws");
    await page.getByLabel("WebSocket URL").fill(harness.pbx.wsUrl);
    await page.getByLabel("STUN servers").fill("");
    await page.locator("form").filter({ has: page.getByLabel("SIP username") }).getByRole("button", { name: "Save" }).click();
    await page.getByText(/Auth failed|Forbidden|401|403/).waitFor({ timeout: 20_000 });

    await page.getByRole("button", { name: "Bad 1001@127.0.0.1 · WS" }).click();
    await page.getByLabel("Password").fill("secret-1001");
    await page.getByLabel("Transport").selectOption("udp");
    await page.getByLabel("SIP domain").fill(`127.0.0.1:${harness.pbx.udpPort}`);
    await page.getByLabel("STUN servers").fill("");
    await page.locator("form").filter({ has: page.getByLabel("SIP username") }).getByRole("button", { name: "Save" }).click();
    try {
      await page.getByText("Registered · UDP").waitFor({ timeout: 20_000 });
    } catch (error) {
      const detail = await page.locator("body").innerText();
      throw new Error(`UDP registration did not complete.\n${detail}`, { cause: error });
    }
  } finally {
    await harness.stop();
  }
});

async function waitForRecords(harness: E2eHarness, minimum: number): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < 10_000) {
    if (harness.records.snapshot().length >= minimum) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Call records mock did not receive a signed create.");
}
