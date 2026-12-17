import assert from "node:assert/strict";
import test from "node:test";
import {
  authorizeCallControl,
  executeCallControl,
  parseCallControlRequest,
  parseCallControlState,
  type CallControlCommand,
  type ControlledPhone,
} from "./call-control";

const TOKEN = "a".repeat(64);

function phone(overrides: Partial<ControlledPhone> = {}): ControlledPhone & { calls: string[] } {
  const seen: string[] = [];
  return {
    ready: true,
    accountIds: new Set(["acct-1"]),
    callIds: new Set(["call-1"]),
    calls: seen,
    dial: (number) => {
      seen.push(`dial:${number}`);
      return Promise.resolve("call-9");
    },
    answer: (id) => {
      seen.push(`answer:${id}`);
      return Promise.resolve();
    },
    decline: (id) => {
      seen.push(`decline:${id}`);
      return Promise.resolve();
    },
    ignore: (id) => {
      seen.push(`ignore:${id}`);
      return Promise.resolve();
    },
    hangup: (id) => {
      seen.push(`hangup:${id}`);
      return Promise.resolve();
    },
    hold: (id) => {
      seen.push(`hold:${id}`);
      return Promise.resolve();
    },
    resume: (id) => {
      seen.push(`resume:${id}`);
      return Promise.resolve();
    },
    mute: (id, muted) => {
      seen.push(`mute:${id}:${muted}`);
    },
    dtmf: (id, tones) => {
      seen.push(`dtmf:${id}:${tones}`);
      return Promise.resolve();
    },
    blindTransfer: (id, target) => {
      seen.push(`blind:${id}:${target}`);
      return Promise.resolve();
    },
    beginAttendedTransfer: (id, target) => {
      seen.push(`attended:${id}:${target}`);
      return Promise.resolve();
    },
    completeAttendedTransfer: (id) => {
      seen.push(`complete:${id}`);
      return Promise.resolve();
    },
    cancelAttendedTransfer: (id) => {
      seen.push(`cancel:${id}`);
      return Promise.resolve();
    },
    addConferenceParty: (id, number) => {
      seen.push(`conference:${id}:${number}`);
      return Promise.resolve();
    },
    dropConferenceParty: (id) => {
      seen.push(`drop:${id}`);
      return Promise.resolve();
    },
    selectAccount: (id) => {
      seen.push(`select:${id}`);
      return Promise.resolve();
    },
    ...overrides,
  };
}

function command(method: string, path: string, body?: unknown): CallControlCommand {
  const parsed = parseCallControlRequest(method, path, body);
  assert.equal("status" in parsed, false);
  return parsed as CallControlCommand;
}

test("dial, mute, dtmf, and transfer parse into commands", () => {
  assert.deepEqual(command("POST", "/v1/calls", { number: "1002", accountId: "acct-1" }), {
    type: "dial",
    number: "1002",
    accountId: "acct-1",
  });
  assert.deepEqual(command("POST", "/v1/calls/call-1/mute", { muted: true }), {
    type: "mute",
    callId: "call-1",
    muted: true,
  });
  assert.deepEqual(command("POST", "/v1/calls/call-1/dtmf", { tones: "12#" }), {
    type: "dtmf",
    callId: "call-1",
    tones: "12#",
  });
  assert.deepEqual(command("POST", "/v1/calls/call-1/transfer", { target: "1003" }), {
    type: "blindTransfer",
    callId: "call-1",
    target: "1003",
  });
  assert.deepEqual(command("POST", "/v1/calls/call-1/transfer", { target: "1003", attended: true }), {
    type: "beginAttendedTransfer",
    callId: "call-1",
    target: "1003",
  });
  assert.deepEqual(command("POST", "/v1/calls/call-1/answer"), { type: "answer", callId: "call-1" });
  assert.deepEqual(command("POST", "/v1/calls/call-1/conference", { number: "1003" }), {
    type: "addConferenceParty",
    callId: "call-1",
    number: "1003",
  });
  assert.deepEqual(command("POST", "/v1/calls/call-1/conference", { drop: true }), {
    type: "dropConferenceParty",
    callId: "call-1",
  });
});

function rejected(method: string, path: string, body?: unknown): number {
  const parsed = parseCallControlRequest(method, path, body);
  assert.equal("status" in parsed, true);
  return (parsed as { status: number }).status;
}

