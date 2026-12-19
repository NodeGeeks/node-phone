import assert from "node:assert/strict";
import test from "node:test";
import { explainSipStatus } from "./diagnostics";
import { preferTelephonyCodecs } from "./sdp";
import { dialUri, signalingTarget, webSocketUrl } from "./targets";
import type { SipAccount } from "../../shared/types";

const account: SipAccount = {
  id: "a1",
  enabled: true,
  displayName: "",
  username: "1001",
  authUsername: "",
  domain: "127.0.0.1",
  outboundProxy: "",
  transport: "wss",
  websocketUrl: "",
  expires: 300,
  stunServers: [],
  turnUrls: [],
  tlsVerify: true,
  voicemailNumber: "*97",
  hasPassword: true,
  hasTurnCredential: false,
};

test("diagnostics, targets, and codec preference cover remaining branches", async () => {
  for (const code of [401, 404, 407, 408, 480, 486, 487, 488, 503]) {
    assert.ok(explainSipStatus(code).length > 0);
  }
  assert.equal(explainSipStatus(599), "SIP 599");
  assert.equal(dialUri("", "127.0.0.1"), null);
  assert.equal(dialUri("bad number!", "127.0.0.1"), null);
  assert.equal(dialUri("12#", "127.0.0.1"), "sip:12%23@127.0.0.1");
  assert.throws(() => signalingTarget({ ...account, domain: "" }), /SIP domain/);
  assert.equal(webSocketUrl(account), "wss://127.0.0.1:443");
  assert.throws(() => webSocketUrl({ ...account, websocketUrl: "http://example" }), /WebSocket URL/);
  assert.deepEqual(signalingTarget({ ...account, outboundProxy: "sip:proxy.example:5080" }), {
    host: "proxy.example",
    port: 5080,
  });

  const unchanged = await preferTelephonyCodecs({ type: "offer", sdp: undefined });
  assert.equal(unchanged.sdp, undefined);
  const ordered = await preferTelephonyCodecs({
    type: "offer",
    sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 0 111\r\na=rtpmap:0 PCMU/8000\r\na=rtpmap:111 opus/48000/2\r\n",
  });
  assert.match(ordered.sdp ?? "", /111 0/);
});
