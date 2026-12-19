import assert from "node:assert/strict";
import test from "node:test";
import { orderAudioCodecs } from "./sdp";
import { containsSecretValue, takeLeakedSecrets } from "./secrets";
import {
  extractSipFrames,
  parseSipMessage,
  prepareClientMessage,
  prepareServerMessage,
  redactSip,
  serializeSipMessage,
} from "./sip-wire";

const REGISTER = [
  "REGISTER sip:pbx.example.com SIP/2.0",
  "Via: SIP/2.0/WSS abc.invalid;branch=z9hG4bK123;rport",
  "From: <sip:1001@pbx.example.com>;tag=fromtag",
  "To: <sip:1001@pbx.example.com>",
  "Call-ID: call-1",
  "CSeq: 1 REGISTER",
  'Contact: <sip:1001@abc.invalid;transport=ws>;expires=300',
  "Authorization: Digest username=1001, response=secret",
  "Content-Length: 0",
  "",
  "",
].join("\r\n");

test("rewrites Via and Contact for a UDP trunk and restores the original Via and Contact", () => {
  const prepared = prepareClientMessage(REGISTER, {
    viaHost: "10.0.0.8",
    viaPort: 41234,
    contactHost: "203.0.113.10",
    contactPort: 41234,
    transport: "udp",
  });
  assert.ok(prepared);
  assert.equal(prepared.branch, "z9hG4bK123");
  assert.match(prepared.raw, /SIP\/2\.0\/UDP 10\.0\.0\.8:41234/);
  assert.match(prepared.raw, /branch=z9hG4bK123/);
  assert.match(prepared.raw, /;rport/);
  assert.match(prepared.raw, /<sip:1001@203\.0\.113\.10:41234;transport=udp>/);
  assert.doesNotMatch(prepared.raw, /abc\.invalid/);

  const outbound = parseSipMessage(prepared.raw);
  assert.ok(outbound);
  const response = serializeSipMessage({
    ...outbound,
    startLine: "SIP/2.0 200 OK",
    isRequest: false,
    method: undefined,
    statusCode: 200,
  });
  const map = new Map<string, string>();
  if (prepared.originalVia && prepared.branch) map.set(prepared.branch, prepared.originalVia);
  const contacts = new Map<string, string[]>();
  if (prepared.originalContacts && prepared.branch) contacts.set(prepared.branch, prepared.originalContacts);
  const rewritten = parseSipMessage(response);
  assert.ok(rewritten);
  rewritten.headers = rewritten.headers.map((header) =>
    header.name === "contact" ? { ...header, value: "<sip:1001@203.0.113.10:41234;transport=udp>;expires=300" } : header,
  );
  const restored = prepareServerMessage(serializeSipMessage(rewritten), map, contacts);
  assert.ok(restored);
  assert.match(restored.raw, /SIP\/2\.0\/WSS abc\.invalid;branch=z9hG4bK123/);
  assert.match(restored.raw, /<sip:1001@abc\.invalid;transport=ws>;expires=300/);
  assert.equal(restored.statusCode, 200);
});

test("redacts authorization headers", () => {
  const redacted = redactSip(REGISTER);
  assert.match(redacted, /Authorization: \[redacted\]/);
  assert.doesNotMatch(redacted, /response=secret/);
});

test("frames two TCP SIP messages and skips keepalives", () => {
  const first = Buffer.from(REGISTER, "latin1");
  const second = Buffer.from(REGISTER.replace("CSeq: 1", "CSeq: 2"), "latin1");
  const blob = Buffer.concat([Buffer.from("\r\n\r\n"), first, second]);
  const framed = extractSipFrames(blob);
  assert.equal(framed.messages.length, 2);
  assert.equal(framed.rest.length, 0);
  assert.match(Buffer.from(framed.messages[1] ?? []).toString("latin1"), /CSeq: 2/);
});

test("orders telephony codecs without dropping telephone-event", () => {
  const sdp = [
    "v=0",
    "m=audio 9 UDP/TLS/RTP/SAVPF 111 0 8 9 101",
    "a=rtpmap:111 opus/48000/2",
    "a=rtpmap:0 PCMU/8000",
    "a=rtpmap:8 PCMA/8000",
    "a=rtpmap:9 G722/8000",
    "a=rtpmap:101 telephone-event/8000",
    "",
  ].join("\r\n");
  const ordered = orderAudioCodecs(sdp);
  assert.match(ordered, /m=audio 9 UDP\/TLS\/RTP\/SAVPF 111 0 8 9 101/);
  const reversed = orderAudioCodecs(sdp.replace("m=audio 9 UDP/TLS/RTP/SAVPF 111 0 8 9 101", "m=audio 9 UDP/TLS/RTP/SAVPF 101 9 8 0 111"));
  assert.match(reversed, /m=audio 9 UDP\/TLS\/RTP\/SAVPF 111 0 8 9 101/);
});

test("removes plaintext secrets from account records", () => {
  const leaked = takeLeakedSecrets({
    id: "acct",
    username: "1001",
    password: "s3cret-value",
    turnCredential: "turn-secret",
  });
  assert.equal(leaked.sipPassword, "s3cret-value");
  assert.equal(leaked.turnCredential, "turn-secret");
  assert.equal(containsSecretValue(leaked.record, "s3cret-value"), false);
  assert.equal(containsSecretValue(leaked.record, "turn-secret"), false);
  assert.equal(leaked.record.username, "1001");
});
