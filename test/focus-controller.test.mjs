import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCitoModel } from '../src/core/cito-model.mjs';
import { normalizeFleetSnapshot } from '../src/core/normalize.mjs';
import { createFocusState, isBackKey, isUrgentState, updateFocus } from '../web/focus-controller.mjs';

const hosts = [{ host_id: 'workstation', reachable: true, complete_inventory: true }];
const snapshot = (states, extra) => normalizeFleetSnapshot({ hosts, ...extra,
  panels: states.map((state, i) => ({ host_id: 'workstation', block_id: `panel-${i}`, state,
    ...(state === 'unattended' ? { meta: { persona: 'orchestrator', sub: 0, rem: 0 },
      plan: { complete: false, rem_claimed_steps: 1 } } : {}) })) });

function drive(initial, connected = true) {
  let state = createFocusState(0);
  return (now, { frame = initial, sseConnected = connected, action, overlayOpen } = {}) => {
    const result = updateFocus(state, { now, snapshot: frame, sseConnected, action, overlayOpen });
    state = result.state;
    return result;
  };
}

const pin = { type: 'pin' };
const pause = { type: 'pause' };
const back = { type: 'back' };

test('urgency distinguishes attention states from other roster states', () => {
  const states = ['blocked', 'error', 'unattended', 'working', 'sub_wait', 'rem_wait', 'done', 'idle', 'unknown'];
  assert.deepEqual(states.filter(isUrgentState), ['blocked', 'error', 'unattended']);
});

test('carousel skips idle panels and advances at 12s; urgent preemption rotates at 10s', () => {
  const normal = snapshot(['idle', 'working', 'working', 'idle']);
  const urgent = snapshot(['blocked', 'working', 'error', 'unattended']);
  const step = drive(normal);
  const keys = normal.panels.map((panel) => panel.panel_key);
  const started = step(0);
  assert.equal(started.state.panelKey, keys[1]);
  assert.equal(started.nextAt, 12_000);
  assert.equal(step(11_999).state.panelKey, keys[1]);
  assert.equal(step(12_000).state.panelKey, keys[2]);
  assert.equal(step(24_000).state.panelKey, keys[1]);
  const entered = step(24_001, { frame: urgent });
  assert.equal(entered.state.mode, 'auto_preempt');
  assert.equal(entered.state.panelKey, keys[0]);
  assert.equal(entered.nextAt, 34_001);
  assert.equal(step(34_000, { frame: urgent }).state.panelKey, keys[0]);
  assert.equal(step(34_001, { frame: urgent }).state.panelKey, keys[2]);
  assert.equal(step(44_001, { frame: urgent }).state.panelKey, keys[3]);
  assert.equal(step(44_002).state.mode, 'auto_carousel');
});

test('Pin and Pause lock the pre-image even at rotation or when omitted in the incoming frame', () => {
  const normal = snapshot(['working', 'working']);
  const [first, second] = normal.panels;
  for (const action of [pin, pause]) {
    const step = drive(normal);
    assert.equal(step(0).state.panelKey, first.panel_key);
    const frame = snapshot(['idle', 'error']);
    frame.panels.shift();
    const pinned = step(12_000, { frame, action });
    assert.equal(pinned.state.mode, 'user_pinned');
    assert.equal(pinned.state.panelKey, first.panel_key);
    assert.equal(pinned.backgroundUrgent, 1);
    assert.equal(step(12_001, { frame }).state.panelKey, first.panel_key);
    const selected = step(12_002, { frame, action: { type: 'select', panelKey: second.panel_key } });
    assert.equal(selected.state.panelKey, second.panel_key);
    assert.equal(selected.state.paused, action === pause);
    assert.equal(selected.backgroundUrgent, 0);
  }
});

test('explicit selection switches directly from either automatic mode to the requested key', () => {
  for (const state of ['working', 'blocked']) {
    const frame = snapshot([state, 'idle']);
    const [first, second] = frame.panels;
    const step = drive(frame);
    assert.equal(step(0).state.panelKey, first.panel_key);
    const selected = step(1, { action: { type: 'select', panelKey: second.panel_key } });
    assert.equal(selected.state.mode, 'user_pinned');
    assert.equal(selected.state.panelKey, second.panel_key);
    assert.equal(selected.state.releaseAt, 90001);
    assert.equal(selected.backgroundUrgent, state === 'blocked' ? 1 : 0);
  }
});

