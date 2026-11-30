import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const assets = fileURLToPath(new URL('assets', import.meta.url));
const directory = process.argv[2] ? resolve(process.argv[2]) : assets;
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

function png(name, width, height) {
  const stride = width * 4 + 1;
  const rows = Buffer.alloc(stride * height);
  const pixel = Buffer.from(`${ground.slice(1)}FF`, 'hex');
  for (let row = 0; row < height; row++) rows.fill(pixel, row * stride + 1, (row + 1) * stride);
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
if (directory !== assets) copyFileSync(join(assets, 'icon.png'), join(directory, 'icon.png'));
png('splash.png', 1920, 1080);
