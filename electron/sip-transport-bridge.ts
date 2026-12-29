import dgram from "node:dgram";
import net from "node:net";
import os from "node:os";
import tls from "node:tls";
import { randomBytes } from "node:crypto";
import { WebSocket, WebSocketServer } from "ws";
import type { BridgeStartRequest, BridgeStartResult } from "../shared/types";
import {
  bareHost,
  extractSipFrames,
  firstRouteHop,
  formatSipHost,
  headerValue,
  isStunPacket,
  parseSipMessage,
  prepareClientMessage,
  prepareServerMessage,
  redactSip,
  requestUriHop,
  type Endpoint,
  type ParsedSipMessage,
} from "../shared/sip-wire";
import { parseStunServer, queryStun } from "./stun";
import { tlsTrustOptions, verifyTlsSocket } from "./certificate-trust";

export interface BridgeOptions extends BridgeStartRequest {
  /** Milliseconds between NAT keepalives. Zero disables them. */
  keepaliveMs?: number;
}

/**
 * Local RFC 7118 WebSocket server that forwards SIP to a UDP, TCP, or TLS peer.
 * sip.js speaks WebSocket. Legacy registrars on 5060/5061 do not. This process
 * rewrites Via and Contact so responses and later requests can find the app.
 */
export class SipTransportBridge {
  private wss?: WebSocketServer;
  private client?: WebSocket;
  private udp?: dgram.Socket;
  private stream?: net.Socket;
  private streamBuffer = new Uint8Array();
  private viaByBranch = new Map<string, string>();
  private contactByBranch = new Map<string, string[]>();
  private sourceByBranch = new Map<string, Endpoint>();
  private keepaliveBranches = new Set<string>();
  private keepaliveTimer?: NodeJS.Timeout;
  private stopped = false;
  private options?: BridgeOptions;
  private local: Endpoint = { host: "127.0.0.1", port: 0 };
  private advertised: Endpoint = { host: "127.0.0.1", port: 0 };

