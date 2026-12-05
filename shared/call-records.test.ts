import assert from "node:assert/strict";
import test from "node:test";
import {
  CallRecordReporter,
  buildCreateBody,
  buildPatchBody,
  dispositionForCall,
  measuredSeconds,
  parseInviteHints,
  type CallRecordDraft,
  type CreateCallBody,
  type PatchCallBody,
} from "./call-records";

const STARTED = "2026-12-05T16:00:00.000Z";
const ANSWERED = "2026-12-05T16:00:12.000Z";
const ENDED = "2026-12-05T16:04:12.000Z";

function draft(overrides: Partial<CallRecordDraft> = {}): CallRecordDraft {
  return {
    localId: "local-1",
    callId: "3f1c0c2e-7b1a-4e0a-9c2d-6a8b0e4f1d22",
    extension: "1001",
    accountId: "sales-west",
    direction: "inbound",
    remoteNumber: "+15551234567",
    remoteDisplayName: "Ada Lovelace",
    startedAt: STARTED,
    disposition: "ringing",
    sipCallId: "abc123@pbx.example.com",
    hints: {},
    ...overrides,
  };
}

test("reads X-Queue-Name, outbound rule headers, and keeps the raw values", () => {
  const hints = parseInviteHints({
    "X-Queue-Name": "support",
    "X-Outbound-Rule": "US-Local",
    "X-Outbound-Rule-Id": "rule-42",
    Diversion: "<sip:support@pbx.example.com>;reason=unconditional",
    Authorization: "Digest response=secret",
    Via: "SIP/2.0/UDP pbx.example.com",
  });
  assert.equal(hints.queueName, "support");
  assert.deepEqual(hints.outboundRule, { id: "rule-42", name: "US-Local" });
  assert.equal(Object.hasOwn(hints.metadata ?? {}, "Authorization"), false);
  assert.equal(Object.hasOwn(hints.metadata ?? {}, "Via"), false);
  assert.deepEqual(hints.metadata, {
    "X-Queue-Name": "support",
    "X-Outbound-Rule": "US-Local",
    "X-Outbound-Rule-Id": "rule-42",
    Diversion: "<sip:support@pbx.example.com>;reason=unconditional",
  });
});

test("accepts header names in any case and Asterisk or FreePBX queue headers", () => {
  const asterisk = parseInviteHints({ "x-asterisk-queue-name": "sales" });
  assert.equal(asterisk.queueName, "sales");
  assert.equal(asterisk.metadata?.["X-Asterisk-Queue-Name"], "sales");

  const freepbx = parseInviteHints({ "X-FreePBX-Queue": "billing" });
  assert.equal(freepbx.queueName, "billing");
  assert.equal(freepbx.metadata?.["X-FreePBX-Queue"], "billing");

  const named = parseInviteHints({
    "X-Queue-Name": "support",
    "X-Asterisk-Queue": "other",
    "X-Original-DID": "+15557654321",
  });
  assert.equal(named.queueName, "support");
  assert.equal(named.metadata?.["X-Asterisk-Queue"], "other");
  assert.equal(named.metadata?.["X-Original-DID"], "+15557654321");
});

test("takes the queue from Diversion or History-Info when no queue header is present", () => {
  const diversion = parseInviteHints({
    Diversion: '"Support" <sip:support@pbx.example.com>;reason=unconditional, <sip:1001@pbx.example.com>;reason=unconditional',
  });
  assert.equal(diversion.queueName, "support");
  assert.match(diversion.metadata?.Diversion ?? "", /reason=unconditional/);

  const history = parseInviteHints({
    "History-Info": "<sip:support@pbx.example.com>;index=1, <sip:1001@pbx.example.com;cause=302>;index=1.1",
  });
  assert.equal(history.queueName, "support");
  assert.match(history.metadata?.["History-Info"] ?? "", /index=1/);

  const onlyAgent = parseInviteHints(
    { Diversion: "<sip:1001@pbx.example.com>;reason=unconditional" },
    { localExtension: "1001" },
  );
  assert.equal(onlyAgent.queueName, undefined);
  assert.equal(onlyAgent.metadata?.Diversion, "<sip:1001@pbx.example.com>;reason=unconditional");
});

