import assert from "node:assert/strict";
import test from "node:test";
import { executeCallControl, parseCallControlRequest, parseCallControlState, type ControlledPhone } from "./call-control";
import { captureFromFileName, captureNotice, savedRecordingNote } from "./call-recording";
import {
  buildCreateBody,
  buildPatchBody,
  CallRecordReporter,
  dispositionForCall,
  mergeHints,
  parseInviteHints,
  type CallRecordDraft,
  type CreateCallBody,
} from "./call-records";
import { conferenceStatusLabel, dialThirdParty, dropThirdParty, idleConference, joinThirdParty, type ConferenceState } from "./conference";
import { parseMessageWaiting } from "./mwi";
import { classifyNotifyBody, normalizeWatchedExtension, sameWatchedExtension } from "./presence";
import { containsSecretValue, takeLeakedSecrets } from "./secrets";
import {
  defaultSipPort,
  endpointFromUri,
  extractSipFrames,
  firstRouteHop,
  parseSipMessage,
  prepareClientMessage,
  requestUriHop,
  rewriteTopVia,
} from "./sip-wire";
import { orderAudioCodecs } from "./sdp";
import { voicemailNumberOf } from "./types";

function phone(overrides: Partial<ControlledPhone> = {}): ControlledPhone {
  return {
    ready: true,
    accountIds: new Set(["acct-1"]),
    callIds: new Set(["call-1"]),
    dial: () => Promise.resolve("call-9"),
    answer: () => Promise.resolve(),
    decline: () => Promise.resolve(),
    ignore: () => Promise.resolve(),
    hangup: () => Promise.resolve(),
    hold: () => Promise.resolve(),
    resume: () => Promise.resolve(),
    mute: () => undefined,
    dtmf: () => Promise.resolve(),
    blindTransfer: () => Promise.resolve(),
    beginAttendedTransfer: () => Promise.resolve(),
    completeAttendedTransfer: () => Promise.resolve(),
    cancelAttendedTransfer: () => Promise.resolve(),
    addConferenceParty: () => Promise.resolve(),
    dropConferenceParty: () => Promise.resolve(),
    selectAccount: () => Promise.resolve(),
    ...overrides,
  };
}

