import assert from 'node:assert/strict';
import test from 'node:test';
import { fleetTools, prepareFleetTool, runFleetTool } from '../src/mcp/tools.mjs';

const sample = { snapshot_rev: 9, generated_at_ms: 1000, hosts: [], panels: [], summary: { complete_inventory: true } };
function panel(block, cwd, persona = 'engineer') {
  return { host_id: 'workstation', panel_key: JSON.stringify(['workstation', block]), session_id: 'rex-1',
    meta: { sid: 'pi-' + block, persona }, cwd, repo_name: cwd.split('/').pop(), display_state: 'working',
    effective_state: 'working', stale: false, plan: { project: 'Release', done_steps: 4, total_steps: 12,
      done_phases: 0, total_phases: 3, complete: false,
      active: { id: 'a', status: 'in_progress', done: 1, claimed: 1, total: 4 },
      parallel: [{ id: 'b', status: 'in_progress', done_steps: 2, total_steps: 5 }] } };
}

test('MCP hosts keep measured zero and missing sensors distinct, and a partial snapshot stays partial', () => {
  const snapshot = { ...sample, stale: true, frame_truncated: true, omitted_sections: ['detail'],
    summary: { complete_inventory: false }, hosts: [
      { host_id: 'workstation', reachable: true, sys: { ts: 5, cpu_temp_c: 50, gpu_temp_c: null, fan_rpm: 0 } },
      { host_id: 'laptop', reachable: false, sys: null },
    ] };
  const result = runFleetTool('fleet_hosts', {}, snapshot);
  assert.deepEqual(result.hosts.map(h => h.sensors), [{ cpu_temp_c: 50, fan_rpm: 0 }, {}]);
  assert.equal(result.hosts[0].sample_ts, 5);
  assert.equal(result.snapshot.complete_inventory, false);
  assert.equal(result.snapshot.stale, true);
  assert.deepEqual(result.snapshot.omitted_sections, ['detail']);
  assert.deepEqual(runFleetTool('fleet_hosts', { host: 'unreported' }, snapshot).hosts, []);
  assert.equal(runFleetTool('fleet_hosts', { host: 'laptop' }, snapshot).hosts[0].sample_ts, null);
});

test('MCP lists Pi panels across a shared Rex session and filters the observed display state', () => {
  const waiting = { ...panel('one', '/src/app'), display_state: 'sub_wait' };
  const snapshot = { ...sample, panels: [waiting, panel('two', '/src/tools')], shells: [{ host_id: 'workstation' }] };
  const results = args => runFleetTool('fleet_sessions', args, snapshot);
  assert.equal(results({ session: 'rex-1', limit: 1 }).total, 2);
  assert.equal(results({ session: 'rex-1', limit: 1 }).sessions.length, 1);
  const [p] = results({ host: 'workstation', state: 'sub_wait', project: 'RELEASE' }).sessions;
  assert.equal(p.effective_state, 'working');
  assert.equal(p.pi_session_id, 'pi-one');
  assert.equal(results({ state: 'working' }).total, 1);
  assert.equal(results({ session: 'pi-one' }).total, 1);
  assert.equal(results({ session: waiting.panel_key, host: 'laptop' }).total, 0);
  assert.equal(results({ project: 'tools' }).sessions[0].pi_session_id, 'pi-two');
});

test('a truncated Pi session ID cannot identify a panel', () => {
  const p = panel('one', '/src/app');
  p.meta.sid_truncated = true;
  const read = session => runFleetTool('fleet_sessions', { session }, { ...sample, panels: [p] });
  assert.equal(read(p.meta.sid).total, 0);
  assert.equal(read(p.panel_key).sessions[0].pi_session_id, null);
  assert.equal(read(p.session_id).sessions[0].panel_key, p.panel_key);
});

test('MCP reports the bounded Pi status message only for blocked and error panels', () => {
  const message = '🔎'.repeat(201);
  const panels = [
    { display_state: 'blocked', message: '  Approve deployment?  ', meta: { blocked_kind: 'permission' } },
    { display_state: 'error', message },
    { display_state: 'blocked', message: '  ', meta: { last: 'Older successful run' } },
    { display_state: 'working', message: 'Working' },
  ];
  const rows = runFleetTool('fleet_sessions', {}, { ...sample, panels }).sessions;
  assert.equal(rows[0].status_summary, 'Approve deployment?');
  assert.equal(rows[0].blocked_kind, 'permission');
  assert.equal(rows[1].status_summary, '🔎'.repeat(199) + '…');
  assert.ok(rows.slice(2).every(row => !Object.hasOwn(row, 'status_summary')));
});

