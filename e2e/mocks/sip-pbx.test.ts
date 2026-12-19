import assert from "node:assert/strict";
import test from "node:test";
import { WebSocket } from "ws";
import { digestResponse } from "./digest";
import { MockSipPbx } from "./sip-pbx";
import { header, parseSip } from "./sip";

test("the mock PBX challenges REGISTER and accepts a digest response", async () => {
  const pbx = new MockSipPbx();
  await pbx.start();
  const socket = new WebSocket(pbx.wsUrl, "sip");
  try {
    await onceOpen(socket);
    socket.send(register("1001", pbx.domain, 1));
    const challenge = parseSip(await onceMessage(socket));
    assert.equal(challenge?.statusCode, 401);
    const nonce = /nonce="([^"]+)"/.exec(header(challenge!, "www-authenticate") ?? "")?.[1] ?? "";
    const uri = `sip:${pbx.domain}`;
    const response = digestResponse({
      username: "1001",
      realm: pbx.realm,
      password: "secret-1001",
      method: "REGISTER",
      uri,
      nonce,
    });
    socket.send(
      register("1001", pbx.domain, 2, `Digest username="1001", realm="${pbx.realm}", nonce="${nonce}", uri="${uri}", response="${response}", algorithm=MD5`),
    );
    const ok = parseSip(await onceMessage(socket));
    assert.equal(ok?.statusCode, 200);
    assert.deepEqual(pbx.registeredUsers(), ["1001"]);
  } finally {
    socket.close();
    await pbx.stop();
  }
});

function register(user: string, domain: string, cseq: number, authorization?: string): string {
  return [
    `REGISTER sip:${domain} SIP/2.0`,
    "Via: SIP/2.0/WS client.invalid;branch=z9hG4bKtest",
    `From: <sip:${user}@${domain}>;tag=fromtag`,
    `To: <sip:${user}@${domain}>`,
    "Call-ID: register-test",
    `CSeq: ${cseq} REGISTER`,
    `Contact: <sip:${user}@client.invalid;transport=ws>`,
    "Expires: 300",
    ...(authorization ? [`Authorization: ${authorization}`] : []),
    "Content-Length: 0",
    "",
    "",
  ].join("\r\n");
}

function onceOpen(socket: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    socket.once("open", () => resolve());
    socket.once("error", reject);
  });
}

function onceMessage(socket: WebSocket): Promise<string> {
  return new Promise((resolve, reject) => {
    socket.once("message", (data) => resolve(data.toString()));
    socket.once("error", reject);
  });
}
