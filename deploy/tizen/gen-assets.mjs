// Rebuild the browser and TV launch assets using the in-app mark. With a
// directory argument every artifact goes there, leaving shipped files intact.
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { fleetArt } from '../../web/ui.mjs';

const target = process.argv[2] ? resolve(process.argv[2]) : null;
const assets = target || fileURLToPath(new URL('assets', import.meta.url));
const web = target || fileURLToPath(new URL('../../web', import.meta.url));
const color = hex => Buffer.from(hex.slice(1), 'hex');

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

function png(width, height, pixels) {
  const stride = width * 4 + 1;
  const rows = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) pixels.copy(rows, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

// Intersections of one horizontal sample row with the vector faces.
function spans(y) {
  const result = [];
  for (const [fill, vertices] of fleetArt.faces) {
    const intersections = [];
    let [x1, y1] = vertices[vertices.length - 1];
    for (const [x2, y2] of vertices) {
      if ((y1 > y) !== (y2 > y)) intersections.push(x1 + (x2 - x1) * (y - y1) / (y2 - y1));
      x1 = x2;
      y1 = y2;
    }
    intersections.sort((a, b) => a - b);
    for (let i = 0; i < intersections.length; i += 2) {
      result.push([intersections[i], intersections[i + 1], color(fill)]);
    }
  }
  return result;
}

// Supersample in the shared 64-unit grid. Only one scanline needs scratch
// space. Average covered samples separately to avoid dark transparent fringes.
function tile(size, square = false) {
  const samples = size <= 64 ? 12 : 4;
  const unit = 64 / (size * samples);
  const radius = square ? 0 : fleetArt.radius;
  const [start, end] = fleetArt.sky.map(color);
  const pixels = Buffer.alloc(size * size * 4);
  const sums = new Float64Array(size * 4);
  for (let row = 0; row < size; row++) {
    sums.fill(0);
    for (let sub = 0; sub < samples; sub++) {
      const y = (row * samples + sub + 0.5) * unit;
      const dy = Math.max(0, Math.abs(y - 32) - (32 - radius));
      const edge = radius - Math.sqrt(radius * radius - dy * dy);
      const fills = spans(y).reverse();
      for (let col = 0; col < size * samples; col++) {
        const x = (col + 0.5) * unit;
        if (x < edge || x > 64 - edge) continue;
        const pos = Math.floor(col / samples) * 4;
        const t = (x + y) / 128;
        let rgb;
        for (const [a, b, fill] of fills) {
          if (x >= a && x < b) { rgb = fill; break; }
        }
        for (let c = 0; c < 3; c++) sums[pos + c] += rgb ? rgb[c] : start[c] + t * (end[c] - start[c]);
        sums[pos + 3]++;
      }
    }
    for (let i = 0; i < size * 4; i += 4) {
      const count = sums[i + 3];
      if (!count) continue;
      const pos = row * size * 4 + i;
      for (let c = 0; c < 3; c++) pixels[pos + c] = Math.round(sums[i + c] / count);
      pixels[pos + 3] = Math.round(255 * count / (samples * samples));
    }
  }
  return pixels;
}

function ico(sizes) {
  const header = Buffer.alloc(6 + sizes.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  const images = sizes.map((size, i) => {
    const image = png(size, size, tile(size));
    const at = 6 + i * 16;
    header[at] = header[at + 1] = size === 256 ? 0 : size;
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(image.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += image.length;
    return image;
  });
  return Buffer.concat([header, ...images]);
}

function splash() {
  const w = 1920, h = 1080, size = 144;
  const pixels = Buffer.alloc(w * h * 4, color('#f8f9fcff'));
  const mark = tile(size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const pos = ((y + (h - size) / 2) * w + x + (w - size) / 2) * 4;
      const src = (y * size + x) * 4, alpha = mark[src + 3] / 255;
      for (let c = 0; c < 3; c++) pixels[pos + c] = Math.round(mark[src + c] * alpha + pixels[pos + c] * (1 - alpha));
    }
  }
  return png(w, h, pixels);
}

mkdirSync(assets, { recursive: true });
mkdirSync(web, { recursive: true });
const launcher = png(512, 512, tile(512));
writeFileSync(join(assets, 'icon.png'), launcher);
writeFileSync(join(assets, 'splash.png'), splash());
writeFileSync(join(web, 'app-icon-512.png'), launcher);
writeFileSync(join(web, 'app-icon-192.png'), png(192, 192, tile(192)));
writeFileSync(join(web, 'apple-touch-icon.png'), png(180, 180, tile(180, true)));
writeFileSync(join(web, 'favicon.png'), png(64, 64, tile(64)));
writeFileSync(join(web, 'favicon.ico'), ico([16, 24, 32, 48, 64, 128, 256]));
