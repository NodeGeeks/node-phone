import assert from "node:assert/strict";
import test from "node:test";
import {
  authorizeCallControl,
  parseCallControlRequest,
  parseCallControlState,
} from "./call-control";
import { recordingFileName, startRecording, stopRecording, initialRecorderState } from "./call-recording";
import {
  CallRecordReporter,
  buildCreateBody,
  buildPatchBody,
  measuredSeconds,
  parseInviteHints,
  type CallRecordDraft,
} from "./call-records";
import {
  attachThirdCall,
  audioMix,
  dialThirdParty,
  dropThirdParty,
  idleConference,
  joinThirdParty,
  usesLocalMix,
} from "./conference";
import { classifyNotifyBody } from "./presence";
import { orderAudioCodecs } from "./sdp";
import {
  endpointFromUri,
  extractSipFrames,
  parseSipMessage,
  prepareClientMessage,
  prepareServerMessage,
  restoreTopVia,
  rewriteTopVia,
} from "./sip-wire";

const STARTED = "2026-12-05T16:00:00.000Z";

function draft(overrides: Partial<CallRecordDraft> = {}): CallRecordDraft {
  return {
    localId: "local-1",
    callId: "c1callidc1callidc1callidc1callid",
    extension: "1001",
    direction: "inbound",
    remoteNumber: "1002",
    startedAt: STARTED,
    disposition: "ringing",
    hints: {},
    ...overrides,
  };
}

