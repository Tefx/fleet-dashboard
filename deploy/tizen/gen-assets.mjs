import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { palette, sprites, width as spriteWidth, height as spriteHeight } from '../../src/core/sprites.mjs';

const directory = process.argv[2] ? resolve(process.argv[2]) : fileURLToPath(new URL('assets/', import.meta.url));
const ground = '#F4F1EA';

function chunk(type, bytes) {
  const payload = Buffer.concat([Buffer.from(type, 'ascii'), bytes]);
  let crc = 0xFFFFFFFF;
  for (const byte of payload) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xEDB88320 : 0);
  }
  const result = Buffer.alloc(payload.length + 8);
  result.writeUInt32BE(bytes.length, 0);
  payload.copy(result, 4);
  result.writeUInt32BE((crc ^ 0xFFFFFFFF) >>> 0, result.length - 4);
  return result;
}

function png(name, width, height, paint) {
  const stride = width * 4 + 1;
  const rows = Buffer.alloc(stride * height);
  function rect(x, y, w, h, color) {
    const pixel = Buffer.from(`${color.slice(1)}FF`, 'hex');
    for (let row = y; row < y + h; row++) rows.fill(pixel, row * stride + 1 + x * 4, row * stride + 1 + (x + w) * 4);
  }
  rect(0, 0, width, height, ground);
  if (paint) paint(rect);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  writeFileSync(join(directory, name), Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]));
}

mkdirSync(directory, { recursive: true });
png('icon.png', 512, 512, rect => {
  rect(28, 28, 456, 456, '#D8D2C6');
  rect(31, 31, 450, 450, '#1C537A');
  rect(45, 45, 422, 422, '#D8D2C6');
  rect(73, 73, 366, 366, ground);
  const scale = 12;
  const left = (512 - spriteWidth * scale) / 2;
  const top = (512 - spriteHeight * scale) / 2;
  sprites.commander.working[0].forEach((row, y) => [...row].forEach((key, x) => {
    if (palette[key]) rect(left + x * scale, top + y * scale, scale, scale, palette[key]);
  }));
});
png('splash.png', 1920, 1080);
