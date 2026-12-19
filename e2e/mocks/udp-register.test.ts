import dgram from "node:dgram";
import assert from "node:assert/strict";
import test from "node:test";
import { digestResponse } from "./digest";
import { MockSipPbx } from "./sip-pbx";
import { header, parseSip } from "./sip";

test("the mock PBX accepts a digest REGISTER over UDP", async () => {
  const pbx = new MockSipPbx();
  await pbx.start();
  const socket = dgram.createSocket("udp4");
  try {
    await new Promise<void>((resolve) => socket.bind(0, "127.0.0.1", () => resolve()));
    const challengeRaw = await exchange(socket, pbx.udpPort, register(pbx.domain, 1));
    const challenge = parseSip(challengeRaw);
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
    const ok = parseSip(
      await exchange(
        socket,
        pbx.udpPort,
        register(
          pbx.domain,
          2,
          `Digest username="1001", realm="${pbx.realm}", nonce="${nonce}", uri="${uri}", response="${response}", algorithm=MD5`,
        ),
      ),
    );
    assert.equal(ok?.statusCode, 200);
    assert.deepEqual(pbx.registeredUsers(), ["1001"]);
  } finally {
    socket.close();
    await pbx.stop();
  }
});

function register(domain: string, cseq: number, authorization?: string): string {
  return [
    `REGISTER sip:${domain} SIP/2.0`,
    "Via: SIP/2.0/UDP 127.0.0.1:5060;branch=z9hG4bKudp;rport",
    `From: <sip:1001@${domain}>;tag=fromtag`,
    `To: <sip:1001@${domain}>`,
    "Call-ID: udp-register",
    `CSeq: ${cseq} REGISTER`,
    "Contact: <sip:1001@127.0.0.1:5060>",
    "Expires: 300",
    ...(authorization ? [`Authorization: ${authorization}`] : []),
    "Content-Length: 0",
    "",
    "",
  ].join("\r\n");
}

function exchange(socket: dgram.Socket, port: number, raw: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("UDP SIP response timed out")), 3000);
    socket.once("message", (message) => {
      clearTimeout(timer);
      resolve(message.toString("utf8"));
    });
    socket.send(raw, port, "127.0.0.1", (error) => {
      if (error) {
        clearTimeout(timer);
        reject(error);
      }
    });
  });
}