test('carousel includes display-only waits and falls back to a legacy effective state', () => {
  const frame = normalizeFleetSnapshot({ hosts, panels: [
    { host_id: 'workstation', block_id: 'idle', state: 'idle' },
    { host_id: 'workstation', block_id: 'sub', state: 'idle', meta: { persona: 'orchestrator', sub: 1 } },
    { host_id: 'workstation', block_id: 'rem', state: 'idle', meta: { persona: 'orchestrator', rem: 1 } },
    { host_id: 'workstation', block_id: 'legacy', state: 'working' },
  ] });
  const [, sub, rem, legacy] = frame.panels;
  assert.deepEqual([sub.effective_state, rem.effective_state, sub.display_state, rem.display_state],
    ['idle', 'idle', 'sub_wait', 'rem_wait']);
  delete legacy.display_state;
  const step = drive(frame);
  assert.equal(step(0).state.panelKey, sub.panel_key);
  assert.equal(step(12000).state.panelKey, rem.panel_key);
  assert.equal(step(24000).state.panelKey, legacy.panel_key);
  assert.equal(step(36000).state.panelKey, sub.panel_key);
});

test('stale urgent panels cannot take or retain automatic focus over fresh work', () => {
  const normal = snapshot(['blocked', 'working']);
  const [blocked, working] = normal.panels;
  const stale = { ...normal, panels: [{ ...blocked, stale: true }, working] };
  const step = drive(normal);
  assert.equal(step(0).state.mode, 'auto_preempt');
  const recovered = step(1, { frame: stale });
  assert.equal(recovered.state.mode, 'auto_carousel');
  assert.equal(recovered.state.panelKey, working.panel_key);
  assert.equal(drive(stale)(0).state.panelKey, working.panel_key);
  assert.equal(drive({ ...stale, panels: stale.panels.slice(0, 1) })(0).state.panelKey, blocked.panel_key);
  assert.equal(step(2, { frame: stale, action: pin }).backgroundUrgent, 0);
  assert.equal(step(3, { action: back }).state.panelKey, blocked.panel_key);
});

test('dense cross-host roster preserves a pinned sub-wait panel when its peer becomes urgent', () => {
  const local = { host_id: 'workstation', block_id: 'alice', repo_name: 'alice', state: 'working',
    meta: { v: 1, persona: 'engineer', tool: 'larva_subagent_wait', sub: 1 } };
  const remote = { ...local, host_id: 'buildbox', meta: { v: 1, persona: 'engineer', tool: 'read' } };
  const frame = normalizeFleetSnapshot({ hosts: [...hosts, { ...hosts[0], host_id: 'buildbox' }],
    panels: [...snapshot(Array(9).fill('idle')).panels, local, remote] });
  const [waiting, peer] = frame.panels.slice(9);
  assert.deepEqual([waiting.effective_state, waiting.display_state, peer.display_state], ['working', 'sub_wait', 'working']);
  const step = drive(frame);
  assert.equal(step(0).state.panelKey, waiting.panel_key);
  assert.equal(step(12_000).state.panelKey, peer.panel_key);
  assert.equal(step(24_000).state.panelKey, waiting.panel_key);

  const urgent = normalizeFleetSnapshot({ ...frame, panels: [...frame.panels.slice(0, 9), { ...remote, state: 'blocked' }] });
  const pinned = step(24_001, { frame: urgent, action: pin });
  assert.equal(pinned.state.mode, 'user_pinned');
  assert.equal(pinned.state.panelKey, waiting.panel_key);
  assert.equal(pinned.backgroundUrgent, 1);
  const returned = step(24_002, { frame: urgent, action: back });
  assert.equal(returned.state.mode, 'auto_preempt');
  assert.equal(returned.state.panelKey, peer.panel_key);
});

