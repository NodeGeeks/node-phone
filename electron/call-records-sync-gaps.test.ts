import assert from "node:assert/strict";
import test from "node:test";
import type { CallRecordsConfig } from "./call-records-config";
import { CallRecordsSync } from "./call-records-sync";
import type { CreateCallBody } from "../shared/call-records";

const config: CallRecordsConfig = {
  apiBaseUrl: "https://abc.execute-api.us-west-2.amazonaws.com/prod",
  region: "us-west-2",
  accessKeyId: "AKIAIOSFODNN7EXAMPLE",
  secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
};

const created: CreateCallBody = {
  callId: "3f1c0c2e-7b1a-4e0a-9c2d-6a8b0e4f1d22",
  extension: "1001",
  direction: "inbound",
  remoteParty: { number: "1002" },
  startedAt: "2026-12-05T16:00:00.000Z",
  disposition: "ringing",
};

test("call records sync covers invalid payloads, early patches, and failed responses", async () => {
  const lines: string[] = [];
  const seen: string[] = [];
  const sync = new CallRecordsSync(
    () => config,
    (url, init) => {
      seen.push(`${init.method} ${url}`);
      const status = String(init.method) === "POST" ? 201 : 500;
      return Promise.resolve(new Response(null, { status }));
    },
    (line) => lines.push(line),
  );
  assert.equal(await sync.create({ callId: "x" }), false);
  assert.equal(await sync.patch("bad id", { disposition: "missed" }), false);
  assert.equal(await sync.patch(created.callId, { callId: created.callId }), false);
  assert.equal(await sync.patch(created.callId, { disposition: "answered", answeredAt: "2026-12-05T16:00:12.000Z" }), true);
  assert.equal(await sync.create(created), true);
  assert.equal(await sync.patch(created.callId, { disposition: "answered" }), false);
  assert.ok(seen.some((item) => item.includes("/prod/calls")));
  assert.ok(lines.some((line) => line.includes("failed")));

  const throwing = new CallRecordsSync(
    () => {
      throw new Error("config exploded");
    },
    () => Promise.resolve(new Response(null, { status: 201 })),
    (line) => lines.push(line),
  );
  assert.equal(await throwing.create(created), false);
});
