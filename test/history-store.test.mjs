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

test('upgrades a hardware-only archive and integrates fleet and host activity across missing observations', {
  skip: available ? false : 'Install chrnx or set CHRNX_BIN to run archive integration',
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'fleet-activity-history-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const db = join(dir, 'machine.chrnxdb');
  const cfg = { db, chrnxBin, intervalMs: 1000 };
  const hosts = ['a', 'b'];
  const base = Date.UTC(2025, 0, 1);
  const id = 'a/cpu_temp_c';
  const schema = {value_type:'float64', effective:true, policy:'keep_latest', unit:'°C'};
  execFileSync(chrnxBin, ['init', db]);
  execFileSync(chrnxBin, ['commit', db], {input: JSON.stringify({kind:'register', series:[
    {id, schema, metadata:{attributes:{host:'a',metric:'cpu_temp_c'}}} ]})});
  const oldAt = String(BigInt(base - 90_000) * 1_000_000n);
  execFileSync(chrnxBin, ['commit', db], {input: JSON.stringify({kind:'insert', insert:{
    series:{[id]:schema}, rows:[{series_id:id, observed_at:oldAt, effective_at:oldAt, quality:'ok', value:'45'}]}})});
  execFileSync(chrnxBin, ['rotate', db]);
  const writer = await openHistoryWriter(cfg, hosts);
  const query = createHistoryReader(cfg);
  const clock = offset => base + offset;
  const row = (host_id, reading) => reading === null ? { host_id, complete: false } :
    { host_id, complete: true, online: reading[0], working: reading[1], title: 'never archived' };
  const tick = (offset, a, b) => writer.append([], {
    ts_ms: clock(offset), observations: [row('a', a), row('b', b)],
  });
  await tick(0, [2,1], [3,2]);
  await tick(1000, [2,2], [3,0]);
  await tick(2000, [0,0], null);
  await tick(3000, [0,0], [1,1]);
  await tick(4000, [0,0], [1,0]);
  await writer.maintain(base);
  await writer.maintain(base + 86_400_000);
  await tick(8000, [4,4], [2,2]);
  const restarted = await openHistoryWriter(cfg, hosts);
  await restarted.append([], { ts_ms: clock(9000), observations: [row('a',[4,3]), row('b',[2,0])] });
  const args = { domain: 'activity', start_ms: clock(250), end_ms: clock(4750) };
  const within = (a,b) => ({ start_ms: clock(a), end_ms: clock(b) });
  const [fleet, machine, buckets, history, exact, catalog, old] = await Promise.all([
    query({...args, view:'summary'}), query({...args, view:'summary', host:'a'}),
    query({...args, view:'buckets', step_ms:750}), query({...args, view:'samples', limit:2}),
    query({view:'at', domain:'activity', host:'a', at_ms:clock(0), metrics:['agents_working']}),
    query({domain:'activity'}), query({view:'at', host:'a', at_ms:base-90_000, metrics:['cpu_temp_c']}),
  ]);
  assert.equal(old.series[0].value,45);
  assert.equal(catalog.fleet.host,null);
  assert.deepEqual(catalog.hosts.map(h=>h.host).sort(), hosts);
  assert.equal(catalog.fleet.last_success_ms, clock(9000));
  assert.deepEqual(catalog.fleet.metrics.map(m=>m.metric).sort(), ['activity_collection_ok','agents_online','agents_working']);
  assert.ok(!(await query({})).hosts.flatMap(h=>h.metrics).some(m=>m.metric.startsWith('agents_')));
  assert.equal(fleet.host, null);
  assert.equal(fleet.series.find(s=>s.metric==='agents_online').max,5);
  assert.equal(fleet.collection.attempts,4);
  assert.equal(fleet.collection.successes,3);
  assert.equal(exact.series[0].value,1);
  const unavailable = await query({domain:'activity',view:'at',at_ms:clock(2200),max_age_ms:5000,
    metrics:['agents_working','activity_collection_ok']});
  assert.deepEqual(unavailable.series.map(s=>s.value),[null,0]);
  assert.deepEqual(fleet.activity_time, {...within(250,4750), covered_ms:1750, unknown_ms:2750,
    active_wall_ms_est:1750, active_agent_ms_est:3250});
  assert.deepEqual(machine.activity_time, {...within(250,4750), covered_ms:3750, unknown_ms:750,
    active_wall_ms_est:1750, active_agent_ms_est:2750});
  for(const field of ['covered_ms','unknown_ms','active_wall_ms_est','active_agent_ms_est']) {
    assert.equal(buckets.activity_time.reduce((sum,b)=>sum+(b[field]??0),0), fleet.activity_time[field],field);
  }
  assert.deepEqual(buckets.activity_time.map(b=>b.covered_ms), [750,0,0,250,750,0]);
  assert.equal(history.samples.length,2);
  assert.deepEqual(history.samples[0].values,{agents_online:5,agents_working:2});
  assert.deepEqual(history.samples[1], {ts_ms:clock(2000), collection_ok:false, values:{}});
  const second = await query({...args,view:'samples',cursor:history.next_cursor});
  assert.equal(second.samples[0].ts_ms,clock(3000));
  for (const [a,b] of [[-3000,-2000],[5000,7500],[8000,9000],[9000,10500]]) {
    const missing=(await query({...args,view:'summary',...within(a,b)})).activity_time;
    assert.deepEqual([missing.covered_ms,missing.unknown_ms,missing.active_wall_ms_est,missing.active_agent_ms_est],
      [0,b-a,null,null]);
  }
  const inside = await query({...args,view:'summary',...within(3130,3160)});
  assert.deepEqual(inside.activity_time,{...within(3130,3160),covered_ms:30,unknown_ms:0,active_wall_ms_est:30,active_agent_ms_est:30});
  const idle = await query({...args,host:'a',view:'summary',...within(3000,4000)});
  assert.equal(idle.activity_time.active_agent_ms_est,0);
  await assert.rejects(query({...args,view:'summary', metrics:['fan_rpm']}), TypeError);
});
