import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { SPRITE_ARCHETYPES } from '../src/core/persona.mjs';
import { etag, getSpritePayload, height, palette, sprites, v, width } from '../src/core/sprites.mjs';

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

test('sprite payload has a stable SHA-256 over exactly the versioned render content', () => {
  const payload = getSpritePayload();
  const { etag: payloadTag, ...content } = payload;
  assert.deepEqual(content, { v, width, height, palette, sprites });
  assert.equal(payloadTag, etag);
  assert.equal(payloadTag, createHash('sha256').update(JSON.stringify(content)).digest('hex'));
  assert.strictEqual(getSpritePayload(), payload);
  assert.ok(Object.isFrozen(payload));
  assert.ok(Object.isFrozen(palette));
  assert.throws(() => { payload.sprites.engineer.working[0][0] = '.'.repeat(20); }, TypeError);
});
