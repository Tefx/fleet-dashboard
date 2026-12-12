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

test('A project without an orchestrator retains its reporters and open phases for detail', () => {
  const next = { id: 'P4', status: 'pending' }, prior = { id: 'P2', status: 'pending' };
  const fresh = panel('a', 'Service', { active, done_steps: 4, pipeline: [prior, active, next], more_phases: 2 });
  const stale = panel('b', 'Service', { done_steps: 9, complete: true }, { stale: true });
  const behind = panel('c', 'Service', { done_steps: 2 }, { roleClass: 'advisor' });
  const source = Object.freeze([stale, behind, { panel_key: 'no-plan' }, fresh]);
  const result = board(source);
  assert.deepEqual(result, board([...source].reverse()));
  assert.equal(result.length, 1);
  const [row] = result;
  assert.equal(row.owner, null);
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

function report(id, persona, project, done, host = 'workstation') {
  const current = { id: 'v100', name: 'Verification', status: 'in_progress', done: done - 640, claimed: 1, total: 8 };
  return panel(JSON.stringify([host, id]), project, {
    complete: false, total_phases: 101, done_phases: 99, done_steps: done, total_steps: 673, phases: [],
    pipeline: [current, { id: 'v101', name: 'Release', status: 'pending', total: 25 }],
    active: { ...current, steps: [{ id: 'v100.7', status: 'claimed', agent: 'executor' }], omitted_steps: 1 },
  }, {
    host_id: host, cwd: '/workspace/' + project, meta: { persona, sid: id },
  });
}

test('Three orchestrators own six reports, including an observer on a different host with an empty history', () => {
  const owners = ['service', 'docs', 'mobile'].map((project, i) =>
    report('owner-' + i, 'vectl-orchestrator', project, 646));
  const peers = owners.map((p, i) =>
    report('peer-' + i, 'software-architect', p.plan.project, i ? 647 : 644, i ? 'workstation' : 'runner'));
  const source = [...peers, ...owners];
  const original = JSON.stringify(source);
  const result = board(source);
  assert.equal(result.length, 3);
  for (const [i, owner] of owners.entries()) {
    const row = result.find((r) => r.owner === owner);
    assert.equal(row.panel, owner);
    assert.equal(row.key, planTools.planKey(owner));
    assert.equal(row.plan, owner.plan);
    assert.equal(row.plan.active.done, 6);
    assert.deepEqual(row.observers, [owner, peers[i]]);
  }
  assert.deepEqual(result, board(source.reverse()));
  assert.equal(JSON.stringify(source.reverse()), original);
});

test('Only orchestrators supply project progress, phase history and the horizon, even when stale', () => {
  const owner = panel('owner', 'Service', { done_steps: 1, active, recent_phases: [{ id: 'P2', ts: 2 }] },
    { roleClass: 'orchestrator', stale: true });
  const peer = panel('peer', 'Service', { done_steps: 9, complete: true, recent_phases: [{ id: 'P3', ts: 3 }] },
    { focused: true });
  const [row] = board([peer, owner]);
  assert.equal(row.owner, owner);
  assert.equal(row.panel, owner);
  assert.equal(row.plan, owner.plan);
  assert.deepEqual(row.recent, owner.plan.recent_phases);
  const second = { ...owner, panel_key: 'second', stale: false };
  const local = board([peer, owner, second]);
  assert.equal(local.length, 1);
  assert.equal(local[0].owner, second);
  assert.deepEqual(local[0].observers, [second, owner, peer]);
});

test('Two native owners stay separate and ambiguous observers remain unowned', () => {
  const a = report('one', 'vectl-orchestrator', 'service', 646);
  const b = report('two', 'vectl-orchestrator', 'service', 644, 'runner');
  const peer = report('peer', 'software-architect', 'service', 645, 'runner');
  const remote = report('remote', 'software-architect', 'service', 646, 'buildbox');
  const rows = board([a, b, peer, remote]);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.find((r) => r.owner === b).observers, [b, peer]);
  assert.deepEqual(rows.find((r) => !r.owner).observers, [remote]);
  assert.deepEqual(rows, board([remote, peer, b, a]));
  assert.equal(board([peer, remote]).length, 2);
});

test('Cross-host matches require checkout and phase identity, independent of phase progress', () => {
  const owner = report('owner', 'vectl-orchestrator', 'service', 646);
  const peer = report('peer', 'software-architect', 'service', 644, 'runner');
  assert.equal(board([owner, { ...peer, cwd: '/other/service' }]).length, 2);
  assert.equal(board([owner, { ...peer, plan: { ...peer.plan, project: 'Other' } }]).length, 2);
  peer.plan.pipeline[0].id = 'other';
  assert.equal(board([owner, peer]).length, 2);
  owner.plan.phases = [{ id: 'v100', status: 'in_progress', done_steps: 6, total_steps: 8 }];
  peer.plan.phases = [{ id: 'v100', status: 'in_progress', done_steps: 4, total_steps: 8 }];
  peer.plan.pipeline[0].id = 'v100';
  assert.equal(board([owner, peer]).length, 1);
  peer.plan.phases[0].id = 'other';
  assert.equal(board([owner, peer]).length, 2);
});

test('a short observer pipeline follows its owner despite progress, status and wire truncation differences', () => {
  const owner = report('owner', 'vectl-orchestrator', 'service', 647);
  const peer = report('peer', 'software-architect', 'service', 644, 'runner');
  const pipeline = [
    { id: 'v1', status: 'in_progress', total: 5 },
    { id: 'v3', status: 'locked', total: 8 },
    { id: 'v4', status: 'locked', total: 9 },
  ];
  const first = { ...pipeline[0], status: 'pending' };
  const last_phase = { id: 'v101', total: 3 };
  Object.assign(owner.plan, { done_phases: 97, pipeline, more_phases: 1, active: pipeline[0], last_phase });
  Object.assign(peer.plan, { done_phases: 97, pipeline: [first], more_phases: 3, active: first, last_phase });
  for (const phases of [[], [{ id: 'v100', status: 'done' }]]) {
    owner.plan.phases = phases;
    const rows = board([peer, owner]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].panel, owner);
    assert.equal(rows[0].plan.done_steps, 647);
    assert.deepEqual(rows[0].observers, [owner, peer]);
  }
});

