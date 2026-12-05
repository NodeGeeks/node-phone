import assert from "node:assert/strict";
import { request } from "node:http";
import test from "node:test";
import { CallControlServer } from "./call-control-server";
import type { CallControlCommand, CallControlState } from "../shared/call-control";

const TOKEN = "b".repeat(64);

function listen(handle: (command: CallControlCommand) => Promise<{ status: number; body: Record<string, unknown> }>) {
  const server = new CallControlServer({ token: () => TOKEN, handle });
  return server.start(0).then((port) => ({ server, port }));
}

function send(
  port: number,
  method: string,
  path: string,
  options: { token?: string; host?: string; origin?: string; body?: string } = {},
): Promise<{ status: number; body: string; type: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        method,
        path,
        headers: {
          host: options.host ?? `127.0.0.1:${port}`,
          ...(options.token === undefined ? {} : { authorization: `Bearer ${options.token}` }),
          ...(options.origin ? { origin: options.origin } : {}),
          ...(options.body ? { "content-type": "application/json", "content-length": Buffer.byteLength(options.body) } : {}),
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          resolve({
            status: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
            type: String(response.headers["content-type"] ?? ""),
          });
        });
      },
    );
    req.on("error", reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

test("a dial is authorized and the phone state is returned", async () => {
  const seen: CallControlCommand[] = [];
  const { server, port } = await listen((command) => {
    seen.push(command);
    return Promise.resolve({ status: 201, body: { callId: "call-9" } });
  });
  try {
    const denied = await send(port, "POST", "/v1/calls", { body: JSON.stringify({ number: "1002" }) });
    assert.equal(denied.status, 401);
    const browser = await send(port, "GET", "/v1/phone", { token: TOKEN, origin: "https://evil.example" });
    assert.equal(browser.status, 403);
    const created = await send(port, "POST", "/v1/calls", {
      token: TOKEN,
      body: JSON.stringify({ number: "1002" }),
    });
    assert.equal(created.status, 201);
    assert.deepEqual(JSON.parse(created.body), { callId: "call-9" });
    assert.deepEqual(seen[0], { type: "dial", number: "1002" });

    const state: CallControlState = {
      ready: true,
      activeAccountId: "acct-1",
      accounts: [],
      calls: [],
    };
    server.publish(state);
    const phone = await send(port, "GET", "/v1/phone", { token: TOKEN });
    assert.equal(phone.status, 200);
    assert.equal(JSON.parse(phone.body).ready, true);
    assert.equal(phone.body.includes(TOKEN), false);
  } finally {
    await server.stop();
  }
});

test("event listeners receive the current phone snapshot", async () => {
  const { server, port } = await listen(() => Promise.resolve({ status: 200, body: { ok: true } }));
  const body = await new Promise<string>((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        path: "/v1/events",
        headers: { host: `127.0.0.1:${port}`, authorization: `Bearer ${TOKEN}` },
      },
      (response) => {
        let text = "";
        response.on("data", (chunk: Buffer) => {
          text += chunk.toString("utf8");
          if (text.includes("call-1")) {
            req.destroy();
            resolve(text);
          }
        });
        server.publish({
          ready: true,
          activeAccountId: null,
          accounts: [],
          calls: [
            {
              id: "call-1",
              accountId: "acct-1",
              accountLabel: "Desk",
              direction: "incoming",
              phase: "ringing",
              remoteNumber: "1002",
              remoteName: "",
              startedAt: 1,
              muted: false,
              held: false,
              earlyMedia: false,
              ignored: false,
            },
          ],
        });
      },
    );
    req.on("error", (error) => {
      if ((error as NodeJS.ErrnoException).code !== "ECONNRESET") reject(error);
    });
    req.end();
  });
  assert.match(body, /event: phone/);
  assert.match(body, /call-1/);
  await server.stop();
});
