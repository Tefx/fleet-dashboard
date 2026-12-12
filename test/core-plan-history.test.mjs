import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createPlanHistory,
  planKey,
  phaseHorizon,
  planActivity,
  progressCount,
} from '../src/core/plan-history.mjs';

const frame = (generated_at_ms, ...panels) => ({ generated_at_ms, panels });
function session(status = 'in_progress', fields = {}) {
  const phase = { id: 'v2', status, total_steps: 4, done_steps: status === 'done' ? 4 : 1 };
  const active = status === 'done' ? null : { id: 'v2', name: 'Delivery', status };
  return {
    panel_key: 'p1',
    session_id: 'a',
    host_id: 'workstation',
    cwd: '/repo',
    plan: { project: 'Service', phases: [{ id: 'v1', status: 'done' }, phase], active },
    ...fields,
  };
}
test('A first snapshot never dates old phases. Confirmed completions survive joining late and expire', () => {
  const hub = createPlanHistory();
  const before = frame(1000, session());
  assert.equal(hub.project(before), before);
  const completed = session('done');
  const next = hub.project(frame(2000, completed));
  assert.equal(completed.plan.recent_phases, undefined);
  const entry = { id: 'v2', name: 'Delivery', done: 4, total: 4, ts: 2000 };
  assert.deepEqual(next.panels[0].plan.recent_phases, [entry]);
  const late = createPlanHistory();
  late.observe(hub.project(frame(8000, completed)));
  assert.deepEqual(late.recent(completed, 302000, 5), [entry]);
  assert.deepEqual(late.recent(completed, 302001, 5), []);
  assert.deepEqual(late.recent(completed, 902000), [entry]);
  assert.equal(hub.project(frame(902001, completed)).panels[0].plan.recent_phases, undefined);
});

test('Shared project reports are counted once, and reopening removes the old completion', () => {
  const history = createPlanHistory();
  const second = { panel_key: 'p2', session_id: 'b' };
  history.observe(frame(1000, session(), session('pending', second)));
  history.observe(frame(2000, session('done'), session('pending', second)));
  history.observe(frame(3000, session('done'), session('done', second)));
  const recent = history.recent(session('done', second), 3000);
  assert.equal(recent.length, 1);
  assert.equal(recent[0].ts, 2000);
  history.observe(frame(4000, session()));
  assert.deepEqual(history.recent(session(), 4000), []);
  history.observe(frame(5000, session('done')));
  assert.equal(history.recent(session(), 5000)[0].ts, 5000);
  assert.deepEqual(history.recent(session('done', { cwd: '/repo2' }), 5000), []);
  assert.deepEqual(history.recent(session('done', { host_id: 'runner' }), 5000), []);
  assert.notEqual(
    planKey(session('done', { cwd: '' })),
    planKey(session('done', { cwd: '', session_id: 'b' })),
  );
});

test('Stale inventory, session changes, clock resets and omitted sections cannot create completions', () => {
  const done = session('done');
  for (const gap of [
    frame(2000),
    frame(2000, session('done', { stale: true })),
    { ...frame(2000, done), hosts: [{ host_id: 'workstation', reachable: false }] },
    { ...frame(2000, done), bootstrapping: true },
    { ...frame(2000, done), collector_mode: 'suspended' },
    { ...frame(2000, done), omitted_sections: ['inventory'] },
    frame(2000, session('done', { session_id: 'new' })),
    frame(2000, session('done', { meta: { sid: 'new' } })),
    frame(999, done),
  ]) {
    const history = createPlanHistory();
    history.observe(frame(1000, session()));
    history.observe(gap);
    history.observe(frame(3000, done));
    assert.deepEqual(history.recent(done, 3000), []);
  }
});

test('The horizon hides old phases and separates pre-existing parallel work from the queue', () => {
  const a = { id: 'a' },
    b = { id: 'b' },
    c = { id: 'c' };
  const pipeline = [{ id: 'v1', status: 'done' }, a, b, c, c];
  assert.deepEqual(phaseHorizon({ pipeline, active: b, more_phases: 2 }), {
    future: [c],
    other: [a],
    extra: 2,
  });
  assert.deepEqual(phaseHorizon({ pipeline, active: { id: 'z' }, more_phases: 2 }), {
    future: [],
    other: [a, b, c],
    extra: 1,
  });
});