test("call-control covers remaining routes, rejects, and phone errors", async () => {
  assert.deepEqual(parseCallControlRequest("POST", "/v1/accounts/acct-1/select"), {
    type: "selectAccount",
    accountId: "acct-1",
  });
  assert.equal((parseCallControlRequest("POST", "/v1/accounts/bad id/select") as { status: number }).status, 400);
  assert.equal((parseCallControlRequest("POST", "/v1/accounts/acct-1/select", { extra: true }) as { status: number }).status, 400);
  assert.equal((parseCallControlRequest("POST", "/v1/calls/call-1/transfer", { complete: true }) as { type: string }).type, "completeAttendedTransfer");
  assert.equal((parseCallControlRequest("POST", "/v1/calls/call-1/transfer", { cancel: true }) as { type: string }).type, "cancelAttendedTransfer");
  assert.equal((parseCallControlRequest("POST", "/v1/calls/call-1/transfer", {}) as { status: number }).status, 400);
  assert.equal((parseCallControlRequest("POST", "/v1/calls", { number: "1002", extra: true }) as { status: number }).status, 400);
  assert.equal((parseCallControlRequest("POST", "/v1/calls/bad id/hold") as { status: number }).status, 400);
  assert.equal((parseCallControlRequest("GET", "/v1/events") as { status: number }).status, 405);
  assert.equal((parseCallControlRequest("POST", "/v1/calls/call-1/nope") as { status: number }).status, 404);

  const live = phone();
  assert.equal((await executeCallControl(live, { type: "selectAccount", accountId: "missing" })).status, 404);
  assert.equal((await executeCallControl(live, { type: "selectAccount", accountId: "acct-1" })).status, 200);
  assert.equal((await executeCallControl(live, { type: "dial", number: "1002", accountId: "missing" })).status, 404);
  assert.equal((await executeCallControl(live, { type: "answer", callId: "call-1" })).status, 200);
  assert.equal((await executeCallControl(live, { type: "decline", callId: "call-1" })).status, 200);
  assert.equal((await executeCallControl(live, { type: "ignore", callId: "call-1" })).status, 200);
  assert.equal((await executeCallControl(live, { type: "resume", callId: "call-1" })).status, 200);
  assert.equal((await executeCallControl(live, { type: "mute", callId: "call-1", muted: false })).status, 200);
  assert.equal((await executeCallControl(live, { type: "dtmf", callId: "call-1", tones: "5" })).status, 200);
  assert.equal((await executeCallControl(live, { type: "blindTransfer", callId: "call-1", target: "1003" })).status, 200);
  assert.equal((await executeCallControl(live, { type: "beginAttendedTransfer", callId: "call-1", target: "1003" })).status, 200);
  assert.equal((await executeCallControl(live, { type: "completeAttendedTransfer", callId: "call-1" })).status, 200);
  assert.equal((await executeCallControl(live, { type: "cancelAttendedTransfer", callId: "call-1" })).status, 200);
  assert.equal((await executeCallControl(live, { type: "hangup", callId: "call-1" })).status, 200);
  assert.equal((await executeCallControl(phone({ ready: false }), { type: "hold", callId: "call-1" })).status, 503);
  assert.equal((await executeCallControl(live, { type: "nope" } as never)).status, 404);
  assert.equal((parseCallControlRequest("POST", "/v1/calls/call-1/conference", {}) as { status: number }).status, 400);
  assert.equal((parseCallControlRequest("POST", "/v1/calls/call-1/conference", { drop: true }) as { type: string }).type, "dropConferenceParty");
  assert.equal((parseCallControlRequest("POST", "/v1/calls/call-1/conference", { number: "1003" }) as { type: string }).type, "addConferenceParty");
  assert.equal((parseCallControlRequest("POST", "/v1/calls/call-1/conference", { drop: false }) as { status: number }).status, 400);
  assert.equal((parseCallControlRequest("POST", "/v1/calls/call-1/conference", "nope") as { status: number }).status, 400);
  assert.equal((parseCallControlRequest("POST", "/v1/calls/call-1/transfer", { attended: true, complete: true }) as { type: string }).type, "completeAttendedTransfer");
  assert.equal((parseCallControlRequest("POST", "/v1/calls/call-1/transfer", { target: "1003", complete: true }) as { status: number }).status, 400);
  assert.equal((parseCallControlRequest("POST", "/v1/calls/call-1/transfer", { attended: true, target: "1003" }) as { type: string }).type, "beginAttendedTransfer");
  assert.equal((parseCallControlRequest("POST", "/v1/calls/call-1/conference", { number: "" }) as { status: number }).status, 400);
  assert.equal((parseCallControlRequest("POST", "/v1/calls/call-1/conference", { drop: true, number: "1003" }) as { status: number }).status, 400);
  assert.equal((parseCallControlRequest("POST", "/v1/calls/call-1/transfer", { target: "" }) as { status: number }).status, 400);
  assert.equal((parseCallControlRequest("POST", "/v1/calls/call-1/transfer", { attended: true }) as { status: number }).status, 400);
  assert.equal((parseCallControlRequest("POST", "/v1/calls/call-1/transfer", "nope") as { status: number }).status, 400);
  assert.equal((parseCallControlRequest("POST", "/v1/calls/call-1/transfer", { extra: true }) as { status: number }).status, 400);

  const failing = phone({ hold: () => Promise.reject(new Error("already held")) });
  const failed = await executeCallControl(failing, { type: "hold", callId: "call-1" });
  assert.equal(failed.status, 400);
  assert.equal(failed.body.error, "already held");
  const throwing = phone({ hold: () => Promise.reject("nope") });
  assert.equal((await executeCallControl(throwing, { type: "hold", callId: "call-1" })).status, 400);

  assert.equal(parseCallControlState(null), null);
  assert.equal(parseCallControlState({ ready: true, accounts: "no", calls: [] }), null);
  assert.equal(parseCallControlState({ ready: true, activeAccountId: 1, accounts: [], calls: [] }), null);
  const longName = "n".repeat(200);
  const parsed = parseCallControlState({
    ready: true,
    activeAccountId: null,
    accounts: [
      {
        id: "acct-1",
        displayName: longName,
        username: "1001",
        domain: "127.0.0.1",
        enabled: true,
        line: null,
      },
    ],
    calls: [
      {
        id: "call-1",
        accountId: "acct-1",
        accountLabel: "Desk",
        direction: "outgoing",
        phase: "connected",
        remoteNumber: "1002",
        remoteName: "Ada",
        startedAt: 1,
        answeredAt: 2,
        muted: false,
        held: false,
        earlyMedia: false,
        ignored: false,
        parentCallId: "call-0",
        consultCallId: "call-2",
      },
    ],
  });
  assert.equal(parsed?.accounts[0]?.displayName.length, 120);
  assert.equal(parsed?.calls[0]?.answeredAt, 2);
  assert.equal(parsed?.calls[0]?.parentCallId, "call-0");
  assert.equal(
    parseCallControlState({
      ready: true,
      activeAccountId: null,
      accounts: [{ id: "acct-1", displayName: "A", username: "1", domain: "d", enabled: true, line: { state: "nope", detail: "" } }],
      calls: [],
    }),
    null,
  );
  assert.equal(
    parseCallControlState({
      ready: true,
      activeAccountId: null,
      accounts: [{ id: "acct-1", displayName: "A", domain: "d", enabled: true, line: null }],
      calls: [],
    }),
    null,
  );
});

