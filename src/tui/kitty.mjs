import { deflateSync } from 'node:zlib';
import { palette, sprites } from '../core/sprites.mjs';
import { personaArchetype } from '../core/persona.mjs';

export const KITTY_CLEAR = '\x1b_Ga=d,d=a,q=2\x1b\\';

const rgba = Object.fromEntries(
  Object.entries(palette)
    .filter(([, hex]) => typeof hex === 'string' && hex.length === 7)
    .map(([key, hex]) => [
      key,
      [
        Number.parseInt(hex.slice(1, 3), 16),
        Number.parseInt(hex.slice(3, 5), 16),
        Number.parseInt(hex.slice(5, 7), 16),
        255,
      ],
    ]),
);

const rgbStr = Object.fromEntries(
  Object.entries(rgba).map(([key, [r, g, b]]) => [key, `${r};${g};${b}`]),
);

const URGENT = new Set(['blocked', 'error', 'unattended']);

export function resolveSpriteAnimKey(panel, arch, sleep = false) {
  if (sleep && arch?.sleep?.length) return 'sleep';
  const display = panel?.display_state ?? panel?.effective_state ?? panel?.state ?? 'idle';
  if (URGENT.has(display) && arch?.blocked?.length) return 'blocked';
  if ((display === 'working' || display === 'sub_wait' || display === 'rem_wait') && arch?.working?.length) return 'working';
  if (display === 'done' && arch?.done?.length) return 'done';
  if (display === 'idle' && arch?.idle?.length) return 'idle';
  return arch?.working?.length ? 'working' : Object.keys(arch ?? {})[0] || 'idle';
}

export function getKittySpriteSpec(panel, tick = 0, sleep = false) {
  const archetype = personaArchetype(panel?.meta?.persona);
  const arch = sprites[archetype] ?? sprites.commander;
  const animKey = resolveSpriteAnimKey(panel, arch, sleep);
  const frames = arch[animKey] ?? sprites.commander.working;
  const frameIdx = Math.abs(Math.trunc(tick)) % frames.length;
  return {
    key: `${archetype}:${animKey}:${frameIdx}`,
    archetype,
    animKey,
    frameIdx,
    grid: frames[frameIdx],
  };
}

export function encodeKittySpriteRgbaZlib(grid, scale = 7, cellW = 0, cellH = 0) {
  const h = grid.length;
  const w = grid[0]?.length || 0;
  const spriteW = w * scale;
  const spriteH = h * scale;
  let W = spriteW;
  let H = spriteH;
  if (Number.isFinite(cellW) && Number.isFinite(cellH) && cellW > 0 && cellH > 0) {
    const boxW = 12 * cellW;
    const boxH = 5 * cellH;
    if (boxW >= boxH) W = Math.max(spriteW, Math.min(spriteW * 4, Math.round((H * boxW) / boxH)));
    else H = Math.max(spriteH, Math.min(spriteH * 4, Math.round((W * boxH) / boxW)));
  }
  const padLeft = Math.floor((W - spriteW) / 2);
  const padTop = Math.floor((H - spriteH) / 2);
  const raw = Buffer.alloc(W * H * 4, 0);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const color = rgba[grid[y][x]];
      if (!color) continue;
      for (let sy = 0; sy < scale; sy++) {
        for (let sx = 0; sx < scale; sx++) {
          const idx = ((padTop + y * scale + sy) * W + padLeft + x * scale + sx) * 4;
          raw.set(color, idx);
        }
      }
    }
  }
  return { W, H, b64: deflateSync(raw).toString('base64') };
}

export function buildKittyTransmitPayload(imageId, encoded) {
  const chunkSize = 4096;
  let seq = '';
  const { W, H, b64 } = encoded;
  for (let off = 0; off < b64.length; off += chunkSize) {
    const part = b64.slice(off, off + chunkSize);
    const more = off + chunkSize < b64.length ? 1 : 0;
    if (off === 0) {
      seq += `\x1b_Gi=${imageId},a=t,f=32,o=z,s=${W},v=${H},q=2,m=${more};${part}\x1b\\`;
    } else {
      seq += `\x1b_Gm=${more};${part}\x1b\\`;
    }
  }
  return seq;
}

export function buildKittyPlacePayload(imageId, row, col, cols = 12, rows = 5) {
  return `\x1b[${row};${col}H\x1b_Ga=p,i=${imageId},c=${cols},r=${rows},C=1,q=2\x1b\\`;
}

function majorityPixel(frame, x, y) {
  const keys = [frame[y][x], frame[y][x + 1], frame[y + 1][x], frame[y + 1][x + 1]];
  let best = keys[0];
  let bestCount = 0;
  for (const key of keys) {
    const count = keys.filter((k) => k === key).length;
    if (count > bestCount) { best = key; bestCount = count; }
  }
  return rgbStr[best];
}

export function renderHalfBlockSprite(frame, bgAnsi = '') {
  const reset = `\x1b[0m${bgAnsi}`;
  return Array.from({ length: 5 }, (_, row) => {
    let text = bgAnsi;
    for (let x = 0; x < 20; x += 2) {
      const top = majorityPixel(frame, x, row * 4);
      const bottom = majorityPixel(frame, x, row * 4 + 2);
      if (top && bottom) text += `\x1b[38;2;${top}m\x1b[48;2;${bottom}m▀${reset}`;
      else if (top) text += `\x1b[38;2;${top}m▀${reset}`;
      else if (bottom) text += `\x1b[38;2;${bottom}m▄${reset}`;
      else text += ' ';
    }
    return text;
  });
}

export function chooseAnimationIntervalMs(panels, citoActive = false, reduceMotion = false) {
  if (reduceMotion) return 0;
  if (citoActive) return 350;
  const active = (panels ?? []).some((p) => (p.display_state ?? p.effective_state ?? 'idle') !== 'idle');
  return active ? 350 : 1200;
}
