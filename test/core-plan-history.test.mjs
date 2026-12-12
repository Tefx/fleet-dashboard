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