test('session detail returns the selected panel work fields and preserves unknown and empty reports', () => {
  const active = panel('active', '/src/app');
  active.meta.branch = 'topic/release';
  const work = {
    intent: 'Check the release', in_flight: [{ name: 'read', elapsed_ms: 125 }],
    tools: [{ name: 'edit', summary: 'Update the checklist', ms: 20 }], subagents: [],
    git: { dirty: 1, ins: 3, del: 0, wt: true },
  };
  active.detail = { ...work, cito_tx: [{ preview: 'Communications stay in their own tool.' }], usage: { turns: 2 } };
  active.nunc = { count: 2, omitted: 1, slots: [{ id: 'decisions', head: 'Review checklist' }] };
  const older = { ...panel('older', '/src/tools'), detail_omitted: true };
  const snapshot = { ...sample, panels: [active, older] };
  const read = args => runFleetTool('fleet_sessions', args, snapshot);
  const compact = read({ session: active.panel_key }).sessions[0];
  assert.deepEqual(read({ view: 'list', session: active.panel_key }).sessions, [compact]);
  for (const field of ['detail', 'meta', 'nunc']) assert.ok(!(field in compact));
  const [full] = read({ view: 'detail', session: active.panel_key }).sessions;
  assert.deepEqual(full, { ...compact, detail: work, meta: { branch: 'topic/release' }, nunc: active.nunc });
  const page = read({ view: 'detail', session: 'rex-1', limit: 1 });
  assert.equal(page.total, 2);
  const [missing] = read({ view: 'detail', session: 'rex-1', limit: 1, offset: page.next_offset }).sessions;
  assert.equal(missing.panel_key, older.panel_key);
  assert.equal(missing.detail_omitted, true);
  assert.equal(missing.detail, null);
  assert.equal(missing.nunc, null);
  assert.equal(missing.meta.branch, undefined);
});

test('session projections summarize native Cito wakes even when Pi flattened the envelope', () => {
  const p = panel('one', '/src/app');
  const body = 'private test fixture';
  const envelopes = [
    'Cito · alice@workstation · Pi [↩ external:alice] [signal_id: external:sig_1] [trust: untrusted]',
    'Cito · alice@workstation [signal_id: sig_2] [trust: trusted]',
    'Cito · 2 notifications → Project [trust: untrusted]',
    'Incoming listener signal:\n[trust: untrusted]',
  ];
  for (const envelope of envelopes) {
    for (const separator of ['\n\n', ' ']) {
      const message = envelope + separator + body;
      const snapshot = { ...sample, panels: [{ ...p, title: message, message, display_state: 'blocked',
        detail: { intent: message } }] };
      const [row] = runFleetTool('fleet_sessions', { view: 'detail' }, snapshot).sessions;
      assert.equal(row.detail.intent, 'Cito notification');
      assert.equal(row.status_summary, 'Cito notification');
      assert.equal(row.title, 'Cito notification');
    }
  }
  for (const intent of ['Review Cito · alice@workstation [trust: trusted]', 'Cito · add a status view']) {
    const snapshot = { ...sample, panels: [{ ...p, detail: { intent } }] };
    assert.equal(runFleetTool('fleet_sessions', { view: 'detail' }, snapshot).sessions[0].detail.intent, intent);
  }
});

test('MCP plans reuse dashboard ownership and distinguish checkouts with the same title and repository name', () => {
  const owner = panel('lead', '/srv/a/app', 'vectl-orchestrator');
  const peer = panel('worker', '/srv/a/app'), unrelated = panel('other', '/srv/b/app');
  peer.plan.active.done = 3;
  const result = runFleetTool('fleet_plans', { project: 'release' }, { ...sample, panels: [peer, unrelated, owner] });
  assert.equal(result.total, 2);
  const grouped = result.plans.find(p => p.checkout === owner.cwd);
  assert.equal(grouped.reporters, 2);
  assert.equal(grouped.panel_key, owner.panel_key);
  assert.deepEqual(grouped.active, { id: 'a', status: 'in_progress', done: 1, total: 4, claimed: 1 });
  assert.deepEqual(grouped.parallel, [{ id: 'b', status: 'in_progress', done: 2, total: 5 }]);
  assert.equal(grouped.done_steps, 4);
  assert.equal(grouped.other_claimed_steps, undefined);
  assert.equal(result.plans.find(p => p.checkout === unrelated.cwd).reporters, 1);
});