test("recording notes cover remote capture and unknown files", () => {
  assert.equal(captureNotice("remote"), "Recording remote audio only. The microphone is not available.");
  assert.equal(savedRecordingNote("20261206-213900-007-remote-1002.webm"), "Remote audio only");
  assert.equal(savedRecordingNote("notes.txt"), null);
  assert.equal(captureFromFileName("notes.txt"), null);
});

test("call records cover dispositions, patches, hints, and reporter updates", async () => {
  assert.equal(dispositionForCall({ answered: false, held: false, transferred: false, failed: false, ended: false }), "ringing");
  assert.equal(dispositionForCall({ answered: false, held: false, transferred: true, failed: false, ended: true }), "transferred");
  assert.equal(dispositionForCall({ answered: false, held: false, transferred: false, failed: true, ended: true }), "failed");
  assert.equal(dispositionForCall({ answered: false, held: false, transferred: false, failed: false, ended: true }), "missed");
  assert.equal(dispositionForCall({ answered: false, held: true, transferred: false, failed: false, ended: false }), "answered");

  const previous: CreateCallBody = {
    callId: "c1",
    extension: "1001",
    account: "sales",
    direction: "inbound",
    remoteParty: { number: "1002", displayName: "Ada" },
    startedAt: "2026-12-05T16:00:00.000Z",
    disposition: "ringing",
  };
  const next: CreateCallBody = {
    ...previous,
    extension: "1009",
    account: "support",
    direction: "outbound",
    startedAt: "2026-12-05T16:00:01.000Z",
    disposition: "answered",
    answeredAt: "2026-12-05T16:00:02.000Z",
    endedAt: "2026-12-05T16:01:00.000Z",
    queueName: "Lab",
    queueExtension: "8000",
    sipCallId: "sip-1",
    outboundRule: { id: "r1", name: "Local" },
    metadata: { site: "west" },
    remoteParty: { number: "1003", displayName: "Ben" },
    ringSeconds: 2,
  };
  const patch = buildPatchBody(previous, next);
  assert.equal(patch?.queueExtension, "8000");
  assert.equal(patch?.outboundRule?.name, "Local");
  assert.equal(patch?.remoteParty?.displayName, "Ben");
  assert.equal(buildPatchBody(previous, previous), null);

  const hints = parseInviteHints({
    "X-Queue-Name": "sip:8000@pbx.example",
    Diversion: "<sip:8000@pbx.example>;reason=unconditional",
    "History-Info": "<sip:1001@pbx.example>, <sip:8000@pbx.example?cause=302>",
    "X-Outbound-Rule": "Local",
    "X-Outbound-Rule-Id": "r1",
    "X-Queue-Wait": "1:02:03",
    "X-PBX-Note": ["one", "two"],
  });
  assert.doesNotThrow(() => parseInviteHints({ Diversion: "<sip:%ZZ@pbx.example>" }));
  assert.equal(parseInviteHints({ "X-PBX-Site": "west" }).metadata?.["X-PBX-Site"], "west");
  assert.ok(hints.queueExtension || hints.queueName || hints.outboundRule);
  assert.equal(hints.queueWaitSeconds, 3723);
  assert.deepEqual(mergeHints({ queueName: "a" }, { queueExtension: "8000", outboundRule: { id: "r1" } }).queueExtension, "8000");

  const invalid: CallRecordDraft = {
    localId: "bad",
    callId: "bad id",
    extension: "1001",
    direction: "inbound",
    remoteNumber: "1002",
    startedAt: "not-a-time",
    disposition: "ringing",
    hints: {},
  };
  assert.equal(buildCreateBody(invalid), null);

  const published: string[] = [];
  const reporter = new CallRecordReporter({
    create: (body) => {
      published.push(`create:${body.callId}`);
      return Promise.resolve(true);
    },
    patch: (_callId, body) => {
      published.push(`patch:${body.disposition ?? "update"}`);
      return Promise.resolve(true);
    },
  });
  reporter.start({
    localId: "local-1",
    callId: "c1call",
    extension: "1001",
    accountId: "sales",
    direction: "inbound",
    remoteNumber: "1002",
    remoteDisplayName: "Ada",
    startedAt: "2026-12-05T16:00:00.000Z",
    disposition: "ringing",
    sipCallId: "sip-1",
    hints: {},
  });
  reporter.start({
    localId: "local-1",
    callId: "c1call",
    extension: "1001",
    direction: "inbound",
    remoteNumber: "1002",
    startedAt: "2026-12-05T16:00:00.000Z",
    disposition: "ringing",
    hints: {},
  });
  await reporter.idle();
  reporter.noteHints("missing", hints);
  reporter.noteHints("local-1", hints);
  reporter.noteHints("local-1", hints);
  reporter.markTransferred("local-1");
  reporter.markTransferred("local-1");
  reporter.markTransferred("missing");
  reporter.markAnswered("local-1", "2026-12-05T16:00:02.000Z");
  await reporter.idle();
  assert.ok(published.length >= 2);
});

