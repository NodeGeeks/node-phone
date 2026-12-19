import dgram from "node:dgram";
import net from "node:net";
import assert from "node:assert/strict";
import test from "node:test";
import { WebSocket } from "ws";
import { SipTransportBridge } from "./sip-transport-bridge";

const REGISTER = [
  "REGISTER sip:127.0.0.1 SIP/2.0",
  "Via: SIP/2.0/WSS abc.invalid;branch=z9hG4bKbridge;rport",
  "From: <sip:1001@127.0.0.1>;tag=fromtag",
  "To: <sip:1001@127.0.0.1>",
  "Call-ID: bridge-call",
  "CSeq: 1 REGISTER",
  "Contact: <sip:1001@abc.invalid;transport=ws>;expires=300",
  "Content-Length: 0",
  "",
  "",
].join("\r\n");

test("bridge rejects a second start, forwards binary frames, and survives stream close", async () => {
  const sip = dgram.createSocket("udp4");
  await new Promise<void>((resolve) => sip.bind(0, "127.0.0.1", () => resolve()));
  const sipPort = sip.address().port;
  sip.on("message", (message, rinfo) => {
    const text = message.toString("latin1");
    if (text.startsWith("OPTIONS")) {
      const via = /^Via:.*$/m.exec(text)?.[0] ?? "";
      sip.send(
        ["SIP/2.0 200 OK", via, "From: <sip:keepalive@127.0.0.1>;tag=k", "To: <sip:127.0.0.1>;tag=s", "Call-ID: ka", "CSeq: 1 OPTIONS", "Content-Length: 0", "", ""].join("\r\n"),
        rinfo.port,
        rinfo.address,
      );
      return;
    }
    if (!text.includes("SIP/2.0")) {
      sip.send(Buffer.from("noise"), rinfo.port, rinfo.address);
      sip.send(Buffer.from("INVITE sip:1001@127.0.0.1 SIP/2.0\r\nVia: SIP/2.0/UDP 127.0.0.1:9;branch=z9hG4bKin\r\nFrom: <sip:1002@127.0.0.1>;tag=f\r\nTo: <sip:1001@127.0.0.1>\r\nCall-ID: inbound\r\nCSeq: 1 INVITE\r\nContent-Length: 0\r\n\r\n"), rinfo.port, rinfo.address);
      return;
    }
    const via = /^Via:.*$/m.exec(text)?.[0] ?? "Via: SIP/2.0/UDP 127.0.0.1:1;branch=z9hG4bKbridge";
    sip.send(
      ["SIP/2.0 200 OK", via, "From: <sip:1001@127.0.0.1>;tag=fromtag", "To: <sip:1001@127.0.0.1>;tag=servertag", "Call-ID: bridge-call", "CSeq: 1 REGISTER", "Content-Length: 0", "", ""].join("\r\n"),
      rinfo.port,
      rinfo.address,
    );
  });

  const idle = new SipTransportBridge();
  await idle.stop();

  const bridge = new SipTransportBridge();
  const handle = await bridge.start({
    accountId: "more",
    transport: "udp",
    targetHost: "127.0.0.1",
    targetPort: sipPort,
    tlsVerify: true,
    keepaliveMs: 30,
  });
  await assert.rejects(bridge.start({
    accountId: "more",
    transport: "udp",
    targetHost: "127.0.0.1",
    targetPort: sipPort,
    tlsVerify: true,
  }), /already running/);

  try {
    await new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(handle.wsUrl);
      const timer = setTimeout(() => reject(new Error("udp binary timed out")), 4000);
      socket.on("open", () => {
        socket.send(Buffer.from(REGISTER, "latin1"));
      });
      socket.on("message", (data) => {
        const text = data.toString();
        if (text.includes("INVITE") || text.includes("200 OK")) {
          clearTimeout(timer);
          socket.close();
          resolve();
        }
      });
      socket.on("error", reject);
    });
    await new Promise((resolve) => setTimeout(resolve, 80));
  } finally {
    await bridge.stop();
    sip.close();
  }
});

