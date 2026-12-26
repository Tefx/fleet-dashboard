import assert from 'node:assert/strict';
import test from 'node:test';
import { readPeakReadings, trendsWindowLink } from '../web/host-history.mjs';

const minute = Date.UTC(2026, 0, 1, 23, 58);
const peak = minute + 21219;
const activity = (offset, online, working) => ({ ts_ms: minute + offset, collection_ok: true,
  values: { agents_online: online, agents_working: working } });
const fan = (value, stamp = peak) => ({ series: [{ metric: 'fan_rpm', sampled_at_ms: stamp, value }] });

test('peak uses exact fan RPM and the closest activity observation in the same UTC minute', async () => {
  const calls = [];
  const samples = [activity(27734, 3, 0), activity(-1, 22, 2), activity(1000, 7, 3), activity(60000, 12, 1)];
  const result = await readPeakReadings(async args => {
    calls.push(args);
    return args.view === 'at' ? fan(0) : { samples };
  }, 'workstation', peak);
  assert.deepEqual(result, { fan: 0, fanFailed: false, activity: { ts_ms: minute + 27734, online: 3, working: 0 }, activityFailed: false });
  assert.deepEqual(calls, [
    { view: 'at', host: 'workstation', metrics: 'fan_rpm', at_ms: peak, max_age_ms: 0 },
    { view: 'samples', domain: 'activity', host: 'workstation', metrics: 'agents_online,agents_working',
      start_ms: minute, end_ms: minute + 60000, limit: 1000 },
  ]);
});

test('unavailable activity or fan readings stay missing independently at a thermal peak', async () => {
  async function match(fanResult, samples) {
    return readPeakReadings(async args => args.view === 'at' ? fanResult : { samples }, 'server', peak);
  }
  const sample = activity(21219, 0, 0);
  const staleFan = await match(fan(1200, peak - 1), [sample]);
  assert.equal(staleFan.fan, null);
  assert.equal(staleFan.activity.online, 0);
  const missing = await match(fan(900), [activity(-1, 1, 0), activity(60000, 4, 1)]);
  assert.equal(missing.fan, 900);
  assert.equal(missing.activity, null);
  const failedAttempt = { ...sample, collection_ok: false };
  const unknown = await match(fan(850), [activity(21218, 2, 1), failedAttempt]);
  assert.equal(unknown.activity.ts_ms, peak);
  assert.equal(unknown.activity.working, undefined);
  const result = await readPeakReadings(async args => {
    if (args.domain === 'activity') throw new Error('offline');
    return fan(1000);
  }, 'server', peak);
  assert.equal(result.fan, 1000);
  assert.equal(result.activityFailed, true);
});

test('fixed Trends links preserve TV context and old host fields without leaking stale scope', () => {
  const initial = new URLSearchParams('view=hosts&history=1&domain=host&host=old&metric=cpu_pct&mode=tv&mount=wall&embed=1');
  const link = trendsWindowLink(initial, '?token=a%2Bb', 'combined', '', '', minute, minute + 60000);
  const query = new URL(link, 'https://hub.example').searchParams;
  assert.deepEqual(Object.fromEntries(query), { view: 'trends', mode: 'tv', mount: 'wall', embed: '1',
    token: 'a+b', start_ms: String(minute), end_ms: String(minute + 60000) });
  const single = new URL(trendsWindowLink(query, '', 'host', 'server', 'cpu_pct', minute, peak), 'https://hub.example').searchParams;
  assert.equal(single.get('host'), 'server');
  assert.equal(single.get('metric'), 'cpu_pct');
  assert.equal(single.get('domain'), 'host');
});
