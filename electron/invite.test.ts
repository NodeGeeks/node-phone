import assert from "node:assert/strict";
import { test } from "node:test";
import { redeemInvite } from "./invite";

test("redeemInvite returns the SIP account from a one-time portal invite", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL) => {
    assert.equal(String(input), "https://portal.example/api/invites/tok/redeem");
    return new Response(
      JSON.stringify({
        displayName: "Ada",
        username: "100",
        authUsername: "auth-100",
        password: "secret",
        domain: "pbx.example.com",
        transport: "udp",
        websocketUrl: "",
        trustedCertificatePem: "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----",
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;
  try {
    const account = await redeemInvite("https://portal.example/i/tok");
    assert.equal(account.username, "100");
    assert.equal(account.domain, "pbx.example.com");
    assert.equal(account.password, "secret");
    assert.equal(account.authUsername, "auth-100");
    assert.match(account.trustedCertificatePem, /BEGIN CERTIFICATE/);
  } finally {
    globalThis.fetch = original;
  }
});

test("redeemInvite surfaces a used invite", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: "This invite was already used." }), {
      status: 410,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;
  try {
    await assert.rejects(() => redeemInvite("https://portal.example/i/tok"), /already used/);
  } finally {
    globalThis.fetch = original;
  }
});

test("redeemInvite rejects a missing link and a network failure", async () => {
  await assert.rejects(() => redeemInvite(1), /Paste the invite link/);
  const original = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new Error("offline");
  }) as typeof fetch;
  try {
    await assert.rejects(() => redeemInvite("https://portal.example/i/tok"), /could not be redeemed/);
  } finally {
    globalThis.fetch = original;
  }
});
