import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scrollCapacity, stageLayout, wallLayout } from '../web/frame-layout.mjs';

const roster = (count, owns) => Object.freeze(Array.from({ length: count }, (_, i) =>
  Object.freeze({ key: i, plan: owns(i) ? { id: 'project-' + i } : null })));
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, actual + ' vs ' + expected);

test('the stage shows three full portraits, then a separate row for four plan owners at ten and twenty', () => {
  const trio = stageLayout(3, roster(3, i => i === 1));
  assert.deepEqual(trio.widths, [3]);
  assert.deepEqual(trio.weights, [1]);
  assert.equal(trio.leaders, false);

  const ten = stageLayout(10, roster(10, i => i < 4));
  assert.deepEqual(ten.widths, [4, 3, 3]);
  assert.equal(ten.leaders, true);
  close(ten.weights[0], .4);

  const twenty = stageLayout(20, roster(20, i => i < 4));
  assert.deepEqual(twenty.widths, [4, 4, 4, 4, 4]);
  assert.equal(twenty.leaders, true);
  close(twenty.weights[0], .28);
  // Allow four 10px gutters within an 860px stage.
  assert.ok(twenty.weights[0] * 820 >= 212);
  for (const fraction of twenty.weights.slice(1)) assert.ok(fraction * 820 >= 147);
});

test('row breaks can follow an owner group without changing session or remote order', () => {
  const owners = stageLayout(11, roster(11, i => i < 3));
  assert.equal(owners.leaders, true);
  assert.deepEqual(owners.widths, [3, 4, 4]);
  assert.deepEqual(owners.spans, [4, 4, 4, 3, 3, 3, 3, 3, 3, 3, 3]);
  assert.deepEqual(stageLayout(8, roster(8, i => i < 2)).widths, [3, 3, 2]);
});

test('mixed host or urgency groups share plan space in their original rows', () => {
  const mixed = stageLayout(11, roster(11, i => [2, 4, 7].includes(i)));
  assert.equal(mixed.leaders, false);
  assert.deepEqual(mixed.widths, [4, 4, 3]);
  close(mixed.weights[0], .35);
  close(mixed.weights[1], .35);
  close(mixed.weights[2], .30);
  const late = stageLayout(20, roster(20, i => i === 18));
  assert.equal(late.leaders, false);
  close(late.weights[4], .28);
});

test('empty pages and all roster sizes through 24 preserve balanced full rows and positive grid fractions', () => {
  for (let count = 0; count <= 24; count++) {
    for (const items of [[], roster(count, () => false), roster(count, i => i % 3 === 1),
      ...Array.from({ length: count }, (_, end) => roster(count, i => i <= end))]) {
      const { widths, weights, lines, columns, tracks, spans } = stageLayout(count, items);
      assert.equal(widths.length, lines);
      assert.equal(weights.length, lines);
      assert.equal(Math.max(...widths), columns);
      assert.ok(columns - Math.min(...widths) <= 1);
      assert.equal(spans.length, count);
      assert.ok(weights.every(weight => weight > 0));
      close(weights.reduce((a, b) => a + b), 1);
      let index = 0;
      for (const width of widths) {
        let filled = 0;
        for (let i = 0; i < width; i++) {
          const span = spans[index++];
          assert.ok(Number.isInteger(span) && span > 0);
          filled += span;
        }
        assert.equal(filled, count ? tracks : 0);
      }
      assert.equal(index, count);
    }
  }
});

test('Auto keeps a scroll for small teams without reacting to live fields', () => {
  const scene = (n, item = {}, width = 1920, height = 1080) =>
    wallLayout([...roster(n - 1, i => i === 0), item], width, height).widths;
  assert.deepEqual(scene(3, { name: 'Extended session label' }, 1024, 576), [3]);
  assert.deepEqual(scene(4, { name: 'Daedalus', role: 'Architect' }, 1280, 720), [4]);
  assert.deepEqual(scene(5, { name: 'Glint', role: 'Frontend', crewSize: 2 }), [5]);
  assert.deepEqual(scene(5, { crewSize: 24 }), [5]);
  assert.deepEqual(scene(5, { name: 'Wang Zhenyi' }), [5]);
  assert.deepEqual(scene(5, { phase: 'Verify service rollout and rollback readiness' }), [5]);
  assert.deepEqual(scene(4, { phase: 'Long stage title '.repeat(6) }), [4]);
  assert.deepEqual(scene(4, {}, 1280, 1024), [3]);
  assert.deepEqual(scene(5, {}, 1280, 1024), [3]);
  assert.deepEqual(scene(6, {}, 1280, 1024), [3, 3]);
  assert.deepEqual(scene(6), [5]);
  assert.deepEqual(scene(8), [5]);
  assert.deepEqual(scene(9), [3, 3, 3]);
});

test('Standard keeps small parties in one navigable row without painting a mural', () => {
  for (let count = 1; count <= 3; count++) {
    const items = roster(count, i => i === 0);
    const standard = wallLayout(items, 1920, 1080, 'standard');
    assert.equal(standard.featured, false);
    assert.deepEqual(standard.widths, [count]);
    assert.equal(standard.spans.length, count);
    assert.equal(wallLayout(items, 1920, 1080).featured, true);
  }
  for (const mode of ['auto', 'standard', 'scroll']) {
    assert.equal(wallLayout([], 1920, 1080, mode).featured, false);
  }
});

test('Scroll respects the screen limit and preserves every seat on an unpaged overflow', () => {
  for (const [width, height, limit] of [[1280, 720, 5], [3840, 2160, 5], [1024, 576, 3], [1280, 1024, 3]]) {
    assert.equal(scrollCapacity(width, height), limit);
    const full = roster(limit, i => i < 3);
    assert.equal(wallLayout(full, width, height, 'scroll').featured, true);
    for (const count of [limit + 1, 10, 20, 24]) {
      const items = roster(count, i => i < 3);
      const scene = wallLayout(items, width, height, 'scroll');
      assert.equal(scene.featured, true);
      assert.equal(scene.overflow, true);
      assert.equal(scene.columns, limit);
      assert.deepEqual(scene.widths, [limit]);
      assert.deepEqual(scene.spans, Array(count).fill(1));
    }
  }
});
