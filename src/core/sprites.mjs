import { createHash } from 'node:crypto';
import { SPRITE_ARCHETYPES } from './persona.mjs';

export const v = 1;
export const width = 20;
export const height = 20;
export const palette = Object.freeze({
  '.': null,
  o: '#31394A', f: '#F5DABD', d: '#151A27', l: '#FFF2D7',
  C: '#D9A849', A: '#7A9FE2', F: '#D87856', R: '#EB857C', D: '#9B83C5', E: '#6ABFB0',
  w: '#F9C263', b: '#FF6D73', g: '#83E5AC', z: '#C2ABFF',
});

// Centered character silhouettes. "a" is replaced by the character's accent.
const characters = {
  commander: ['a..a..a', 'a..a..a', 'aaaaaaa', 'oaaaaao', 'offfffo', 'offfffo', 'offfffo',
    'offfffo', 'ooaaaoo', 'oaalFaao', 'oaaaaaao', 'oo.oo.oo'],
  architect: ['..aa..', '.aaaa.', 'aaaaaa', 'oooolo', 'offffo', 'offffo', 'offffo',
    'offffo', 'ooffoo', 'oaaalaao', 'oaal.aao', '.oo..oo.'],
  forgemaster: ['aa....aa', 'aaa..aaa', '.aaaaaa.', 'oaaaaaao', 'offffffo', 'offffffo', 'offffffo',
    'oooffooo', 'oooddooo', 'oaaoooaao', 'oaaoloaao', '.oo...oo.'],
  crab: ['aa......aa', 'aaa....aaa', '.aa....aa.', '..aaaaaa..', '.aaaaaaaa.', 'aaffffffaa', 'aaffffffaa',
    '.aaaaaaaa.', 'aoaaaaaaoa', 'a.aaaaaa.a', '.a.oooo.a.', 'a........a'],
  detective: ['..aaaa..', '.aaaaaa.', '.aaaaaa.', 'ooaaaaaooo', 'offfffo', 'offfffo', 'offfffo',
    'offfffo', 'oaoffoao', 'oaaddaao', '.oaaaao.', '.oo..oo.'],
  engineer: ['...a...', '..oao..', '.aaaaa.', 'oaaaaao', 'offfffo', 'offfffo', 'offfffo',
    'offfffo', 'oofffoo', 'oaallaao', 'oaolaoao', '.oo..oo.'],
};
const accents = 'CAFRDE';

// Each pose has a cue outside the silhouette, so it remains legible at 1x
// and does not rely on hue alone. Frames differ even in low-motion states.
const cues = {
  idle: [['.l.', 'lll', '.l.'], ['...', '.l.', '...']],
  working: [['.w...', 'www..', '.w..w'], ['...w.', '..www', 'w..w.']],
  blocked: [['.b.', '.b.', '...', '.b.'], ['bbb', '.b.', '...', '.b.']],
  done: [['....g', '...g.', 'g.g..', '.g...'], ['g...g', '...g.', 'g.g..', '.g..g']],
  sleep: [['zzz', '.z.', 'zzz'], ['.zzz.', '..z..', 'zzz.z']],
};

function frame(body, accent, state, index) {
  const grid = Array.from({ length: height }, () => Array(width).fill('.'));
  function stamp(rows, x, y) {
    rows.forEach((row, dy) => {
      for (let dx = 0; dx < row.length; dx++) {
        if (row[dx] !== '.') grid[y + dy][x + dx] = row[dx] === 'a' ? accent : row[dx];
      }
    });
  }
  body.forEach((row, y) => stamp([row], Math.floor((width - row.length) / 2), y + 4));
  const closed = state === 'sleep' || (state === 'idle' && index === 1);
  stamp([closed ? 'dd..dd' : '.d..d.'], 7, 10);
  stamp(cues[state][index], state === 'idle' ? 9 : state === 'blocked' ? 16 : 14, 0);
  return Object.freeze(grid.map((row) => row.join('')));
}

/** Frozen sprites[archetype][state][frameIndex]: 20 strings of 20 palette keys. */
export const sprites = Object.freeze(Object.fromEntries(SPRITE_ARCHETYPES.map((archetype, i) => [
  archetype, Object.freeze(Object.fromEntries(Object.keys(cues).map((state) => [
    state, Object.freeze([0, 1].map((index) => frame(characters[archetype], accents[i], state, index))),
  ]))),
])));

const content = { v, width, height, palette, sprites };
/** Lowercase SHA-256 hex; add HTTP entity-tag quotes at the transport boundary. */
export const etag = createHash('sha256').update(JSON.stringify(content)).digest('hex');
const payload = Object.freeze({ v, etag, width, height, palette, sprites });

/** @returns {typeof payload} */
export function getSpritePayload() {
  return payload;
}
