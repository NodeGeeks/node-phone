import assert from "node:assert/strict";
import test from "node:test";
import type { CallRecordsConfig } from "./call-records-config";
import { CallRecordsSync } from "./call-records-sync";
import type { CreateCallBody } from "../shared/call-records";

const SECRET = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";

const config: CallRecordsConfig = {
  apiBaseUrl: "https://abc.execute-api.us-west-2.amazonaws.com",
  region: "us-west-2",
  accessKeyId: "AKIAIOSFODNN7EXAMPLE",
  secretAccessKey: SECRET,
  sessionToken: "session-token-value",
};

const created: CreateCallBody = {
  callId: "3f1c0c2e-7b1a-4e0a-9c2d-6a8b0e4f1d22",
  extension: "1001",
  account: "sales-west",
  direction: "inbound",
  remoteParty: { number: "+15551234567", displayName: "Ada Lovelace" },
  startedAt: "2026-12-05T16:00:00.000Z",
  disposition: "ringing",
  sipCallId: "abc123@pbx.example.com",
};

test("POST /calls then PATCH /calls/{callId} with a SigV4 authorization header", async () => {
  const seen: Array<{ method: string; url: string; headers: Record<string, string>; body: string }> = [];
  const sync = new CallRecordsSync(
    () => config,
    (url, init) => {
      const headers = Object.fromEntries(new Headers(init.headers).entries());
      seen.push({ method: String(init.method), url, headers, body: String(init.body) });
      const status = String(init.method) === "POST" ? 201 : 200;
      return Promise.resolve(new Response(null, { status }));
    },
  );
  assert.equal(await sync.create(created), true);
  assert.equal(
    await sync.patch(created.callId, { disposition: "answered", answeredAt: "2026-12-05T16:00:12.000Z" }),
    true,
  );
  assert.equal(seen[0]?.method, "POST");
  assert.equal(seen[0]?.url, "https://abc.execute-api.us-west-2.amazonaws.com/calls");
  assert.equal(seen[0]?.headers["content-type"], "application/json");
  assert.equal(seen[0]?.headers.host, undefined);
  assert.match(seen[0]?.headers.authorization ?? "", /^AWS4-HMAC-SHA256 /);
  assert.equal(seen[0]?.headers.authorization?.includes(SECRET), false);
  assert.equal(seen[0]?.body.includes("durationSeconds"), false);
  assert.equal(seen[1]?.method, "PATCH");
  assert.equal(seen[1]?.url, `https://abc.execute-api.us-west-2.amazonaws.com/calls/${created.callId}`);
  assert.deepEqual(JSON.parse(seen[1]?.body ?? "{}"), {
    disposition: "answered",
    answeredAt: "2026-12-05T16:00:12.000Z",
  });
});

test("an unconfigured API does not call the network", async () => {
  let called = 0;
  const lines: string[] = [];
  const sync = new CallRecordsSync(
    () => null,
    () => {
      called += 1;
      return Promise.resolve(new Response(null, { status: 201 }));
    },
    (line) => lines.push(line),
  );
  assert.equal(await sync.create(created), false);
  assert.equal(await sync.patch(created.callId, { disposition: "missed", endedAt: "2026-12-05T16:01:00.000Z" }), false);
  assert.equal(called, 0);
  assert.equal(lines.some((line) => line.includes(SECRET)), false);
});

test("a transport error is logged without the signing secret", async () => {
  const lines: string[] = [];
  const sync = new CallRecordsSync(
    () => config,
    () => Promise.reject(new Error(`socket hang up ${SECRET}`)),
    (line) => lines.push(line),
  );
  assert.equal(await sync.create(created), false);
  assert.equal(lines.length, 1);
  assert.equal(lines[0]?.includes(SECRET), false);
  assert.match(lines[0] ?? "", /\[redacted\]/);
});
