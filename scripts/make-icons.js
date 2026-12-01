#!/usr/bin/env node
// Generates assets/icon.png (512), assets/tray.png (32) and
// assets/trayTemplate.png (macOS menu bar) with no image dependencies.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

function crc32(buf) {
  let c;
  const table = crc32.table || (crc32.table = Array.from({ length: 256 }, (_, n) => {
    c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  }));
  let crc = 0xffffffff;
  for (const b of buf) crc = table[(crc ^ b) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function png(size, pixel) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = pixel(x, y, size);
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = r;
      raw[o + 1] = g;
      raw[o + 2] = b;
      raw[o + 3] = a;
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const lerp = (a, b, t) => a + (b - a) * t;
const STOPS = [
  [124, 140, 255],
  [167, 139, 250],
  [96, 165, 250],
  [124, 140, 255],
];
function gradient(angle) {
  const t = ((angle / (Math.PI * 2)) % 1 + 1) % 1;
  const seg = t * (STOPS.length - 1);
  const i = Math.floor(seg);
  const f = seg - i;
  return STOPS[i].map((c, k) => lerp(c, STOPS[Math.min(i + 1, STOPS.length - 1)][k], f));
}

// App icon: dark rounded square with a glowing gradient orb.
function appIcon(x, y, s) {
  const cx = s / 2;
  const r = s * 0.5;
  const corner = s * 0.22;
  const dx = Math.max(Math.abs(x + 0.5 - cx) - (r - corner), 0);
  const dy = Math.max(Math.abs(y + 0.5 - cx) - (r - corner), 0);
  const squareDist = Math.hypot(dx, dy) - corner;
  const squareA = Math.max(0, Math.min(1, 0.5 - squareDist));
  if (squareA <= 0) return [0, 0, 0, 0];
  const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cx);
  const orbR = s * 0.27;
  const [gr, gg, gb] = gradient(Math.atan2(y - cx, x - cx) + Math.PI * 1.2);
  let col = [16, 17, 24];
  const glow = Math.max(0, 1 - (d - orbR) / (s * 0.18));
  col = col.map((c, k) => lerp(c, [gr, gg, gb][k], Math.max(0, Math.min(1, glow)) * 0.35));
  const orbA = Math.max(0, Math.min(1, orbR - d + 0.5));
  if (orbA > 0) {
    const shine = Math.max(0, 1 - Math.hypot(x - cx * 0.82, y - cx * 0.78) / (orbR * 0.9)) * 0.35;
    const orb = [gr, gg, gb].map((c) => Math.min(255, c + shine * 255));
    col = col.map((c, k) => lerp(c, orb[k], orbA));
  }
  return [...col.map(Math.round), Math.round(squareA * 255)];
}

function trayIcon(x, y, s, mono) {
  const cx = s / 2;
  const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cx);
  const r = s * 0.36;
  const a = Math.max(0, Math.min(1, r - d + 0.5));
  if (mono) return [0, 0, 0, Math.round(a * 255)];
  const [gr, gg, gb] = gradient(Math.atan2(y - cx, x - cx) + Math.PI * 1.2);
  return [Math.round(gr), Math.round(gg), Math.round(gb), Math.round(a * 255)];
}

const out = path.join(__dirname, '..', 'assets');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'icon.png'), png(512, appIcon));
fs.writeFileSync(path.join(out, 'tray.png'), png(32, (x, y, s) => trayIcon(x, y, s, false)));
fs.writeFileSync(path.join(out, 'trayTemplate.png'), png(22, (x, y, s) => trayIcon(x, y, s, true)));
fs.writeFileSync(path.join(out, 'trayTemplate@2x.png'), png(44, (x, y, s) => trayIcon(x, y, s, true)));
console.log('icons written to', out);
