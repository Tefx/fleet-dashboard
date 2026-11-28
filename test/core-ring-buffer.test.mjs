import assert from 'node:assert/strict';
import test from 'node:test';
import { HOST_HISTORY_SLOTS, HOST_HISTORY_SLOT_MS, HostHistoryRing } from '../src/core/ring-buffer.mjs';

const sample = (ts, cpu_pct = 10) => ({ ts, cpu_pct, mem_pct: 20 });

test('host history admits exact age limits and advancing timestamps, without filling empty slots', () => {
  const ring = new HostHistoryRing();
  assert.equal(ring.push(sample(45_000), 90_001), false);
  assert.equal(ring.push(sample(45_000), 90_000), true);
  assert.equal(ring.push(sample(95_001), 90_000), false);
  assert.equal(ring.push(sample(95_000, 30), 90_000), true);
  assert.equal(ring.push(sample(95_000, 90), 90_001), false);
  assert.equal(ring.push(sample(94_999, 90), 90_001), false);
  assert.equal(ring.push(sample(96_000, NaN), 96_000), false);
  assert.equal(ring.push(sample(96_000, 40), 96_000), true);
  assert.deepEqual(ring.series(96_000).slice(-4), [sample(45_000), null, null, sample(96_000, 40)]);
  assert.equal(ring.series(96_000).length, 60);
});

test('tolerated future skew goes into the current slot without evicting the oldest visible slot', () => {
  const ring = new HostHistoryRing();
  assert.equal(ring.push(sample(15_000), 15_000), true);
  assert.equal(ring.push(sample(915_000), 914_999), true);
  assert.equal(ring.series(914_999)[0].ts, 15_000);
  assert.equal(ring.series(914_999)[59].ts, 915_000);
  assert.equal(ring.series(915_000)[0], null);
  assert.equal(ring.series(915_000)[59], null);
});

test('eco, offline and sleep mask overlapping slots and cannot be repaired by late samples', () => {
  for (const mode of ['eco', 'offline', 'sleep']) {
    const ring = new HostHistoryRing();
    ring.push(sample(150_000), 150_000);
    ring.push(sample(165_000), 165_000);
    assert.equal(ring.markGap(mode, 165_001), true);
    assert.equal(ring.push(sample(180_000), 180_000), false);
    assert.deepEqual(ring.series(180_000).slice(-3), [sample(150_000), null, null]);
    assert.equal(ring.markGap(null, 180_001), true);
    assert.equal(ring.push(sample(180_002), 195_000), false);
    assert.equal(ring.push(sample(195_000, null), 195_000), true);
    assert.deepEqual(ring.series(195_000).slice(-4), [sample(150_000), null, null, sample(195_000, null)]);
  }
});

test('resuming exactly at a slot boundary leaves that new slot available', () => {
  const ring = new HostHistoryRing();
  assert.equal(ring.markGap('sleep', 15_001), true);
  assert.equal(ring.markGap(null, Number.MAX_VALUE), false);
  assert.equal(ring.markGap(null, 30_000), true);
  assert.equal(ring.push(sample(30_000), 30_000), true);
  assert.deepEqual(ring.series(30_000).slice(-2), [null, sample(30_000)]);
});

test('aligned windows expire, survive long gaps and reset without stale references', () => {
  const ring = new HostHistoryRing();
  const start = HOST_HISTORY_SLOT_MS;
  const end = start + HOST_HISTORY_SLOTS * HOST_HISTORY_SLOT_MS;
  assert.equal(end - start, 900_000);
  ring.push(sample(start), start);
  const first = ring.series(start);
  first[59].cpu_pct = 99;
  assert.deepEqual(ring.series(end - HOST_HISTORY_SLOT_MS)[0], sample(start));
  assert.ok(ring.series(end).every((slot) => slot === null));
  ring.markGap('sleep', end);
  ring.markGap('offline', end * 5);
  ring.markGap(null, end * 10);
  assert.ok(ring.series(end * 10).every((slot) => slot === null));
  assert.equal(ring.push(sample(start), start), false);
  ring.reset();
  assert.ok(ring.series(start).every((slot) => slot === null));
  assert.equal(ring.push(sample(start), start), true);
});
