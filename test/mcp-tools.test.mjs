import assert from 'node:assert/strict';
import test from 'node:test';
import { fleetTools, runFleetTool } from '../src/mcp/tools.mjs';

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
  assert.equal(result.plans.find(p => p.checkout === unrelated.cwd).reporters, 1);
});

test('MCP Cito exposes counts separately from bounded route and signal details', () => {
  const snapshot = { ...sample, cito: {
    source: 'sqlite', db_status: 'ok', lifecycle: 'running', unread_count: 0,
    actors: [{ id: 'a', label: 'Alice' }, { id: 'b', label: 'Bob' }],
    routes: [{ from: 'a', to: 'b', unread: 0 }, { from: 'b', to: 'a', unread: 2 }],
    signals: [{ id: 'recent', from_label: 'Alice', text: 'Ready', unread: true },
      { id: 'older', text: 'Delivered', unread: false }],
    panel_bindings: { private: 'not projected' },
  } };
  const read = args => runFleetTool('fleet_cito', args, snapshot);
  const summary = read({});
  assert.equal(summary.unread_count, 0);
  assert.equal(summary.signal_count, 2);
  assert.equal(summary.signals, undefined);
  assert.equal(summary.panel_bindings, undefined);
  assert.equal(read({ view: 'actors', limit: 1 }).actors.length, 1);
  assert.deepEqual(read({ view: 'routes', unread_only: true }).routes, [
    { from: 'b', to: 'a', unread: 2, from_label: 'Bob', to_label: 'Alice' },
  ]);
  assert.deepEqual(read({ view: 'signals', unread_only: true }).signals, [snapshot.cito.signals[0]]);
  const missing = runFleetTool('fleet_cito', {}, { ...sample, cito: { unread_count: null, source: 'disabled' } });
  assert.equal(missing.unread_count, null);
});

test('all four MCP tools declare read-only hints and enforce their argument schemas', () => {
  assert.deepEqual(fleetTools.map(t => t.name), ['fleet_hosts', 'fleet_sessions', 'fleet_plans', 'fleet_cito']);
  for (const t of fleetTools) {
    assert.equal(t.annotations.readOnlyHint, true);
    assert.equal(t.inputSchema.additionalProperties, false);
    for (const args of [[], null, { limit: 1.5 }, { limit: 0 }, { limit: '3' }, { limit: 101 }, { url: 'example' }]) {
      assert.throws(() => runFleetTool(t.name, args, sample), TypeError);
    }
  }
  assert.throws(() => runFleetTool('fleet_sessions', { host: ' ' }, sample), TypeError);
  assert.throws(() => runFleetTool('fleet_sessions', { state: 'other' }, sample), TypeError);
  assert.throws(() => runFleetTool('fleet_cito', { view: 'actors', unread_only: true }, sample), TypeError);
  assert.throws(() => runFleetTool('constructor', {}, sample), TypeError);
});
