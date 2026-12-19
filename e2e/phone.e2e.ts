import assert from "node:assert/strict";
import test from "node:test";
import { E2eHarness, registerAccount } from "./harness";

const CONTROL_PORT = 18738;

test("registers, places calls, and covers recording, voicemail, conference, presence, records, and call control", { timeout: 300_000 }, async () => {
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
    const auth = { Authorization: `Bearer ${token}`, "content-type": "application/json" };
    const live = await fetch(`http://127.0.0.1:${CONTROL_PORT}/v1/phone`, { headers: { Authorization: `Bearer ${token}` } });
    const liveState = (await live.json()) as { accounts: Array<{ id: string }>; calls: Array<{ id: string }> };
    const liveCall = liveState.calls[0]?.id ?? created.callId;
    const accountId = liveState.accounts[0]?.id;
    if (accountId) {
      const selected = await fetch(`http://127.0.0.1:${CONTROL_PORT}/v1/accounts/${accountId}/select`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(selected.status, 200);
    }
    for (const [path, body] of [
      [`/v1/calls/${liveCall}/hold`, undefined],
      [`/v1/calls/${liveCall}/resume`, undefined],
      [`/v1/calls/${liveCall}/mute`, JSON.stringify({ muted: true })],
      [`/v1/calls/${liveCall}/mute`, JSON.stringify({ muted: false })],
      [`/v1/calls/${liveCall}/dtmf`, JSON.stringify({ tones: "5" })],
    ] as const) {
      let status = 0;
      let detail = "";
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const response = await fetch(`http://127.0.0.1:${CONTROL_PORT}${path}`, {
          method: "POST",
          headers: auth,
          body,
        });
        status = response.status;
        detail = await response.text();
        if (status === 200) break;
        await page.waitForTimeout(200);
      }
      assert.equal(status, 200, `${path} ${detail}`);
    }
    const added = await fetch(`http://127.0.0.1:${CONTROL_PORT}/v1/calls/${liveCall}/conference`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ number: "1003" }),
    });
    if (added.status === 200) {
      await page.getByLabel("Conference").waitFor({ timeout: 20_000 }).catch(() => undefined);
      await fetch(`http://127.0.0.1:${CONTROL_PORT}/v1/calls/${liveCall}/conference`, {
        method: "POST",
        headers: auth,
        body: JSON.stringify({ drop: true }),
      });
    }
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
    const microphone = page.getByLabel("Microphone");
    const micOptions = await microphone.locator("option").allTextContents();
    if (micOptions.length > 1) await microphone.selectOption({ index: 1 });

    await page.getByRole("button", { name: "Phone" }).click();
    await page.getByRole("button", { name: "1", exact: true }).click();
    await page.getByRole("button", { name: "0 +" }).click();
    await page.getByLabel("Backspace").click();
    await page.getByRole("button", { name: "0 +" }).dispatchEvent("pointerdown");
    await page.waitForTimeout(500);
    await page.getByRole("button", { name: "0 +" }).dispatchEvent("pointerup");
    await page.getByLabel("Number or SIP URI").fill("1002");
    await page.getByLabel("Number or SIP URI").press("Enter");
    await page.getByRole("button", { name: "Hang up" }).waitFor({ timeout: 20_000 });
    await page.getByText("00:").waitFor({ timeout: 20_000 });
    await page.getByRole("button", { name: "Transfer" }).click();
    await page.getByLabel("Transfer target").fill("1003");
    await page.getByRole("button", { name: "Consult" }).click();
    await page.waitForTimeout(1000);
    try {
      await page.getByText("1003").first().waitFor({ timeout: 20_000 });
    } catch (error) {
      throw new Error(`Consult call did not appear.\n${await page.locator("body").innerText()}`, { cause: error });
    }
    await page.getByRole("button", { name: "Hang up" }).click();
    await page.getByRole("button", { name: "Resume" }).waitFor({ timeout: 10_000 });
    await page.getByRole("button", { name: "Hang up" }).click();
    await page.getByLabel("Number or SIP URI").waitFor({ timeout: 15_000 });
    await page.getByRole("button", { name: "Redial" }).click();
    await page.getByRole("button", { name: "Hang up" }).waitFor({ timeout: 20_000 });
    await page.getByRole("button", { name: "Transfer" }).click();
    await page.getByLabel("Transfer target").fill("1003");
    await page.getByRole("button", { name: "Blind" }).click();
    const transferred = await page
      .getByLabel("Number or SIP URI")
      .waitFor({ timeout: 8_000 })
      .then(() => true)
      .catch(() => false);
    if (!transferred) {
      await page.getByRole("button", { name: "Hang up" }).click();
      await page.getByLabel("Number or SIP URI").waitFor({ timeout: 15_000 });
    }

    await peer.page.evaluate(async () => {
      await window.farEnd.dial("1001");
    });
    await page.getByRole("dialog", { name: "Incoming call" }).waitFor({ timeout: 20_000 });
    const ringing = await fetch(`http://127.0.0.1:${CONTROL_PORT}/v1/phone`, { headers: { Authorization: `Bearer ${token}` } });
    const ringingState = (await ringing.json()) as { calls: Array<{ id: string; phase: string }> };
    const ringingId = ringingState.calls.find((call) => call.phase === "ringing")?.id;
    if (ringingId) {
      await fetch(`http://127.0.0.1:${CONTROL_PORT}/v1/calls/${ringingId}/ignore`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
    } else {
      await page.getByRole("button", { name: "Ignore" }).click();
    }
    await page.getByRole("button", { name: "Answer" }).waitFor({ timeout: 10_000 });
    if (ringingId) {
      await fetch(`http://127.0.0.1:${CONTROL_PORT}/v1/calls/${ringingId}/answer`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
    } else {
      await page.getByRole("button", { name: "Answer" }).click();
    }
    await page.getByRole("button", { name: "Hang up" }).waitFor({ timeout: 15_000 });
    await page.getByRole("button", { name: "Hang up" }).click();
    await page.getByLabel("Number or SIP URI").waitFor({ timeout: 15_000 });

    await peer.page.evaluate(async () => {
      await window.farEnd.dial("1001");
    });
    await page.getByRole("dialog", { name: "Incoming call" }).waitFor({ timeout: 20_000 });
    const declining = await fetch(`http://127.0.0.1:${CONTROL_PORT}/v1/phone`, { headers: { Authorization: `Bearer ${token}` } });
    const declineState = (await declining.json()) as { calls: Array<{ id: string; phase: string }> };
    const declineId = declineState.calls.find((call) => call.phase === "ringing")?.id;
    if (declineId) {
      await fetch(`http://127.0.0.1:${CONTROL_PORT}/v1/calls/${declineId}/decline`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
    } else {
      await page.getByRole("button", { name: "Decline" }).click();
    }
    await page.getByLabel("Number or SIP URI").waitFor({ timeout: 15_000 });

    await page.getByRole("button", { name: "Call Desk" }).click();
    await page.getByRole("button", { name: "Hang up" }).waitFor({ timeout: 20_000 });
    await page.getByRole("button", { name: "Hang up" }).click();
    await page.getByLabel("Number or SIP URI").waitFor({ timeout: 15_000 });
    await page.getByRole("button", { name: "Stop watching Desk" }).click();
    await page.getByText("No extensions watched.").waitFor();

    await page.getByRole("button", { name: "Contacts" }).click();
    await page.getByLabel("Company").fill("Lab");
    await page.getByRole("button", { name: "Call Desk" }).click();
    await page.getByRole("button", { name: "Phone" }).click();
    await page.getByRole("button", { name: "Hang up" }).waitFor({ timeout: 20_000 });
    await page.getByRole("button", { name: "Hang up" }).click();
    await page.getByLabel("Number or SIP URI").waitFor({ timeout: 15_000 });
    await page.getByRole("button", { name: "Contacts" }).click();
    await page.getByRole("button", { name: "Delete Desk" }).click();
    await page.getByText("No contacts yet.").waitFor();

    await page.getByRole("button", { name: "History" }).click();
    await page.getByRole("button", { name: "missed", exact: true }).click();
    await page.getByRole("button", { name: "incoming", exact: true }).click();
    await page.getByRole("button", { name: "outgoing", exact: true }).click();
    await page.getByRole("button", { name: "all", exact: true }).click();
    await page.getByRole("button", { name: "Call 1002" }).first().click();
    await page.getByRole("button", { name: "Phone" }).click();
    await page.getByRole("button", { name: "Hang up" }).waitFor({ timeout: 20_000 });
    await page.getByRole("button", { name: "Hang up" }).click();
    await page.getByLabel("Number or SIP URI").waitFor({ timeout: 15_000 });
    await page.getByRole("button", { name: "History" }).click();
    await page.getByRole("button", { name: "Clear" }).click();
    await page.getByText("No calls yet.").waitFor();

    await page.getByLabel("Number or SIP URI").waitFor({ state: "hidden" }).catch(() => undefined);
    await page.getByRole("button", { name: "Phone" }).click();
    await page.getByLabel("Number or SIP URI").fill("!!!");
    await page.getByRole("button", { name: "Call", exact: true }).click();
    await page.getByText("Enter a number or SIP URI.").waitFor();
    const dismiss = page.getByRole("button", { name: "Dismiss error" });
    if (await dismiss.count()) await dismiss.click();

    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Add" }).click();
    await page.getByLabel("Display name").fill("Second");
    await page.getByLabel("SIP username").fill("1003");
    await page.getByLabel("Authorization ID").fill("1003");
    await page.getByLabel("Password").fill("secret-1003");
    await page.getByRole("button", { name: "Show", exact: true }).click();
    await page.getByLabel("SIP domain").fill("127.0.0.1");
    await page.getByLabel("Voicemail number").fill("*97");
    await page.getByLabel("Outbound proxy").fill("");
    await page.getByLabel("Transport").selectOption("tls");
    await page.getByLabel("Verify TLS certificate").uncheck();
    await page.getByLabel("Transport").selectOption("ws");
    await page.getByLabel("WebSocket URL").fill(harness.pbx.wsUrl);
    await page.getByLabel("Registration expiry (seconds)").fill("300");
    await page.getByLabel("STUN servers").fill("");
    await page.getByLabel("TURN URLs").fill("turn:127.0.0.1:3478");
    await page.getByLabel("TURN username").fill("turn");
    await page.getByLabel("TURN credential").fill("turn-secret");
    await page.locator("form").filter({ has: page.getByLabel("SIP username") }).getByRole("button", { name: "Save" }).click();
    await page.getByText("Registered · WS").nth(1).waitFor({ timeout: 20_000 });
    await page.getByLabel("Outbound account").selectOption({ label: "Second" });
    await page.getByRole("button", { name: "Second" }).click();
    await page.getByRole("button", { name: "Delete" }).click();
    await page.getByRole("button", { name: "Close" }).waitFor({ state: "hidden" }).catch(() => undefined);

    harness.pbx.setVoicemail("1001", { waiting: true, newCount: 1, oldCount: 0 });
    await page.getByRole("button", { name: "Call voicemail for Agent" }).waitFor({ timeout: 10_000 });
    await page.getByRole("button", { name: "Call voicemail for Agent" }).click();
    await page.getByRole("button", { name: "Phone" }).click();
    await page.getByRole("button", { name: "Hang up" }).waitFor({ timeout: 20_000 });
    await page.getByRole("button", { name: "Hang up" }).click();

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
