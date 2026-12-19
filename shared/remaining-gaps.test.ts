import assert from "node:assert/strict";
import test from "node:test";
import {
  authorizeCallControl,
  executeCallControl,
  isLoopbackHost,
  parseCallControlRequest,
  parseCallControlState,
  type ControlledPhone,
} from "./call-control";
import { startRecording, stopRecording, initialRecorderState, recordingFileName } from "./call-recording";
import {
  CallRecordReporter,
  buildCreateBody,
  buildPatchBody,
  measuredSeconds,
  parseInviteHints,
  type CallRecordDraft,
  type CreateCallBody,
} from "./call-records";
import { attachThirdCall, audioMix, dialThirdParty, dropThirdParty, idleConference, joinThirdParty } from "./conference";
import { applyMessageWaiting, parseMessageWaiting, parseVoiceMessageHeader } from "./mwi";
import { PresenceBook, classifyNotifyBody, normalizeWatchedExtension } from "./presence";
import { orderAudioCodecs } from "./sdp";
import { containsSecretValue, takeLeakedSecrets } from "./secrets";
import {
  endpointFromUri,
  extractSipFrames,
  firstRouteHop,
  formatSipHost,
  parseSipMessage,
  prepareClientMessage,
  prepareServerMessage,
  requestUriHop,
  rewriteTopVia,
} from "./sip-wire";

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

const STARTED = "2026-12-05T16:00:00.000Z";

function draft(overrides: Partial<CallRecordDraft> = {}): CallRecordDraft {
  return {
    localId: "local-1",
    callId: "c1call",
    extension: "1001",
    direction: "inbound",
    remoteNumber: "1002",
    startedAt: STARTED,
    disposition: "ringing",
    hints: {},
    ...overrides,
  };
}

