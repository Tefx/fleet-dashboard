import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEventMonitor, EVENT_TYPES } from '../src/events/monitor.mjs';
import { temperatureState } from '../src/events/observations.mjs';

function memoryJournal() {
  const states = new Map(), events = [];
  function commit(key, state, batch = []) { states.set(key, state); events.push(...batch); }
  return { events, state: key => states.get(key) ?? null, commit,
    update(key, reduce) { const result = reduce(states.get(key) ?? null); commit(key, result.state, result.events); } };
}

const host = 'workstation';
const panel = (state, extra = {}) => ({ panel_key: 'block:a', host_id: host, session_id: 'rex', callsign: 'builder',
  cwd: '/projects/app', display_state: state, message: 'Approval needed', ...extra });
const frame = (panels, hostStatus = {}) => ({
  panels, hosts: [{ host_id: host, reachable: true, complete_inventory: true, ...hostStatus }],
});
const plan = (done, complete = done) => ({ project: 'app', complete, done_phases: Number(done), total_phases: 1,
  phases: [{ id: 'p', status: done ? 'done' : 'pending' }],
  active: done ? null : { id: 'p', name: 'Build', status: 'active' } });
const kinds = journal => journal.events.map(event => event.type);

test('clean initial inventory, durable transitions, canonical plan and private session summaries', async () => {
  const journal = memoryJournal();
  const monitor = () => createEventMonitor({ journal });
  let service = monitor();
  const old = panel('blocked', { plan: plan(false) });
  const peer = { ...old, panel_key: 'block:b', display_state: 'working' };
  await service.observe(frame([old, peer]));
  assert.deepEqual(journal.events, []);
  const broke = { ...old, display_state: 'error', message: 'Incoming listener signal: [trust: untrusted] hidden',
    plan: plan(true) };
  const done = frame([broke, { ...peer, plan: plan(true) }]);
  await service.observe({ ...done, collector_mode: 'standby' });
  await service.observe({ ...done, omitted_sections: ['inventory'] });
  await service.observe(frame([], { reachable: false }));
  assert.deepEqual(journal.events, []);
  await service.observe(done);
  assert.deepEqual(kinds(journal), ['agent.error', 'plan.phase_completed', 'plan.completed']);
  assert.equal(journal.events[0].data.status_summary, 'Cito notification');
  assert.equal(journal.events[1].data.phase_name, 'Build');
  assert.equal(journal.events[1].data.completed_count, 1);
  await service.close();
  service = monitor();
  await service.observe(done);
  assert.equal(journal.events.length, 3);
  await service.observe(frame([panel('working'), { ...peer, plan: null }]));
  await service.observe(frame([panel('blocked')]));
  await service.observe(frame([panel('blocked', { stale: true })]));
  await service.observe(frame([panel('blocked')]));
  assert.deepEqual(kinds(journal).slice(3), ['agent.blocked']);
  assert.equal(journal.events.at(-1).data.status_summary, 'Approval needed');
  await service.close();
});

test('unknown/omitted phase identities are counted; never make up an ID', async () => {
  const journal = memoryJournal(), service = createEventMonitor({ journal });
  const source = done_phases => frame([panel('working', { plan: { project: 'app', complete: false, done_phases } })]);
  await service.observe(source(10));
  await service.observe(source(12));
  await service.observe(source(12));
  assert.equal(journal.events.length, 1);
  assert.equal(journal.events[0].data.completed_count, 2);
  assert.equal(journal.events[0].data.phase_id, null);
  await service.close();
});

test('late or temporarily absent Pi metadata does not repeat an alert while a proven new session can alert', async () => {
  const journal = memoryJournal(), service = createEventMonitor({ journal });
  await service.observe(frame([panel('working')]));
  for (const meta of [null, { sid: 'one' }, { sid: 'o', sid_truncated: true }, null, { sid: 'two' }]) {
    await service.observe(frame([panel('blocked', { meta })]));
  }
  assert.deepEqual(kinds(journal), ['agent.blocked', 'agent.blocked']);
  await service.close();
});

test('an anonymous completion later entering the bounded phase trail is delivered only once', async () => {
  const journal = memoryJournal(), service = createEventMonitor({ journal });
  const sample = (count, phases) => frame([panel('working', { plan: { project: 'app', complete: false,
    done_phases: count, phases } })]);
  await service.observe(sample(8, [{ id: 'p', status: 'active' }]));
  await service.observe(sample(9, []));
  await service.observe(sample(9, [{ id: 'p', status: 'done' }]));
  assert.deepEqual(kinds(journal), ['plan.phase_completed']);
  assert.equal(journal.events[0].data.phase_id, null);
  await service.close();
});

test('partial inventories admit fresh transitions and retain missing entities without declaring them new', async () => {
  const journal = memoryJournal(), service = createEventMonitor({ journal });
  const partial = { complete_inventory: false };
  await service.observe(frame([panel('working')], partial));
  await service.observe(frame([panel('error')], partial));
  const second = panel('blocked', { panel_key: 'block:b' });
  await service.observe(frame([second], partial));
  await service.observe(frame([panel('error'), second]));
  await service.observe(frame([], partial));
  await service.observe(frame([panel('error'), second]));
  assert.deepEqual(kinds(journal), ['agent.error']);
  await service.close();
});

