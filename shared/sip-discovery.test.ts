import assert from "node:assert/strict";
import test from "node:test";
import { applyCandidate, discoveryCandidates, fallbackLookup, parseLookupHost, rememberedConnection } from "./sip-discovery";
import type { SipAccount } from "./types";

const account: SipAccount = {
  id: "a1",
  enabled: true,
  displayName: "1001",
  username: "1001",
  authUsername: "",
  domain: "pbx.example.com",
  outboundProxy: "",
  transport: "wss",
  websocketUrl: "",
  expires: 300,
  stunServers: [],
  turnUrls: [],
  tlsVerify: true,
  voicemailNumber: "*97",
  autoDiscover: true,
  signalingPort: 0,
  signalingHost: "",
  hasPassword: true,
  hasTurnCredential: false,
};

test("discovery tries remembered success, then WSS, TLS, and UDP", () => {
  const lookup = fallbackLookup("pbx.example.com");
  const plain = discoveryCandidates(lookup);
  assert.equal(plain[0]?.transport, "wss");
  assert.equal(plain[0]?.port, 443);
  assert.ok(plain.some((item) => item.transport === "tls" && item.port === 5061));
  assert.ok(plain.some((item) => item.transport === "udp" && item.port === 5060));
  const remembered = discoveryCandidates(lookup, {
    transport: "tls",
    signalingHost: "sip.example.com",
    signalingPort: 5061,
    websocketUrl: "",
  });
  assert.equal(remembered[0]?.transport, "tls");
  assert.equal(remembered[0]?.host, "sip.example.com");
  const applied = applyCandidate(account, remembered[0]!);
  assert.equal(applied.signalingHost, "sip.example.com");
  assert.equal(rememberedConnection(account), null);
  assert.equal(rememberedConnection({ ...account, signalingPort: 443, websocketUrl: "wss://pbx.example.com:443/ws" })?.signalingPort, 443);
});

test("lookup host parsing keeps an explicit port and IP addresses", () => {
  assert.deepEqual(parseLookupHost("sip:pbx.example.com:8443"), { host: "pbx.example.com", explicitPort: 8443 });
  assert.deepEqual(fallbackLookup("127.0.0.1:5060").udp, [{ host: "127.0.0.1", port: 5060 }]);
  assert.equal(fallbackLookup("[::1]").host, "::1");
});
