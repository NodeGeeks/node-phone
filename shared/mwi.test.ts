import assert from "node:assert/strict";
import test from "node:test";
import {
  applyMessageWaiting,
  clearMessageWaiting,
  parseMessageWaiting,
  parseVoiceMessageHeader,
} from "./mwi";

test("parses a Voice-Message header into new and old counts", () => {
  assert.deepEqual(parseVoiceMessageHeader("2/8 (0/2)"), {
    newMessages: 2,
    oldMessages: 8,
    urgentNew: 0,
    urgentOld: 2,
  });
  assert.deepEqual(parseVoiceMessageHeader("Voice-Message: 4/1"), {
    newMessages: 4,
    oldMessages: 1,
  });
  assert.equal(parseVoiceMessageHeader("none"), undefined);

  const summary = parseMessageWaiting({
    body: "Messages-Waiting: yes\r\nMessage-Account: sip:1001@pbx.example.com\r\nVoice-Message: 2/8 (1/2)\r\n",
  });
  assert.deepEqual(summary, {
    waiting: true,
    newCount: 2,
    oldCount: 8,
    urgentNew: 1,
    urgentOld: 2,
  });

  const headerOnly = parseMessageWaiting({ voiceMessage: "3/0 (1/0)" });
  assert.deepEqual(headerOnly, { waiting: true, newCount: 3, oldCount: 0, urgentNew: 1, urgentOld: 0 });

  const flagOnly = parseMessageWaiting({ messagesWaiting: "yes" });
  assert.deepEqual(flagOnly, { waiting: true });
  assert.equal(parseMessageWaiting({ body: "not a message summary" }), undefined);
});

test("clears the voicemail indicator when a later NOTIFY says zero", () => {
  const waiting = parseMessageWaiting({
    body: "Messages-Waiting: yes\r\nVoice-Message: 3/1 (0/0)\r\n",
  });
  assert.ok(waiting);
  assert.equal(waiting.waiting, true);
  let indicators = applyMessageWaiting([], "desk", waiting);
  assert.deepEqual(indicators, [
    { accountId: "desk", newCount: 3, oldCount: 1, urgentNew: 0, urgentOld: 0 },
  ]);

  const zero = parseMessageWaiting({ voiceMessage: "0/1" });
  assert.ok(zero);
  assert.equal(zero.waiting, false);
  assert.equal(zero.newCount, 0);
  assert.equal(zero.oldCount, 1);
  indicators = applyMessageWaiting(indicators, "desk", zero);
  assert.deepEqual(indicators, []);

  const none = parseMessageWaiting({ body: "Messages-Waiting: no\r\nVoice-Message: 0/4\r\n" });
  assert.ok(none);
  assert.equal(none.waiting, false);
  const relit = applyMessageWaiting([], "desk", waiting);
  assert.deepEqual(applyMessageWaiting(relit, "desk", none), []);

  const yesAndZero = parseMessageWaiting({
    body: "Messages-Waiting: yes\r\nVoice-Message: 0/5\r\n",
  });
  assert.equal(yesAndZero?.waiting, false);
  assert.equal(yesAndZero?.newCount, 0);
  assert.equal(yesAndZero?.oldCount, 5);
});

test("clears the voicemail indicator when the account unregisters", () => {
  const summary = parseMessageWaiting({ messagesWaiting: "yes", voiceMessage: "1/4" });
  assert.ok(summary?.waiting);
  const indicators = applyMessageWaiting(applyMessageWaiting([], "desk", summary), "mobile", summary);
  assert.deepEqual(
    indicators.map((item) => item.accountId),
    ["desk", "mobile"],
  );
  const cleared = clearMessageWaiting(indicators, "desk");
  assert.deepEqual(
    cleared.map((item) => item.accountId),
    ["mobile"],
  );
  assert.equal(cleared[0]?.newCount, 1);
  assert.equal(cleared[0]?.oldCount, 4);
});
