import assert from "node:assert/strict";
import { test } from "node:test";
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";

import { createHandler } from "./http.ts";
import { MemoryCallStore } from "./memory-store.ts";
import type { CallRecord } from "./types.ts";

function apiEvent(input: {
  routeKey: string;
  body?: unknown;
  rawBody?: string;
  query?: Record<string, string>;
  pathParameters?: Record<string, string>;
  contentType?: string | null;
  base64?: boolean;
}): APIGatewayProxyEventV2 {
  const method = input.routeKey.split(" ")[0] ?? "GET";
  const path = input.routeKey.split(" ")[1] ?? "/";
  const headers: Record<string, string> = {};
  if ((input.body !== undefined || input.rawBody !== undefined) && input.contentType !== null) {
    headers["content-type"] = input.contentType ?? "application/json";
  }
  let body: string | undefined;
  if (input.rawBody !== undefined) {
    body = input.base64 ? Buffer.from(input.rawBody, "utf8").toString("base64") : input.rawBody;
  } else if (input.body !== undefined) {
    const raw = JSON.stringify(input.body);
    body = input.base64 ? Buffer.from(raw, "utf8").toString("base64") : raw;
  }
  return {
    version: "2.0",
    routeKey: input.routeKey,
    rawPath: path,
    rawQueryString: "",
    headers,
    queryStringParameters: input.query,
    pathParameters: input.pathParameters,
    body,
    isBase64Encoded: Boolean(input.base64),
    requestContext: {
      accountId: "123456789012",
      apiId: "api",
      domainName: "example.execute-api.us-west-2.amazonaws.com",
      domainPrefix: "example",
      requestId: "req-1",
      routeKey: input.routeKey,
      stage: "$default",
      time: "05/Dec/2026:00:00:00 +0000",
      timeEpoch: 0,
      http: {
        method,
        path,
        protocol: "HTTP/1.1",
        sourceIp: "127.0.0.1",
        userAgent: "test",
      },
    },
  } as APIGatewayProxyEventV2;
}

function jsonBody(response: APIGatewayProxyStructuredResultV2): Record<string, unknown> {
  return JSON.parse(response.body ?? "{}") as Record<string, unknown>;
}

function harness() {
  let now = new Date("2026-12-05T16:00:00.000Z");
  const store = new MemoryCallStore();
  const handler = createHandler({
    store,
    now: () => now,
  });
  return {
    store,
    handler,
    setNow(iso: string) {
      now = new Date(iso);
    },
  };
}

const minimal = {
  extension: "1001",
  direction: "inbound",
  remoteParty: { number: "+15551234567", displayName: "Ada Lovelace" },
};

test("create applies defaults and returns the record", async () => {
  const { handler } = harness();
  const response = await handler(apiEvent({ routeKey: "POST /calls", body: minimal }));
  assert.equal(response.statusCode, 201);
  assert.equal(response.headers?.["content-type"], "application/json");
  const body = jsonBody(response);
  assert.match(String(body.callId), /^[0-9a-f-]{36}$/);
  assert.equal(response.headers?.location, `/calls/${body.callId as string}`);
  assert.equal(body.extension, "1001");
  assert.equal(body.direction, "inbound");
  assert.deepEqual(body.remoteParty, minimal.remoteParty);
  assert.equal(body.disposition, "ringing");
  assert.equal(body.startedAt, "2026-12-05T16:00:00.000Z");
  assert.equal(body.createdAt, "2026-12-05T16:00:00.000Z");
  assert.equal(body.updatedAt, "2026-12-05T16:00:00.000Z");
  assert.equal(body.version, 1);
  assert.equal("queueName" in body, false);
});

test("create stores queue, outbound rule, SIP Call-ID, and metadata", async () => {
  const { handler } = harness();
  const response = await handler(
    apiEvent({
      routeKey: "POST /calls",
      body: {
        callId: "call-1",
        extension: "1001",
        account: "sales-west",
        direction: "outbound",
        remoteParty: { number: "2002" },
        queueName: "support",
        outboundRule: { id: "rule-42", name: "US-Local" },
        sipCallId: "abc123@pbx.example.com",
        metadata: {
          "X-Queue-Name": "support",
          "X-Outbound-Rule": "US-Local",
          "X-Outbound-Rule-Id": "rule-42",
        },
        startedAt: "2026-12-05T15:59:00-08:00",
      },
    }),
  );
  assert.equal(response.statusCode, 201);
  const body = jsonBody(response);
  assert.equal(body.queueName, "support");
  assert.deepEqual(body.outboundRule, { id: "rule-42", name: "US-Local" });
  assert.equal(body.account, "sales-west");
  assert.equal(body.sipCallId, "abc123@pbx.example.com");
  assert.equal(body.startedAt, "2026-12-05T23:59:00.000Z");
  assert.equal((body.metadata as Record<string, string>)["X-Queue-Name"], "support");
});

