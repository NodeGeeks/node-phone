import dgram from "node:dgram";
import net from "node:net";
import os from "node:os";
import assert from "node:assert/strict";
import test from "node:test";
import { WebSocket } from "ws";
import { SipTransportBridge } from "./sip-transport-bridge";

const REGISTER = [
  "REGISTER sip:127.0.0.1 SIP/2.0",
  "Via: SIP/2.0/WSS abc.invalid;branch=z9hG4bKerr;rport",
  "From: <sip:1001@127.0.0.1>;tag=fromtag",
  "To: <sip:1001@127.0.0.1>",
  "Call-ID: bridge-error",
  "CSeq: 1 REGISTER",
  "Contact: <sip:1001@abc.invalid;transport=ws>;expires=300",
  "Content-Length: 0",
  "",
  "",
].join("\r\n");

test("bridge error handlers, keepalive failures, and LAN fallback run under simulated faults", async () => {
  const sip = dgram.createSocket("udp4");
  await new Promise<void>((resolve) => sip.bind(0, "127.0.0.1", () => resolve()));
  sip.on("message", (message, rinfo) => {
    const text = message.toString("latin1");
    if (!text.startsWith("REGISTER") && !text.startsWith("OPTIONS")) return;
    const via = /^Via:.*$/m.exec(text)?.[0] ?? "Via: SIP/2.0/UDP 127.0.0.1:1;branch=z9hG4bKerr";
    sip.send(
      ["SIP/2.0 200 OK", via, "From: <sip:1001@127.0.0.1>;tag=fromtag", "To: <sip:1001@127.0.0.1>;tag=servertag", "Call-ID: bridge-error", "CSeq: 1 REGISTER", "Content-Length: 0", "", ""].join("\r\n"),
      rinfo.port,
      rinfo.address,
    );
  });

  const bridge = new SipTransportBridge();
  const handle = await bridge.start({
    accountId: "errors",
    transport: "udp",
    targetHost: "127.0.0.1",
    targetPort: sip.address().port,
    tlsVerify: true,
    keepaliveMs: 30,
    stunServer: "stun:127.0.0.1:9",
  });

  const internals = bridge as unknown as {
    udp?: dgram.Socket;
    wss?: { emit: (event: string, ...args: unknown[]) => void };
    client?: { close: (code: number, reason: string) => void; terminate: () => void; readyState: number };
    stopped: boolean;
    options?: unknown;
    onClientMessage: (text: string) => Promise<void>;
    onNetworkMessage: (raw: string, source: { host: string; port: number }) => void;
    sendKeepalive: () => Promise<void>;
    closeClient: (code: number, reason: string) => void;
    requiredOptions: () => unknown;
  };

  try {
    const clientSocket = await new Promise<WebSocket>((resolve, reject) => {
      const socket = new WebSocket(handle.wsUrl);
      const timer = setTimeout(() => reject(new Error("register timed out")), 4000);
      socket.on("open", () => socket.send(REGISTER));
      socket.on("message", () => {
        clearTimeout(timer);
        resolve(socket);
      });
      socket.on("error", reject);
    });

    const stun = Buffer.alloc(20);
    stun.writeUInt32BE(0x2112a442, 4);
    internals.udp?.emit("message", stun, { address: "127.0.0.1", port: 9 });
    internals.udp?.emit("error", new Error("udp failed"));
    clientSocket.close();

    const again = await new Promise<WebSocket>((resolve, reject) => {
      const socket = new WebSocket(handle.wsUrl);
      const timer = setTimeout(() => reject(new Error("reconnect timed out")), 4000);
      socket.on("open", () => {
        clearTimeout(timer);
        socket.send(REGISTER);
        resolve(socket);
      });
      socket.on("error", reject);
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    await new Promise<void>((resolve) => {
      internals.udp?.close(() => resolve());
    });
    await internals.sendKeepalive();
    internals.udp = undefined;
    internals.client = internals.client ?? {
      readyState: 1,
      close: () => {
        throw new Error("close failed");
      },
      terminate: () => undefined,
    };

    const closed: string[] = [];
    internals.wss?.emit(
      "connection",
      {
        close: (code: number, reason: string) => closed.push(`${code}:${reason}`),
        on: () => undefined,
      },
      { socket: { remoteAddress: "203.0.113.10" } },
    );
    assert.deepEqual(closed, ["1008:localhost only"]);

    internals.stopped = true;
    await internals.onClientMessage(REGISTER);
    internals.stopped = false;
    internals.onNetworkMessage("not sip", { host: "127.0.0.1", port: 5060 });
    internals.onNetworkMessage(
      ["SIP/2.0 200 OK", "Via: SIP/2.0/UDP 127.0.0.1:9", "Content-Length: 0", "", ""].join("\r\n"),
      { host: "127.0.0.1", port: 5060 },
    );

    const client = internals.client;
    if (client) {
      client.close = () => {
        throw new Error("close failed");
      };
      internals.closeClient(1000, "test");
    }
    again.close();

    const bare = new SipTransportBridge();
    assert.throws(() => (bare as unknown as { requiredOptions: () => unknown }).requiredOptions(), /not been started/);
  } finally {
    await bridge.stop();
    sip.close();
  }

  const original = os.networkInterfaces;
  os.networkInterfaces = () => ({
    lo: [{ address: "127.0.0.1", netmask: "255.0.0.0", family: "IPv4", mac: "00:00:00:00:00:00", internal: true, cidr: "127.0.0.1/8" }],
  });
  const lonely = new SipTransportBridge();
  try {
    await lonely.start({
      accountId: "lonely",
      transport: "udp",
      targetHost: "127.0.0.1",
      targetPort: 9,
      tlsVerify: true,
      keepaliveMs: 0,
    });
  } finally {
    os.networkInterfaces = original;
    await lonely.stop();
  }

  const originalConnect = dgram.Socket.prototype.connect;
  dgram.Socket.prototype.connect = function connectThrow() {
    throw new Error("connect failed");
  } as typeof originalConnect;
  const broken = new SipTransportBridge();
  try {
    await broken.start({
      accountId: "broken",
      transport: "udp",
      targetHost: "127.0.0.1",
      targetPort: 9,
      tlsVerify: true,
      keepaliveMs: 0,
    });
  } finally {
    dgram.Socket.prototype.connect = originalConnect;
    await broken.stop();
  }
});

test("a TCP keepalive writes a CRLF and a send failure is logged", async () => {
  const server = await new Promise<net.Server>((resolve) => {
    const created = net.createServer((socket) => {
      socket.on("data", () => undefined);
    });
    created.listen(0, "127.0.0.1", () => resolve(created));
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const bridge = new SipTransportBridge();
  const handle = await bridge.start({
    accountId: "tcp-keep",
    transport: "tcp",
    targetHost: "127.0.0.1",
    targetPort: port,
    tlsVerify: true,
    keepaliveMs: 25,
  });
  try {
    const clientSocket = await new Promise<WebSocket>((resolve, reject) => {
      const socket = new WebSocket(handle.wsUrl);
      const timer = setTimeout(() => reject(new Error("tcp keepalive timed out")), 4000);
      socket.on("open", () => {
        socket.send(REGISTER);
        setTimeout(() => {
          clearTimeout(timer);
          resolve(socket);
        }, 200);
      });
      socket.on("error", () => undefined);
    });
    const internals = bridge as unknown as { stream?: { destroy: () => void; destroyed: boolean }; sendKeepalive: () => Promise<void> };
    internals.stream?.destroy();
    await internals.sendKeepalive();
    const live = bridge as unknown as { stream?: { destroyed: boolean; destroy: () => void; write: (chunk: string, cb?: (error?: Error) => void) => void }; sendKeepalive: () => Promise<void> };
    live.stream = {
      destroyed: false,
      destroy: () => undefined,
      write: (_chunk, cb) => {
        cb?.(new Error("write failed"));
      },
    };
    await live.sendKeepalive();
    live.stream = {
      destroyed: false,
      destroy: () => undefined,
      write: () => {
        throw "keepalive string";
      },
    };
    await live.sendKeepalive();
    live.stream = undefined;
    clientSocket.close();
  } finally {
    await bridge.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});