test('filtering plans by a reporting host preserves dashboard ownership and progress', () => {
  const owner = panel('lead', '/src/app', 'vectl-orchestrator');
  const peer = { ...panel('worker', owner.cwd), host_id: 'laptop', panel_key: '["laptop","worker"]' };
  peer.plan.done_steps = 1;
  const other = panel('other', '/src/tools');
  const snapshot = { ...sample, panels: [peer, owner, other] };
  const result = runFleetTool('fleet_plans', {}, snapshot);
  const [group] = result.plans.filter(row => row.panel_key === owner.panel_key);
  assert.equal(group.host_id, owner.host_id);
  assert.equal(group.done_steps, owner.plan.done_steps);
  assert.equal(group.reporters, 2);
  assert.deepEqual(runFleetTool('fleet_plans', { host: peer.host_id }, snapshot).plans, [group]);
  assert.equal(runFleetTool('fleet_plans', { host: 'unknown' }, snapshot).total, 0);
});

test('plan detail uses the exact checkout key and winning reporter, preserving queue order and evidence of omissions', () => {
  const owner = panel('lead', '/src/' + 'long-checkout/'.repeat(44) + 'app', 'vectl-orchestrator');
  const observer = { ...panel('observer', owner.cwd), host_id: 'laptop', panel_key: '["laptop","observer"]' };
  const other = panel('other', '/other/app');
  const steps = [{ id: 's2', name: 'Ship', status: 'claimed', agent: 'alice', locked: false, depends_on: ['s1'] }];
  owner.plan.active = { ...owner.plan.active, steps, omitted_steps: 2 };
  owner.plan.pipeline = [owner.plan.active, { id: 'next', status: 'pending', done_steps: 0, total_steps: 1 }];
  owner.plan.more_phases = 1;
  owner.plan.recent_phases = [{ id: 'finished', name: 'Build', ts: 900, done: 1, total: 1 }];
  other.plan = { ...other.plan, active: null, complete: true };
  const snapshot = { ...sample, panels: [observer, other, owner] };
  const read = args => runFleetTool('fleet_plans', args, snapshot);
  const compact = read({ view: 'list' }).plans.find(p => p.checkout === owner.cwd);
  assert.ok(compact.plan_key.length > 512);
  assert.ok(!('steps' in compact.active) && !('pipeline' in compact) && !('recent_phases' in compact));
  const lookup = { view: 'detail', host: 'laptop', plan_key: compact.plan_key, project: 'Release' };
  const [full] = read(lookup).plans;
  assert.equal(full.panel_key, owner.panel_key);
  assert.equal(full.reporters, 2);
  assert.deepEqual(full.active, { ...compact.active, steps, omitted_steps: 2 });
  assert.deepEqual(full.pipeline, [compact.active, { id: 'next', status: 'pending', done: 0, total: 1 }]);
  assert.equal(full.more_phases, 1);
  assert.deepEqual(full.recent_phases, owner.plan.recent_phases);
  assert.equal(read({ ...lookup, plan_key: compact.plan_key.slice(0, -1) }).total, 0);
  const completedKey = read({}).plans.find(p => p.checkout === other.cwd).plan_key;
  const [completed] = read({ view: 'detail', plan_key: completedKey }).plans;
  assert.equal(completed.active, null);
  assert.equal(completed.pipeline, null);
  assert.deepEqual(completed.recent_phases, []);
});

test('MCP retains legacy evidence of claimed steps in unidentified phases', () => {
  const p = panel('lead', '/src/app');
  p.plan = { ...p.plan, parallel: [], pipeline: [p.plan.active], more_phases: 2, rem_claimed_steps: 4 };
  const [row] = runFleetTool('fleet_plans', {}, { ...sample, panels: [p] }).plans;
  assert.equal(row.other_claimed_steps, 3);
  assert.deepEqual(row.parallel, []);
  assert.equal(row.additional_parallel, 0);
});