test("create rejects a duplicate callId", async () => {
  const { handler } = harness();
  const first = await handler(
    apiEvent({ routeKey: "POST /calls", body: { ...minimal, callId: "call-1" } }),
  );
  assert.equal(first.statusCode, 201);
  const second = await handler(
    apiEvent({ routeKey: "POST /calls", body: { ...minimal, callId: "call-1" } }),
  );
  assert.equal(second.statusCode, 409);
  assert.equal(jsonBody(second).code, "CONFLICT");
});

test("create rejects missing fields, bad enums, and server-managed fields", async () => {
  const { handler } = harness();
  const missing = await handler(
    apiEvent({ routeKey: "POST /calls", body: { direction: "inbound" } }),
  );
  assert.equal(missing.statusCode, 400);
  assert.equal(jsonBody(missing).code, "VALIDATION_ERROR");

  const badDirection = await handler(
    apiEvent({ routeKey: "POST /calls", body: { ...minimal, direction: "sideways" } }),
  );
  assert.equal(badDirection.statusCode, 400);

  const version = await handler(
    apiEvent({ routeKey: "POST /calls", body: { ...minimal, version: 4 } }),
  );
  assert.equal(version.statusCode, 400);
  assert.match(String(jsonBody(version).error), /server-managed/);

  const text = await handler(
    apiEvent({ routeKey: "POST /calls", rawBody: "hello", contentType: "text/plain" }),
  );
  assert.equal(text.statusCode, 415);
});

test("get and patch round-trip partial updates", async () => {
  const { handler, setNow } = harness();
  const created = await handler(
    apiEvent({
      routeKey: "POST /calls",
      body: {
        ...minimal,
        callId: "call-1",
        queueName: "sales",
        metadata: { "X-Queue-Name": "sales" },
      },
    }),
  );
  assert.equal(created.statusCode, 201);

  setNow("2026-12-05T16:05:00.000Z");
  const patched = await handler(
    apiEvent({
      routeKey: "PATCH /calls/{callId}",
      pathParameters: { callId: "call-1" },
      body: {
        disposition: "answered",
        answeredAt: "2026-12-05T16:00:12.000Z",
        queueName: "support",
        outboundRule: { name: "US-Local" },
        remoteParty: { displayName: "Ada" },
        metadata: { "X-Queue-Name": "support" },
      },
    }),
  );
  assert.equal(patched.statusCode, 200);
  const body = jsonBody(patched) as unknown as CallRecord;
  assert.equal(body.callId, "call-1");
  assert.equal(body.createdAt, "2026-12-05T16:00:00.000Z");
  assert.equal(body.updatedAt, "2026-12-05T16:05:00.000Z");
  assert.equal(body.version, 2);
  assert.equal(body.disposition, "answered");
  assert.equal(body.queueName, "support");
  assert.deepEqual(body.outboundRule, { name: "US-Local" });
  assert.deepEqual(body.remoteParty, { number: "+15551234567", displayName: "Ada" });
  assert.deepEqual(body.metadata, { "X-Queue-Name": "support" });
  assert.equal(body.direction, "inbound");

  const fetched = await handler(
    apiEvent({
      routeKey: "GET /calls/{callId}",
      pathParameters: { callId: "call-1" },
    }),
  );
  assert.equal(fetched.statusCode, 200);
  assert.equal((jsonBody(fetched) as unknown as CallRecord).version, 2);
});

test("patch computes talk duration and can clear optional fields", async () => {
  const { handler } = harness();
  await handler(
    apiEvent({
      routeKey: "POST /calls",
      body: {
        ...minimal,
        callId: "call-1",
        queueName: "support",
        outboundRule: { id: "rule-7", name: "Local" },
        startedAt: "2026-12-05T16:00:00.000Z",
      },
    }),
  );

  const answered = await handler(
    apiEvent({
      routeKey: "PATCH /calls/{callId}",
      pathParameters: { callId: "call-1" },
      body: {
        disposition: "answered",
        answeredAt: "2026-12-05T16:00:08.000Z",
        endedAt: "2026-12-05T16:02:08.000Z",
      },
    }),
  );
  assert.equal(answered.statusCode, 200);
  assert.equal(jsonBody(answered).durationSeconds, 120);

  const explicit = await handler(
    apiEvent({
      routeKey: "PATCH /calls/{callId}",
      pathParameters: { callId: "call-1" },
      body: { durationSeconds: 5, endedAt: "2026-12-05T16:03:08.000Z" },
    }),
  );
  assert.equal(jsonBody(explicit).durationSeconds, 5);

  const cleared = await handler(
    apiEvent({
      routeKey: "PATCH /calls/{callId}",
      pathParameters: { callId: "call-1" },
      body: { queueName: null, outboundRule: null },
    }),
  );
  const body = jsonBody(cleared);
  assert.equal(cleared.statusCode, 200);
  assert.equal("queueName" in body, false);
  assert.equal("outboundRule" in body, false);
});