test('inserting a step in the same named active phase does not create a duplicate project', () => {
  const owner = report('owner', 'vectl-orchestrator', 'service', 647);
  const peer = report('peer', 'software-architect', 'service', 644, 'runner');
  for (const p of [owner, peer]) {
    const active = { id: 'v98', name: 'Review', total: p === owner ? 6 : 5 };
    Object.assign(p.plan, { done_phases: 97, total_steps: p === owner ? 674 : 673,
      pipeline: p === owner ? [active, {id: 'v99', total: 8}] : [active], active,
      last_phase: {id:'v101', name:'Release', total:7} });
  }
  assert.deepEqual(board([peer, owner]).map(row => [row.owner, row.plan.total_steps]), [[owner, 674]]);
  peer.plan.active.name = 'Independent work';
  assert.equal(board([owner, peer]).length, 2);
  peer.plan.active.name = 'Review';
  peer.plan.total_steps = 672;
  assert.equal(board([owner, peer]).length, 2);
});

test('a phase change can shift both the open pipeline and the reverse-order completion trail', () => {
  const owner = report('owner', 'vectl-orchestrator', 'service', 648);
  const peer = report('peer', 'software-architect', 'service', 646, 'runner');
  const done = (id) => ({ id, status: 'done' });
  const next = { ...owner.plan.pipeline[1], status: 'in_progress' };
  Object.assign(owner.plan, { done_phases: 100, phases: [done('v100'), done('v99')], pipeline: [next], active: next });
  peer.plan.phases = [done('v99'), done('v98')];
  assert.deepEqual(board([peer, owner]).map(r => r.panel), [owner]);
  assert.deepEqual(board([owner, peer]).map(r => r.observers), [[owner, peer]]);
  // The reporter can also be ahead of the orchestrator.
  [owner.plan, peer.plan] = [peer.plan, owner.plan];
  assert.deepEqual(board([owner, peer]).map(r => r.panel), [owner]);
  const conflicting = { ...peer.plan, active: { id: 'other' }, pipeline: [{ id: 'other' }] };
  assert.equal(board([owner, { ...peer, plan: conflicting }]).length, 2);
});

test('a shared fragment cannot override contradictions in a remote plan or disambiguate two suitable owners', () => {
  const owner = report('owner', 'vectl-orchestrator', 'service', 646);
  const peer = report('peer', 'software-architect', 'service', 644, 'runner');
  for (const p of [owner, peer]) {
    p.plan.phases = [{ id: 'v99', status: 'done' }];
    p.plan.last_phase = { id: 'v101', total: 25 };
  }
  assert.equal(board([owner, peer]).length, 1);
  for (const patch of [
    { pipeline: [peer.plan.active, { id: 'another' }] }, { last_phase: { id: 'other' } },
    { total_steps: 700 }, { pipeline: [{ ...peer.plan.active, total: 7 }] },
  ]) {
    assert.equal(board([owner, { ...peer, plan: { ...peer.plan, ...patch } }]).length, 2);
  }
  const second = report('other', 'vectl-orchestrator', 'service', 647, 'buildbox');
  const rows = board([owner, second, peer]);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.find(r => !r.owner).observers, [peer]);
  owner.plan.pipeline = peer.plan.pipeline = [];
  assert.equal(board([owner, peer]).length, 1);
  peer.plan.active.id = 'unrelated';
  assert.equal(board([owner, peer]).length, 2);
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