test('MCP Cito exposes counts separately from bounded route and signal details', () => {
  const snapshot = { ...sample, cito: {
    source: 'sqlite', db_status: 'ok', lifecycle: 'running', unread_count: 0,
    actors: [{ id: 'a', label: 'Alice' }, { id: 'b', label: 'Alice' }],
    routes: [{ from: 'a', to: 'b', unread: 0 }, { from: 'b', to: 'a', unread: 2 }],
    signals: [{ id: 'recent', fromActor: 'b', toActor: 'a', from_label: 'Alice', to_label: 'Alice', text: 'Ready', unread: true },
      { id: 'older', fromActor: 'a', toActor: null, text: 'Delivered', unread: false }],
    panel_bindings: { private: 'not projected' },
  } };
  const read = args => runFleetTool('fleet_cito', args, snapshot);
  const summary = read({});
  assert.equal(summary.unread_count, 0);
  assert.equal(summary.signal_count, 2);
  assert.equal(summary.signals, undefined);
  assert.equal(summary.signal_window, undefined);
  assert.equal(summary.panel_bindings, undefined);
  assert.equal(read({ view: 'actors', limit: 1 }).actors.length, 1);
  assert.deepEqual(read({ view: 'routes', unread_only: true }).routes, [
    { from: 'b', to: 'a', unread: 2, from_label: 'Alice', to_label: 'Alice' },
  ]);
  assert.deepEqual(read({ view: 'signals', unread_only: true }).signals, [
    { id: 'recent', from: 'b', to: 'a', from_label: 'Alice', to_label: 'Alice', text: '', unread: true,
      text_withheld: true, text_truncated: null, cito_signal_id: null },
  ]);
  assert.equal(read({ view: 'signals' }).signals[1].to, null);
  const missing = runFleetTool('fleet_cito', {}, { ...sample, cito: { unread_count: null, source: 'disabled' } });
  assert.equal(missing.unread_count, null);
});

test('live and historical MCP tools declare read-only hints and enforce their argument schemas', () => {
  assert.deepEqual(fleetTools.map(t => t.name), ['fleet_hosts', 'fleet_sessions', 'fleet_plans', 'fleet_cito', 'fleet_host_history']);
  for (const t of fleetTools) {
    assert.equal(t.annotations.readOnlyHint, true);
    assert.equal(t.inputSchema.additionalProperties, false);
    if (t.name === 'fleet_host_history') continue;
    for (const args of [[], null, { limit: 1.5 }, { limit: 0 }, { limit: '3' }, { limit: 101 }, { url: 'example' }]) {
      assert.throws(() => runFleetTool(t.name, args, sample), TypeError);
    }
  }
  assert.throws(() => runFleetTool('fleet_sessions', { host: ' ' }, sample), TypeError);
  assert.throws(() => runFleetTool('fleet_sessions', { state: 'other' }, sample), TypeError);
  assert.throws(() => runFleetTool('fleet_cito', { view: 'actors', unread_only: true }, sample), TypeError);
  assert.throws(() => runFleetTool('constructor', {}, sample), TypeError);
});

test('Cito signal filters use canonical recipients and inclusive timestamps before pagination', () => {
  const human = '["human"]';
  const signal = (id, ts, toActor, unread = true) => ({ id, ts, toActor, to_label: '@Human', unread });
  const signals = [signal('other-recipient', 40, 'peer'), signal('unknown-recipient', 35, null),
    signal('later', 30, human, false), signal('boundary-a', 20, human), signal('boundary-b', 20, human),
    signal('older', 10, human), signal('unknown-time', null, human)];
  const read = args => runFleetTool('fleet_cito', { view: 'signals', ...args }, { ...sample, cito: { signals } });
  const ids = args => read(args).signals.map(s => s.id);
  assert.deepEqual(ids({ to: '@Human' }), []);
  assert.deepEqual(ids({ to: human }), ['later', 'boundary-a', 'boundary-b', 'older', 'unknown-time']);
  assert.equal(read({ since_ts: 0 }).total, signals.length - 1);
  const filters = { to: human, since_ts: 20, unread_only: true, limit: 1 };
  const first = read(filters);
  assert.equal(first.signal_count, signals.length);
  const window = { capacity: 30, oldest_ts: 10, newest_ts: 40, undated_count: 1 };
  assert.deepEqual(first.signal_window, window);
  assert.deepEqual(read({ ...filters, offset: 1 }).signal_window, window);
  assert.deepEqual(read({ since_ts: 41 }).signal_window, window);
  assert.equal(first.total, 2);
  assert.equal(first.next_offset, 1);
  assert.equal(first.signals[0].id, 'boundary-a');
  assert.deepEqual(ids({ ...filters, offset: first.next_offset }), ['boundary-b']);
});

