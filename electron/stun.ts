import dgram from "node:dgram";
import { randomBytes } from "node:crypto";
import { endpointFromUri, isStunPacket, type Endpoint } from "../shared/sip-wire";

export function parseStunServer(value: string): Endpoint | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const withoutScheme = trimmed.replace(/^stuns?:/i, "");
  return endpointFromUri(`sip:${withoutScheme}`, 19302);
}

export function buildStunBindingRequest(transactionId: Uint8Array): Buffer {
  const buffer = Buffer.alloc(20);
  buffer.writeUInt16BE(0x0001, 0);
  buffer.writeUInt16BE(0, 2);
  buffer.writeUInt32BE(0x2112a442, 4);
  Buffer.from(transactionId.subarray(0, 12)).copy(buffer, 8);
  return buffer;
}

export function parseStunMappedAddress(packet: Uint8Array): Endpoint | null {
  if (!isStunPacket(packet) || packet.length < 20) return null;
  const type = (packet[0] << 8) | packet[1];
  if (type !== 0x0101) return null;
  let offset = 20;
  while (offset + 4 <= packet.length) {
    const attr = (packet[offset] << 8) | packet[offset + 1];
    const length = (packet[offset + 2] << 8) | packet[offset + 3];
    const start = offset + 4;
    if (start + length > packet.length) break;
    if ((attr === 0x0020 || attr === 0x0001) && length >= 8 && packet[start + 1] === 0x01) {
      const xport = (packet[start + 2] << 8) | packet[start + 3];
      const xaddr =
        (packet[start + 4] << 24) |
        (packet[start + 5] << 16) |
        (packet[start + 6] << 8) |
        packet[start + 7];
      const port = attr === 0x0020 ? xport ^ 0x2112 : xport;
      const ip = (attr === 0x0020 ? xaddr ^ 0x2112a442 : xaddr) >>> 0;
      const address = [(ip >>> 24) & 255, (ip >>> 16) & 255, (ip >>> 8) & 255, ip & 255].join(".");
      return { host: address, port };
    }
    offset = start + length + ((4 - (length % 4)) % 4);
  }
  return null;
}

export function queryStun(
  socket: dgram.Socket,
  server: Endpoint,
  timeoutMs = 2000,
): Promise<Endpoint | null> {
  const transactionId = randomBytes(12);
  const request = buildStunBindingRequest(transactionId);
  return new Promise((resolve) => {
    const finish = (value: Endpoint | null) => {
      clearTimeout(timer);
      socket.off("message", onMessage);
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    const onMessage = (message: Buffer) => {
      if (!isStunPacket(message) || message.length < 20) return;
      if (!message.subarray(8, 20).equals(transactionId)) return;
      finish(parseStunMappedAddress(message));
    };
    socket.on("message", onMessage);
    socket.send(request, server.port, server.host, (error) => {
      if (error) finish(null);
    });
  });
}
