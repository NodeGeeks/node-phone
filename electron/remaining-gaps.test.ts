import assert from "node:assert/strict";
import dgram from "node:dgram";
import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { recordingFileName } from "../shared/call-recording";
import type { CreateCallBody } from "../shared/call-records";
import { CallControlServer } from "./call-control-server";
import type { CallRecordsConfig } from "./call-records-config";
import { redactSecrets, resolveCallRecordsConfig } from "./call-records-config";
import { CallRecordsSync } from "./call-records-sync";
import { listCallRecordings, parseRecordingSave } from "./recordings";
import { signAwsRequest } from "./sigv4";
import { queryStun } from "./stun";
import { asAccountDraft, asSettingsPatch, asWatchedExtension } from "./validate";

const config: CallRecordsConfig = {
  apiBaseUrl: "https://abc.execute-api.us-west-2.amazonaws.com/prod/",
  region: "us-west-2",
  accessKeyId: "AKIA",
  secretAccessKey: "secret-key",
  sessionToken: "session",
};

const created: CreateCallBody = {
  callId: "3f1c0c2e7b1a4e0a9c2d6a8b0e4f1d22",
  extension: "1001",
  direction: "inbound",
  remoteParty: { number: "1002" },
  startedAt: "2026-12-05T16:00:00.000Z",
  disposition: "ringing",
};

test("records, signing, recordings, stun, and validation cover remaining branches", async () => {
  assert.equal(redactSecrets("ab", ["ab"]), "ab");
  assert.equal(
    resolveCallRecordsConfig(
      { apiBaseUrl: "https://example.com/prod/", region: "", accessKeyId: "" },
      { secretAccessKey: "", sessionToken: "" },
      { AWS_REGION: "us-west-2", AWS_ACCESS_KEY_ID: "AKIA", AWS_SECRET_ACCESS_KEY: "secret" },
    )?.apiBaseUrl,
    "https://example.com/prod",
  );
  const headers = signAwsRequest({
    method: "get",
    url: new URL("https://example.com/a!b?z=1&a=2&a=1&q=a'b"),
    region: "us-east-1",
    service: "s3",
    body: "",
    headers: { "X-Empty": "  a   b  " },
    credentials: { accessKeyId: "AKIA", secretAccessKey: "secret" },
  });
  assert.match(headers.authorization ?? "", /SignedHeaders=/);

  const lines: string[] = [];
  const timingOut = new CallRecordsSync(
    () => config,
    () => Promise.reject(Object.assign(new Error("slow"), { name: "TimeoutError" })),
    (line) => lines.push(line),
  );
  assert.equal(await timingOut.create(created), false);
  const stringError = new CallRecordsSync(
    () => config,
    () => Promise.reject("nope"),
    (line) => lines.push(line),
  );
  assert.equal(await stringError.create(created), false);
  const secretError = new CallRecordsSync(
    () => config,
    () => Promise.reject(new Error("secret-key leaked")),
    (line) => lines.push(line),
  );
  assert.equal(await secretError.create(created), false);
  assert.ok(lines.some((line) => line.includes("timeout")));
  assert.ok(lines.some((line) => line.includes("[redacted]")));
  const skipped = new CallRecordsSync(() => null, () => Promise.resolve(new Response(null, { status: 201 })));
  assert.equal(await skipped.create(created), false);
  assert.equal(await skipped.create(created), false);
  const early = new CallRecordsSync(() => config, () => Promise.resolve(new Response(null, { status: 201 })));
  for (let index = 0; index < 21; index += 1) {
    assert.equal(await early.patch(created.callId, { disposition: "answered", ringSeconds: index }), true);
  }
  assert.equal(await early.create(created), true);

  const fileName = recordingFileName("1002", Date.UTC(2026, 11, 6, 21, 39, 0, 7), "both");
  const other = recordingFileName("1003", Date.UTC(2026, 11, 6, 21, 39, 0, 8), "local");
  const root = await mkdtemp(path.join(os.tmpdir(), "node-phone-rec-more-"));
  try {
    await writeFile(path.join(root, fileName), "a");
    await writeFile(path.join(root, other), "b");
    const stamp = new Date("2026-12-06T21:39:00.000Z");
    await utimes(path.join(root, fileName), stamp, stamp);
    await utimes(path.join(root, other), stamp, stamp);
    const listed = await listCallRecordings(root);
    assert.equal(listed.files.length, 2);
    assert.throws(() => parseRecordingSave({ fileName: "", bytes: new Uint8Array([1]) }), /not allowed/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }

  const socket = dgram.createSocket("udp4");
  await new Promise<void>((resolve) => socket.bind(0, "127.0.0.1", () => resolve()));
  const server = dgram.createSocket("udp4");
  await new Promise<void>((resolve) => server.bind(0, "127.0.0.1", () => resolve()));
  server.on("message", (_message, rinfo) => {
    server.send(Buffer.from("noise"), rinfo.port, rinfo.address);
  });
  try {
    const ignored = await queryStun(socket, { host: "127.0.0.1", port: server.address().port }, 120);
    assert.equal(ignored, null);
  } finally {
    socket.close();
    server.close();
  }

  assert.throws(() => asAccountDraft({ username: "1001", domain: "x", transport: "ws", expires: 10 }), /expiry/);
  assert.throws(() => asAccountDraft({ username: "1001", domain: "x", transport: "ws", expires: 300, stunServers: "nope" }), /list/);
  assert.throws(() => asSettingsPatch({ audio: null }), /audio/);
  assert.equal(asSettingsPatch({ callControl: { enabled: false } }).callControl?.enabled, false);
  assert.throws(() => asWatchedExtension({ id: "", accountId: "a", extension: "1002", label: "" }), /Invalid extension/);
  assert.equal(asAccountDraft({ username: "1001", domain: "x", transport: "udp", expires: 300, voicemailNumber: null }).voicemailNumber, "*97");

  const serverControl = new CallControlServer({
    token: () => "c".repeat(64),
    handle: () => Promise.reject("nope"),
  });
  const port = await serverControl.start(0);
  assert.equal(await serverControl.start(port), port);
  const failed = await fetch(`http://127.0.0.1:${port}/v1/calls`, {
    method: "POST",
    headers: { authorization: `Bearer ${"c".repeat(64)}`, "content-type": "application/json", host: "127.0.0.1" },
    body: JSON.stringify({ number: "1002" }),
  });
  assert.equal(failed.status, 503);
  await serverControl.stop();
});
