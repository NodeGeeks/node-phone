import dgram from "node:dgram";
import net from "node:net";
import tls from "node:tls";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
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

test("TCP and TLS bridges forward a REGISTER and restore the response Via", async () => {
  await exerciseStream("tcp");
  await exerciseStream("tls");
});

test("UDP bridge drops unparseable client messages and answers a local STUN query", async () => {
  const sip = dgram.createSocket("udp4");
  await new Promise<void>((resolve) => sip.bind(0, "127.0.0.1", () => resolve()));
  const sipPort = sip.address().port;
  sip.on("message", (message, rinfo) => {
    const text = message.toString("latin1");
    if (!text.startsWith("REGISTER") && !text.startsWith("OPTIONS")) return;
    const via = /^Via:.*$/m.exec(text)?.[0] ?? "Via: SIP/2.0/UDP 127.0.0.1:1;branch=z9hG4bKbridge";
    sip.send(
      ["SIP/2.0 200 OK", via, "From: <sip:1001@127.0.0.1>;tag=fromtag", "To: <sip:1001@127.0.0.1>;tag=servertag", "Call-ID: bridge-call", "CSeq: 1 REGISTER", "Content-Length: 0", "", ""].join("\r\n"),
      rinfo.port,
      rinfo.address,
    );
  });

  const stun = dgram.createSocket("udp4");
  await new Promise<void>((resolve) => stun.bind(0, "127.0.0.1", () => resolve()));
  const stunPort = stun.address().port;
  stun.on("message", (message, rinfo) => {
    if (message.length < 20) return;
    const reply = Buffer.alloc(32);
    reply.writeUInt16BE(0x0101, 0);
    reply.writeUInt16BE(12, 2);
    reply.writeUInt32BE(0x2112a442, 4);
    message.copy(reply, 8, 8, 20);
    reply.writeUInt16BE(0x0020, 20);
    reply.writeUInt16BE(8, 22);
    reply[25] = 0x01;
    reply.writeUInt16BE(0x2112 ^ 5090, 26);
    const cookie = 0x2112a442;
    const ip = (192 << 24) | (0 << 16) | (2 << 8) | 10;
    reply.writeUInt32BE((ip ^ cookie) >>> 0, 28);
    stun.send(reply, rinfo.port, rinfo.address);
  });

  const bridge = new SipTransportBridge();
  const handle = await bridge.start({
    accountId: "stun",
    transport: "udp",
    targetHost: "127.0.0.1",
    targetPort: sipPort,
    tlsVerify: false,
    stunServer: `stun:127.0.0.1:${stunPort}`,
    keepaliveMs: 40,
  });
  try {
    assert.equal(handle.advertisedAddress, "192.0.2.10");
    assert.equal(handle.advertisedPort, 5090);
    await new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(handle.wsUrl);
      const timer = setTimeout(() => reject(new Error("timed out")), 4000);
      socket.on("open", () => {
        socket.send("not a sip message");
        socket.send(REGISTER);
      });
      socket.on("message", (data) => {
        clearTimeout(timer);
        assert.match(data.toString(), /SIP\/2\.0 200 OK/);
        socket.close();
        resolve();
      });
      socket.on("error", reject);
    });
    await new Promise((resolve) => setTimeout(resolve, 80));
  } finally {
    await bridge.stop();
    sip.close();
    stun.close();
  }
});

async function exerciseStream(transport: "tcp" | "tls"): Promise<void> {
  const received: string[] = [];
  const certDir = transport === "tls" ? mkdtempSync(path.join(os.tmpdir(), "node-phone-tls-")) : "";
  const tlsMaterial = transport === "tls" ? tlsOptions(certDir) : undefined;
  const server =
    transport === "tls"
      ? tls.createServer(tlsMaterial ?? {}, (socket) => attachSipPeer(socket, received))
      : net.createServer((socket) => attachSipPeer(socket, received));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const bridge = new SipTransportBridge();
  const handle = await bridge.start({
    accountId: transport,
    transport,
    targetHost: "127.0.0.1",
    targetPort: port,
    tlsVerify: true,
    trustedCertificatePem: typeof tlsMaterial?.cert === "string" ? tlsMaterial.cert : tlsMaterial?.cert?.toString(),
    keepaliveMs: 40,
  });
  try {
    const restored = await new Promise<string>((resolve, reject) => {
      const socket = new WebSocket(handle.wsUrl);
      const timer = setTimeout(() => reject(new Error(`${transport} timed out`)), 4000);
      socket.on("message", (data) => {
        clearTimeout(timer);
        resolve(data.toString());
        socket.close();
      });
      socket.on("error", reject);
      socket.on("open", () => socket.send(REGISTER));
    });
    assert.equal(received.length >= 1, true);
    assert.match(received[0] ?? "", new RegExp(`SIP/2.0/${transport.toUpperCase()} `));
    assert.match(restored, /SIP\/2\.0\/WSS abc\.invalid;branch=z9hG4bKbridge/);
    await new Promise((resolve) => setTimeout(resolve, 80));
  } finally {
    await bridge.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (certDir) rmSync(certDir, { recursive: true, force: true });
  }
}

function attachSipPeer(socket: net.Socket, received: string[]): void {
  let buffer = "";
  socket.on("data", (chunk) => {
    buffer += chunk.toString("latin1");
    if (!buffer.includes("\r\n\r\n")) return;
    received.push(buffer);
    const via = /^Via:.*$/m.exec(buffer)?.[0] ?? "Via: SIP/2.0/TCP 127.0.0.1:1;branch=z9hG4bKbridge";
    socket.write(
      ["SIP/2.0 200 OK", via, "From: <sip:1001@127.0.0.1>;tag=fromtag", "To: <sip:1001@127.0.0.1>;tag=servertag", "Call-ID: bridge-call", "CSeq: 1 REGISTER", "Content-Length: 0", "", ""].join("\r\n"),
    );
    buffer = "";
  });
}

function tlsOptions(dir: string): tls.TlsOptions {
  const key = path.join(dir, "key.pem");
  const cert = path.join(dir, "cert.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-keyout",
      key,
      "-out",
      cert,
      "-days",
      "1",
      "-nodes",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1,DNS:localhost",
    ],
    { stdio: "ignore" },
  );
  return { key: readFileSync(key), cert: readFileSync(cert) };
}