test("queue extension and measured seconds stay separate from the agent extension", async () => {
  const { handler } = harness();
  const created = await handler(
    apiEvent({
      routeKey: "POST /calls",
      body: {
        ...minimal,
        callId: "queued-1",
        queueName: "support",
        queueExtension: "8000",
        queueWaitSeconds: 45,
        holdSeconds: 0,
      },
    }),
  );
  assert.equal(created.statusCode, 201);
  const createdBody = jsonBody(created);
  assert.equal(createdBody.extension, "1001");
  assert.equal(createdBody.queueName, "support");
  assert.equal(createdBody.queueExtension, "8000");
  assert.equal(createdBody.queueWaitSeconds, 45);
  assert.equal(createdBody.holdSeconds, 0);
  assert.equal("ringSeconds" in createdBody, false);
  assert.equal("talkSeconds" in createdBody, false);

  const nameOnly = await handler(
    apiEvent({
      routeKey: "POST /calls",
      body: { ...minimal, callId: "name-only", queueName: "billing" },
    }),
  );
  assert.equal("queueExtension" in jsonBody(nameOnly), false);

  const extensionOnly = await handler(
    apiEvent({
      routeKey: "POST /calls",
      body: { ...minimal, callId: "ext-only", queueExtension: "8100" },
    }),
  );
  const extensionBody = jsonBody(extensionOnly);
  assert.equal(extensionBody.queueExtension, "8100");
  assert.equal("queueName" in extensionBody, false);

  const patched = await handler(
    apiEvent({
      routeKey: "PATCH /calls/{callId}",
      pathParameters: { callId: "queued-1" },
      body: {
        holdSeconds: 12,
        muteSeconds: 3,
        ringSeconds: 8,
        talkSeconds: 20,
        earlyMediaSeconds: 2,
      },
    }),
  );
  const patchedBody = jsonBody(patched);
  assert.equal(patched.statusCode, 200);
  assert.equal(patchedBody.extension, "1001");
  assert.equal(patchedBody.queueExtension, "8000");
  assert.equal(patchedBody.holdSeconds, 12);
  assert.equal(patchedBody.muteSeconds, 3);
  assert.equal(patchedBody.ringSeconds, 8);
  assert.equal(patchedBody.talkSeconds, 20);
  assert.equal(patchedBody.earlyMediaSeconds, 2);
  assert.equal(patchedBody.queueWaitSeconds, 45);

  const cleared = await handler(
    apiEvent({
      routeKey: "PATCH /calls/{callId}",
      pathParameters: { callId: "queued-1" },
      body: { queueExtension: null, holdSeconds: null },
    }),
  );
  const clearedBody = jsonBody(cleared);
  assert.equal("queueExtension" in clearedBody, false);
  assert.equal("holdSeconds" in clearedBody, false);
  assert.equal(clearedBody.queueName, "support");

  const bad = await handler(
    apiEvent({
      routeKey: "PATCH /calls/{callId}",
      pathParameters: { callId: "queued-1" },
      body: { talkSeconds: 1.5 },
    }),
  );
  assert.equal(bad.statusCode, 400);
});

test("missed calls use start-to-end duration when never answered", async () => {
  const { handler } = harness();
  const response = await handler(
    apiEvent({
      routeKey: "POST /calls",
      body: {
        ...minimal,
        callId: "missed-1",
        disposition: "missed",
        startedAt: "2026-12-05T16:00:00.000Z",
        endedAt: "2026-12-05T16:00:20.000Z",
      },
    }),
  );
  assert.equal(response.statusCode, 201);
  assert.equal(jsonBody(response).durationSeconds, 20);
});