  async start(options: BridgeOptions): Promise<BridgeStartResult> {
    if (this.wss) throw new Error("Bridge is already running.");
    this.options = options;
    this.stopped = false;
    this.local = {
      host: await localIpToward(options.targetHost),
      port: 0,
    };

    if (options.transport === "udp") {
      await this.openUdp();
    }

    const wsPort = await this.openWebSocket();
    const keepaliveMs = options.keepaliveMs ?? 20_000;
    if (keepaliveMs > 0) {
      this.keepaliveTimer = setInterval(() => {
        void this.sendKeepalive();
      }, keepaliveMs);
      this.keepaliveTimer.unref?.();
    }

    return {
      wsUrl: `ws://127.0.0.1:${wsPort}`,
      localAddress: this.local.host,
      localPort: this.local.port,
      advertisedAddress: this.advertised.host,
      advertisedPort: this.advertised.port,
    };
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.keepaliveTimer) clearInterval(this.keepaliveTimer);
    this.keepaliveTimer = undefined;
    this.closeClient(1000, "bridge stopped");
    await new Promise<void>((resolve) => {
      if (!this.wss) {
        resolve();
        return;
      }
      this.wss.close(() => resolve());
    });
    this.wss = undefined;
    if (this.udp) {
      await new Promise<void>((resolve) => this.udp?.close(() => resolve()));
      this.udp = undefined;
    }
    this.stream?.destroy();
    this.stream = undefined;
    this.viaByBranch.clear();
    this.contactByBranch.clear();
    this.sourceByBranch.clear();
    this.keepaliveBranches.clear();
  }

  private async openUdp(): Promise<void> {
    const options = this.requiredOptions();
    const socket = dgram.createSocket("udp4");
    this.udp = socket;
    await new Promise<void>((resolve, reject) => {
      socket.once("error", reject);
      socket.bind(0, "0.0.0.0", () => resolve());
    });
    const address = socket.address();
    this.local = { host: this.local.host, port: address.port };
    this.advertised = { ...this.local };
    const stun = options.stunServer ? parseStunServer(options.stunServer) : null;
    if (stun) {
      const mapped = await queryStun(socket, stun);
      if (mapped) this.advertised = mapped;
    }
    socket.on("message", (message, rinfo) => {
      if (isStunPacket(message)) return;
      this.onNetworkBytes(message, { host: rinfo.address, port: rinfo.port });
    });
    socket.on("error", (error) => {
      this.log(`UDP error: ${error.message}`);
      this.closeClient(1011, "udp error");
    });
  }

  private openWebSocket(): Promise<number> {
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    this.wss = server;
    server.on("connection", (socket, request) => {
      const remote = request.socket.remoteAddress ?? "";
      if (!isLoopback(remote)) {
        socket.close(1008, "localhost only");
        return;
      }
      this.attachClient(socket);
    });
    return new Promise((resolve, reject) => {
      server.once("listening", () => {
        const address = server.address();
        resolve(typeof address === "object" && address ? address.port : 0);
      });
      server.once("error", reject);
    });
  }

  private attachClient(socket: WebSocket): void {
    this.closeClient(1000, "replaced");
    this.client = socket;
    socket.on("message", (data) => {
      const text = typeof data === "string" ? data : Buffer.from(data as Buffer).toString("latin1");
      void this.onClientMessage(text);
    });
    socket.on("close", () => {
      if (this.client === socket) this.client = undefined;
    });
    socket.on("error", () => {
      if (this.client === socket) this.client = undefined;
    });
  }

  private async onClientMessage(text: string): Promise<void> {
    const options = this.options;
      if (!options || this.stopped) return;
      try {
        if (options.transport !== "udp") await this.ensureStream();
        const prepared = prepareClientMessage(text, {
        viaHost: this.local.host,
        viaPort: this.local.port || this.advertised.port,
        contactHost: this.advertised.host,
        contactPort: this.advertised.port || this.local.port,
        transport: options.transport,
      });
      if (!prepared) {
        this.log("Dropped an unparseable message from the softphone.");
        return;
      }
      if (prepared.isRequest && prepared.branch && prepared.originalVia) {
        this.remember(this.viaByBranch, prepared.branch, prepared.originalVia);
      }
      if (prepared.isRequest && prepared.branch && prepared.originalContacts) {
        this.remember(this.contactByBranch, prepared.branch, prepared.originalContacts);
      }
      const parsed = parseSipMessage(prepared.raw);
      if (!parsed) return;
      const destination = prepared.isRequest
        ? this.nextHop(parsed)
        : this.sourceByBranch.get(prepared.branch ?? "") ?? {
            host: options.targetHost,
            port: options.targetPort,
          };
      this.note(`-> ${parsed.method ?? parsed.statusCode} ${destination.host}:${destination.port}`);
      await this.sendToNetwork(prepared.raw, destination);
    } catch (error) {
      const message = error instanceof Error ? error.message : "forward failed";
      this.log(message);
      this.closeClient(1011, "forward failed");
    }
  }

  private onNetworkBytes(packet: Uint8Array, source: Endpoint): void {
    const { messages } = extractSipFrames(packet);
    const frames = messages.length > 0 ? messages : packetIncludesSip(packet) ? [packet] : [];
    for (const frame of frames) {
      this.onNetworkMessage(Buffer.from(frame).toString("latin1"), source);
    }
  }

  private onNetworkMessage(raw: string, source: Endpoint): void {
    const parsed = parseSipMessage(raw);
    if (!parsed) return;
    const branch = branchOf(parsed);
    if (branch && this.keepaliveBranches.has(branch)) {
      this.keepaliveBranches.delete(branch);
      return;
    }
    if (parsed.isRequest && branch) this.remember(this.sourceByBranch, branch, source);
    const prepared = prepareServerMessage(raw, this.viaByBranch, this.contactByBranch);
    if (!prepared) return;
    if (!prepared.isRequest && prepared.branch && (prepared.statusCode ?? 0) >= 200) {
      this.viaByBranch.delete(prepared.branch);
      this.contactByBranch.delete(prepared.branch);
    }
    this.note(`<- ${parsed.method ?? parsed.statusCode} from ${source.host}:${source.port}`);
    this.sendToClient(prepared.raw);
  }

  private nextHop(message: ParsedSipMessage): Endpoint {
    const options = this.requiredOptions();
    const fallback = options.targetPort;
    const route = firstRouteHop(message, fallback);
    if (route) return route;
    const to = headerValue(message.headers, "to") ?? "";
    const inDialog = /;\s*tag=/i.test(to) && message.method !== "REGISTER";
    if (inDialog) {
      const target = requestUriHop(message, fallback);
      if (target) return target;
    }
    return { host: options.targetHost, port: options.targetPort };
  }

  private async sendToNetwork(raw: string, destination: Endpoint): Promise<void> {
    const payload = Buffer.from(raw, "latin1");
    if (this.udp) {
      await new Promise<void>((resolve, reject) => {
        this.udp?.send(payload, destination.port, bareHost(destination.host), (error) => {
          if (error) reject(error);
          else resolve();
        });
      });
      return;
    }
    const stream = await this.ensureStream();
    await new Promise<void>((resolve, reject) => {
      stream.write(payload, (error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  }

  private ensureStream(): Promise<net.Socket> {
    if (this.stream && !this.stream.destroyed) return Promise.resolve(this.stream);
    const options = this.requiredOptions();
    return new Promise((resolve, reject) => {
      const socket =
        options.transport === "tls"
          ? tls.connect({
              host: options.targetHost,
              port: options.targetPort,
              ...tlsTrustOptions(options.targetHost, options.trustedCertificatePem ?? ""),
            })
          : net.connect({ host: options.targetHost, port: options.targetPort });
      this.stream = socket;
      const local = () => {
        const address = socket.localAddress;
        const port = socket.localPort;
        if (address && port) {
          this.local = { host: address.replace(/^::ffff:/, ""), port };
          if (!this.advertised.port) this.advertised = { ...this.local };
        }
      };
      const onReady = () => {
        try {
          if (options.transport === "tls") {
            verifyTlsSocket(socket as tls.TLSSocket, options.targetHost, options.trustedCertificatePem ?? "");
          }
        } catch (error) {
          cleanup();
          socket.destroy();
          if (this.stream === socket) this.stream = undefined;
          reject(error instanceof Error ? error : new Error("The server certificate is not trusted."));
          return;
        }
        local();
        cleanup();
        resolve(socket);
      };
      const onError = (error: Error) => {
        cleanup();
        if (this.stream === socket) this.stream = undefined;
        reject(error);
      };
      const cleanup = () => {
        socket.off("secureConnect", onReady);
        socket.off("connect", onReady);
        socket.off("error", onError);
      };
      socket.setKeepAlive(true, 15_000);
      if (options.transport === "tls") socket.once("secureConnect", onReady);
      else socket.once("connect", onReady);
      socket.once("error", onError);
      socket.on("data", (chunk: Buffer) => {
        const merged = new Uint8Array(this.streamBuffer.length + chunk.length);
        merged.set(this.streamBuffer, 0);
        merged.set(chunk, this.streamBuffer.length);
        const framed = extractSipFrames(merged);
        this.streamBuffer = new Uint8Array(framed.rest);
        const peer = socket.remoteAddress
          ? { host: socket.remoteAddress.replace(/^::ffff:/, ""), port: socket.remotePort ?? options.targetPort }
          : { host: options.targetHost, port: options.targetPort };
        for (const message of framed.messages) {
          this.onNetworkMessage(Buffer.from(message).toString("latin1"), peer);
        }
      });
      socket.on("close", () => {
        if (this.stream === socket) {
          this.stream = undefined;
          this.streamBuffer = new Uint8Array();
          if (!this.stopped) this.closeClient(1011, "SIP connection closed");
        }
      });
    });
  }

  private async sendKeepalive(): Promise<void> {
    const options = this.options;
    if (!options || this.stopped || !this.client) return;
    try {
      if (options.transport === "udp") {
        const branch = `z9hG4bKnpk${randomBytes(6).toString("hex")}`;
        this.keepaliveBranches.add(branch);
        const viaHost = formatSipHost(this.local.host);
        const raw = [
          `OPTIONS sip:${options.targetHost} SIP/2.0`,
          `Via: SIP/2.0/UDP ${viaHost}:${this.local.port};branch=${branch};rport`,
          `From: <sip:keepalive@${options.targetHost}>;tag=${randomBytes(4).toString("hex")}`,
          `To: <sip:${options.targetHost}>`,
          `Call-ID: ${randomBytes(8).toString("hex")}@${viaHost}`,
          "CSeq: 1 OPTIONS",
          "Max-Forwards: 70",
          "Content-Length: 0",
          "",
          "",
        ].join("\r\n");
        await this.sendToNetwork(raw, { host: options.targetHost, port: options.targetPort });
      } else if (this.stream && !this.stream.destroyed) {
        this.stream.write("\r\n\r\n");
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "keepalive failed";
      this.log(message);
    }
  }

  private sendToClient(raw: string): void {
    if (this.client?.readyState === WebSocket.OPEN) {
      this.client.send(raw);
    }
  }

  private closeClient(code: number, reason: string): void {
    if (!this.client) return;
    const socket = this.client;
    this.client = undefined;
    try {
      socket.close(code, reason);
    } catch {
      socket.terminate();
    }
  }

  private remember<T>(map: Map<string, T>, key: string, value: T): void {
    map.set(key, value);
    if (map.size <= 400) return;
    const oldest = map.keys().next().value;
    if (oldest) map.delete(oldest);
  }

  private requiredOptions(): BridgeOptions {
    if (!this.options) throw new Error("Bridge has not been started.");
    return this.options;
  }

  private note(message: string): void {
    console.info(`[sip-bridge] ${redactSip(message)}`);
  }

  private log(message: string): void {
    console.error(`[sip-bridge] ${redactSip(message)}`);
  }
}

function branchOf(message: ParsedSipMessage): string | undefined {
  const via = headerValue(message.headers, "via");
  if (!via) return undefined;
  return /;\s*branch=([^;\s]+)/i.exec(via)?.[1];
}

function packetIncludesSip(packet: Uint8Array): boolean {
  const text = Buffer.from(packet).toString("latin1");
  return text.includes("\r\n\r\n") && /^(SIP\/2\.0|[A-Z]+ )/i.test(text);
}

function isLoopback(address: string): boolean {
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

async function localIpToward(host: string): Promise<string> {
  const fallback = firstLanIPv4();
  return new Promise((resolve) => {
    const socket = dgram.createSocket("udp4");
    let settled = false;
    const finish = (ip: string) => {
      if (settled) return;
      settled = true;
      socket.close();
      resolve(ip);
    };
    socket.once("error", () => finish(fallback));
    try {
      socket.connect(5060, host, () => {
        const address = socket.address();
        finish(typeof address === "string" ? fallback : address.address);
      });
    } catch {
      finish(fallback);
    }
    setTimeout(() => finish(fallback), 800);
  });
}

function firstLanIPv4(): string {
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      const family = entry.family as string | number;
      if ((family === "IPv4" || family === 4) && !entry.internal) return entry.address;
    }
  }
  return "127.0.0.1";
}