test("a queue header wins over the redirecting URI", () => {
  const hints = parseInviteHints({
    "X-Queue-Name": "vip",
    Diversion: "<sip:support@pbx.example.com>;reason=unconditional",
  });
  assert.equal(hints.queueName, "vip");
});

test("create payload carries the call identity and omits duration", () => {
  const hints = parseInviteHints({
    "X-Queue-Name": "support",
    "X-Outbound-Rule": "US-Local",
    "X-Outbound-Rule-Id": "rule-42",
    Diversion: "<sip:support@pbx.example.com>;reason=unconditional",
  });
  const inbound = buildCreateBody(draft({ hints }));
  assert.deepEqual(inbound, {
    callId: "3f1c0c2e-7b1a-4e0a-9c2d-6a8b0e4f1d22",
    extension: "1001",
    account: "sales-west",
    direction: "inbound",
    remoteParty: { number: "+15551234567", displayName: "Ada Lovelace" },
    queueName: "support",
    outboundRule: { id: "rule-42", name: "US-Local" },
    startedAt: STARTED,
    disposition: "ringing",
    sipCallId: "abc123@pbx.example.com",
    metadata: hints.metadata,
  });
  assert.equal(inbound && "durationSeconds" in inbound, false);

  const outbound = buildCreateBody(
    draft({
      direction: "outbound",
      remoteDisplayName: "",
      accountId: "1001",
      hints: { outboundRule: { name: "US-Local" } },
    }),
  );
  assert.equal(outbound?.direction, "outbound");
  assert.equal(outbound?.account, undefined);
  assert.deepEqual(outbound?.remoteParty, { number: "+15551234567" });
  assert.deepEqual(outbound?.outboundRule, { name: "US-Local" });
});

test("patches send only the fields that changed", () => {
  const created = buildCreateBody(draft()) as CreateCallBody;
  const answered: CreateCallBody = { ...created, disposition: "answered", answeredAt: ANSWERED };
  assert.deepEqual(buildPatchBody(created, answered), {
    disposition: "answered",
    answeredAt: ANSWERED,
  });

  const held: CreateCallBody = { ...answered };
  assert.equal(dispositionForCall({ answered: true, held: true, transferred: false, failed: false, ended: false }), "answered");
  assert.equal(buildPatchBody(answered, held), null);

  const missed: CreateCallBody = { ...created, disposition: "missed", endedAt: ENDED };
  assert.deepEqual(buildPatchBody(created, missed), { disposition: "missed", endedAt: ENDED });
  assert.equal("durationSeconds" in (buildPatchBody(created, missed) ?? {}), false);

  const transferred: CreateCallBody = { ...answered, disposition: "transferred" };
  assert.deepEqual(buildPatchBody(answered, transferred), { disposition: "transferred" });

  const transferredEnd: CreateCallBody = { ...transferred, endedAt: ENDED };
  const transferredPatch = buildPatchBody(transferred, transferredEnd);
  assert.equal(transferredPatch?.disposition, undefined);
  assert.equal(transferredPatch && "durationSeconds" in transferredPatch, false);
  assert.deepEqual(transferredPatch, { endedAt: ENDED });

  const failed: CreateCallBody = { ...created, disposition: "failed", endedAt: ENDED };
  assert.deepEqual(buildPatchBody(created, failed), { disposition: "failed", endedAt: ENDED });

  const ended: CreateCallBody = { ...answered, endedAt: ENDED };
  const endedPatch = buildPatchBody(answered, ended);
  assert.equal(endedPatch?.disposition, undefined);
  assert.equal(endedPatch && "durationSeconds" in endedPatch, false);
  assert.deepEqual(endedPatch, { endedAt: ENDED });
});