test('90s inactivity releases to the current urgent list; Pause is held until resumed', () => {
  const normal = snapshot(['working', 'working']);
  const urgent = snapshot(['working', 'blocked']);
  const step = drive(normal);
  step(0);
  step(1_000, { action: pin });
  step(2_000, { action: { type: 'activity' } });
  assert.equal(step(91_999, { frame: urgent }).state.mode, 'user_pinned');
  const released = step(92_000, { frame: urgent });
  assert.equal(released.state.mode, 'auto_preempt');
  assert.equal(released.state.panelKey, urgent.panels[1].panel_key);
  step(92_001, { action: pause });
  assert.equal(step(600_000).state.paused, true);
  assert.equal(step(600_001, { action: pause }).state.paused, false);
  assert.equal(step(690_000).state.mode, 'user_pinned');
  assert.equal(step(690_001).state.mode, 'auto_carousel');
});

test('an overlay freezes pin expiry and closing it starts a fresh 90s lease with or without input', () => {
  const normal = snapshot(['working', 'working']);
  const urgent = snapshot(['working', 'blocked']);
  for (const action of [undefined, { type: 'activity' }]) {
    const step = drive(normal);
    const first = step(0).state.panelKey;
    assert.equal(step(1, { action: pin }).state.releaseAt, 90_001);
    assert.equal(step(90_001, { overlayOpen: true }).state.releaseAt, Infinity);
    const held = step(181_000, { frame: urgent, overlayOpen: true });
    assert.equal(held.state.mode, 'user_pinned');
    assert.equal(held.state.panelKey, first);
    assert.equal(held.state.releaseAt, Infinity);
    assert.equal(held.backgroundUrgent, 1);
    assert.equal(held.nextAt, 360_000);
    const closed = step(182_000, { frame: urgent, overlayOpen: false, action });
    assert.equal(closed.state.panelKey, first);
    assert.equal(closed.state.releaseAt, 272_000);
    assert.equal(closed.nextAt, 272_000);
    assert.equal(step(271_999, { frame: urgent }).state.mode, 'user_pinned');
    const released = step(272_000, { frame: urgent });
    assert.equal(released.state.mode, 'auto_preempt');
    assert.equal(released.state.panelKey, urgent.panels[1].panel_key);
  }
});

test('Back yields to an open overlay without changing the pin or Pause', () => {
  for (const action of [pin, pause]) {
    const step = drive(snapshot(['working']));
    const first = step(0).state.panelKey;
    const pinned = step(1, { action, overlayOpen: true });
    assert.equal(pinned.state.releaseAt, Infinity);
    const modalBack = step(120_000, { action: back, overlayOpen: true });
    assert.deepEqual(modalBack.state, pinned.state);
    assert.equal(modalBack.state.panelKey, first);
    assert.equal(modalBack.state.paused, action === pause);
    const closed = step(120_001, { overlayOpen: false });
    assert.equal(closed.state.mode, 'user_pinned');
    assert.equal(closed.state.paused, action === pause);
    assert.equal(closed.state.releaseAt, action === pause ? Infinity : 210_001);
    if (action === pause) {
      const held = step(300_000, { action: { type: 'activity' } });
      assert.equal(held.state.paused, true);
      assert.equal(held.state.releaseAt, Infinity);
    }
    const returned = step(300_001, { action: back });
    assert.equal(returned.state.mode, 'auto_carousel');
    assert.equal(returned.state.paused, undefined);
  }
});

test('resuming Pause under an overlay keeps the pin frozen until the overlay closes', () => {
  const step = drive(snapshot(['working']));
  step(0);
  step(1, { action: pause });
  const resumed = step(2, { action: pause, overlayOpen: true });
  assert.equal(resumed.state.paused, false);
  assert.equal(resumed.state.releaseAt, Infinity);
  assert.equal(step(100_000, { overlayOpen: true }).state.mode, 'user_pinned');
  assert.equal(step(100_001).state.releaseAt, 190_001);
});

test('Escape, Backspace and Tizen Back leave a pin without restarting auto at root', () => {
  for (const key of [{ key: 'Escape' }, { key: 'Backspace' }, { key: 'Unidentified', keyCode: 10009 }]) {
    const step = drive(snapshot(['blocked']));
    assert.equal(isBackKey(key), true);
    step(0);
    step(1, { action: pause });
    const returned = step(2, { action: back });
    assert.equal(returned.state.mode, 'auto_preempt');
    assert.deepEqual(step(3, { action: back }).state, returned.state);
  }
  assert.equal(isBackKey({ key: 'Enter', keyCode: 13 }), false);
});

