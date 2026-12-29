import assert from "node:assert/strict";
import { test } from "node:test";
import { parseInviteAccount, parseInviteInput } from "./invite";

test("invite URL becomes a one-time redeem endpoint", () => {
  assert.equal(
    parseInviteInput("https://abc.execute-api.us-west-2.amazonaws.com/i/tok_en"),
    "https://abc.execute-api.us-west-2.amazonaws.com/api/invites/tok_en/redeem",
  );
  assert.equal(parseInviteInput("http://127.0.0.1:8787/i/local-token"), "http://127.0.0.1:8787/api/invites/local-token/redeem");
});

test("nodephone protocol unwraps the portal URL", () => {
  const nested = encodeURIComponent("https://portal.example/i/abc");
  assert.equal(parseInviteInput(`nodephone://invite?url=${nested}`), "https://portal.example/api/invites/abc/redeem");
});

test("invite payload requires SIP username, domain, and password", () => {
  const account = parseInviteAccount({
    displayName: "Ada",
    username: "100",
    authUsername: "auth-100",
    password: "secret",
    domain: "pbx.example.com",
    transport: "udp",
    websocketUrl: "",
  });
  assert.equal(account.authUsername, "auth-100");
  assert.equal(account.trustedCertificatePem, "");
  const withCert = parseInviteAccount({
    username: "100",
    domain: "pbx.example.com",
    password: "secret",
    transport: "wss",
    trustedCertificatePem: "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n-----BEGIN PRIVATE KEY-----\nSECRET\n-----END PRIVATE KEY-----",
  });
  assert.match(withCert.trustedCertificatePem, /BEGIN CERTIFICATE/);
  assert.equal(withCert.trustedCertificatePem.includes("PRIVATE KEY"), false);
  assert.throws(() => parseInviteAccount({ username: "100" }), /missing SIP credentials/);
});

test("invite input rejects password-bearing links and broken URLs", () => {
  assert.throws(() => parseInviteInput(" "), /Paste/);
  assert.throws(() => parseInviteInput("not a url"), /valid URL/);
  assert.throws(() => parseInviteInput("nodephone://invite?domain=pbx.example.com&extension=1001&password=secret"), /portal URL/);
  assert.throws(() => parseInviteInput("ftp://portal.example/i/tok"), /http or https/);
  assert.throws(() => parseInviteInput("https://portal.example/invite/tok"), /one-time token/);
  assert.throws(() => parseInviteAccount(null), /did not return/);
  assert.throws(
    () =>
      parseInviteAccount({
        username: "100",
        domain: "pbx.example.com",
        password: "secret",
        transport: "smoke",
      }),
    /transport/,
  );
});
