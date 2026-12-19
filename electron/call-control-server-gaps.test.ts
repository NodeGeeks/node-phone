import assert from "node:assert/strict";
import { request } from "node:http";
import test from "node:test";
import { CallControlServer } from "./call-control-server";

const TOKEN = "c".repeat(64);

test("call-control server rejects unread state, bad bodies, and extra listeners", async () => {
  const server = new CallControlServer({
    token: () => TOKEN,
    handle: () => Promise.reject(new Error("phone failed")),
    log: () => undefined,
  });
  const port = await server.start(0);
  try {
    const unread = await send(port, "GET", "/v1/phone");
    assert.equal(unread.status, 503);

    const unknown = await send(port, "POST", "/v1/nope", { body: "{}", type: "application/json" });
    assert.equal(unknown.status, 404);

    const blank = await send(port, "POST", "/v1/calls", { body: "   ", type: "application/json" });
    assert.equal(blank.status, 400);

    const badType = await send(port, "POST", "/v1/calls", { body: "number=1002", type: "text/plain" });
    assert.equal(badType.status, 400);

    const badJson = await send(port, "POST", "/v1/calls", { body: "{", type: "application/json" });
    assert.equal(badJson.status, 400);

    const huge = await send(port, "POST", "/v1/calls", { body: `{"number":"${"1".repeat(9000)}"}`, type: "application/json" }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ECONNRESET") return { status: 413, body: "" };
        throw error;
      },
    );
    assert.equal(huge.status, 413);

    const failed = await send(port, "POST", "/v1/calls", { body: JSON.stringify({ number: "1002" }), type: "application/json" });
    assert.equal(failed.status, 503);

    const listeners = await Promise.all(Array.from({ length: 8 }, () => openEvents(port)));
    const extra = await send(port, "GET", "/v1/events");
    assert.equal(extra.status, 429);
    for (const close of listeners) close();
  } finally {
    await server.stop();
  }
});

function send(
  port: number,
  method: string,
  path: string,
  options: { body?: string; type?: string } = {},
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        method,
        path,
        headers: {
          host: `127.0.0.1:${port}`,
          authorization: `Bearer ${TOKEN}`,
          ...(options.body ? { "content-type": options.type ?? "application/json", "content-length": Buffer.byteLength(options.body) } : {}),
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
      },
    );
    req.on("error", reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

function openEvents(port: number): Promise<() => void> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        path: "/v1/events",
        headers: { host: `127.0.0.1:${port}`, authorization: `Bearer ${TOKEN}` },
      },
      (response) => {
        response.once("data", () => resolve(() => req.destroy()));
      },
    );
    req.on("error", reject);
    req.end();
  });
}