test("shared parsers cover the remaining statement branches", async () => {
  assert.equal(authorizeCallControl({ authorization: "Bearer x", host: "127.0.0.1", origin: undefined, token: "" })?.status, 401);
  assert.equal(
    parseCallControlState({ ready: true, activeAccountId: null, accounts: "nope", calls: [] }),
    null,
  );
  assert.equal((parseCallControlRequest("POST", "/v1/calls", { number: "1002", accountId: 12 }) as { status: number }).status, 400);
  assert.equal((parseCallControlRequest("POST", "/v1/calls/call-1/dtmf", "5") as { status: number }).status, 400);
  assert.equal((parseCallControlRequest("POST", "/v1/calls/call-1/transfer", "1003") as { status: number }).status, 400);
  assert.equal((parseCallControlRequest("POST", "/v1/calls", { number: 1002 }) as { status: number }).status, 400);
  assert.equal(parseCallControlState({
    ready: true,
    activeAccountId: null,
    accounts: [{ id: "acct-1", displayName: "A", username: "1", domain: "d", enabled: "yes", line: null }],
    calls: [],
  }), null);
  assert.equal(parseCallControlState({
    ready: true,
    activeAccountId: null,
    accounts: [],
    calls: [{ id: 1 }],
  }), null);
  const baseCall = {
    id: "call-1",
    accountId: "acct-1",
    direction: "outbound",
    phase: "connected",
    remoteNumber: "1002",
    remoteName: "Desk",
    startedAt: 1,
    muted: false,
    held: false,
    earlyMedia: false,
    ignored: false,
    accountLabel: "Agent",
  };
  assert.equal(parseCallControlState({ ready: true, activeAccountId: null, accounts: [], calls: [{ ...baseCall, accountId: 1 }] }), null);
  assert.equal(parseCallControlState({ ready: true, activeAccountId: null, accounts: [], calls: [{ ...baseCall, direction: "sideways" }] }), null);
  assert.equal(parseCallControlState({ ready: true, activeAccountId: null, accounts: [], calls: [{ ...baseCall, phase: "queued" }] }), null);
  assert.equal(parseCallControlState({ ready: true, activeAccountId: null, accounts: [], calls: [{ ...baseCall, remoteNumber: 1002 }] }), null);
  assert.equal(parseCallControlState({ ready: true, activeAccountId: null, accounts: [], calls: [{ ...baseCall, startedAt: "now" }] }), null);
  assert.equal(parseCallControlState({ ready: true, activeAccountId: null, accounts: [], calls: [{ ...baseCall, muted: "no" }] }), null);
  assert.equal(parseCallControlState({ ready: true, activeAccountId: null, accounts: [], calls: [{ ...baseCall, earlyMedia: "no" }] }), null);
  assert.equal(parseCallControlState({ ready: true, activeAccountId: null, accounts: [], calls: [{ ...baseCall, accountLabel: 1 }] }), null);
  assert.equal(parseCallControlState({
    ready: true,
    activeAccountId: null,
    accounts: [],
    calls: [{ ...baseCall, conference: { phase: "joined", parties: "nope" } }],
  }), null);
  assert.equal(parseCallControlState({
    ready: true,
    activeAccountId: null,
    accounts: [],
    calls: [{ ...baseCall, conference: { phase: "joined", parties: [{ role: "self", status: "connected", number: "1001", name: "A" }] } }],
  }), null);
  assert.equal(parseCallControlState({
    ready: true,
    activeAccountId: null,
    accounts: [],
    calls: [{
      ...baseCall,
      conference: {
        phase: "joined",
        parties: [
          { role: "guest", status: "connected", number: "1001", name: "A" },
          { role: "original", status: "connected", number: "1002", name: "B" },
        ],
      },
    }],
  }), null);
  assert.equal(parseCallControlState({
    ready: true,
    activeAccountId: null,
    accounts: [],
    calls: [{
      ...baseCall,
      conference: {
        phase: "joined",
        parties: [
          { role: "self", status: "ringing", number: "1001", name: "A" },
          { role: "original", status: "connected", number: "1002", name: "B" },
        ],
      },
    }],
  }), null);
  assert.equal(parseCallControlState({
    ready: true,
    activeAccountId: null,
    accounts: [],
    calls: [{
      ...baseCall,
      conference: {
        phase: "joined",
        parties: [
          { role: "self", status: "connected", number: 1001, name: "A" },
          { role: "original", status: "connected", number: "1002", name: "B" },
        ],
      },
    }],
  }), null);

  assert.throws(() => startRecording(initialRecorderState(), {
    callId: "c1",
    remoteNumber: "1002",
    startedAt: Number.NaN,
    streams: { local: true, remote: true },
  }), /time/);
  const recording = startRecording(initialRecorderState(), {
    callId: "c1",
    remoteNumber: "1002",
    startedAt: 1,
    streams: { local: true, remote: true },
  });
  assert.throws(() => stopRecording(recording, Number.NaN), /time/);
  assert.throws(() => recordingFileName("1002", Number.NaN, "both"), /time/);

  assert.equal(buildCreateBody(draft({ disposition: "queued" as CallRecordDraft["disposition"] })), null);
  const created = buildCreateBody(draft({ remoteDisplayName: "Desk" }));
  assert.ok(created);
  const renamed = buildCreateBody(draft({ remoteDisplayName: "Front desk" }));
  assert.ok(renamed);
  assert.equal(buildPatchBody(created, renamed)?.remoteParty?.displayName, "Front desk");

  const hints = parseInviteHints({
    "x-queue": "Support",
    "X-Asterisk-Queue": "1008",
    diversion: "<sip:Sales@127.0.0.1>",
    "history-info": "<sip:1009@127.0.0.1>;index=1, <sip:1001@127.0.0.1>;index=1.1;cause=302",
    "x-cid-name": "\u0001\u0002",
    "x-cid-num": "1002",
    "X-CID-NUM": "1003",
  }, { localExtension: "1001" });
  assert.equal(hints.queueName, "Support");
  assert.equal(hints.queueExtension, "1008");
  parseInviteHints({ diversion: "<sip:QueueName@127.0.0.1>" }, { localExtension: "1001" });
  parseInviteHints({ "history-info": "<sip:only@127.0.0.1>" });
  parseInviteHints({ diversion: "not-a-uri" });
  parseInviteHints({ diversion: "<sip>" });
  parseInviteHints({ diversion: "<sip:@127.0.0.1>" });
  parseInviteHints({ diversion: "<sip:\"Ops, Night\"@127.0.0.1>, <sip:1002@127.0.0.1>" });
  parseInviteHints({ "x-queue-name": "\"Sales\"" });
  parseInviteHints({ "x-queue": "1008" });
  parseInviteHints({ "x-queue": "Support" });
  parseInviteHints({ diversion: "<sip:1008@127.0.0.1>" }, { localExtension: "1001" });
  parseInviteHints({ diversion: "<sip:Night Desk@127.0.0.1>" }, { localExtension: "1001" });
  parseInviteHints({ "x-queue-name": "\u0001" });
  parseInviteHints({ "x-cid-name": "Desk", "X-CID-NAME": "Other" });
  parseInviteHints({ diversion: "<sip:\"Ops, Night\"@127.0.0.1>, <sip:1002@127.0.0.1>" });
  parseInviteHints({ diversion: "sip:1002@127.0.0.1" });
  parseInviteHints({ diversion: "<:1002@127.0.0.1>" });
  parseInviteHints({ diversion: "<sip:@127.0.0.1>" });
  parseInviteHints({ "history-info": "not-a-uri, also-bad" });
  buildCreateBody(draft({ extension: "bad extension" }));
  buildCreateBody(draft({ extension: "has/slash" }));

  assert.equal(measuredSeconds({
    startedAtMs: 1,
    holdClosedMs: 0,
    muteClosedMs: 0,
    queueWaitSeconds: 12,
  }, 2).queueWaitSeconds, 12);

  const reporter = new CallRecordReporter({
    create: () => new Promise((resolve) => setTimeout(() => resolve(true), 30)),
    patch: () => Promise.resolve(true),
  });
  reporter.start(draft());
  reporter.markAnswered(draft().localId, STARTED);
  await reporter.idle();
  reporter.markTransferred("missing-local");
  (reporter as unknown as { publish: (localId: string) => void }).publish("missing-local");
  const emptied = new CallRecordReporter({
    create: () => Promise.resolve(true),
    patch: () => Promise.resolve(true),
  });
  emptied.start(draft({ localId: "local-3" }));
  await emptied.idle();
  const emptiedDraft = (emptied as unknown as { drafts: Map<string, CallRecordDraft> }).drafts.get("local-3");
  if (emptiedDraft) emptiedDraft.extension = "bad extension";
  emptied.markTransferred("local-3");
  await emptied.idle();
  const broken = new CallRecordReporter({
    create: () => Promise.resolve(true),
    patch: () => Promise.resolve(true),
  });
  broken.start(draft({ localId: "local-2" }));
  await broken.idle();
  const stored = (broken as unknown as { drafts: Map<string, CallRecordDraft> }).drafts.get("local-2");
  if (stored) stored.extension = "";
  broken.markTransferred("local-2");
  await broken.idle();

  const idle = idleConference({ selfNumber: "1001", selfName: "Agent", originalNumber: "1002", originalName: "Desk" });
  const dialing = dialThirdParty(idle, "1003");
  assert.throws(() => attachThirdCall(dialing, "  "), /no id/);
  assert.throws(() => joinThirdParty(dialing, { callId: "  ", number: "1003", name: "Pat" }), /no id/);
  assert.throws(() => dropThirdParty({ phase: "dialing", parties: dialing.parties.filter((party) => party.role !== "third") }), /no third party/);
  assert.equal(usesLocalMix(idle), false);
  assert.equal(audioMix(idle).length > 0, true);
  const joined = joinThirdParty(attachThirdCall(dialing, "third-1"), { callId: "third-1", number: "1003", name: "Pat" });
  assert.equal(usesLocalMix(joined), true);
  assert.equal(audioMix(joined).length, 3);

  assert.equal(classifyNotifyBody("text/plain", "<presence><tuple><status><basic>open</basic></status></tuple></presence>"), "idle");
  assert.equal(classifyNotifyBody(undefined, "<basic>closed</basic>"), "unknown");

  assert.equal(orderAudioCodecs("m=audio 9 UDP/TLS/RTP/SAVPF"), "m=audio 9 UDP/TLS/RTP/SAVPF");
  assert.match(orderAudioCodecs("m=audio 9 UDP/TLS/RTP/SAVPF 0 8\r\na=rtpmap:0 PCMU/8000"), /m=audio/);
  assert.match(orderAudioCodecs("m=audio 9 UDP/TLS/RTP/SAVPF 96 0\r\na=rtpmap:0 PCMU/8000"), /96/);

  assert.equal(endpointFromUri("sip:[2001:db8::1]:notaport", 5060), null);
  assert.equal(endpointFromUri(`sip:[2001:db8::1]:${"9".repeat(400)}`, 5060), null);
  assert.equal(endpointFromUri("sip:[]:5060", 5060), null);
  assert.equal(endpointFromUri(`sip:127.0.0.1:${"9".repeat(400)}`, 5060), null);
  const lf = parseSipMessage("OPTIONS sip:127.0.0.1 SIP/2.0\nVia: SIP/2.0/UDP 127.0.0.1:5060\n\n");
  assert.ok(lf);
  assert.equal(parseSipMessage("\n\n"), null);
  const folded = parseSipMessage("OPTIONS sip:127.0.0.1 SIP/2.0\r\nnot-a-header\r\nVia: SIP/2.0/UDP 127.0.0.1:5060;branch=z9hG4bK1\r\n\r\n");
  assert.ok(folded);
  const via = parseSipMessage("OPTIONS sip:127.0.0.1 SIP/2.0\r\nVia: SIP/2.0/UDP 127.0.0.1:5060;branch=z9hG4bK1\r\n\r\n");
  assert.ok(via);
  rewriteTopVia(via, "UDP", "127.0.0.1", 5060);
  const withRport = parseSipMessage("OPTIONS sip:127.0.0.1 SIP/2.0\r\nVia: SIP/2.0/UDP 127.0.0.1:5060;branch=z9hG4bK1;rport\r\n\r\n");
  assert.ok(withRport);
  rewriteTopVia(withRport, "UDP", "127.0.0.1", 5060);
  restoreTopVia(via, "SIP/2.0/UDP 127.0.0.1:5060;branch=z9hG4bK1");
  const noVia = parseSipMessage("OPTIONS sip:127.0.0.1 SIP/2.0\r\nFrom: <sip:1001@127.0.0.1>\r\n\r\n");
  assert.ok(noVia);
  restoreTopVia(noVia, "Via: SIP/2.0/UDP 127.0.0.1");
  assert.equal(prepareServerMessage("not sip", new Map()), null);
  const registerOk = [
    "SIP/2.0 200 OK",
    "Via: SIP/2.0/UDP 127.0.0.1:5060;branch=z9hG4bKreg",
    "From: <sip:1001@127.0.0.1>;tag=a",
    "To: <sip:1001@127.0.0.1>;tag=b",
    "Call-ID: reg",
    "CSeq: 1 REGISTER",
    "Contact: <sip:1001@127.0.0.1>",
    "Content-Length: 0",
    "",
    "",
  ].join("\r\n");
  prepareServerMessage(registerOk, new Map([["z9hG4bKreg", "SIP/2.0/WSS abc;branch=z9hG4bKreg"]]), new Map([["z9hG4bKreg", []]]));
  prepareServerMessage(
    registerOk,
    new Map([["z9hG4bKreg", "SIP/2.0/WSS abc;branch=z9hG4bKreg"]]),
    new Map([["z9hG4bKreg", ["", "<sip:1001@127.0.0.1>"]]]),
  );
  extractSipFrames(new Uint8Array());
  prepareClientMessage("OPTIONS sip:127.0.0.1 SIP/2.0\r\nVia: SIP/2.0/WSS host;branch=z9\r\n\r\n", {
    viaHost: "127.0.0.1",
    viaPort: 5060,
    contactHost: "127.0.0.1",
    contactPort: 5060,
    transport: "udp",
  });
});
