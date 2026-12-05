import dgram from "node:dgram";
import assert from "node:assert/strict";
import test from "node:test";
import { WebSocket } from "ws";
import { SipTransportBridge } from "./sip-transport-bridge";

const REGISTER = [
  "REGISTER sip:pbx.example.com SIP/2.0",
  "Via: SIP/2.0/WSS abc.invalid;branch=z9hG4bKbridge;rport",
  "From: <sip:1001@pbx.example.com>;tag=fromtag",
  "To: <sip:1001@pbx.example.com>",
  "Call-ID: bridge-call",
  "CSeq: 1 REGISTER",
  "Contact: <sip:1001@abc.invalid;transport=ws>;expires=300",
  "Content-Length: 0",
  "",
  "",
].join("\r\n");

test("UDP bridge delivers a rewritten REGISTER and restores the response Via", async () => {
  const server = dgram.createSocket("udp4");
  const received: string[] = [];
  await new Promise<void>((resolve) => server.bind(0, "127.0.0.1", () => resolve()));
  const port = server.address().port;
  server.on("message", (message, rinfo) => {
    const text = message.toString("latin1");
    if (!text.startsWith("REGISTER")) return;
    received.push(text);
    const via = /^Via:.*$/m.exec(text)?.[0] ?? "Via: SIP/2.0/UDP 127.0.0.1:1;branch=z9hG4bKbridge";
    const response = [
      "SIP/2.0 200 OK",
      via,
      "From: <sip:1001@pbx.example.com>;tag=fromtag",
      "To: <sip:1001@pbx.example.com>;tag=servertag",
      "Call-ID: bridge-call",
      "CSeq: 1 REGISTER",
      "Content-Length: 0",
      "",
      "",
    ].join("\r\n");
    server.send(response, rinfo.port, rinfo.address);
  });

  const bridge = new SipTransportBridge();
  const handle = await bridge.start({
    accountId: "test",
    transport: "udp",
    targetHost: "127.0.0.1",
    targetPort: port,
    tlsVerify: false,
    keepaliveMs: 0,
  });

  try {
    const restored = await new Promise<string>((resolve, reject) => {
      const socket = new WebSocket(handle.wsUrl);
      const timer = setTimeout(() => reject(new Error("timed out waiting for the bridged response")), 4000);
      socket.on("message", (data) => {
        clearTimeout(timer);
        resolve(data.toString());
        socket.close();
      });
      socket.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      socket.on("open", () => socket.send(REGISTER));
    });
    assert.equal(received.length, 1);
    assert.match(received[0] ?? "", /SIP\/2\.0\/UDP /);
    assert.match(received[0] ?? "", /branch=z9hG4bKbridge/);
    assert.match(received[0] ?? "", /transport=udp/);
    assert.match(restored, /SIP\/2\.0 200 OK/);
    assert.match(restored, /SIP\/2\.0\/WSS abc\.invalid;branch=z9hG4bKbridge/);
  } finally {
    await bridge.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