test("reporter posts ringing then patches answer, transfer, and end", async () => {
  const calls: Array<{ method: "POST" | "PATCH"; body: unknown }> = [];
  const reporter = new CallRecordReporter({
    create: (body) => {
      calls.push({ method: "POST", body });
      return Promise.resolve(true);
    },
    patch: (_callId, body) => {
      calls.push({ method: "PATCH", body });
      return Promise.resolve(true);
    },
  });
  const hints = parseInviteHints({ "X-Queue-Name": "support" });
  reporter.start(draft({ hints }));
  await reporter.idle();
  reporter.markAnswered("local-1", ANSWERED);
  await reporter.idle();
  reporter.markTransferred("local-1");
  await reporter.idle();
  reporter.markEnded("local-1", { endedAt: ENDED, answered: true, transferred: true, failed: false });
  await reporter.idle();

  assert.equal(calls[0]?.method, "POST");
  assert.equal((calls[0]?.body as CreateCallBody).disposition, "ringing");
  assert.equal((calls[0]?.body as CreateCallBody).queueName, "support");
  assert.deepEqual(calls[1]?.body, { disposition: "answered", answeredAt: ANSWERED });
  assert.deepEqual(calls[2]?.body, { disposition: "transferred" });
  assert.deepEqual(calls[3]?.body, { endedAt: ENDED });
  assert.equal(calls.length, 4);
});

test("reporter skips patches when the remote create is not accepted", async () => {
  let patches = 0;
  const reporter = new CallRecordReporter({
    create: () => Promise.resolve(false),
    patch: () => {
      patches += 1;
      return Promise.resolve(true);
    },
  });
  reporter.start(draft());
  reporter.markAnswered("local-1", ANSWERED);
  reporter.markEnded("local-1", { endedAt: ENDED, answered: false, transferred: false, failed: true });
  await reporter.idle();
  assert.equal(patches, 0);
});

test("queue extension stays separate from the queue name and the agent extension", () => {
  const both = parseInviteHints(
    { "X-Queue-Name": "support", "X-Queue-Extension": "8000" },
    { localExtension: "1001" },
  );
  assert.equal(both.queueName, "support");
  assert.equal(both.queueExtension, "8000");
  assert.equal(both.metadata?.["X-Queue-Extension"], "8000");

  const extensionOnly = parseInviteHints({ Diversion: "<sip:8000@pbx.example.com>;reason=unconditional" });
  assert.equal(extensionOnly.queueExtension, "8000");
  assert.equal(extensionOnly.queueName, undefined);

  const ambiguous = parseInviteHints({ "X-Queue": "8000" });
  assert.equal(ambiguous.queueExtension, "8000");
  assert.equal(ambiguous.queueName, undefined);

  const numericName = parseInviteHints({ "X-Queue-Name": "8000" });
  assert.equal(numericName.queueName, "8000");
  assert.equal(numericName.queueExtension, undefined);

  const agent = parseInviteHints(
    { Diversion: "<sip:1001@pbx.example.com>;reason=unconditional" },
    { localExtension: "1001" },
  );
  assert.equal(agent.queueExtension, undefined);
  assert.equal(agent.queueName, undefined);
});

test("queue wait comes only from a parseable PBX header", () => {
  const seconds = parseInviteHints({ "X-Queue-Wait-Time": "45" });
  assert.equal(seconds.queueWaitSeconds, 45);
  assert.equal(seconds.metadata?.["X-Queue-Wait-Time"], "45");

  const clock = parseInviteHints({ "X-Queue-Wait": "1:30" });
  assert.equal(clock.queueWaitSeconds, 90);

  const garbage = parseInviteHints({ "X-Queue-Wait": "awhile" });
  assert.equal(garbage.queueWaitSeconds, undefined);
  assert.equal(garbage.metadata?.["X-Queue-Wait"], "awhile");

  const created = buildCreateBody(draft({ hints: seconds }));
  assert.equal(created?.queueWaitSeconds, 45);
  assert.equal(created && "holdSeconds" in created, false);
  assert.equal(created && "durationSeconds" in created, false);
});

