import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createLocalAuthConfig } from "./auth.ts";
import { normalizeConnectionCertificates } from "./certificates.ts";
import { createHandler } from "./http.ts";
import { MemoryAdminStore } from "./memory-store.ts";
import { qrSvg } from "./qr.ts";

function writeCert(dir: string, name: string): string {
  const key = path.join(dir, `${name}.key`);
  const cert = path.join(dir, `${name}.crt`);
  execFileSync(
    "openssl",
    ["req", "-x509", "-newkey", "rsa:2048", "-keyout", key, "-out", cert, "-days", "1", "-nodes", "-subj", `/CN=${name}.local`],
    { stdio: "ignore" },
  );
  return readFileSync(cert, "utf8");
}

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

test("each PBX invite returns only that connection's certificates", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "node-phone-admin-invite-cert-"));
  try {
    const certA = writeCert(dir, "pbx-a");
    const certB = writeCert(dir, "pbx-b");
    const keyA = readFileSync(path.join(dir, "pbx-a.key"), "utf8");
    const { handler } = setup();
    const login = await call(handler, "POST", "/api/auth/login", { username: "admin", password: "nodephone-local" });
    const cookie = login.cookie;

    const first = await call(
      handler,
      "POST",
      "/api/connections",
      {
        kind: "freepbx",
        name: "PBX A",
        domain: "a.example.com",
        transport: "tls",
        trustedCertificatePem: `${certA}\n${keyA}`,
      },
      cookie,
    );
    assert.equal(first.status, 201);
    assert.match(first.json.trustedCertificatePem, /BEGIN CERTIFICATE/);
    assert.equal(String(first.json.trustedCertificatePem).includes("PRIVATE KEY"), false);

    const second = await call(
      handler,
      "POST",
      "/api/connections",
      { kind: "freepbx", name: "PBX B", domain: "b.example.com", transport: "wss", trustedCertificatePem: certB },
      cookie,
    );
    assert.equal(second.status, 201);
    assert.notEqual(first.json.trustedCertificatePem, second.json.trustedCertificatePem);

    const userA = await call(
      handler,
      "POST",
      `/api/connections/${first.json.id}/users`,
      { extension: "1001", displayName: "A", password: "secret-a" },
      cookie,
    );
    const userB = await call(
      handler,
      "POST",
      `/api/connections/${second.json.id}/users`,
      { extension: "1002", displayName: "B", password: "secret-b" },
      cookie,
    );
    const inviteA = await call(handler, "POST", `/api/users/${userA.json.id}/invites`, {}, cookie);
    const inviteB = await call(handler, "POST", `/api/users/${userB.json.id}/invites`, {}, cookie);
    const redeemedA = await call(handler, "POST", `/api/invites/${inviteA.json.inviteUrl.split("/i/")[1]}/redeem`);
    const redeemedB = await call(handler, "POST", `/api/invites/${inviteB.json.inviteUrl.split("/i/")[1]}/redeem`);
    assert.equal(redeemedA.json.domain, "a.example.com");
    assert.equal(redeemedA.json.trustedCertificatePem, first.json.trustedCertificatePem);
    assert.equal(redeemedA.json.trustedCertificatePem.includes(certB.trim()), false);
    assert.equal(String(redeemedA.json.trustedCertificatePem).includes("PRIVATE KEY"), false);
    assert.equal(redeemedB.json.domain, "b.example.com");
    assert.equal(redeemedB.json.trustedCertificatePem, second.json.trustedCertificatePem);
    assert.equal(redeemedB.json.trustedCertificatePem.includes(first.json.trustedCertificatePem), false);

    const updated = await call(
      handler,
      "PATCH",
      `/api/connections/${first.json.id}`,
      { trustedCertificatePem: certB },
      cookie,
    );
    assert.equal(updated.status, 200);
    assert.equal(updated.json.trustedCertificatePem, normalizeConnectionCertificates(certB));
    const listed = await call(handler, "GET", "/api/connections", undefined, cookie);
    const savedA = listed.json.items.find((item: { id: string }) => item.id === first.json.id);
    const savedB = listed.json.items.find((item: { id: string }) => item.id === second.json.id);
    assert.equal(savedA.trustedCertificatePem, updated.json.trustedCertificatePem);
    assert.equal(savedB.trustedCertificatePem, second.json.trustedCertificatePem);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("QR encoder returns an SVG for the invite URL", async () => {
  const svg = await qrSvg("http://portal.test/i/abc");
  assert.match(svg, /<svg /);
  assert.match(svg, /<\/svg>/);
});