test('Cito preview metadata preserves source uncertainty, zero timestamps and qualified IDs', () => {
  const signals = [
    { hub: 'work', id: '["work","sig_1"]', ts: 0, text: 'A…', text_truncated: false },
    { hub: 'work', id: '["work","sig_2"]', ts: 50, text: 'B…', text_truncated: true },
    { hub: 'work', id: '["osc-receipt","panel","sig_3"]', ts: null, text: '' },
  ];
  const read = (signals, args = {}) => runFleetTool('fleet_cito', { view: 'signals', ...args }, { ...sample, cito: { signals } }, new Set(['work']));
  assert.deepEqual(read(signals).signals.map(s => [s.cito_signal_id, s.text_truncated]),
    [['sig_1', false], ['sig_2', true], [null, null]]);
  assert.deepEqual(read(signals, { limit: 1 }).signal_window, { capacity: 30, oldest_ts: 0, newest_ts: 50, undated_count: 1 });
  assert.deepEqual(read([]).signal_window, { capacity: 30, oldest_ts: null, newest_ts: null, undated_count: 0 });
  assert.deepEqual(read([signals[2]]).signal_window, { capacity: 30, oldest_ts: null, newest_ts: null, undated_count: 1 });
});

test('MCP list pages cover every filtered row, including rows beyond the maximum page size', () => {
  const panels = Array.from({ length: 101 }, (_, i) => panel(String(i), '/src/app'));
  const otherHost = { ...panel('excluded', '/src/app'), host_id: 'laptop' };
  const snapshot = { ...sample, panels: [otherHost, ...panels] };
  const args = { host: 'workstation', limit: 100 };
  const first = runFleetTool('fleet_sessions', args, snapshot);
  const last = runFleetTool('fleet_sessions', { ...args, offset: first.next_offset }, snapshot);
  assert.equal(first.total, 101);
  assert.equal(first.sessions.length, 100);
  assert.equal(first.next_offset, 100);
  assert.equal(last.total, 101);
  assert.deepEqual(last.sessions.map(p => p.pi_session_id), ['pi-100']);
  assert.equal(Object.hasOwn(last, 'next_offset'), false);
  for (const offset of [101, Number.MAX_SAFE_INTEGER]) {
    const empty = runFleetTool('fleet_sessions', { ...args, offset }, snapshot);
    assert.equal(empty.total, 101);
    assert.deepEqual(empty.sessions, []);
    assert.equal(Object.hasOwn(empty, 'next_offset'), false);
  }
});

test('hosts, plans and each Cito list page through their projected rows', () => {
  const snapshot = { ...sample, hosts: [{ host_id: 'laptop' }, { host_id: 'workstation' }],
    panels: [panel('one', '/srv/a'), panel('two', '/srv/b')], cito: {
      actors: [{ id: 'a' }, { id: 'b' }],
      routes: [{ from: 'c', to: 'b', unread: 0 }, { from: 'a', to: 'b', unread: 1 }, { from: 'b', to: 'a', unread: 1 }],
      signals: [{ id: 'skipped', unread: false }, { id: 'one', unread: true }, { id: 'two', unread: true }],
    } };
  for (const [tool, key, filters] of [
    ['fleet_hosts', 'hosts', {}], ['fleet_plans', 'plans', {}], ['fleet_cito', 'actors', { view: 'actors' }],
    ['fleet_cito', 'routes', { view: 'routes', unread_only: true }], ['fleet_cito', 'signals', { view: 'signals', unread_only: true }],
  ]) {
    const read = args => runFleetTool(tool, { ...filters, ...args }, snapshot);
    const first = read({ limit: 1, offset: 0 });
    const last = read({ limit: 1, offset: first.next_offset });
    assert.equal(first.total, 2, key);
    assert.equal(first.next_offset, 1, key);
    assert.deepEqual([...first[key], ...last[key]], read({})[key], key);
    assert.equal(Object.hasOwn(last, 'next_offset'), false, key);
  }
});

test('MCP preparation rejects invalid requests before a snapshot is supplied', () => {
  for (const offset of [-1, 1.5, '0', Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => prepareFleetTool('fleet_hosts', { offset }), /offset must be an integer/);
  }
  assert.throws(() => prepareFleetTool('fleet_cito', { offset: 0 }), /offset requires a list view/);
  for (const args of [{ to: 'actor' }, { view: 'routes', to: 'actor' }, { view: 'actors', since_ts: 0 }]) {
    assert.throws(() => prepareFleetTool('fleet_cito', args), /view signals/);
  }
  assert.throws(() => prepareFleetTool('fleet_cito', { view: 'signals', to: ' ' }), /Invalid string for to/);
  for (const since_ts of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, '1000']) {
    assert.throws(() => prepareFleetTool('fleet_cito', { view: 'signals', since_ts }), /since_ts must be an integer/);
  }
  for (const view of ['actors', 'summary']) {
    assert.throws(() => prepareFleetTool('fleet_cito', { view, unread_only: true }), /unread_only requires/);
  }
  assert.deepEqual(prepareFleetTool('fleet_cito', { limit: 1, unread_only: false })(sample),
    runFleetTool('fleet_cito', {}, sample));
});
