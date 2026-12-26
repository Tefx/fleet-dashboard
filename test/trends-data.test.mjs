import test from 'node:test';
import assert from 'node:assert/strict';
import { ACTIVITY_METRICS, HOST_METRICS, readTrendsMinute, readTrendsSummary, readTrendsWindow } from '../web/trends-data.mjs';

const minute = 60000;
const range = { host: 'workstation', start: 15000, end: 195000, interval: minute };

test('host investigation batches registered metrics and aligns sparse sensor and activity buckets by timestamp', async () => {
  const calls = [];
  const window = await readTrendsWindow(async args => {
    calls.push(args);
    const activity = args.domain === 'activity';
    const metric = activity ? 'agents_working' : 'cpu_temp_c';
    const start_ms = activity ? range.start + 2 * minute : range.start;
    const row = { start_ms, end_ms: start_ms + minute, count: 1, max: activity ? 0 : 80, max_at_ms: start_ms + 1000 };
    if (args.view === 'summary') return { series: [{ metric, ...row }] };
    const collection = [{ start_ms, attempts: 1, successes: 1 }];
    return { series: [{ metric, buckets: [row] }], collection,
      ...(activity && { activity_time: [{ start_ms, covered_ms: minute, unknown_ms: 0 }] }) };
  }, { ...range, sensorMetrics: ['cpu_temp_c', 'cpu_pct', { metric: 'fan_rpm' }, { metric: 'vendor_unknown' }] });
  assert.equal(calls.length, 4);
  assert.deepEqual(calls.filter(args => !args.domain).map(args => args.metrics), ['cpu_temp_c,fan_rpm,cpu_pct', 'cpu_temp_c,fan_rpm,cpu_pct']);
  assert.ok(calls.every(args => args.start_ms === range.start && args.end_ms === range.end));
  assert.deepEqual(calls.filter(args => args.view === 'buckets').map(args => args.step_ms), [minute, minute]);
  assert.equal(window.buckets.length, 3);
  assert.equal(window.peakTime, range.start + 1000);
  assert.equal(window.buckets[0].metrics.cpu_temp_c.max, 80);
  assert.deepEqual(window.buckets[1].metrics, {});
  assert.equal(window.buckets[1].activity_time, null);
  assert.equal(window.buckets[2].metrics.agents_working.max, 0);
  assert.equal(window.buckets[2].collection.activity.successes, 1);
  assert.equal(window.buckets[2].activity_time.covered_ms, minute);
});

test('host summary and long windows bound query counts, list all workload and resource metrics and preserve partial results', async () => {
  const calls = [];
  const request = async args => {
    calls.push(args);
    if (!args.domain) throw new Error('Sensors unavailable.');
    return { series: [], activity_time: args.view === 'buckets' ? [] : { active_wall_ms_est: 0 } };
  };
  const summary = await readTrendsSummary(request, range);
  assert.deepEqual(calls.map(args => [args.view, args.metrics]), [
    ['summary', HOST_METRICS.join(',')], ['summary', ACTIVITY_METRICS.join(',')],
  ]);
  assert.equal(summary.sensors.error, 'Sensors unavailable.');
  assert.equal(summary.activity.activity_time.active_wall_ms_est, 0);
  calls.length = 0;
  const fleet = await readTrendsWindow(request, { start: 0, end: 30 * 86400000 + 11 });
  assert.equal(calls.length, 2);
  assert.ok(calls.every(args => args.domain === 'activity' && !('host' in args)));
  assert.equal(fleet.sensors, null);
  assert.equal(fleet.buckets.length, 144);
  assert.equal(fleet.buckets[143].end_ms, 30 * 86400000 + 11);
});

test('minute detail chooses sensor and activity observations independently and keeps failed attempts unknown', async () => {
  const time = minute + 25000;
  const calls = [];
  function sample(offset, values, ok = true) {
    return { ts_ms: minute + offset, collection_ok: ok, values };
  }
  function request(args) {
    calls.push(args);
    return { samples: args.domain === 'activity'
      ? [sample(-1, { agents_working: 9 }), sample(23000, { agents_working: 0 }), sample(27000, { agents_working: 5 })]
      : [sample(24800, { fan_rpm: 1111 }), sample(25000, { cpu_pct: 35, cpu_temp_c: 80, fan_rpm: 0 })] };
  }
  const detail = await readTrendsMinute(request, { host: 'workstation', time, anchor: 'host' });
  assert.equal(detail.time, time);
  assert.deepEqual(detail.sensors.values, { cpu_pct: 35, cpu_temp_c: 80, fan_rpm: 0 });
  assert.equal(detail.activity.ts_ms, minute + 23000);
  assert.equal(detail.activity.values.agents_working, 0);
  assert.ok(calls.every(args => args.view === 'samples' && args.start_ms === minute && args.end_ms === 2 * minute));
  const changed = await readTrendsMinute(request, { host: 'workstation', time: time + 1, anchor: 'host' });
  assert.equal(changed.sensors, null);
  const failed = await readTrendsMinute(async args => args.domain === 'activity'
    ? { samples: [sample(26000, { agents_working: 12 }), sample(25000, { agents_working: 12 }, false)] }
    : { samples: [], next_cursor: 'more' }, { host: 'workstation', time });
  assert.ok(failed.sensors.error);
  assert.deepEqual(failed.activity, { ts_ms: time, collection_ok: false, values: {} });
  const gap = await readTrendsMinute(async () => ({ samples: [sample(-1, { agents_working: 1 }), sample(minute, { agents_working: 2 })] }), { time });
  assert.equal(gap.activity, null);
  assert.equal(gap.sensors, null);
});
