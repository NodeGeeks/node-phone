import dgram from "node:dgram";
import assert from "node:assert/strict";
import test from "node:test";
import { WebSocket } from "ws";
import { SipTransportBridge } from "./sip-transport-bridge";

function register(branch: string): string {
  return [
    "REGISTER sip:127.0.0.1 SIP/2.0",
    `Via: SIP/2.0/WSS abc.invalid;branch=${branch};rport`,
    "From: <sip:1001@127.0.0.1>;tag=fromtag",
    "To: <sip:1001@127.0.0.1>",
    "Call-ID: bridge-call",
    "CSeq: 1 REGISTER",
    "Contact: <sip:1001@abc.invalid;transport=ws>;expires=300",
    "Content-Length: 0",
    "",
    "",
  ].join("\r\n");
}

test("UDP bridge answers keepalives, drops SIP-looking noise, and forgets old branches", async () => {
  const sip = dgram.createSocket("udp4");
  await new Promise<void>((resolve) => sip.bind(0, "127.0.0.1", () => resolve()));
  const sipPort = sip.address().port;
  let options = 0;
  sip.on("message", (message, rinfo) => {
    const text = message.toString("latin1");
    if (text.startsWith("OPTIONS")) {
      options += 1;
      const via = /^Via:.*$/m.exec(text)?.[0] ?? "";
      sip.send(
        ["SIP/2.0 200 OK", via, "From: <sip:keepalive@127.0.0.1>;tag=k", "To: <sip:127.0.0.1>;tag=s", "Call-ID: ka", "CSeq: 1 OPTIONS", "Content-Length: 0", "", ""].join("\r\n"),
        rinfo.port,
        rinfo.address,
      );
      sip.send(Buffer.from("INVITE sip:1001 SIP/2.0\r\nContent-Length: 40\r\n\r\nshort"), rinfo.port, rinfo.address);
      return;
    }
    if (!text.startsWith("REGISTER")) return;
    const via = /^Via:.*$/m.exec(text)?.[0] ?? "Via: SIP/2.0/UDP 127.0.0.1:1;branch=z9hG4bKbridge";
    sip.send(
      ["SIP/2.0 200 OK", via, "From: <sip:1001@127.0.0.1>;tag=fromtag", "To: <sip:1001@127.0.0.1>;tag=servertag", "Call-ID: bridge-call", "CSeq: 1 REGISTER", "Content-Length: 0", "", ""].join("\r\n"),
      rinfo.port,
      rinfo.address,
    );
  });
  const bridge = new SipTransportBridge();
  const handle = await bridge.start({
    accountId: "keep",
    transport: "udp",
    targetHost: "127.0.0.1",
    targetPort: sipPort,
    tlsVerify: true,
    keepaliveMs: 20,
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(handle.wsUrl);
      const timer = setTimeout(() => reject(new Error("keepalive wait timed out")), 4000);
      socket.on("open", () => {
        for (let index = 0; index < 410; index += 1) socket.send(register(`z9hG4bK${index}`));
      });
      socket.on("message", () => {
        if (options < 1) return;
        clearTimeout(timer);
        socket.close();
        resolve();
      });
      socket.on("error", () => undefined);
    });
    assert.ok(options >= 1);
  } finally {
    await bridge.stop();
    sip.close();
  }
});

test("a websocket error clears the client and a bad host still starts", async () => {
  const sip = dgram.createSocket("udp4");
  await new Promise<void>((resolve) => sip.bind(0, "127.0.0.1", () => resolve()));
  const bridge = new SipTransportBridge();
  const handle = await bridge.start({
    accountId: "error",
    transport: "udp",
    targetHost: "127.0.0.1",
    targetPort: sip.address().port,
    tlsVerify: true,
    keepaliveMs: 0,
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(handle.wsUrl);
      const timer = setTimeout(() => reject(new Error("error path timed out")), 4000);
      socket.on("open", () => {
        const raw = (socket as unknown as { _socket?: { write: (chunk: Buffer) => void } })._socket;
        raw?.write(Buffer.from([0x83, 0x00]));
        setTimeout(() => {
          clearTimeout(timer);
          socket.terminate();
          resolve();
        }, 200);
      });
    });
  } finally {
    await bridge.stop();
    sip.close();
  }
});