test('The horizon separates evidenced concurrent phases on both sides of the active phase from the queue', () => {
  const prior = { id: 'review', status: 'in_progress', done: 2, total: 2 };
  const first = { id: 'first', status: 'pending', done: 1, total: 2 };
  const active = { id: 'ship', status: 'in_progress' };
  const second = { id: 'second', status: 'pending', done: 0, total: 8 };
  const parallel = { id: 'verify', status: 'pending', claimed: 1 };
  const spill = { id: 'observe', status: 'active', done: 0, total: 8 };
  const legacy = { id: 'test', status: 'in_progress', done_steps: 0, total_steps: 2 };
  const plan = {
    active, more_phases: 3, rem_claimed_steps: 8,
    pipeline: [first, prior, active, second, parallel, second, prior, { id: 'old', status: 'done', claimed: 1 }],
    parallel: [spill, parallel, active, { id: 'future', status: 'pending' }],
    phases: [active, { ...prior, total_steps: 2 }, legacy, { id: 'old', status: 'done' }],
  };
  assert.deepEqual(phaseHorizon(plan), {
    parallel: [prior, parallel, spill, legacy], future: [second], other: [first], extra: 1,
  });
  assert.deepEqual(phaseHorizon({ ...plan, complete: true }), { future: [], other: [], extra: 0 });
  const clipped = phaseHorizon({ ...plan, pipeline: [first, prior, second], more_phases: 5 });
  assert.deepEqual(clipped, {
    parallel: [prior, spill, parallel, legacy], future: [], other: [first, second], extra: 1,
  });
});

test('a legacy aggregate can confirm claimed steps elsewhere without guessing the number of phases', () => {
  const active = { id: 'ship', status: 'in_progress', claimed: 1 };
  const plan = { active, pipeline: [active], more_phases: 2, rem_claimed_steps: 4 };
  assert.deepEqual(phaseHorizon(plan), { future: [], other: [], extra: 2, otherClaims: 3 });
  for (const patch of [{ active: { id: 'ship' } }, { more_phases: 0 }, { parallel_count: 0 },
    { parallel_count: 2 }, { rem_claimed_steps: 1 }, { complete: true },
    { pipeline: [active, { id: 'test', status: 'active' }] }]) {
    assert.equal(phaseHorizon({ ...plan, ...patch }).otherClaims, undefined);
  }
});

test('A concurrent phase can finish and reopen beyond the visible pipeline without inventing past completions', () => {
  const history = createPlanHistory();
  const open = session();
  const other = { id: 'v9', status: 'in_progress', name: 'Checks', done: 0, total: 1 };
  open.plan.parallel = [other];
  history.observe(frame(1000, open));
  const closed = session();
  closed.plan.phases.push({ id: 'v9', status: 'done', done_steps: 1, total_steps: 1 });
  history.observe(frame(2000, closed));
  assert.deepEqual(history.recent(closed, 2000), [{ id: 'v9', name: 'Checks', done: 1, total: 1, ts: 2000 }]);
  history.observe(frame(3000, open));
  assert.deepEqual(history.recent(open, 3000), []);
});

test('Only confirmed hidden concurrent phases are split out of the omitted open count', () => {
  const active = { id: 'a', status: 'in_progress' };
  const other = { id: 'b', status: 'claimed' };
  const spill = { id: 'c', status: 'active' };
  const queued = { id: 'q', status: 'pending' };
  const plan = {
    active, pipeline: [active, other, queued], more_phases: 5,
    parallel: [other, spill], phases: [active, spill],
  };
  const known = { parallel: [other, spill], future: [queued], other: [] };
  assert.deepEqual(phaseHorizon({ ...plan, parallel_count: 5 }), { ...known, parallelExtra: 3, extra: 1 });
  assert.deepEqual(phaseHorizon(plan), { ...known, extra: 4 });
  assert.deepEqual(phaseHorizon({ ...plan, parallel_count: 2.5 }), { ...known, extra: 4 });
  assert.deepEqual(phaseHorizon({ ...plan, parallel_count: 1 }), { ...known, extra: 4 });
  assert.deepEqual(phaseHorizon({ active, parallel_count: 2, more_phases: 3 }),
    { future: [], other: [], parallelExtra: 2, extra: 0 });
});

test('Progress counts stop at rejoined sessions and exclude unrelated or old events', () => {
  const progress = (ts, panel_key = 'p1') => ({
    ts,
    panel_key,
    kind: 'vectl_progress',
    action: 'completed +3 Vectl steps',
  });
  const events = [
    progress(1, 'p2'),
    progress(100000),
    { kind: 'joined', ts: 110000, panel_key: 'p1' },
    progress(120000),
    progress(180000, 'p2'),
    progress(180001, 'other'),
    progress(500000),
  ];
  const snapshot = { panels: [session(), session('pending', { panel_key: 'p2' })], events };
  assert.equal(progressCount(planActivity(snapshot, session(), 350000, 5)), 6);
  assert.equal(events[0].ts, 1);
});
