import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { createLocalAuthConfig } from "./auth.ts";
import { createHandler } from "./http.ts";
import { MemoryAdminStore } from "./memory-store.ts";
import { qrSvg } from "./qr.ts";

function setup(fetchImpl?: typeof fetch) {
  const store = new MemoryAdminStore();
  const auth = createLocalAuthConfig({ AUTH_MODE: "local" }, "http://portal.test");
  const handler = createHandler({ store, auth, fetchImpl });
  return { store, handler };
}

async function call(
  handler: ReturnType<typeof createHandler>,
  method: string,
  path: string,
  body?: unknown,
  cookie?: string,
) {
  const result = await handler({
    method,
    path,
    headers: {
      ...(cookie ? { cookie } : {}),
      ...(body ? { "content-type": "application/json" } : {}),
    },
    query: {},
    body: body ? JSON.stringify(body) : "",
  });
  const setCookie = result.headers["set-cookie"];
  return {
    status: result.statusCode,
    json: result.body ? JSON.parse(result.body) : null,
    cookie: setCookie?.split(";")[0],
  };
}

test("admin signs in, adds a lab user, and creates a one-time invite", async () => {
  const { handler } = setup();
  const denied = await call(handler, "GET", "/api/connections");
  assert.equal(denied.status, 401);

  const login = await call(handler, "POST", "/api/auth/login", { username: "admin", password: "nodephone-local" });
  assert.equal(login.status, 200);
  const cookie = login.cookie;
  assert.ok(cookie);

  const created = await call(
    handler,
    "POST",
    "/api/connections",
    { kind: "freepbx", name: "Lab", domain: "127.0.0.1", transport: "udp" },
    cookie,
  );
  assert.equal(created.status, 201);

  const user = await call(
    handler,
    "POST",
    `/api/connections/${created.json.id}/users`,
    { extension: "1001", displayName: "Lab Agent", password: "lab-1001" },
    cookie,
  );
  assert.equal(user.status, 201);
  assert.equal(user.json.passwordState, "known");
  assert.equal(user.json.password, undefined);

  const invite = await call(handler, "POST", `/api/users/${user.json.id}/invites`, {}, cookie);
  assert.equal(invite.status, 201);
  assert.match(invite.json.inviteUrl, /^http:\/\/portal\.test\/i\//);
  assert.match(invite.json.qrSvg, /<svg /);
  assert.equal(invite.json.inviteUrl.includes("lab-1001"), false);
  assert.equal(invite.json.qrSvg.includes("lab-1001"), false);
  assert.equal(invite.json.password, undefined);

  const token = invite.json.inviteUrl.split("/i/")[1];
  const peek = await call(handler, "GET", `/api/invites/${token}`);
  assert.equal(peek.status, 200);
  assert.equal(peek.json.password, undefined);
  assert.equal(peek.json.extension, "1001");

  const redeemed = await call(handler, "POST", `/api/invites/${token}/redeem`);
  assert.equal(redeemed.status, 200);
  assert.equal(redeemed.json.domain, "127.0.0.1");
  assert.equal(redeemed.json.username, "1001");
  assert.equal(redeemed.json.password, "lab-1001");
  assert.equal(redeemed.json.transport, "udp");

  const again = await call(handler, "POST", `/api/invites/${token}/redeem`);
  assert.equal(again.status, 410);
});

test("3CX sync uses Number, AuthID, AuthPassword and reports a concealed secret", async () => {
  const server = createServer((req, res) => {
    if (req.url === "/connect/token" && req.method === "POST") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ access_token: "tok", expires_in: 3600 }));
      return;
    }
    if (req.url?.startsWith("/xapi/v1/Users") && req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          value: [
            {
              Id: 11,
              Number: "100",
              FirstName: "Ada",
              LastName: "Lovelace",
              EmailAddress: "ada@example.com",
              AuthID: "auth-100",
              AuthPassword: "plain-secret",
            },
            {
              Id: 12,
              Number: "101",
              FirstName: "Alan",
              LastName: "Turing",
              AuthID: "auth-101",
              AuthPassword: { "@odata.type": "Pbx.ConcealedPassword", Concealed: true, Value: null },
            },
          ],
        }),
      );
      return;
    }
    if (req.url === "/xapi/v1/Users(12)" && req.method === "PATCH") {
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  const base = `http://127.0.0.1:${address.port}`;

  try {
    const { handler } = setup();
    const login = await call(handler, "POST", "/api/auth/login", { username: "admin", password: "nodephone-local" });
    const cookie = login.cookie;
    const created = await call(
      handler,
      "POST",
      "/api/connections",
      {
        kind: "3cx",
        name: "Office",
        domain: "pbx.example.com",
        apiBaseUrl: base,
        clientId: "cid",
        clientSecret: "csecret",
      },
      cookie,
    );
    const synced = await call(handler, "POST", `/api/connections/${created.json.id}/sync`, {}, cookie);
    assert.equal(synced.status, 200);
    assert.match(synced.json.connection.lastSyncDetail, /concealed/i);
    const users = synced.json.users as Array<{ id: string; extension: string; authUsername: string; passwordState: string }>;
    const ada = users.find((item) => item.extension === "100");
    const alan = users.find((item) => item.extension === "101");
    assert.equal(ada?.authUsername, "auth-100");
    assert.equal(ada?.passwordState, "known");
    assert.equal(alan?.passwordState, "concealed");

    const blocked = await call(handler, "POST", `/api/users/${alan?.id}/invites`, {}, cookie);
    assert.equal(blocked.status, 409);

    const rotated = await call(handler, "POST", `/api/users/${alan?.id}/rotate-secret`, { password: "rotated-secret" }, cookie);
    assert.equal(rotated.status, 200);
    assert.equal(rotated.json.user.passwordState, "known");

    const invite = await call(handler, "POST", `/api/users/${alan?.id}/invites`, {}, cookie);
    assert.equal(invite.status, 201);
    const token = invite.json.inviteUrl.split("/i/")[1];
    const redeemed = await call(handler, "POST", `/api/invites/${token}/redeem`);
    assert.equal(redeemed.json.password, "rotated-secret");
    assert.equal(redeemed.json.authUsername, "auth-101");
    assert.equal(redeemed.json.domain, "pbx.example.com");
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});

test("QR encoder returns an SVG for the invite URL", async () => {
  const svg = await qrSvg("http://portal.test/i/abc");
  assert.match(svg, /<svg /);
  assert.match(svg, /<\/svg>/);
});
