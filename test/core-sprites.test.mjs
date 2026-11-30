import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { SPRITE_ARCHETYPES } from '../src/core/persona.mjs';
import { companions, etag, getSpritePayload, height, human, palette, sprites, v, width } from '../src/core/sprites.mjs';

const states = ['working', 'sub_wait', 'idle', 'blocked', 'done', 'sleep'];

test('each of the 72 sprite frames is distinct and renderable', () => {
  assert.deepEqual([v, width, height], [1, 20, 20]);
  assert.equal(palette['.'], null);
  const opaque = Object.entries(palette).filter(([key]) => key !== '.');
  assert.equal(opaque.length, 28);
  assert.ok(opaque.every(([, color]) => /^#[0-9A-F]{6}$/.test(color)));
  assert.equal(palette.O, '#0F172A');
  assert.equal(palette.E, palette.O);
  assert.deepEqual(Object.keys(sprites), SPRITE_ARCHETYPES);
  const frames = new Set();
  const silhouettes = new Set();
  for (const archetype of SPRITE_ARCHETYPES) {
    assert.deepEqual(Object.keys(sprites[archetype]), states);
    silhouettes.add(sprites[archetype].idle[0].slice(4, 16).join('').replace(/[^.]/g, '#'));
    for (const state of states) {
      const pose = sprites[archetype][state];
      assert.equal(pose.length, 2);
      for (const frame of pose) {
        assert.equal(frame.length, height);
        for (const row of frame) {
          assert.equal(row.length, width);
          assert.ok([...row].every((key) => Object.hasOwn(palette, key)));
        }
        assert.ok(frame.join('').includes('O'), `${archetype} ${state} outline`);
        frames.add(frame.join('\n'));
      }
    }
  }
  assert.equal(frames.size, 72);
  assert.equal(silhouettes.size, 6);
});

test('preserves the 60 HUD matrices verbatim and changes only idle bubbles for sleep', () => {
  const legacy = Object.fromEntries(SPRITE_ARCHETYPES.map((a) => {
    const { sleep, ...poses } = sprites[a];
    for (const [i, frame] of sleep.entries()) {
      assert.equal(frame.join('').match(/Z/g)?.length, 4);
      assert.equal(frame.join('').match(/z/g)?.length, 1);
      assert.deepEqual(frame.map((row) => row.replace(/Z/g, 'B').replace(/z/g, 'b')), poses.idle[i]);
    }
    return [a, poses];
  }));
  assert.equal(createHash('sha256').update(JSON.stringify(legacy)).digest('hex'),
    '6d2464e030571bfee09dcb72e4edef5b63910659c474fcc57d8310bd96605368');
});

function assertFrozenPair(frames, size, label) {
  assert.ok(Array.isArray(frames) && Object.isFrozen(frames), label);
  assert.equal(frames.length, 2, label);
  for (const [index, frame] of frames.entries()) {
    const context = `${label}[${index}]`;
    assert.ok(Array.isArray(frame) && Object.isFrozen(frame), context);
    assert.equal(frame.length, size, context);
    for (const [y, row] of frame.entries()) {
      assert.equal(typeof row, 'string', `${context} row ${y}`);
      assert.equal(row.length, size, `${context} row ${y}`);
      assert.ok([...row].every((key) => Object.hasOwn(palette, key)), `${context} row ${y} palette`);
    }
    assert.ok(frame.some((row) => /[^.]/.test(row)), `${context} is visible`);
  }
  assert.notDeepEqual(frames[0], frames[1], `${label} has two distinct frames`);
}

test('human has two frozen warm-gold and graphite bust frames, distinct from the commander in silhouette', () => {
  assertFrozenPair(human, 20, 'human');
  const mask = (frame) => [...frame.join('')].map((key) => palette[key] !== null);
  for (const frame of human) {
    const pixels = frame.join('');
    assert.doesNotMatch(pixels, /[NndBb]/, 'no blue cloak or cyan accents');
    assert.ok((pixels.match(/[GgY]/g) ?? []).length >= 25, 'gold diadem, shoulders and base');
    assert.ok((pixels.match(/s/g) ?? []).length >= 15, 'graphite folds');
    const silhouette = mask(frame);
    for (const commander of Object.values(sprites.commander).flat()) {
      const other = mask(commander);
      assert.ok(silhouette.filter((opaque, i) => opaque !== other[i]).length >= 50,
        'silhouettes differ even with the palette removed');
    }
  }
});

test('each archetype has two frozen 8×8 companion frames using the shared palette', () => {
  assert.deepEqual([companions.width, companions.height], [8, 8]);
  assert.ok(Object.isFrozen(companions));
  assert.ok(Object.isFrozen(companions.sprites));
  assert.deepEqual(Object.keys(companions.sprites), SPRITE_ARCHETYPES);
  for (const archetype of SPRITE_ARCHETYPES) {
    assertFrozenPair(companions.sprites[archetype], 8, archetype);
  }
});

test('sprite payload preserves its original content and hashes both additive assets', () => {
  const payload = getSpritePayload();
  const { etag: payloadTag, ...content } = payload;
  assert.deepEqual(content, { v, width, height, palette, sprites, human, companions });
  assert.strictEqual(payload.human, human);
  assert.strictEqual(payload.companions, companions);
  // The original payload's hash pins the version, geometry, palette, and all poses.
  assert.equal(createHash('sha256').update(JSON.stringify({ v, width, height, palette, sprites })).digest('hex'),
    'a96e346a7a6ccd413665ef1b51dc5440303f579fb6c84b381f687a643754cd2a');
  assert.equal(payloadTag, etag);
  assert.notEqual(payloadTag, '66c168a4750d3a74eea24bdbb770d5953444a2e551e6449d657a745b6ddf6aad',
    'clients holding the blue-cloaked human sprite must revalidate');
  assert.equal(payloadTag, createHash('sha256').update(JSON.stringify(content)).digest('hex'));
  assert.strictEqual(getSpritePayload(), payload);
  assert.ok(Object.isFrozen(payload));
  assert.ok(Object.isFrozen(palette));
  assert.throws(() => { payload.sprites.engineer.working[0][0] = '.'.repeat(20); }, TypeError);
});
