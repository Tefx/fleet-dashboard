import assert from 'node:assert/strict';
import test from 'node:test';
import { DELTA_EVENT_LIMIT, deltaEvents, effectivePanelState, normalizeFleetSnapshot, panelKey } from '../src/core/normalize.mjs';
import { buildCitoModel } from '../src/core/cito-model.mjs';

const panel = (host_id, block_id, state, extra = {}) => ({ host_id, block_id, state, ...extra });

test('panel keys distinguish hosts and delimiter-bearing opaque IDs', () => {
  assert.notEqual(panelKey('workstation', 'alice'), panelKey('buildbox', 'alice'));
  assert.notEqual(panelKey('workstation:alice', 'server'), panelKey('workstation', 'alice:server'));
  assert.deepEqual(JSON.parse(panelKey(' workstation ', 'alice"\\')), [' workstation ', 'alice"\\']);
});

test('done expires at 300 seconds without remembering viewers or earlier reads', () => {
  const done = panel('workstation', 'alice', 'done');
  for (const [age_sec, expected] of [[299.999, 'done'], [300, 'idle'], [301, 'idle'],
    [1, 'done'], [0, 'done'], [-1, 'idle'], [undefined, 'idle'], [NaN, 'idle']]) {
    assert.equal(effectivePanelState({ ...done, age_sec }), expected);
  }
  assert.equal(effectivePanelState(panel('workstation', 'alice', 'unknown')), 'idle');
});

test('unattended requires an incomplete claimed orchestration plan and both streams idle', () => {
  const meta = { persona: 'orchestrator', sub: 0, rem: 0 };
  const plan = { complete: false, rem_claimed_steps: 1 };
  const idle = panel('workstation', 'alice', 'idle', { meta, plan });
  for (const persona of ['orchestrator', 'vectl-orchestrator', 'Vectl-Orchestrator']) {
    assert.equal(effectivePanelState({ ...idle, meta: { ...meta, persona } }), 'unattended');
  }
  assert.equal(effectivePanelState({ ...idle, state: 'done', age_sec: 10 }), 'unattended');
  for (const state of ['blocked', 'error', 'working']) assert.equal(effectivePanelState({ ...idle, state }), state);
  for (const patch of [{ meta: { ...meta, persona: 'architect' } }, { meta: { ...meta, rem: 1 } },
    { meta: { ...meta, sub: 1 } }, { meta: { persona: 'orchestrator', sub: 0 } },
    { plan: { ...plan, complete: true } }, { plan: { ...plan, rem_claimed_steps: 0 } },
    { plan: { rem_claimed_steps: 1 } }, { plan: null }]) {
    assert.equal(effectivePanelState({ ...idle, ...patch }), 'idle');
  }
});

test('delta events track state and topology changes independently by host and bound retained history', () => {
  const work = panel('workstation', 'alice', 'working');
  const remote = panel('buildbox', 'alice', 'done', { age_sec: 299 });
  const dropped = panel('buildbox', 'old', 'idle');
  const added = panel('workstation', 'new', 'blocked');
  const previous = [work, remote, dropped];
  const current = [work, { ...remote, age_sec: 300 }, added];
  const old = Array.from({ length: DELTA_EVENT_LIMIT }, (_, ts) => ({ panel_key: panelKey('workstation', 'alice'), ts,
    from: 'idle', to: 'working' }));
  const at = DELTA_EVENT_LIMIT + 1;
  const updated = deltaEvents(previous, current, old, at);
  assert.equal(updated.length, DELTA_EVENT_LIMIT);
  assert.equal(updated[0].ts, 3);
  assert.deepEqual(updated.slice(-3), [
    { panel_key: panelKey('buildbox', 'alice'), ts: at, from: 'done', to: 'idle' },
    { panel_key: panelKey('workstation', 'new'), ts: at, from: null, to: 'blocked' },
    { panel_key: panelKey('buildbox', 'old'), ts: at, from: 'idle', to: null },
  ]);
  assert.equal(old[0].ts, 0);
  assert.deepEqual(deltaEvents(current, current, updated, at + 1), updated);
  const excess = [...old, ...updated.slice(-3)];
  assert.deepEqual(normalizeFleetSnapshot({ events: excess }).events, updated);
});

test('FleetSnapshot preserves collector status and derives a coherent summary and projection', () => {
  const hosts = [{ host_id: 'workstation', reachable: true, complete_inventory: true },
    { host_id: 'buildbox', reachable: false, complete_inventory: false }];
  const panels = [panel('workstation', 'alice', 'working'), panel('buildbox', 'alice', 'blocked'),
    panel('workstation', 'review', 'error'), panel('workstation', 'done', 'done', { age_sec: 50 }),
    panel('buildbox', 'expired', 'done', { age_sec: 300, panel_key: 'ignored', effective_state: 'working' }),
    panel('workstation', 'coordination', 'idle', { meta: { persona: 'orchestrator', sub: 0, rem: 0 },
      plan: { complete: false, rem_claimed_steps: 2 } })];
  const cito = buildCitoModel({ source: 'osc_only', unreadCount: 5 });
  const events = deltaEvents([], panels, [], 5000);
  const status = { seq: 3, generated_at_ms: 5000, bootstrapping: true, stale: true,
    collector_mode: 'idle_sleep', frame_truncated: true };
  const snapshot = normalizeFleetSnapshot({ ...status, hosts, panels, cito, events });
  assert.deepEqual(snapshot, { v: 1, ...status,
    summary: { total_panels: 6, working: 1, blocked: 1, error: 1, unattended: 1, done: 1, idle: 1,
      hosts_total: 2, hosts_reachable: 1, complete_inventory: false },
    hosts, panels: panels.map((entry, i) => ({ ...entry, panel_key: panelKey(entry.host_id, entry.block_id),
      effective_state: ['working', 'blocked', 'error', 'done', 'idle', 'unattended'][i] })), cito, events });
  assert.equal(panels[4].panel_key, 'ignored');
  assert.equal(normalizeFleetSnapshot({ hosts: hosts.slice(0, 1) }).summary.complete_inventory, true);
  const empty = normalizeFleetSnapshot();
  assert.equal(empty.summary.complete_inventory, false);
  assert.equal(empty.cito.lifecycle, 'unloaded');
});
