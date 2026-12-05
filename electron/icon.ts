import { nativeImage, type NativeImage } from "electron";
import { deflateSync } from "node:zlib";

export function phoneIcon(size: number, missed = false): NativeImage {
  return nativeImage.createFromBuffer(png(drawPhone(size, missed)));
}

function drawPhone(size: number, missed: boolean): Buffer {
  const pixels = Buffer.alloc(size * size * 4);
  const amber = [240, 162, 2, 255];
  const ink = [16, 20, 31, 255];
  const paper = [244, 241, 234, 255];
  const rose = [255, 93, 115, 255];
  fillCircle(pixels, size, size / 2, size / 2, size * 0.48, amber);
  const handset = (x: number, y: number, radius: number) => {
    fillCircle(pixels, size, x, y, radius, ink);
    fillCircle(pixels, size, x, y, radius * 0.45, paper);
  };
  handset(size * 0.34, size * 0.36, size * 0.16);
  handset(size * 0.66, size * 0.64, size * 0.16);
  stroke(pixels, size, size * 0.4, size * 0.42, size * 0.6, size * 0.58, size * 0.07, ink);
  if (missed) fillCircle(pixels, size, size * 0.78, size * 0.22, size * 0.14, rose);
  return pixels;
}

function fillCircle(
  pixels: Buffer,
  size: number,
  cx: number,
  cy: number,
  radius: number,
  color: number[],
): void {
  const r2 = radius * radius;
  const x0 = Math.max(0, Math.floor(cx - radius));
  const x1 = Math.min(size - 1, Math.ceil(cx + radius));
  const y0 = Math.max(0, Math.floor(cy - radius));
  const y1 = Math.min(size - 1, Math.ceil(cy + radius));
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      if (dx * dx + dy * dy <= r2) setPixel(pixels, size, x, y, color);
    }
  }
}

function stroke(
  pixels: Buffer,
  size: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  width: number,
  color: number[],
): void {
  const steps = Math.ceil(Math.hypot(x1 - x0, y1 - y0));
  for (let i = 0; i <= steps; i += 1) {
    const t = steps === 0 ? 0 : i / steps;
    fillCircle(pixels, size, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, width, color);
  }
}

function setPixel(pixels: Buffer, size: number, x: number, y: number, color: number[]): void {
  const offset = (y * size + x) * 4;
  pixels[offset] = color[0] ?? 0;
  pixels[offset + 1] = color[1] ?? 0;
  pixels[offset + 2] = color[2] ?? 0;
  pixels[offset + 3] = color[3] ?? 255;
}

function png(rgba: Buffer): Buffer {
  const size = Math.sqrt(rgba.length / 4);
  const stride = size * 4;
  const raw = Buffer.alloc(size * (stride + 1));
  for (let y = 0; y < size; y += 1) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type), data]);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, checksum]);
}

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      const mask = -(crc & 1);
      crc = (crc >>> 1) ^ (0xedb88320 & mask);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}
