import assert from "node:assert/strict";
import dgram from "node:dgram";
import { request } from "node:http";
import test from "node:test";
import { CallControlServer } from "./call-control-server";
import { redactSecrets } from "./call-records-config";
import { CallRecordsSync } from "./call-records-sync";
import type { CallRecordsConfig } from "./call-records-config";
import type { CreateCallBody } from "../shared/call-records";
import { queryStun } from "./stun";
import { asAccountDraft, asCallLog, asSettingsPatch } from "./validate";

const TOKEN = "d".repeat(64);

const config: CallRecordsConfig = {
  apiBaseUrl: "https://abc.execute-api.us-west-2.amazonaws.com/prod",
  region: "us-west-2",
  accessKeyId: "AKIA",
  secretAccessKey: "secret-key",
  sessionToken: "",
};

const created: CreateCallBody = {
  callId: "3f1c0c2e7b1a4e0a9c2d6a8b0e4f1d22",
  extension: "1001",
  direction: "inbound",
  remoteParty: { number: "1002" },
  startedAt: "2026-12-05T16:00:00.000Z",
  disposition: "ringing",
};

test("call-control heartbeat, idle stop, and event replay cover remaining server statements", async () => {
  const idle = new CallControlServer({ token: () => TOKEN, handle: async () => ({ status: 200, body: {} }) });
  await idle.stop();

  const server = new CallControlServer({
    token: () => TOKEN,
    handle: async () => ({ status: 200, body: { ok: true } }),
  });
  const port = await server.start(0);
  server.publish({
    ready: true,
    activeAccountId: null,
    accounts: [],
    calls: [],
  });
  const chunks: string[] = [];
  await new Promise<void>((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        path: "/v1/events",
        headers: { host: `127.0.0.1:${port}`, authorization: `Bearer ${TOKEN}` },
      },
      (response) => {
        response.on("data", (chunk: Buffer) => {
          chunks.push(chunk.toString("utf8"));
          if (chunks.join("").includes("event: phone") && chunks.join("").includes(": ping")) {
            req.destroy();
            resolve();
          }
        });
      },
    );
    req.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ECONNRESET") resolve();
      else reject(error);
    });
    req.end();
    setTimeout(() => reject(new Error("heartbeat timed out")), 17_000);
  });
  assert.match(chunks.join(""), /event: phone/);
  await server.stop();
});

test("records, stun, and validation cover remaining statement branches", async () => {
  assert.equal(redactSecrets("keep ab", ["ab"]), "keep ab");
  const early = new CallRecordsSync(
    () => config,
    (_url, init) => Promise.resolve(new Response(null, { status: String(init.method) === "POST" ? 201 : 200 })),
  );
  assert.equal(await early.patch(created.callId, { disposition: "answered" }), true);
  assert.equal(await early.create(created), true);
  const missing = new CallRecordsSync(
    () => null,
    () => Promise.resolve(new Response(null, { status: 200 })),
  );
  assert.equal(await missing.create(created), false);
  assert.equal(await missing.patch("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", { disposition: "answered" }), true);
  let live: CallRecordsConfig | null = config;
  const fading = new CallRecordsSync(
    () => live,
    (_url, init) => Promise.resolve(new Response(null, { status: String(init.method) === "POST" ? 201 : 200 })),
  );
  assert.equal(await fading.create(created), true);
  live = null;
  assert.equal(await fading.patch(created.callId, { disposition: "answered" }), false);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const invalid = new CallRecordsSync(
    () => config,
    () => Promise.resolve(new Response(null, { status: 201 })),
  );
  assert.equal(await invalid.create("nope" as unknown as CreateCallBody), false);

  const socket = dgram.createSocket("udp4");
  await new Promise<void>((resolve) => socket.bind(0, "127.0.0.1", () => resolve()));
  const peer = dgram.createSocket("udp4");
  await new Promise<void>((resolve) => peer.bind(0, "127.0.0.1", () => resolve()));
  peer.on("message", (message, rinfo) => {
    const reply = Buffer.alloc(32);
    reply.writeUInt16BE(0x0101, 0);
    reply.writeUInt16BE(12, 2);
    reply.writeUInt32BE(0x2112a442, 4);
    message.subarray(8, 20).copy(reply, 8);
    reply[8] = (reply[8] ?? 0) ^ 0xff;
    peer.send(reply, rinfo.port, rinfo.address);
    peer.send(Buffer.from("not-stun"), rinfo.port, rinfo.address);
  });
  try {
    await queryStun(socket, { host: "127.0.0.1", port: peer.address().port }, 200);
    socket.close();
    const lookup = dgram.createSocket("udp4");
    await new Promise<void>((resolve) => lookup.bind(0, "127.0.0.1", () => resolve()));
    try {
      assert.equal(await queryStun(lookup, { host: "no-such-stun.invalid", port: 3478 }, 200), null);
    } finally {
      lookup.close();
    }
  const mismatch = dgram.createSocket("udp4");
  await new Promise<void>((resolve) => mismatch.bind(0, "127.0.0.1", () => resolve()));
  const other = dgram.createSocket("udp4");
  await new Promise<void>((resolve) => other.bind(0, "127.0.0.1", () => resolve()));
  other.on("message", (_message, rinfo) => {
    const reply = Buffer.alloc(20);
    reply.writeUInt16BE(0x0101, 0);
    reply.writeUInt32BE(0x2112a442, 4);
    other.send(reply, rinfo.port, rinfo.address);
    other.send(Buffer.alloc(8), rinfo.port, rinfo.address);
  });
  try {
    assert.equal(await queryStun(mismatch, { host: "127.0.0.1", port: other.address().port }, 150), null);
  } finally {
    mismatch.close();
    other.close();
  }
  } finally {
    peer.close();
  }

  assert.throws(
    () =>
      asCallLog({
        id: "c1",
        direction: "incoming",
        disposition: "queued",
        remoteNumber: "1002",
        accountId: "a1",
        startedAt: 1,
        endedAt: 2,
      }),
    /disposition/,
  );
  assert.throws(() => asCallLog({
    id: "c1",
    direction: "incoming",
    disposition: "answered",
    remoteNumber: "1002",
    accountId: "a1",
    startedAt: "now",
    endedAt: 2,
  }), /number/);
  assert.throws(
    () =>
      asAccountDraft({
        username: "1001",
        domain: "127.0.0.1",
        transport: "ws",
        expires: 300,
        displayName: "x".repeat(200),
      }),
    /too long/,
  );
  assert.throws(
    () =>
      asAccountDraft({
        username: "1001",
        domain: "127.0.0.1",
        transport: "ws",
        expires: 300,
        stunServers: Array.from({ length: 20 }, (_, index) => `stun:example-${index}`),
      }),
    /too many/,
  );
  assert.throws(() => asSettingsPatch({ audio: { microphoneId: "x".repeat(300) } }), /too long/);
});