test("measured seconds count only intervals the phone observed", () => {
  const start = 1_000_000;
  const twoHolds = measuredSeconds(
    {
      startedAtMs: start,
      answeredAtMs: start + 12_000,
      holdClosedMs: 2_500,
      holdStartedAtMs: start + 20_000,
      muteClosedMs: 1_500,
      muteStartedAtMs: start + 20_500,
      earlyMediaAtMs: start + 1_000,
    },
    start + 21_500,
  );
  assert.equal(twoHolds.holdSeconds, 4);
  assert.equal(twoHolds.muteSeconds, 2);
  assert.equal(twoHolds.ringSeconds, 12);
  assert.equal(twoHolds.talkSeconds, 5);
  assert.equal(twoHolds.earlyMediaSeconds, 11);
  assert.equal(twoHolds.queueWaitSeconds, undefined);

  const missed = measuredSeconds(
    { startedAtMs: start, endedAtMs: start + 5_000, holdClosedMs: 0, muteClosedMs: 0 },
    start + 5_000,
  );
  assert.equal(missed.ringSeconds, 5);
  assert.equal("talkSeconds" in missed, false);
  assert.equal("holdSeconds" in missed, false);
  assert.equal("earlyMediaSeconds" in missed, false);

  const answered = measuredSeconds(
    {
      startedAtMs: start,
      answeredAtMs: start + 8_000,
      holdClosedMs: 0,
      muteClosedMs: 0,
    },
    start + 8_000,
  );
  assert.equal(answered.ringSeconds, 8);
  assert.equal(answered.talkSeconds, 0);
  assert.equal("holdSeconds" in answered, false);
});

test("a metrics patch sends the new integers and never durationSeconds", async () => {
  const calls: Array<{ method: "POST" | "PATCH"; body: CreateCallBody | PatchCallBody }> = [];
  const reporter = new CallRecordReporter({
    create: (body) => {
      calls.push({ method: "POST", body });
      return Promise.resolve(true);
    },
    patch: (_callId, body) => {
      calls.push({ method: "PATCH", body });
      return Promise.resolve(true);
    },
  });
  reporter.start(draft({ hints: { queueExtension: "8000", queueWaitSeconds: 45 } }));
  await reporter.idle();
  reporter.noteMetrics("local-1", { ringSeconds: 8, talkSeconds: 0 });
  await reporter.idle();
  reporter.noteMetrics("local-1", { holdSeconds: 12, talkSeconds: 20, muteSeconds: 3 });
  await reporter.idle();
  reporter.markEnded("local-1", {
    endedAt: ENDED,
    answered: true,
    transferred: false,
    failed: false,
    metrics: { holdSeconds: 12, muteSeconds: 3, ringSeconds: 8, talkSeconds: 40, earlyMediaSeconds: 2 },
  });
  await reporter.idle();

  assert.equal(calls[0]?.body.extension, "1001");
  assert.equal(calls[0]?.body.queueExtension, "8000");
  assert.equal(calls[0]?.body.queueWaitSeconds, 45);
  assert.equal("queueName" in (calls[0]?.body ?? {}), false);
  assert.deepEqual(calls[1]?.body, { ringSeconds: 8, talkSeconds: 0 });
  assert.deepEqual(calls[2]?.body, { holdSeconds: 12, talkSeconds: 20, muteSeconds: 3 });
  assert.equal(calls[3]?.body.endedAt, ENDED);
  assert.equal(calls[3]?.body.talkSeconds, 40);
  assert.equal(calls[3]?.body.earlyMediaSeconds, 2);
  assert.equal(calls[3]?.body.disposition, "answered");
  assert.equal("durationSeconds" in (calls[3]?.body ?? {}), false);
  assert.equal("holdSeconds" in (calls[3]?.body ?? {}), false);
});