test('burn-in walks bounded integer shifts at 180s boundaries, independent of pinning', () => {
  const step = drive(snapshot([]));
  assert.deepEqual(step(179_999, { action: pause }).shift, [0, 0]);
  const positions = [];
  for (let i = 1; i <= 5; i++) {
    const result = step(180_000 * i);
    assert.equal(result.state.mode, 'user_pinned');
    assert.ok(result.shift.every((n) => Number.isInteger(n) && Math.abs(n) <= 2));
    positions.push(result.shift.join(','));
  }
  assert.equal(new Set(positions).size, 5);
  assert.deepEqual(step(999_999).shift, [0, 0]);
});

test('Quiet Gallery and dim use independent deadlines from an offset idle start; shift stays tied to origin', () => {
  const step = drive(snapshot(['idle']));
  const offset = 1234;
  const quietAt = offset + 180_000;
  const dimAt = offset + 600_000;
  assert.equal(step(offset).nextAt, 180_000);
  const shifted = step(180_000);
  assert.equal(shifted.quiet, false);
  assert.deepEqual(shifted.shift, [2, -2]);
  assert.equal(shifted.nextAt, quietAt);
  assert.equal(step(quietAt - 1).quiet, false);
  const quiet = step(quietAt);
  assert.equal(quiet.quiet, true);
  assert.equal(quiet.dim, false);
  assert.deepEqual(quiet.shift, shifted.shift);
  assert.equal(quiet.nextAt, 360_000);
  const beforeDim = step(dimAt - 1);
  assert.equal(beforeDim.quiet, true);
  assert.equal(beforeDim.dim, false);
  assert.equal(beforeDim.nextAt, dimAt);
  const dimmed = step(dimAt);
  assert.equal(dimmed.quiet, true);
  assert.equal(dimmed.dim, true);
  assert.equal(dimmed.nextAt, 720_000);
  const wake = step(dimAt + 1, { action: { type: 'activity' } });
  assert.equal(wake.quiet, false);
  assert.equal(wake.dim, false);
  assert.equal(wake.state.idleSince, dimAt + 1);
});

test('Quiet Gallery yields to timed pin, Pause and Setup without changing their leases', () => {
  const idle = snapshot(['idle']);
  const key = idle.panels[0].panel_key;
  const step = drive(idle);
  step(0);
  assert.equal(step(180_000).quiet, true);
  const setup = step(180_001, { overlayOpen: true });
  assert.equal(setup.quiet, false);
  assert.equal(setup.state.mode, 'auto_carousel');
  const pinned = step(180_002, { action: { type: 'select', panelKey: key }, overlayOpen: true });
  assert.equal(pinned.state.releaseAt, Infinity);
  const frozen = step(360_002, { overlayOpen: true });
  assert.equal(frozen.quiet, false);
  assert.equal(frozen.state.releaseAt, Infinity);
  const closing = step(360_003);
  assert.equal(closing.state.panelKey, key);
  assert.equal(closing.state.releaseAt, 450_003);
  assert.equal(closing.quiet, false);
  assert.equal(closing.nextAt, 450_003);
  assert.equal(step(450_002).quiet, false);
  assert.equal(step(450_003).quiet, true);
  step(450_004, { action: pause });
  const paused = step(1_050_004, { overlayOpen: true });
  assert.equal(paused.state.paused, true);
  assert.equal(paused.state.releaseAt, Infinity);
  assert.equal(paused.quiet, false);
  assert.equal(paused.dim, true, 'existing dim remains independent of the Pause and Setup locks');
  const resumed = step(1_050_005, { action: pause, overlayOpen: true });
  assert.equal(resumed.state.releaseAt, Infinity);
  assert.equal(resumed.state.paused, false);
  assert.equal(resumed.quiet, false);
  assert.equal(resumed.dim, false);
});