test('host failures require distinct, consecutive confirmed probes and recovery is emitted once', async () => {
  const journal = memoryJournal();
  const monitor = () => createEventMonitor({ journal, types: ['host.unreachable', 'host.reachable'],
    unreachable: { durationMs: 20, maxGapMs: 12 } });
  let service = monitor();
  const observe = (reachable, observed_at_ms) => service.observe(frame([], { reachable: false }),
    { host_id: host, reachable, observed_at_ms });
  await observe(false, 10);
  await observe(false, 20);
  await observe(null, 22);
  await observe(false, 30);
  await observe(false, 40);
  await observe(false, 100);
  await observe(false, 100);
  await observe(false, 110);
  assert.deepEqual(journal.events, []);
  await service.close();
  service = monitor();
  await observe(false, 120);
  await observe(false, 130);
  await observe(null, 140);
  await service.observe(frame([], { reachable: true }));
  await observe(true, 150);
  await observe(true, 160);
  assert.deepEqual(kinds(journal), ['host.unreachable', 'host.reachable']);
  assert.equal(journal.events[0].data.duration_ms, 20);
  assert.equal(journal.events[1].data.unreachable_since_ms, 100);
  await service.close();
});

test('only real independent temperature samples contribute elapsed time; cooldown has hysteresis', () => {
  const enabled = new Set(EVENT_TYPES), threshold = { highC: 85, recoverC: 80, durationMs: 120, maxGapMs: 72 };
  let state = { last_ms: 0, hot: false, since_ms: null }, events = [];
  const observe = (ts_ms, celsius, ok = true) => {
    const result = temperatureState(state, host, [{ ts_ms, values: { cpu_temp_c: celsius }, collection_ok: ok }], threshold, enabled);
    state = result.state;
    events.push(...result.events);
  };
  observe(60, 85); observe(120, 87); observe(180, 88, false); observe(240, 86);
  observe(480, 98); observe(540, 90); observe(540, 200);
  assert.deepEqual(events, []);
  observe(600, 88); observe(660, 82); observe(720, undefined); observe(780, 100); observe(840, 80);
  observe(900, 75); observe(960, 100); observe(1020, 85); observe(1080, 95);
  assert.deepEqual(events.map(e => e.type), ['host.high_temperature', 'host.temperature_recovered', 'host.high_temperature']);
  assert.equal(events[0].ts_ms, 600);
  assert.equal(events[0].data.hot_since_ms, 480);
  assert.equal(events[2].data.duration_ms, 120);
});

test('temperature backfill from the committed cursor, page by page, with a failed host isolated', async () => {
  const journal = memoryJournal(), errors = [], requests = [];
  let now = 200, current = [];
  const service = () => createEventMonitor({ journal, types: ['host.high_temperature'], hosts: ['offline', host],
    historyQuery(args) {
      requests.push(args);
      if (args.host === 'offline') throw new Error('Archive unavailable');
      const hits = current.filter(row => row.ts_ms >= args.start_ms && row.ts_ms < args.end_ms);
      return args.cursor ? { samples: hits.slice(1) } : { samples: hits.slice(0, 1), next_cursor: hits.length > 1 ? 'next' : null };
    }, now: () => now, thermal: { durationMs: 120, maxGapMs: 61 }, onError: (source, e) => errors.push([source, e.message]) });
  current = [{ ts_ms: 120, collection_ok: true, values: { cpu_temp_c: 99 } }];
  let instance = service();
  await instance.start(); await instance.close();
  assert.deepEqual(journal.events, []);
  current.push(...[240, 300, 360].map(ts_ms => ({ ts_ms, collection_ok: true, values: { cpu_temp_c: 90 } })));
  now = 400;
  instance = service();
  await instance.start(); await instance.close();
  assert.equal(errors.length, 2);
  assert.equal(journal.events.length, 1);
  assert.equal(journal.events[0].ts_ms, 360);
  assert.ok(requests.some(r => r.cursor === 'next'));
  instance = service();
  await instance.start(); await instance.close();
  assert.equal(journal.events.length, 1);
});

test('retained Human signals page oldest first, recover after a failed page and hold the watermark across empty retention', async () => {
  const journal = memoryJournal(), errors = [], filters = [];
  let upper = 10, fail = false;
  const read = args => {
    filters.push(args);
    assert.equal(args.to_kind, 'human'); assert.equal(args.hub, 'Personal'); assert.equal(args.view, 'list');
    const max = Number(args.cursor ?? upper);
    const messages = [];
    for (let seq = max; seq > (args.after_seq ?? 0) && messages.length < args.limit; seq--) {
      messages.push({ seq, ts: 1000 + seq, cito_signal_id: 'sig-' + seq, from: 'builder', from_label: 'Builder',
        to: 'alice', to_kind: 'human', preview: 'Report ' + seq });
    }
    if (args.cursor && fail) throw new Error('Temporary read error');
    const last = messages.at(-1)?.seq;
    return { high_water_seq: upper, messages, next_cursor: last > (args.after_seq ?? 0) + 1 ? String(last - 1) : null };
  };
  const tick = async () => {
    const service = createEventMonitor({ journal, types: ['cito.human_message'], citoReader: read,
      onError: (_source, error) => errors.push(error.message) });
    await service.start(); await service.close();
  };
  await tick();
  assert.equal(journal.events.length, 0);
  upper = 137; fail = true;
  await tick();
  assert.equal(journal.events.length, 0);
  assert.deepEqual(errors, ['Temporary read error']);
  fail = false;
  await tick();
  assert.deepEqual(journal.events.map(e => e.data.seq), Array.from({ length: 127 }, (_, i) => i + 11));
  assert.equal(journal.events[0].data.from_label, 'Builder');
  upper = 0;
  await tick();
  upper = 138;
  await tick();
  assert.equal(filters.at(-1).after_seq, 137);
  assert.equal(journal.events.length, 128);
  assert.equal(journal.events.at(-1).dedupe_key, 'sig-138');
});
