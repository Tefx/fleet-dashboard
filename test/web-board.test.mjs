import assert from 'node:assert/strict';
import test from 'node:test';
import * as planTools from '../src/core/plan-history.mjs';
import { projects } from '../web/board.mjs';

const panel = (id, project, plan = {}, fields = {}) => ({
  panel_key: id, session_id: 'session-' + id, host_id: 'workstation', repo_name: 'service',
  cwd: '/workspace/service', plan: { project, ...plan }, ...fields,
});
const board = (panels) => projects(panels, planTools, (p) => p.plan.recent_phases || []);
const active = { id: 'P3', status: 'in_progress', done: 1, total: 3 };

test('One fresh representative retains every reporter and the actual open phase horizon', () => {
  const next = { id: 'P4', status: 'pending' }, prior = { id: 'P2', status: 'pending' };
  const fresh = panel('a', 'Service', { active, done_steps: 4, pipeline: [prior, active, next], more_phases: 2 });
  const stale = panel('b', 'Service', { done_steps: 9, complete: true }, { stale: true });
  const behind = panel('c', 'Service', { done_steps: 2 }, { roleClass: 'orchestrator' });
  const source = Object.freeze([stale, behind, { panel_key: 'no-plan' }, fresh]);
  const result = board(source);
  assert.deepEqual(result, board([...source].reverse()));
  assert.equal(result.length, 1);
  const [row] = result;
  assert.equal(row.panel, fresh);
  assert.equal(row.plan, fresh.plan);
  assert.equal(row.key, planTools.planKey(fresh));
  assert.equal(row.name, 'Service');
  assert.equal(row.scope, '');
  assert.deepEqual(row.observers, [fresh, behind, stale]);
  assert.deepEqual(row.future, [next]);
  assert.deepEqual(row.other, [prior]);
  assert.equal(row.extra, 2);
});

test('Active work leads, followed by observed completions, queued, complete and stale projects', () => {
  const items = [
    panel('old', 'Old', { complete: true }),
    panel('later', 'Queued', { active: { status: 'pending', claimed: 0 } }),
    panel('done', 'Recently done', { complete: true, recent_phases: [{ ts: 30 }] }),
    panel('new', 'Handoff', { recent_phases: [{ ts: 60 }] }),
    panel('live', 'Working', { active }),
    panel('stale', 'Last known', { active }, { stale: true }),
  ];
  assert.deepEqual(board(items).map((row) => row.panel.panel_key), ['live', 'new', 'done', 'later', 'old', 'stale']);
  assert.deepEqual(board([]), []);
});

test('Scopes separate matching names across hosts, parallel checkouts and incomplete identities', () => {
  const a = panel('a', 'Service');
  const b = panel('b', 'Service', {}, { host_id: 'runner' });
  const c = panel('c', 'Service', {}, { cwd: '/release/service' });
  assert.deepEqual(board([a, b]).map((r) => r.scope).sort(), ['runner', 'workstation']);
  const siblings = board([a, b, c]);
  assert.equal(siblings.length, 3);
  assert.deepEqual(siblings.map((r) => r.scope).sort(), [
    'runner', 'workstation · release/service', 'workstation · workspace/service',
  ]);
  const unknown = ['alpha', 'beta'].map((id) => panel(id, '', {}, { session_label: id }));
  assert.deepEqual(board(unknown).map((r) => r.scope), ['alpha', 'beta']);
  assert.equal(board([a, { ...a, panel_key: 'another', cwd: '' }]).length, 2);
});