test('10m exactly of verified full-idle dims; input wakes immediately and restarts the window', () => {
  const idle = snapshot(['idle']);
  const step = drive(idle);
  step(0);
  assert.equal(step(599_999).dim, false);
  assert.equal(step(600_000).dim, true);
  assert.equal(step(600_001, { action: pin }).dim, false);
  assert.equal(step(1_200_000).dim, false);
  assert.equal(step(1_200_001).dim, true);
  assert.equal(step(1_200_002, { frame: snapshot(['working']) }).dim, false);
});

for (const [source, db_status] of [['osc_only', 'disabled'], ['disabled', 'disabled'], ['disabled', 'absent']]) {
  test(`gallery dim accepts unloaded Cito with ${source} source and ${db_status} database`, () => {
    const step = drive(snapshot(['idle'], { cito: buildCitoModel({ lifecycle: 'unloaded', db_status, source }) }));
    assert.equal(step(0).dim, false);
    assert.equal(step(179_999).quiet, false);
    assert.equal(step(180_000).quiet, true);
    assert.equal(step(599_999).dim, false);
    assert.equal(step(600_000).dim, true);
  });
}

const { cito: _cito, ...idleWithoutCito } = snapshot(['idle']);
for (const [name, frame] of [['null', { ...idleWithoutCito, cito: null }], ['absent', idleWithoutCito]]) {
  test(`gallery dim starts and completes the idle dwell with ${name} Cito`, () => {
    const step = drive(frame);
    const started = step(0);
    assert.equal(started.state.idleSince, 0);
    assert.equal(started.dim, false);
    assert.equal(step(180_000).quiet, true);
    assert.equal(step(599_999).dim, false);
    assert.equal(step(600_000).dim, true);
  });
}

const neverVerified = [
  ['disconnected', snapshot([]), false],
  ['Cito omitted by SSE', { ...idleWithoutCito, omitted_sections: ['cito'] }],
  ['inventory omitted by SSE', { ...snapshot(['idle']), omitted_sections: ['inventory'] }],
  ['bootstrap', snapshot([], { bootstrapping: true })],
  ['stale', snapshot([], { stale: true })], ['empty fleet', snapshot([], { hosts: [] })],
  ['unreachable host', snapshot([], { hosts: [...hosts, { host_id: 'buildbox', reachable: false, complete_inventory: true }] })],
  ['partial inventory', snapshot([], { hosts: [{ ...hosts[0], complete_inventory: false }] })],
  ...[1, null].map((unreadCount) => [`Cito unread count ${unreadCount}`,
    snapshot(['idle'], { cito: buildCitoModel({ lifecycle: 'running', unreadCount }) })]),
  ['unloaded SQLite Cito', snapshot(['idle'], { cito: buildCitoModel({ lifecycle: 'unloaded', db_status: 'ok', source: 'sqlite' }) })],
  ...['lifecycle', 'db_status'].flatMap((field) => ['stale', 'degraded', 'offline'].map((status) => [
    `${status} Cito ${field}`, snapshot(['idle'], { cito: buildCitoModel({ lifecycle: 'running', source: 'osc_only', [field]: status }) }),
  ])),
  ...['working', 'blocked', 'error', 'unattended'].map((state) => [state, snapshot([state])]),
  ...[['sub_wait', { sub: 1 }], ['rem_wait', { rem: 1 }]].map(([state, meta]) => [state,
    normalizeFleetSnapshot({ hosts, panels: [{ host_id: 'workstation', block_id: state,
      state: 'idle', meta: { persona: 'orchestrator', ...meta } }] })]),
];
for (const [name, frame, sseConnected = true] of neverVerified) {
  test(`both gallery stages reject ${name} and discard prior idle time`, () => {
    const step = drive(snapshot([]));
    step(0);
    assert.equal(step(180_000).quiet, true);
    const degraded = step(599_999, { frame, sseConnected });
    assert.equal(degraded.quiet, false);
    assert.equal(degraded.state.idleSince, null);
    assert.equal(degraded.dim, false);
    assert.equal(step(600_000, { frame, sseConnected }).dim, false);
    assert.equal(step(600_001).dim, false);
    assert.equal(step(1_200_000).dim, false);
    assert.equal(step(1_200_001).dim, true);
  });
}
