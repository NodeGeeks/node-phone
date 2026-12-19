import dgram from "node:dgram";
import assert from "node:assert/strict";
import test from "node:test";
import { buildStunBindingRequest, parseStunMappedAddress, parseStunServer, queryStun } from "./stun";

test("STUN helpers parse servers, packets, and mapped addresses", async () => {
  assert.equal(parseStunServer(""), null);
  assert.deepEqual(parseStunServer("stun:stun.example:3478"), { host: "stun.example", port: 3478 });
  assert.deepEqual(parseStunServer("stuns:stun.example"), { host: "stun.example", port: 19302 });

  const request = buildStunBindingRequest(Buffer.alloc(12, 7));
  assert.equal(request.length, 20);
  assert.equal(parseStunMappedAddress(Buffer.alloc(8)), null);
  assert.equal(parseStunMappedAddress(request), null);

  const mapped = successPacket(request.subarray(8, 20), 0x0020, 0x2112 ^ 3478, xorAddress("203.0.113.10"));
  assert.deepEqual(parseStunMappedAddress(mapped), { host: "203.0.113.10", port: 3478 });
  const plain = successPacket(request.subarray(8, 20), 0x0001, 5060, addressBytes("198.51.100.20"));
  assert.deepEqual(parseStunMappedAddress(plain), { host: "198.51.100.20", port: 5060 });
  const truncated = Buffer.from(mapped);
  truncated.writeUInt16BE(40, 22);
  assert.equal(parseStunMappedAddress(truncated), null);
  const otherType = Buffer.from(mapped);
  otherType.writeUInt16BE(0x0001, 0);
  assert.equal(parseStunMappedAddress(otherType), null);
  const padded = Buffer.alloc(40);
  mapped.copy(padded, 0, 0, 20);
  padded.writeUInt16BE(20, 2);
  padded.writeUInt16BE(0x8022, 20);
  padded.writeUInt16BE(1, 22);
  padded[24] = 0x7f;
  mapped.copy(padded, 28, 20);
  assert.deepEqual(parseStunMappedAddress(padded), { host: "203.0.113.10", port: 3478 });
  const ipv6 = Buffer.from(mapped);
  ipv6[21] = 0x20;
  ipv6[25] = 0x02;
  assert.equal(parseStunMappedAddress(ipv6), null);

  const server = dgram.createSocket("udp4");
  await new Promise<void>((resolve) => server.bind(0, "127.0.0.1", () => resolve()));
  const port = server.address().port;
  server.on("message", (message, rinfo) => {
    if (message.length < 20) return;
    const reply = successPacket(message.subarray(8, 20), 0x0020, 0x2112 ^ 4000, xorAddress("192.0.2.10"));
    server.send(reply, rinfo.port, rinfo.address);
  });
  const client = dgram.createSocket("udp4");
  await new Promise<void>((resolve) => client.bind(0, "127.0.0.1", () => resolve()));
  try {
    const found = await queryStun(client, { host: "127.0.0.1", port }, 1000);
    assert.deepEqual(found, { host: "192.0.2.10", port: 4000 });
    const timedOut = await queryStun(client, { host: "127.0.0.1", port: 9 }, 80);
    assert.equal(timedOut, null);
  } finally {
    client.close();
    server.close();
  }
});

function successPacket(transactionId: Uint8Array, attr: number, port: number, address: Buffer): Buffer {
  const packet = Buffer.alloc(32);
  packet.writeUInt16BE(0x0101, 0);
  packet.writeUInt16BE(12, 2);
  packet.writeUInt32BE(0x2112a442, 4);
  Buffer.from(transactionId).copy(packet, 8);
  packet.writeUInt16BE(attr, 20);
  packet.writeUInt16BE(8, 22);
  packet[25] = 0x01;
  packet.writeUInt16BE(port, 26);
  address.copy(packet, 28);
  return packet;
}

function addressBytes(ip: string): Buffer {
  return Buffer.from(ip.split(".").map((part) => Number(part)));
}

function xorAddress(ip: string): Buffer {
  const bytes = addressBytes(ip);
  const cookie = Buffer.alloc(4);
  cookie.writeUInt32BE(0x2112a442, 0);
  return Buffer.from(bytes.map((value, index) => value ^ cookie[index]!));
}
