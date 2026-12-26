import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { options } from '../src/history/chrnx.mjs';
import { createHistoryReader } from '../src/history/store.mjs';
import { openHistoryWriter } from '../src/history/writer.mjs';

const chrnxBin = process.env.CHRNX_BIN || 'chrnx';
let available;
try { available = execFileSync(chrnxBin, ['--version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch {}

test('history validates view-specific arguments before accessing storage', async () => {
  const query = createHistoryReader({ db: '/absent' });
  await assert.rejects(query({ view: 'samples', host: 'a', limit: 1001, start_ms: 0, end_ms: 5 }), TypeError);
  await assert.rejects(query({ view: 'summary', host: 'a', step_ms: 2 }), TypeError);
  await assert.rejects(query({ view: 'buckets', host: 'a', start_ms: 0, end_ms: 1000, step_ms: 1 }), TypeError);
  assert.throws(() => options({ db: 'demo', intervalMs: -1 }), TypeError);
});

test('chrnx preserves peaks, same-time fans, collection gaps and pages across rotation and restart', {
  skip: available ? false : 'Install the chrnx CLI or set CHRNX_BIN to run archive integration',
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'fleet-history-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cfg = { db: join(dir, 'host.chrnxdb'), chrnxBin, warnBytes: 1 };
  const host = 'workstation';
  const writer = await openHistoryWriter(cfg, [host, 'fanless']);
  const query = createHistoryReader(cfg);
  const base = Date.UTC(2025, 0, 1);
  const sample = (offset, metrics, reachable = true, host_id = host) => ({
    host_id, reachable, observed_at_ms: base + offset, metrics,
  });
  const args = { host, start_ms: base, end_ms: base + 3000, metrics: ['cpu_temp_c', 'fan_rpm'] };
  await writer.append([sample(0, { cpu_temp_c: 50, fan_rpm: 0 }), sample(0, { cpu_temp_c: 37.5 }, true, 'fanless')]);
  await writer.maintain(base);
  await writer.append([sample(500, { cpu_temp_c: 65.25, fan_rpm: 1234 })]);
  await writer.maintain(base + 86_400_000);
  const resumed = await openHistoryWriter(cfg, [host, 'fanless']);
  assert.deepEqual(await resumed.append([sample(0, {}, true, 'fanless'), sample(1000, {}, false)]), { sealed: ['fanless'] });
  await resumed.append([sample(2000, { cpu_temp_c: 50 })]);
  await resumed.append([sample(2000, { cpu_temp_c: 50 })]); // Duplicate live observations stay one sample.
  const [summary, exact, asof, bucketed, first, catalog] = await Promise.all([
    query({ ...args, view: 'summary' }),
    query({ view: 'at', host, metrics: args.metrics, at_ms: base + 500 }),
    query({ view: 'at', host, metrics: args.metrics, at_ms: base + 1000, max_age_ms: 499 }),
    query({ ...args, view: 'buckets', step_ms: 750 }), query({ ...args, view: 'samples', limit: 2 }),
    query({ view: 'catalog' }),
  ]);
  assert.equal(summary.series[0].max, 65.25);
  assert.equal(summary.series[0].max_at_ms, base + 500);
  assert.equal(summary.series[0].count, 3);
  assert.equal(summary.series[1].min, 0);
  assert.equal(summary.series[1].count, 2);
  assert.equal(summary.collection.attempts, 4);
  assert.equal(summary.collection.successes, 3);
  assert.equal(summary.collection.max_gap_ms, 1000);
  assert.deepEqual(exact.series.map((s) => s.value), [65.25, 1234]);
  assert.deepEqual(asof.series.map((s) => s.value), [null, null]);
  assert.deepEqual(bucketed.series[0].buckets.map((b) => b.count), [2, 0, 1, 0]);
  assert.equal(first.samples[0].values.fan_rpm, 0);
  assert.equal(first.samples.length, 2);
  assert.ok(first.next_cursor);
  const second = await query({ ...args, view: 'samples', limit: 2, cursor: first.next_cursor });
  assert.equal(second.next_cursor, null);
  assert.deepEqual(second.samples[0], { ts_ms: base + 1000, collection_ok: false, values: {} });
  assert.deepEqual(second.samples[1].values, { cpu_temp_c: 50 });
  await assert.rejects(query({ ...args, view: 'samples', host: 'fanless', cursor: first.next_cursor }), TypeError);
  const machine = catalog.hosts.find((h) => h.host === host);
  assert.equal(machine.last_attempt_ms, base + 2000);
  assert.equal(machine.last_success_ms, base + 2000);
  assert.equal(machine.first_attempt_ms, base);
  assert.equal(catalog.storage.warning, true);
  assert.ok(catalog.storage.bytes > 0);
  const fanless = catalog.hosts.find((h) => h.host === 'fanless');
  const fan = fanless.metrics.find((m) => m.metric === 'fan_rpm');
  assert.deepEqual([fan.first_ms, fan.last_ms], [null, null]);
  const empty = await query({ ...args, view: 'summary', host: 'fanless', start_ms: base + 4000, end_ms: base + 5000 });
  assert.deepEqual(empty.series.map((s) => [s.count, s.min, s.max, s.mean, s.max_at_ms]), [[0,null,null,null,null],[0,null,null,null,null]]);
  const invalid = join(dir, 'invalid.chrnxdb');
  execFileSync(chrnxBin, ['init', invalid]);
  execFileSync(chrnxBin, ['commit', invalid], {input:JSON.stringify({kind:'register',series:[
    {id:'workstation/fan_rpm',schema:{value_type:'int64'}}]})});
  await assert.rejects(openHistoryWriter({...cfg,db:invalid}, [host]), /Incompatible history series/);
  await assert.rejects(query({ ...args, view: 'summary', host: 'missing' }), RangeError);
});
