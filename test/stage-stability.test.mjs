import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLayoutHysteresis, createStageStability } from '../web/stage-stability.mjs';

const panel = (key, state, fields = {}) => ({
  panel_key: key,
  session_id: key,
  display_state: state,
  ...fields,
});

function stage() {
  let now = 0;
  const display = createStageStability({ now: () => now });
  return {
    ...display,
    at(ms, ...panels) {
      now = ms;
      display.observe(panels);
    },
    tick(ms) {
      now = ms;
      return display.advance();
    },
  };
}

test('a short wait or planning pause does not change the stage label', () => {
  const time = stage();
  const work = panel('alice', 'working');
  const wait = panel('alice', 'sub_wait', { meta: { tool: 'larva_subagent_wait' } });
  time.at(0, work);
  time.at(200, wait);
  assert.equal(time.display(wait).state, 'working');
  assert.equal(time.deadline(), 3200);
  time.at(1200, work);
  assert.equal(time.deadline(), Infinity);
  time.at(1400, wait);
  assert.equal(time.tick(4399), false);
  assert.equal(time.tick(4400), true);
  assert.equal(time.display(wait).state, 'sub_wait');
  time.at(4500, work);
  assert.equal(time.display(work).state, 'sub_wait');
  const explicit = panel('alice', 'working', { meta: { tool: 'read' } });
  time.at(4650, explicit);
  assert.equal(time.display(explicit).state, 'working');
  assert.equal(wait.display_state, 'sub_wait');
});

test('a rapid launch burst keeps a single stage status and settles into waiting', () => {
  const time = stage();
  time.at(0, panel('alice', 'working'));
  for (let i = 0; i < 10; i++) {
    const launch = panel('alice', 'working', { detail: { in_flight: [{ name: 'larva_subagent' }] }, meta: { sub: i } });
    const wait = panel('alice', 'sub_wait', { meta: { sub: i + 1 } });
    time.at(i * 200 + 100, launch);
    assert.equal(time.display(launch).state, 'delegating');
    time.at(i * 200 + 180, wait);
    assert.equal(time.display(wait).state, 'delegating');
  }
  assert.equal(time.deadline(), 4980);
  assert.equal(time.tick(4979), false);
  assert.equal(time.tick(4980), true);
  assert.equal(time.display(panel('alice', 'sub_wait')).state, 'sub_wait');
  assert.equal(time.deadline(), Infinity);
});

test('crew growth can reveal a launch between observations but an incomplete roster cannot create a false burst', () => {
  const time = stage();
  const wait = (count, fields) => panel('alice', 'sub_wait', {
    detail: { subagents: Array.from({ length: count }, () => ({})) }, ...fields,
  });
  time.at(0, wait(2));
  assert.equal(time.display(wait(2)).state, 'sub_wait');
  time.at(100, wait(0, { detail_omitted: true }));
  time.at(200, wait(2));
  assert.equal(time.display(wait(2)).state, 'sub_wait');
  time.at(300, wait(3));
  assert.equal(time.display(wait(3)).state, 'delegating');
  const attention = panel('alice', 'blocked', { meta: { tool: 'larva_subagent' } });
  time.at(400, attention);
  assert.deepEqual(time.display(attention), { state: 'blocked', thinking: false });
  assert.equal(time.deadline(), Infinity);
});

test('short Thinking changes are absorbed and stale states bypass stabilization', () => {
  const time = stage();
  const thinking = panel('alice', 'working', { thinking: true });
  const work = panel('alice', 'working');
  time.at(0, work);
  time.at(100, thinking);
  assert.equal(time.display(thinking).thinking, false);
  time.at(200, work);
  assert.equal(time.deadline(), Infinity);
  time.at(300, thinking);
  time.tick(1500);
  assert.equal(time.display(thinking).thinking, true);
  const wait = panel('alice', 'sub_wait', { stale: true });
  time.at(1600, wait);
  assert.deepEqual(time.display(wait), { state: 'sub_wait', thinking: false });
  assert.equal(time.deadline(), Infinity);
});

test('an idle grace belongs to the actual session and survives reduced inventory frames', () => {
  const time = stage();
  const idle = panel('alice', 'idle');
  time.at(0, idle);
  assert.equal(time.shouldRest(idle, true), true);
  time.at(100, panel('alice', 'working'));
  time.at(200, idle);
  assert.equal(time.display(idle).state, 'idle');
  assert.equal(time.shouldRest(idle, true), false);
  time.observe([], { retainMissing: true });
  assert.equal(time.deadline(), Infinity);
  time.at(400, idle);
  assert.equal(time.deadline(), 15200);
  time.tick(15200);
  assert.equal(time.shouldRest(idle, true), true);
  assert.equal(time.shouldRest(idle, false), false);
  time.at(16000, panel('alice', 'working'));
  const replacement = panel('alice', 'idle', { meta: { sid: 'new-session' } });
  time.at(16001, replacement);
  assert.equal(time.shouldRest(replacement, true), true);
  time.at(16002);
  assert.equal(time.deadline(), Infinity);
});

test('group ordering retains seated peers across urgency and communication changes', () => {
  const stage = createStageStability();
  const occupant = (key, state) => panel(key, state || 'working');
  const group = (label, ...members) => [label, members, label, label];
  const membership = (groups) => groups.map(([, members]) => members.map(p => p.panel_key));
  let calls = 0;
  const sort = {
    scope: 'persona',
    arrange(panels) {
      calls++;
      return panels.slice().reverse();
    },
  };
  const smith = occupant('alice'), artisan = occupant('bob'), peer = occupant('charlie');
  assert.deepEqual(membership(stage.order([group('Smith', smith), group('Craft', artisan, peer)], sort)),
    [['alice'], ['charlie', 'bob']]);
  const urgent = occupant('bob', 'blocked');
  assert.deepEqual(membership(stage.order([group('Smith', smith), group('Craft', peer, urgent)], sort)),
    [['alice'], ['charlie', 'bob']]);
  assert.equal(calls, 1);
  const arriving = occupant('drew');
  assert.deepEqual(membership(stage.order([group('Smith', smith), group('Craft', peer, urgent, arriving)], sort)),
    [['alice'], ['charlie', 'drew', 'bob']]);
  assert.equal(calls, 2);
  assert.deepEqual(membership(stage.order([group('Attention', urgent), group('Working', smith, arriving, peer)],
    { scope: 'urgency' })), [['bob'], ['alice', 'drew', 'charlie']]);
});

test('automatic layout waits in both directions and a new scope overrides the delay', () => {
  let now = 0;
  const layout = createLayoutHysteresis({ now: () => now });
  assert.equal(layout.choose('scroll'), 'scroll');
  assert.equal(layout.choose('standard'), 'scroll');
  assert.equal(layout.deadline(), 4000);
  now = 1000;
  assert.equal(layout.choose('scroll'), 'scroll');
  assert.equal(layout.deadline(), Infinity);
  assert.equal(layout.choose('standard'), 'scroll');
  now = 5000;
  assert.equal(layout.choose('standard'), 'standard');
  assert.equal(layout.choose('scroll'), 'standard');
  assert.equal(layout.deadline(), 20000);
  now = 6000;
  assert.equal(layout.choose('scroll', { scope: 'explicit scroll' }), 'scroll');
  assert.equal(layout.deadline(), Infinity);
});