test("patch rejects timeline errors, unknown fields, and a missing record", async () => {
  const { handler } = harness();
  await handler(apiEvent({ routeKey: "POST /calls", body: { ...minimal, callId: "call-1" } }));

  const timeline = await handler(
    apiEvent({
      routeKey: "PATCH /calls/{callId}",
      pathParameters: { callId: "call-1" },
      body: { endedAt: "2026-12-05T15:00:00.000Z" },
    }),
  );
  assert.equal(timeline.statusCode, 400);

  const unknown = await handler(
    apiEvent({
      routeKey: "PATCH /calls/{callId}",
      pathParameters: { callId: "call-1" },
      body: { callId: "other" },
    }),
  );
  assert.equal(unknown.statusCode, 400);

  const missing = await handler(
    apiEvent({
      routeKey: "PATCH /calls/{callId}",
      pathParameters: { callId: "missing" },
      body: { disposition: "failed" },
    }),
  );
  assert.equal(missing.statusCode, 404);

  const getMissing = await handler(
    apiEvent({
      routeKey: "GET /calls/{callId}",
      pathParameters: { callId: "missing" },
    }),
  );
  assert.equal(getMissing.statusCode, 404);
});

test("list filters by extension and time, newest first, with a page token", async () => {
  const { handler } = harness();
  const rows = [
    ["a", "2026-12-05T16:00:00.000Z", "1001"],
    ["b", "2026-12-05T16:05:00.000Z", "1001"],
    ["c", "2026-12-05T16:10:00.000Z", "1001"],
    ["d", "2026-12-05T16:07:00.000Z", "1002"],
  ] as const;
  for (const [callId, startedAt, extension] of rows) {
    const response = await handler(
      apiEvent({
        routeKey: "POST /calls",
        body: { ...minimal, callId, startedAt, extension },
      }),
    );
    assert.equal(response.statusCode, 201);
  }

  const page = await handler(
    apiEvent({
      routeKey: "GET /calls",
      query: {
        extension: "1001",
        from: "2026-12-05T16:00:00.000Z",
        to: "2026-12-05T16:10:00.000Z",
        limit: "2",
      },
    }),
  );
  assert.equal(page.statusCode, 200);
  const first = jsonBody(page);
  const items = first.items as Array<{ callId: string }>;
  assert.deepEqual(
    items.map((item) => item.callId),
    ["c", "b"],
  );
  assert.equal(typeof first.nextToken, "string");

  const rest = await handler(
    apiEvent({
      routeKey: "GET /calls",
      query: {
        extension: "1001",
        from: "2026-12-05T16:00:00.000Z",
        to: "2026-12-05T16:10:00.000Z",
        limit: "2",
        nextToken: String(first.nextToken),
      },
    }),
  );
  const second = jsonBody(rest);
  assert.deepEqual(
    (second.items as Array<{ callId: string }>).map((item) => item.callId),
    ["a"],
  );
  assert.equal("nextToken" in second, false);

  const other = await handler(
    apiEvent({ routeKey: "GET /calls", query: { extension: "1002" } }),
  );
  assert.deepEqual(
    (jsonBody(other).items as Array<{ callId: string }>).map((item) => item.callId),
    ["d"],
  );
});

test("list requires extension and rejects a bad token or inverted range", async () => {
  const { handler } = harness();
  const missing = await handler(apiEvent({ routeKey: "GET /calls" }));
  assert.equal(missing.statusCode, 400);
  assert.match(String(jsonBody(missing).error), /extension/);

  const inverted = await handler(
    apiEvent({
      routeKey: "GET /calls",
      query: {
        extension: "1001",
        from: "2026-12-05T18:00:00.000Z",
        to: "2026-12-05T16:00:00.000Z",
      },
    }),
  );
  assert.equal(inverted.statusCode, 400);

  const token = await handler(
    apiEvent({
      routeKey: "GET /calls",
      query: { extension: "1001", nextToken: "not-a-token" },
    }),
  );
  assert.equal(token.statusCode, 400);
});

test("base64 JSON bodies are accepted and unknown routes return 404", async () => {
  const { handler } = harness();
  const created = await handler(
    apiEvent({
      routeKey: "POST /calls",
      body: { ...minimal, callId: "b64" },
      base64: true,
    }),
  );
  assert.equal(created.statusCode, 201);
  assert.equal(jsonBody(created).callId, "b64");

  const missing = await handler(apiEvent({ routeKey: "DELETE /calls/b64" }));
  assert.equal(missing.statusCode, 404);
});

test("a stale version loses the write", async () => {
  const store = new MemoryCallStore();
  const handler = createHandler({
    store,
    now: () => new Date("2026-12-05T16:00:00.000Z"),
  });
  await handler(apiEvent({ routeKey: "POST /calls", body: { ...minimal, callId: "call-1" } }));
  const first = await store.get("call-1");
  assert.ok(first);
  const raced = await store.replace(first.version, { ...first, version: first.version + 1, disposition: "failed" });
  assert.equal(raced, "ok");
  const lost = await store.replace(first.version, { ...first, version: first.version + 1, disposition: "missed" });
  assert.equal(lost, "conflict");
  assert.equal((await store.get("call-1"))?.disposition, "failed");
});