test("conference, voicemail, presence, secrets, SIP wire, SDP, and types cover remaining branches", () => {
  const idle = idleConference({
    selfNumber: "1001",
    selfName: "Agent",
    originalNumber: "1002",
    originalName: "Desk",
  });
  const dialing = dialThirdParty(idle, "1003");
  assert.equal(conferenceStatusLabel(dialing), "Dialing third party");
  assert.equal(conferenceStatusLabel(idle), null);
  assert.equal(dropThirdParty(dialing).phase, "dropped");
  assert.equal(joinThirdParty(dialing, { callId: "call-3", number: "  ", name: "  " }).parties[2]?.number, "1003");
  assert.equal(
    joinThirdParty({ ...idle, phase: "dialing" }, { callId: "call-3", number: "", name: "Ben" }).parties[2]?.number,
    "",
  );
  assert.throws(
    () => joinThirdParty({ phase: "dialing", parties: [] } as ConferenceState, { callId: "call-3", number: "1003", name: "Ben" }),
    /missing a connected party/,
  );

  assert.equal(parseMessageWaiting({ messagesWaiting: "maybe" }), undefined);
  assert.equal(normalizeWatchedExtension("sip:1002@pbx.example;transport=udp"), "sip:1002@pbx.example");
  assert.equal(normalizeWatchedExtension("sip:bad"), undefined);
  assert.equal(normalizeWatchedExtension(""), undefined);
  assert.equal(sameWatchedExtension(" 1002 ", "1002"), true);
  assert.equal(
    classifyNotifyBody("application/pidf+xml", "<presence><tuple><status><basic>closed</basic></status></tuple></presence>"),
    "unknown",
  );

  assert.equal(containsSecretValue({ password: "x" }, ""), false);
  assert.equal(takeLeakedSecrets({ password: "  ", sipPassword: "" }).sipPassword, undefined);
  assert.equal(takeLeakedSecrets({ turnUsername: "turn-user" }).turnUsername, "turn-user");

  assert.equal(defaultSipPort("tls"), 5061);
  assert.equal(defaultSipPort("wss"), 443);
  assert.equal(defaultSipPort("ws"), 80);
  assert.equal(defaultSipPort("udp"), 5060);
  assert.deepEqual(endpointFromUri("sip:[2001:db8::1]:5080", 5060), { host: "2001:db8::1", port: 5080 });
  assert.equal(endpointFromUri("sip:[2001:db8::1", 5060), null);
  assert.deepEqual(endpointFromUri("sip:[2001:db8::1]", 5060), { host: "2001:db8::1", port: 5060 });
  assert.equal(endpointFromUri("", 5060), null);
  const lf = parseSipMessage("OPTIONS sip:pbx SIP/2.0\nVia: SIP/2.0/UDP 127.0.0.1\n\n");
  assert.equal(lf?.method, "OPTIONS");
  const folded = parseSipMessage("OPTIONS sip:pbx SIP/2.0\r\nVia: SIP/2.0/UDP\r\n 127.0.0.1\r\n\r\n");
  assert.ok(folded);
  assert.equal(parseSipMessage("OPTIONS sip:pbx SIP/2.0"), null);
  const framed = extractSipFrames(Buffer.from("OPTIONS sip:pbx SIP/2.0\r\nContent-Length: 0\r\n\r\n leftover"));
  assert.equal(framed.messages.length, 1);
  assert.equal(prepareClientMessage("not sip", { viaHost: "127.0.0.1", viaPort: 1, contactHost: "127.0.0.1", contactPort: 1, transport: "udp" }), null);
  const routed = parseSipMessage(
    "INVITE sip:1002@pbx SIP/2.0\r\nVia: SIP/2.0/UDP 127.0.0.1\r\nRoute: <sip:proxy.example:5080;lr>\r\nTo: <sip:1002@pbx>;tag=abc\r\n\r\n",
  );
  assert.ok(routed);
  assert.deepEqual(firstRouteHop(routed, 5060), { host: "proxy.example", port: 5080 });
  assert.deepEqual(requestUriHop(routed, 5060), { host: "pbx", port: 5060 });
  assert.equal(rewriteTopVia({ startLine: "x", headers: [], body: "", isRequest: true }, "UDP", "127.0.0.1", 5060), null);

  const sdp = ["v=0", "m=audio 9 UDP/TLS/RTP/SAVPF 0", "a=rtpmap:0 PCMU/8000", "m=audio"].join("\r\n");
  assert.match(orderAudioCodecs(sdp), /m=audio 9 UDP\/TLS\/RTP\/SAVPF 0/);
  assert.equal(voicemailNumberOf(undefined), "*97");
  assert.equal(voicemailNumberOf("  "), "");
  assert.equal(parseInviteHints({ "x-pbx-site": "west" }).metadata?.["X-Pbx-Site"], "west");
});
