import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { SPRITE_ARCHETYPES } from '../src/core/persona.mjs';
import { etag, getSpritePayload, height, palette, sprites, v, width } from '../src/core/sprites.mjs';

const states = ['idle', 'working', 'blocked', 'done', 'sleep'];

test('each of the 60 sprite poses is distinct, renderable and has a visible state cue', () => {
  assert.deepEqual([v, width, height], [1, 20, 20]);
  assert.equal(palette['.'], null);
  assert.ok(Object.values(palette).filter((color) => color !== null).every((color) => /^#[0-9A-F]{6}$/.test(color)));
  assert.deepEqual(Object.keys(sprites), SPRITE_ARCHETYPES);
  const frames = new Set();
  const silhouettes = new Set();
  for (const archetype of SPRITE_ARCHETYPES) {
    assert.deepEqual(Object.keys(sprites[archetype]), states);
    silhouettes.add(sprites[archetype].idle[0].slice(4, 16).join('').replace(/[^.]/g, '#'));
    for (const [state, cue] of states.map((name, i) => [name, 'lwbgz'[i]])) {
      const pose = sprites[archetype][state];
      assert.equal(pose.length, 2);
      for (const frame of pose) {
        assert.equal(frame.length, 20);
        for (const row of frame) {
          assert.equal(row.length, 20);
          assert.ok([...row].every((key) => Object.keys(palette).includes(key)));
        }
        assert.ok(frame.slice(0, 4).join('').includes(cue), `${archetype} ${state} cue`);
        assert.ok(frame.slice(4, 16).join('').includes('f'), `${archetype} ${state} face`);
        frames.add(frame.join('\n'));
      }
    }
  }
  assert.equal(frames.size, 60);
  assert.equal(silhouettes.size, 6);
});

test('sprite payload has a stable SHA-256 over exactly the versioned render content', () => {
  const payload = getSpritePayload();
  assert.deepEqual(payload, { v, etag, width, height, palette, sprites });
  assert.equal(etag, createHash('sha256').update(JSON.stringify({ v, width, height, palette, sprites })).digest('hex'));
  assert.equal(getSpritePayload().etag, etag);
  assert.throws(() => { payload.sprites.engineer.working[0][0] = '.'.repeat(20); }, TypeError);
});
