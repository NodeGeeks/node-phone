import assert from "node:assert/strict";
import test from "node:test";
import { explainSipStatus, isAuthFailure } from "./diagnostics";
import { accountLabel, dialUri, signalingTarget, webSocketUrl } from "./targets";
import type { SipAccount } from "../../shared/types";

const account: SipAccount = {
  id: "a1",
  enabled: true,
  displayName: "Agent",
  username: "1001",
  authUsername: "",
  domain: "127.0.0.1",
  outboundProxy: "",
  transport: "ws",
  websocketUrl: "ws://127.0.0.1:5066",
  expires: 300,
  stunServers: [],
  turnUrls: [],
  tlsVerify: true,
  voicemailNumber: "*97",
  hasPassword: true,
  hasTurnCredential: false,
};

test("dial URIs, labels, and signaling targets follow the account", () => {
  assert.equal(dialUri("1002", "127.0.0.1"), "sip:1002@127.0.0.1");
  assert.equal(dialUri("sip:1002@pbx.example", "127.0.0.1"), "sip:1002@pbx.example");
  assert.equal(accountLabel(account), "Agent");
  assert.equal(webSocketUrl(account), "ws://127.0.0.1:5066");
  assert.deepEqual(signalingTarget({ ...account, transport: "udp", websocketUrl: "" }), { host: "127.0.0.1", port: 5060 });
  assert.deepEqual(
    signalingTarget({ ...account, transport: "tls", websocketUrl: "", signalingHost: "sip.example.com", signalingPort: 5061 }),
    { host: "sip.example.com", port: 5061 },
  );
});

test("SIP status text distinguishes auth failures", () => {
  assert.equal(isAuthFailure(401), true);
  assert.equal(isAuthFailure(486), false);
  assert.match(explainSipStatus(403), /Forbidden/);
  assert.equal(explainSipStatus(599, "Gone"), "599 Gone");
});
