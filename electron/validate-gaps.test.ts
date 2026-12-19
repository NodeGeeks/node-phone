import assert from "node:assert/strict";
import test from "node:test";
import { asAccountDraft, asCallLog, asContact, asSettingsPatch, asWatchedExtension } from "./validate";

test("settings and account validation reject the remaining bad inputs", () => {
  const patch = asSettingsPatch({
    activeAccountId: null,
    missedCount: 1200,
    audio: { microphoneId: "mic", speakerId: "spk", ringerId: "ring" },
    callControl: { port: 4738, rotateToken: true },
    callRecords: { apiBaseUrl: "", region: "", accessKeyId: "k", secretAccessKey: null, sessionToken: "tok" },
  });
  assert.equal(patch.activeAccountId, null);
  assert.equal(patch.missedCount, 999);
  assert.equal(patch.audio?.microphoneId, "mic");
  assert.equal(patch.callControl?.rotateToken, true);
  assert.throws(() => asSettingsPatch({ callControl: { port: 80 } }), /1024/);
  assert.throws(() => asSettingsPatch({ callRecords: { apiBaseUrl: "ftp://x" } }), /http/);
  assert.throws(() => asSettingsPatch({ callRecords: { region: "bad region" } }), /region/);
  assert.throws(() => asSettingsPatch("nope"), /Invalid settings/);
  assert.throws(
    () =>
      asAccountDraft({
        username: "1001",
        domain: "127.0.0.1",
        transport: "ws",
        expires: 300,
        voicemailNumber: "bad number",
      }),
    /Voicemail/,
  );
  assert.throws(
    () =>
      asCallLog({
        id: "c1",
        direction: "sideways",
        disposition: "answered",
        remoteNumber: "1002",
        accountId: "a1",
        startedAt: 1,
        endedAt: 2,
      }),
    /direction/,
  );
  assert.throws(() => asContact({ id: "1", name: "", number: "1002" }), /name and a number/);
  assert.throws(() => asWatchedExtension({ id: "w1", accountId: "a1", extension: "bad uri", label: "" }), /extension or SIP URI/);
  assert.equal(
    asAccountDraft({
      username: "1001",
      domain: "127.0.0.1",
      transport: "udp",
      expires: 300,
    }).voicemailNumber,
    "*97",
  );
});