test("call control, SIP wire, records, and presence cover the remaining statement branches", async () => {
  assert.equal(isLoopbackHost(undefined), false);
  assert.equal(isLoopbackHost("  [::1]:8080 "), true);
  assert.equal(isLoopbackHost("example.com"), false);
  assert.equal(authorizeCallControl({ authorization: "Basic x", host: "127.0.0.1", origin: undefined, token: "secret" })?.status, 401);
  assert.equal((parseCallControlRequest("post", "/v1/calls/", { number: "1002", accountId: "not an id" }) as { status: number }).status, 400);
  assert.equal((parseCallControlRequest("POST", "/v1/calls/call-1/mute", { muted: "yes" }) as { status: number }).status, 400);
  assert.equal((parseCallControlRequest("POST", "/v1/calls/call-1/dtmf", { tones: "Z" }) as { status: number }).status, 400);
  assert.equal((parseCallControlRequest("POST", "/v1/calls/call-1/answer", { extra: true }) as { status: number }).status, 400);
  assert.equal((await executeCallControl(phone({ dial: () => Promise.reject(new Error("")) }), { type: "dial", number: "1002" })).body.error, "The phone could not complete that request.");
  assert.equal(
    parseCallControlState({
      ready: true,
      activeAccountId: "acct-1",
      accounts: Array.from({ length: 33 }, (_, index) => ({
        id: `acct-${index}`,
        displayName: "A",
        username: "1",
        domain: "d",
        enabled: true,
        line: null,
      })),
      calls: [],
    }),
    null,
  );
  assert.equal(
    parseCallControlState({
      ready: true,
      activeAccountId: null,
      accounts: [{ id: "acct-1", displayName: "A", username: "1", domain: "d", enabled: true, line: { state: "registered", detail: 1 } }],
      calls: [],
    }),
    null,
  );
  const conference = idleConference({ selfNumber: "1001", selfName: "Agent", originalNumber: "1002", originalName: "Desk" });
  assert.equal(
    parseCallControlState({
      ready: true,
      activeAccountId: null,
      accounts: [],
      calls: [
        {
          id: "call-1",
          accountId: "acct-1",
          accountLabel: "A",
          direction: "outgoing",
          phase: "connected",
          remoteNumber: "1002",
          remoteName: "Ada",
          startedAt: 1,
          muted: false,
          held: false,
          earlyMedia: false,
          ignored: false,
          conference: { ...conference, thirdCallId: "bad id" },
        },
      ],
    }),
    null,
  );

  assert.equal(formatSipHost("[2001:db8::1]"), "[2001:db8::1]");
  assert.equal(endpointFromUri("sip:user@", 5060), null);
  assert.equal(endpointFromUri("sip:[::]:nope", 5060), null);
  assert.equal(endpointFromUri("sip:host:nope", 5060)?.port, 5060);
  const bare = parseSipMessage("OPTIONS sip:pbx SIP/2.0\r\n\r\n");
  assert.ok(bare);
  assert.equal(rewriteTopVia({ ...bare, headers: bare.headers.filter((header) => header.name !== "via") }, "UDP", "127.0.0.1", 5060), null);
  const viaLess = parseSipMessage("SIP/2.0 200 OK\r\nContent-Length: 0\r\n\r\n");
  assert.ok(viaLess);
  assert.equal(prepareServerMessage("SIP/2.0 200 OK\r\nContent-Length: 0\r\n\r\n", new Map())?.statusCode, 200);
  const restored = prepareServerMessage(
    "SIP/2.0 200 OK\r\nVia: SIP/2.0/UDP 127.0.0.1:5060;branch=z9hG4bKabc\r\nCSeq: 1 REGISTER\r\nContent-Length: 0\r\n\r\n",
    new Map([["z9hG4bKabc", "SIP/2.0/WSS abc.invalid;branch=z9hG4bKabc"]]),
    new Map([["z9hG4bKabc", ["<sip:1001@abc.invalid>"]]]),
  );
  assert.match(restored?.raw ?? "", /abc\.invalid/);
  const routed = parseSipMessage("INVITE sip:1002@pbx SIP/2.0\r\nVia: SIP/2.0/UDP 127.0.0.1\r\nRoute: not-a-uri\r\n\r\n");
  assert.equal(firstRouteHop(routed!, 5060), null);
  assert.equal(requestUriHop({ ...routed!, requestUri: undefined }, 5060), null);
  const frames = extractSipFrames(Buffer.from("\r\n\r\nOPTIONS sip:pbx SIP/2.0\r\nl: 0\r\n\r\n"));
  assert.equal(frames.messages.length, 1);
  assert.equal(prepareClientMessage("SIP/2.0 200 OK\r\nVia: SIP/2.0/WSS a;branch=z9hG4bK1\r\nContent-Length: 0\r\n\r\n", {
    viaHost: "127.0.0.1",
    viaPort: 1,
    contactHost: "127.0.0.1",
    contactPort: 1,
    transport: "udp",
  })?.isRequest, false);

  const previous: CreateCallBody = {
    callId: "c1",
    extension: "1001",
    direction: "inbound",
    remoteParty: { number: "1002" },
    startedAt: STARTED,
    disposition: "ringing",
  };
  assert.equal(buildPatchBody(previous, { ...previous, remoteParty: { number: "1002", displayName: "Ada" } })?.remoteParty?.displayName, "Ada");
  assert.equal(buildCreateBody(draft({ direction: "sideways" as "inbound" })), null);
  assert.equal(buildCreateBody(draft({ remoteDisplayName: "Ada", hints: { queueName: "Lab", outboundRule: { id: "r1" }, metadata: { Site: "west" } }, answeredAt: STARTED, sipCallId: "sip-1" }))?.queueName, "Lab");
  const hints = parseInviteHints({
    "X-Queue": "not an extension",
    Diversion: "<sip:sales@pbx.example>",
    "History-Info": "<sip:1001@pbx.example>, <sip:8000@pbx.example>",
    "X-PBX-Note": "  ",
  }, { localExtension: "1001" });
  assert.equal(hints.queueName, "not an extension");
  assert.equal(parseInviteHints({ "X-Queue-Wait": "nope" }).queueWaitSeconds, undefined);
  assert.deepEqual(measuredSeconds({
    startedAtMs: 0,
    answeredAtMs: undefined,
    endedAtMs: 2000,
    holdClosedMs: 0,
    muteClosedMs: 0,
  }, 2000).ringSeconds, 2);

  const reporter = new CallRecordReporter({
    create: () => Promise.reject(new Error("down")),
    patch: () => Promise.resolve(false),
  });
  reporter.start(draft({ callId: "bad id" }));
  reporter.start(draft());
  reporter.markAnswered("local-1", STARTED);
  reporter.markAnswered("local-1", STARTED);
  await reporter.idle();
  reporter.noteMetrics("local-1", { holdSeconds: -1 });
  reporter.markEnded("missing", { endedAt: STARTED, answered: false, transferred: false, failed: false });

  const idle = idleConference({ selfNumber: "", selfName: "", originalNumber: "", originalName: "" });
  assert.equal(idle.parties[0]?.name, "You");
  assert.equal(audioMix(idle)[0]?.sink, "local");
  assert.throws(() => attachThirdCall(idle, "call-3"), /being dialed/);
  assert.throws(() => dropThirdParty(idle), /no third party/);
  const dialing = dialThirdParty(idle, "1003");
  assert.throws(() => dialThirdParty(dialing, "1004"), /Drop the current/);
  assert.equal(joinThirdParty(dialing, { callId: "call-3", number: "", name: "" }).parties[2]?.name, "1003");

  assert.equal(parseVoiceMessageHeader("Voice-Message: 2/1 (1/0)")?.urgentNew, 1);
  assert.equal(parseMessageWaiting({ body: "Messages-Waiting: yes\rVoice-Message: nope" })?.waiting, true);
  assert.equal(parseMessageWaiting({ messagesWaiting: "no", voiceMessage: "1/0" })?.waiting, false);
  assert.equal(applyMessageWaiting([{ accountId: "a", newCount: 1, oldCount: 0 }], "a", { waiting: true }).length, 1);
  assert.equal(normalizeWatchedExtension("x".repeat(129)), undefined);
  assert.equal(classifyNotifyBody(undefined, "   "), "unknown");
  assert.equal(classifyNotifyBody("application/dialog-info+xml", "<dialog-info state=\"partial\"></dialog-info>"), "unknown");
  const book = new PresenceBook();
  book.replaceWatched([{ id: "w1", accountId: "a", extension: "1002", label: "Desk" }]);
  book.applyNotify("missing", "application/pidf+xml", "<presence><basic>open</basic></presence>");
  book.noteUnregistered("a");
  assert.equal(book.list()[0]?.state, "unknown");
  assert.equal(orderAudioCodecs("v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\nm=audio"), "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\nm=audio");
  assert.equal(containsSecretValue({ password: "secret" }, "secret"), true);
  assert.equal(takeLeakedSecrets({ authorizationPassword: "pw", turnPassword: "tp" }).sipPassword, "pw");
  assert.throws(() => startRecording(initialRecorderState(), { callId: "", remoteNumber: "1", startedAt: 1, streams: { local: true, remote: false } }), /needs a call/);
  assert.throws(() => stopRecording(initialRecorderState(), 1), /no recording/);
  assert.match(recordingFileName("+++", 1, "local"), /local/);
});