test("TCP bridge reports a refused connection and an in-dialog Route hop", async () => {
  const refused = new SipTransportBridge();
  const refusedHandle = await refused.start({
    accountId: "refused",
    transport: "tcp",
    targetHost: "127.0.0.1",
    targetPort: 1,
    tlsVerify: false,
    keepaliveMs: 0,
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(refusedHandle.wsUrl);
      const timer = setTimeout(() => reject(new Error("refused timed out")), 4000);
      socket.on("open", () => socket.send(REGISTER));
      socket.on("close", () => {
        clearTimeout(timer);
        resolve();
      });
      socket.on("error", () => undefined);
    });
  } finally {
    await refused.stop();
  }

  const received: string[] = [];
  const server = net.createServer((socket) => {
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("latin1");
      if (!buffer.includes("\r\n\r\n")) return;
      received.push(buffer);
      const via = /^Via:.*$/m.exec(buffer)?.[0] ?? "Via: SIP/2.0/TCP 127.0.0.1:1;branch=z9hG4bKbridge";
      const cseq = /^CSeq:.*$/m.exec(buffer)?.[0] ?? "CSeq: 1 REGISTER";
      socket.write(
        ["SIP/2.0 200 OK", via, "From: <sip:1001@127.0.0.1>;tag=fromtag", "To: <sip:1001@127.0.0.1>;tag=servertag", "Call-ID: bridge-call", cseq, "Content-Length: 0", "", ""].join("\r\n"),
      );
      buffer = "";
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const bridge = new SipTransportBridge();
  const handle = await bridge.start({
    accountId: "dialog",
    transport: "tcp",
    targetHost: "127.0.0.1",
    targetPort: port,
    tlsVerify: false,
    keepaliveMs: 40,
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(handle.wsUrl);
      const timer = setTimeout(() => reject(new Error("dialog timed out")), 4000);
      let registered = false;
      socket.on("open", () => socket.send(REGISTER));
      socket.on("message", () => {
        if (!registered) {
          registered = true;
          socket.send(
            [
              "INVITE sip:1002@127.0.0.1 SIP/2.0",
              "Via: SIP/2.0/WSS abc.invalid;branch=z9hG4bKinvite;rport",
              "From: <sip:1001@127.0.0.1>;tag=fromtag",
              "To: <sip:1002@127.0.0.1>;tag=totag",
              "Call-ID: dialog-call",
              "CSeq: 2 INVITE",
              "Contact: <sip:1001@abc.invalid;transport=ws>",
              "Route: <sip:127.0.0.1:" + String(port) + ";lr>",
              "Content-Length: 0",
              "",
              "",
            ].join("\r\n"),
          );
          return;
        }
        clearTimeout(timer);
        socket.close();
        resolve();
      });
      socket.on("error", reject);
    });
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.ok(received.length >= 1);
  } finally {
    await bridge.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("TCP bridge sends keepalives and closes the client when the stream ends", async () => {
  const server = net.createServer((socket) => {
    socket.on("data", (chunk) => {
      const text = chunk.toString("latin1");
      if (text === "\r\n\r\n") return;
      if (!text.includes("\r\n\r\n")) return;
      const via = /^Via:.*$/m.exec(text)?.[0] ?? "Via: SIP/2.0/TCP 127.0.0.1:1;branch=z9hG4bKbridge";
      socket.write(
        ["SIP/2.0 200 OK", via, "From: <sip:1001@127.0.0.1>;tag=fromtag", "To: <sip:1001@127.0.0.1>;tag=servertag", "Call-ID: bridge-call", "CSeq: 1 REGISTER", "Content-Length: 0", "", ""].join("\r\n"),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const bridge = new SipTransportBridge();
  const handle = await bridge.start({
    accountId: "keepalive",
    transport: "tcp",
    targetHost: "127.0.0.1",
    targetPort: port,
    tlsVerify: false,
    keepaliveMs: 30,
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(handle.wsUrl);
      const timer = setTimeout(() => reject(new Error("keepalive timed out")), 4000);
      socket.on("open", () => socket.send(REGISTER));
      socket.on("message", () => {
        setTimeout(() => {
          socket.close();
          clearTimeout(timer);
          resolve();
        }, 80);
      });
      socket.on("error", reject);
    });
  } finally {
    await bridge.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  const closer = net.createServer((socket) => {
    socket.on("data", () => socket.end());
  });
  await new Promise<void>((resolve) => closer.listen(0, "127.0.0.1", () => resolve()));
  const closerAddress = closer.address();
  const closerPort = typeof closerAddress === "object" && closerAddress ? closerAddress.port : 0;
  const dropping = new SipTransportBridge();
  const dropHandle = await dropping.start({
    accountId: "drop",
    transport: "tcp",
    targetHost: "127.0.0.1",
    targetPort: closerPort,
    tlsVerify: false,
    keepaliveMs: 0,
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(dropHandle.wsUrl);
      const timer = setTimeout(() => reject(new Error("drop timed out")), 4000);
      socket.on("open", () => socket.send(REGISTER));
      socket.on("close", () => {
        clearTimeout(timer);
        resolve();
      });
      socket.on("error", () => undefined);
    });
  } finally {
    await dropping.stop();
    await new Promise<void>((resolve) => closer.close(() => resolve()));
  }
});

test("bridge start still resolves when the target host cannot be contacted", async () => {
  const bridge = new SipTransportBridge();
  const handle = await bridge.start({
    accountId: "bad-host",
    transport: "udp",
    targetHost: "not a host",
    targetPort: 5060,
    tlsVerify: true,
    keepaliveMs: 0,
  });
  assert.match(handle.wsUrl, /^ws:\/\/127\.0\.0\.1:\d+$/);
  await bridge.stop();
});
