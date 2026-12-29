import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpsServer } from "node:https";
import tls from "node:tls";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { WebSocket, WebSocketServer } from "ws";
import { SipTransportBridge } from "./sip-transport-bridge";
import {
  hostsFromAccount,
  normalizeTrustedCertificates,
  peerMatchesTrust,
  summarizeTrustedCertificates,
  tlsTrustOptions,
  trustedPemsForHostname,
  verifyTlsSocket,
} from "./certificate-trust";

const REGISTER = [
  "REGISTER sip:127.0.0.1 SIP/2.0",
  "Via: SIP/2.0/WSS abc.invalid;branch=z9hG4bKtrust;rport",
  "From: <sip:1001@127.0.0.1>;tag=fromtag",
  "To: <sip:1001@127.0.0.1>",
  "Call-ID: trust-call",
  "CSeq: 1 REGISTER",
  "Contact: <sip:1001@abc.invalid;transport=ws>;expires=300",
  "Content-Length: 0",
  "",
  "",
].join("\r\n");

test("certificate import keeps PEM material and rejects empty or oversized input", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "node-phone-cert-"));
  try {
    const material = writeSelfSigned(dir, "pbx");
    const summary = summarizeTrustedCertificates(material.cert);
    assert.match(summary.pem, /BEGIN CERTIFICATE/);
    assert.match(summary.subject, /pbx\.local|127\.0\.0\.1/);
    assert.match(summary.fingerprint, /^[0-9A-F:]+$/);
    assert.equal(normalizeTrustedCertificates(Buffer.from(material.cert)), summary.pem);
    assert.throws(() => normalizeTrustedCertificates(""), /certificate/i);
    assert.throws(() => normalizeTrustedCertificates("not a cert"), /certificate/i);
    assert.throws(() => normalizeTrustedCertificates("x".repeat(70_000)), /too large/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("trust matches the imported PBX certificate or its CA and rejects a different certificate", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "node-phone-cert-"));
  try {
    const selfSigned = writeSelfSigned(dir, "self");
    const other = writeSelfSigned(dir, "other");
    const issued = writeIssued(dir);
    assert.equal(peerMatchesTrust("127.0.0.1", selfSigned.cert, [], selfSigned.cert), true);
    assert.equal(peerMatchesTrust("pbx.local", selfSigned.cert, [], selfSigned.cert), true);
    assert.equal(peerMatchesTrust("127.0.0.1", selfSigned.cert, [], other.cert), false);
    assert.equal(peerMatchesTrust("other.example", selfSigned.cert, [], selfSigned.cert), false);
    assert.equal(peerMatchesTrust("127.0.0.1", issued.leaf, [issued.ca], issued.ca), true);
    assert.equal(peerMatchesTrust("127.0.0.1", issued.leaf, [], issued.leaf), true);
    assert.equal(peerMatchesTrust("127.0.0.1", issued.leaf, [issued.ca], other.cert), false);
    assert.equal(peerMatchesTrust("127.0.0.1", selfSigned.cert, [], ""), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("trusted certificates are selected only for the matching PBX host", () => {
  const pem = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----";
  const accounts = [
    {
      domain: "pbx.example.com",
      outboundProxy: "sip:sbc.example.com:5061",
      signalingHost: "sip.example.com",
      websocketUrl: "wss://ws.example.com:8089/ws",
      trustedCertificatePem: pem,
    },
  ];
  assert.equal(trustedPemsForHostname("pbx.example.com", accounts), pem);
  assert.equal(trustedPemsForHostname("ws.example.com", accounts), pem);
  assert.equal(trustedPemsForHostname("sbc.example.com", accounts), pem);
  assert.equal(trustedPemsForHostname("other.example.com", accounts), "");
  assert.deepEqual(hostsFromAccount(accounts[0]!).sort(), ["pbx.example.com", "sbc.example.com", "sip.example.com", "ws.example.com"]);
});

test("TLS bridge rejects a private certificate until the matching certificate is imported", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "node-phone-tls-trust-"));
  const material = writeSelfSigned(dir, "bridge");
  const other = writeSelfSigned(dir, "wrong");
  const received: string[] = [];
  const server = tls.createServer({ key: material.key, cert: material.cert }, (socket) => {
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("latin1");
      if (!buffer.includes("\r\n\r\n")) return;
      received.push(buffer);
      const via = /^Via:.*$/m.exec(buffer)?.[0] ?? "Via: SIP/2.0/TLS 127.0.0.1:1;branch=z9hG4bKtrust";
      socket.write(
        ["SIP/2.0 200 OK", via, "From: <sip:1001@127.0.0.1>;tag=fromtag", "To: <sip:1001@127.0.0.1>;tag=servertag", "Call-ID: trust-call", "CSeq: 1 REGISTER", "Content-Length: 0", "", ""].join("\r\n"),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as { port: number }).port;
  try {
    await assert.rejects(registerOverTls(port, ""), /certificate|closed|forward failed|timed out/i);
    await assert.rejects(registerOverTls(port, other.cert), /certificate|closed|forward failed|timed out/i);
    const restored = await registerOverTls(port, material.cert);
    assert.match(restored, /SIP\/2\.0 200 OK/);
    assert.equal(received.length >= 1, true);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("WSS accepts a matching imported certificate and rejects an unmatched one", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "node-phone-wss-trust-"));
  const material = writeSelfSigned(dir, "wss");
  const other = writeSelfSigned(dir, "wss-other");
  const httpsServer = createHttpsServer({ key: material.key, cert: material.cert });
  const wss = new WebSocketServer({
    server: httpsServer,
    handleProtocols: (protocols) => (protocols.has("sip") ? "sip" : false),
  });
  wss.on("connection", (socket) => {
    socket.on("message", (data) => socket.send(data.toString()));
  });
  await new Promise<void>((resolve) => httpsServer.listen(0, "127.0.0.1", () => resolve()));
  const port = (httpsServer.address() as { port: number }).port;
  try {
    await assert.rejects(openTrustedWss(port, ""), /certificate|not trusted|unable|self-signed/i);
    await assert.rejects(openTrustedWss(port, other.cert), /certificate|not trusted|unable|self-signed/i);
    const echoed = await openTrustedWss(port, material.cert);
    assert.equal(echoed, "ping");
  } finally {
    wss.close();
    await new Promise<void>((resolve) => httpsServer.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});

async function registerOverTls(port: number, trustedCertificatePem: string): Promise<string> {
  const bridge = new SipTransportBridge();
  const handle = await bridge.start({
    accountId: "tls-trust",
    transport: "tls",
    targetHost: "127.0.0.1",
    targetPort: port,
    tlsVerify: true,
    trustedCertificatePem,
    keepaliveMs: 0,
  });
  try {
    return await new Promise<string>((resolve, reject) => {
      const socket = new WebSocket(handle.wsUrl);
      const timer = setTimeout(() => reject(new Error("tls trust timed out")), 4000);
      socket.on("message", (data) => {
        clearTimeout(timer);
        resolve(data.toString());
        socket.close();
      });
      socket.on("close", () => {
        clearTimeout(timer);
        reject(new Error("SIP connection closed"));
      });
      socket.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      socket.on("open", () => socket.send(REGISTER));
    });
  } finally {
    await bridge.stop();
  }
}

function openTrustedWss(port: number, trustedCertificatePem: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = tls.connect(
      {
        host: "127.0.0.1",
        port,
        ...tlsTrustOptions("127.0.0.1", trustedCertificatePem),
      },
      () => {
        try {
          verifyTlsSocket(socket, "127.0.0.1", trustedCertificatePem);
        } catch (error) {
          socket.destroy();
          reject(error);
          return;
        }
        const ws = new WebSocket(`wss://127.0.0.1:${port}`, ["sip"], {
          createConnection: () => socket,
        });
        const timer = setTimeout(() => reject(new Error("wss trust timed out")), 4000);
        ws.on("open", () => ws.send("ping"));
        ws.on("message", (data) => {
          clearTimeout(timer);
          resolve(data.toString());
          ws.close();
        });
        ws.on("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
      },
    );
    socket.on("error", reject);
  });
}

function writeSelfSigned(dir: string, name: string): { key: Buffer; cert: string } {
  const key = path.join(dir, `${name}.key`);
  const cert = path.join(dir, `${name}.crt`);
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
      `/CN=${name}.local`,
      "-addext",
      "subjectAltName=DNS:pbx.local,DNS:localhost,IP:127.0.0.1",
    ],
    { stdio: "ignore" },
  );
  return { key: readFileSync(key), cert: readFileSync(cert, "utf8") };
}

function writeIssued(dir: string): { ca: string; leaf: string } {
  const caKey = path.join(dir, "ca.key");
  const caCert = path.join(dir, "ca.crt");
  const leafKey = path.join(dir, "leaf.key");
  const csr = path.join(dir, "leaf.csr");
  const ext = path.join(dir, "leaf.ext");
  const leaf = path.join(dir, "leaf.crt");
  execFileSync(
    "openssl",
    ["req", "-x509", "-newkey", "rsa:2048", "-keyout", caKey, "-out", caCert, "-days", "1", "-nodes", "-subj", "/CN=Lab CA", "-addext", "basicConstraints=critical,CA:TRUE"],
    { stdio: "ignore" },
  );
  execFileSync("openssl", ["req", "-newkey", "rsa:2048", "-keyout", leafKey, "-out", csr, "-nodes", "-subj", "/CN=pbx.local"], {
    stdio: "ignore",
  });
  writeFileSync(ext, "subjectAltName=DNS:pbx.local,IP:127.0.0.1\nbasicConstraints=CA:FALSE\n");
  execFileSync(
    "openssl",
    ["x509", "-req", "-in", csr, "-CA", caCert, "-CAkey", caKey, "-CAcreateserial", "-out", leaf, "-days", "1", "-extfile", ext],
    { stdio: "ignore" },
  );
  return { ca: readFileSync(caCert, "utf8"), leaf: readFileSync(leaf, "utf8") };
}
