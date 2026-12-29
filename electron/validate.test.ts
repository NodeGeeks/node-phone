import assert from "node:assert/strict";
import test from "node:test";
import { asAccountDraft, asCallLog, asContact, asId, asSettingsPatch, asWatchedExtension } from "./validate";

test("account drafts keep a blank voicemail number and reject a bad transport", () => {
  const draft = asAccountDraft({
    enabled: true,
    displayName: "Agent",
    username: "1001",
    domain: "127.0.0.1",
    transport: "WS",
    expires: 300,
    voicemailNumber: "",
  });
  assert.equal(draft.transport, "ws");
  assert.equal(draft.voicemailNumber, "");
  assert.throws(() => asAccountDraft({ username: "1001", domain: "x", transport: "smoke", expires: 300 }), /Transport/);
  const simple = asAccountDraft({ username: "1001", domain: "pbx.example.com", autoDiscover: true });
  assert.equal(simple.transport, "wss");
  assert.equal(simple.expires, 300);
  assert.equal(simple.autoDiscover, true);
  assert.equal(simple.tlsVerify, true);
  const forced = asAccountDraft({ username: "1001", domain: "pbx.example.com", tlsVerify: false, trustedCertificatePem: "  " });
  assert.equal(forced.tlsVerify, true);
  assert.equal(forced.trustedCertificatePem, "");
});

test("settings, contacts, history, and watched extensions are checked", () => {
  assert.equal(asId("abc"), "abc");
  assert.equal(asContact({ id: "1", name: "Desk", number: "1002", company: "" }).name, "Desk");
  assert.equal(asWatchedExtension({ id: "w1", accountId: "a1", extension: "1002", label: "Desk" }).extension, "1002");
  assert.equal(
    asCallLog({
      id: "c1",
      direction: "outgoing",
      disposition: "answered",
      remoteNumber: "1002",
      accountId: "a1",
      startedAt: 1,
      endedAt: 2,
      durationSec: 1,
    }).disposition,
    "answered",
  );
  const patch = asSettingsPatch({
    lastDialed: "1002",
    callControl: { enabled: true, port: 4738 },
    callRecords: { apiBaseUrl: "http://127.0.0.1:9", region: "us-west-2" },
  });
  assert.equal(patch.lastDialed, "1002");
  assert.equal(patch.callControl?.enabled, true);
});