test("bad call-control requests are rejected before they reach the phone", () => {
  assert.equal(rejected("POST", "/v1/calls", { number: "" }), 400);
  assert.equal(rejected("POST", "/v1/calls/call-1/mute", { muted: "yes" }), 400);
  assert.equal(rejected("POST", "/v1/calls/call-1/dtmf", { tones: "hello" }), 400);
  assert.equal(rejected("POST", "/v1/calls/call-1/transfer", { target: "1003", complete: true }), 400);
  assert.equal(rejected("POST", "/v1/calls/call-1/conference", { number: "1003", drop: true }), 400);
  assert.equal(rejected("POST", "/v1/calls/call-1/conference", {}), 400);
  assert.equal(rejected("POST", "/v1/calls/call-1/answer", { extra: true }), 400);
  assert.equal(rejected("GET", "/v1/nope"), 404);
  assert.equal(rejected("POST", "/v1/phone"), 405);
});

test("authorization requires the bearer token, a loopback host, and no browser origin", () => {
  const ok = authorizeCallControl({
    authorization: `Bearer ${TOKEN}`,
    host: "127.0.0.1:4738",
    origin: undefined,
    token: TOKEN,
  });
  assert.equal(ok, null);
  assert.equal(authorizeCallControl({ authorization: "Bearer nope", host: "127.0.0.1", origin: undefined, token: TOKEN })?.status, 401);
  assert.equal(
    authorizeCallControl({ authorization: `Bearer ${TOKEN}`, host: "evil.example", origin: undefined, token: TOKEN })?.status,
    403,
  );
  assert.equal(
    authorizeCallControl({ authorization: `Bearer ${TOKEN}`, host: "127.0.0.1", origin: "https://evil.example", token: TOKEN })?.status,
    403,
  );
  assert.equal(authorizeCallControl({ authorization: `Bearer ${TOKEN}`, host: "localhost:4738", origin: undefined, token: TOKEN }), null);
});

test("execution dials, changes a live call, and skips an unknown call", async () => {
  const live = phone();
  const created = await executeCallControl(live, { type: "dial", number: "1002" });
  assert.equal(created.status, 201);
  assert.equal(created.body.callId, "call-9");
  const held = await executeCallControl(live, { type: "hold", callId: "call-1" });
  assert.deepEqual(held, { status: 200, body: { ok: true } });
  const missing = await executeCallControl(live, { type: "hangup", callId: "missing" });
  assert.equal(missing.status, 404);
  const offline = await executeCallControl(phone({ ready: false }), { type: "dial", number: "1002" });
  assert.equal(offline.status, 503);
  assert.deepEqual(live.calls, ["dial:1002", "hold:call-1"]);
});

test("a phone snapshot keeps call fields and drops anything else", () => {
  const state = parseCallControlState({
    ready: true,
    activeAccountId: "acct-1",
    accounts: [
      {
        id: "acct-1",
        displayName: "Desk",
        username: "1001",
        domain: "pbx.local",
        enabled: true,
        line: { state: "registered", detail: "Registered" },
        password: "nope",
      },
    ],
    calls: [
      {
        id: "call-1",
        accountId: "acct-1",
        accountLabel: "Desk",
        direction: "incoming",
        phase: "ringing",
        remoteNumber: "1002",
        remoteName: "Ada",
        startedAt: 1,
        muted: false,
        held: false,
        earlyMedia: false,
        ignored: false,
        conference: {
          phase: "joined",
          thirdCallId: "call-3",
          parties: [
            { role: "self", number: "1001", name: "Desk", status: "connected" },
            { role: "original", number: "1002", name: "Ada", status: "connected" },
            { role: "third", number: "1003", name: "Ben", status: "connected" },
          ],
        },
      },
    ],
    history: [{ secret: true }],
  });
  assert.equal(state?.accounts[0]?.username, "1001");
  assert.equal("password" in (state?.accounts[0] ?? {}), false);
  assert.equal(state?.calls[0]?.phase, "ringing");
  assert.equal(state?.calls[0]?.conference?.phase, "joined");
  assert.equal(state?.calls[0]?.conference?.parties[2]?.name, "Ben");
  assert.equal(parseCallControlState({ ready: "yes" }), null);
});

test("conference commands add or drop the third party", async () => {
  const live = phone();
  const added = await executeCallControl(live, { type: "addConferenceParty", callId: "call-1", number: "1003" });
  assert.deepEqual(added, { status: 200, body: { ok: true } });
  const dropped = await executeCallControl(live, { type: "dropConferenceParty", callId: "call-1" });
  assert.deepEqual(dropped, { status: 200, body: { ok: true } });
  assert.deepEqual(live.calls, ["conference:call-1:1003", "drop:call-1"]);
});
