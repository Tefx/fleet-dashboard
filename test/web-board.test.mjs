import assert from 'node:assert/strict';
import test from 'node:test';
import * as planTools from '../src/core/plan-history.mjs';
import * as persona from '../src/core/persona.mjs';
import * as personas from '../web/personas.mjs';
import { projectSnapshot } from '../web/model.mjs';
import { groupId, groupPanels, groupRank, isResting, projects, wallGroups, workshopOrder } from '../web/board.mjs';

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

test('Concurrent phases share one owner when two hosts focus different phases of a trimmed plan', () => {
  const owner = report('owner', 'vectl-orchestrator', 'service', 646);
  const peer = report('peer', 'software-architect', 'service', 647, 'runner');
  const second = { id: 'v101', name: 'Release', status: 'in_progress', done: 2, total: 25 };
  const observed = peer.plan.active;
  Object.assign(owner.plan, { pipeline: [], parallel: [second] });
  Object.assign(peer.plan, { pipeline: [], active: { ...second, done: 3 }, parallel: [observed] });
  const rows = board([peer, owner]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].owner, owner);
  assert.deepEqual(rows[0].observers, [owner, peer]);
  assert.deepEqual(rows[0].parallel, [second]);
  assert.deepEqual(rows[0].future, []);
  peer.plan.parallel = [{ ...observed, total: 9 }];
  assert.equal(board([peer, owner]).length, 2);
  peer.plan.parallel = [];
  assert.equal(board([peer, owner]).length, 2);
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

test('a step added to one shared running phase matches across a trimmed observer pipeline', () => {
  const owner = report('owner', 'vectl-orchestrator', 'service', 647);
  const peer = report('peer', 'software-architect', 'service', 644, 'runner');
  const tail = { id: 'v101', name: 'Release', total: 7 };
  const verify = { id: 'v100.1', name: 'Verify', status: 'in_progress', total: 4 };
  const prior = { ...verify, total: 3 };
  Object.assign(owner.plan, { done_phases: 98, total_steps: 674, last_phase: tail,
    pipeline: [owner.plan.active, verify, { ...tail, status: 'pending' }] });
  Object.assign(peer.plan, { done_phases: 98, last_phase: tail, pipeline: [peer.plan.active],
    more_phases: 2, parallel: [prior] });
  const rows = board([peer, owner]);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].observers, [owner, peer]);
  assert.deepEqual(rows[0].parallel, [verify]);
  const reversed = board([{ ...owner, plan: peer.plan }, { ...peer, plan: owner.plan }]);
  assert.deepEqual(reversed.map((row) => row.parallel), [[prior]]);
  const reports = (changes) => board([owner, { ...peer, plan: { ...peer.plan, ...changes } }]);
  assert.equal(reports({ pipeline: [peer.plan.active, prior], parallel: [] }).length, 1);
  for (const phase of [
    { ...prior, name: 'Independent work' }, { ...prior, id: 'other' }, { ...prior, name: '' },
    { ...prior, status: 'pending' }, { ...prior, status: 'done' }, { ...prior, total: 2 },
  ]) assert.equal(reports({ parallel: [phase] }).length, 2);
  assert.equal(reports({ last_phase: { ...tail, name: 'Other' } }).length, 2);
  assert.equal(reports({ active: { ...peer.plan.active, name: 'Other' } }).length, 2);
  assert.equal(reports({ last_phase: { ...tail, total: 6 } }).length, 2);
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

test('a handoff can reconcile an edit to a now completed phase across two truncated reports', () => {
  const owner = report('owner', 'vectl-orchestrator', 'service', 25);
  const peer = report('peer', 'architect', 'service', 12, 'runner');
  const release = { id: 'z', name: 'Release', total: 7 };
  const lead = { id: 'b', status: 'in_progress', total: 8, done: 3, claimed: 1 };
  const prior = { id: 'a', status: 'pending', total: 5, done: 0, claimed: 0 };
  owner.meta.branch = peer.meta.branch = 'release';
  Object.assign(owner.plan, { done_phases: 98, total_steps: 43, rem_total_steps: 24, rem_done_steps: 6,
    active: lead, pipeline: [lead], more_phases: 2, last_phase: release });
  Object.assign(peer.plan, { done_phases: 97, total_steps: 41, rem_total_steps: 29, rem_done_steps: 0,
    active: prior, pipeline: [prior], more_phases: 3, last_phase: release });
  assert.deepEqual(board([peer, owner]).map(r => r.observers), [[owner, peer]]);
  assert.equal(board([owner, { ...peer, meta: { ...peer.meta, branch: 'preview' } }]).length, 2);
  for (const patch of [{ total_steps: 40 }, { done_steps: 13 }, { rem_total_steps: 28 },
    { done_phases: 96 }, { pipeline: [] }, { last_phase: { ...release, name: 'Another release' } }]) {
    assert.equal(board([owner, { ...peer, plan: { ...peer.plan, ...patch } }]).length, 2);
  }
});

test('an idle untouched queue can lag edits in both completed and open work across hosts', () => {
  const owner = report('lead', 'orchestrator', 'workshop', 30);
  const peer = report('reader', 'software-architect', 'workshop', 12, 'runner');
  const tail = { id: 'ship', name: 'Release', total: 7 };
  const active = { id: 'build', status: 'in_progress', total: 8, done: 4, claimed: 1 };
  const prior = { id: 'design', status: 'pending', total: 5, done: 0, claimed: 0 };
  Object.assign(owner, { age_sec: 12, display_state: 'working' });
  Object.assign(peer, { age_sec: 3600, display_state: 'idle' });
  owner.meta.branch = peer.meta.branch = 'main';
  // Two steps were added to design, one to the open queue.
  Object.assign(owner.plan, { done_phases: 98, total_steps: 44, rem_total_steps: 25, rem_done_steps: 11,
    active, pipeline: [active], more_phases: 2, last_phase: tail });
  Object.assign(peer.plan, { done_phases: 97, total_steps: 41, rem_total_steps: 29, rem_done_steps: 0,
    rem_claimed_steps: 0, active: prior, pipeline: [prior], more_phases: 3, last_phase: tail });
  const rows = board([peer, owner]);
  assert.deepEqual(rows.map(r => r.observers), [[owner, peer]]);
  assert.equal(rows[0].plan, owner.plan);
  assert.equal(rows[0].key, planTools.planKey(owner));
  for (const fields of [{ display_state: 'working' }, { age_sec: 10 }, { age_sec: undefined },
    { meta: { ...peer.meta, branch: 'other' } }, { host_id: 'runner', cwd: '/other' }]) {
    assert.equal(board([owner, { ...peer, ...fields }]).length, 2);
  }
  for (const changes of [{ rem_claimed_steps: 1 }, { rem_total_steps: 30 }, { more_phases: 2 },
    { parallel_count: 1 }, { last_phase: { ...tail, total: 6 } }, { active: { ...prior, status: 'active' } },
    { pipeline: [{ ...prior, claimed: 1 }] }, { parallel: [active] }]) {
    assert.equal(board([owner, { ...peer, plan: { ...peer.plan, ...changes } }]).length, 2);
  }
  const second = { ...owner, host_id: 'second', panel_key: 'another' };
  assert.equal(board([owner, second, peer]).length, 3);
  assert.equal(board([owner, peer, { ...peer, panel_key: 'busy', display_state: 'working' }]).length, 2);
  const divergent = { ...peer, panel_key: 'divergent', plan: { ...peer.plan, total_phases: 120, more_phases: 22 } };
  assert.equal(board([owner, peer, divergent]).length, 2);
  for (const changes of [{ pipeline: [active, prior], more_phases: 1 },
    { parallel: [{ ...prior, status: 'active' }] }, { phases: [prior] }]) {
    assert.equal(board([peer, { ...owner, plan: { ...owner.plan, ...changes } }]).length, 2);
  }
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

const keys = (rows) => rows.map((p) => p.panel_key);
const names = (groups) => groups.map(([label]) => label);

test('TV and desktop use identical stable groups and priorities for every mode', () => {
  const states = ['idle', 'done', 'rem_wait', 'sub_wait', 'working', 'unattended', 'error', 'blocked'];
  const rows = Object.freeze(states.map((display_state, i) => Object.freeze({
    panel_key: display_state, display_state, host_id: i % 2 ? 'runner' : 'workstation',
    session_id: 'room', repo_name: 'service', cwd: '/workspace/service',
    persona: i % 2 ? 'architect' : 'engineer',
  })));
  const snapshot = { panels: rows };
  for (const mode of ['urgency', 'priority', 'mission', 'host', 'session', 'persona']) {
    const groups = groupPanels([...rows].reverse(), mode, personas.roleName);
    assert.deepEqual(wallGroups(snapshot, mode, 'all', '', personas.roleName), groups);
    for (const [, members, id, key] of groups) {
      assert.deepEqual(JSON.parse(id), [mode, key]);
      for (const p of members) assert.equal(groupId(p, mode), id);
    }
  }
  assert.deepEqual(names(groupPanels(rows, 'urgency')), ['Needs attention', 'Working', 'Waiting', 'Done', 'Idle']);
  const flat = groupPanels(rows, 'priority');
  assert.deepEqual(names(flat), ['']);
  assert.deepEqual(keys(flat[0][1]), [...states].reverse());
  assert.deepEqual(flat[0][1].map(groupRank), [0, 0, 0, 1, 2, 2, 3, 4]);
  assert.deepEqual(keys(wallGroups(snapshot, 'priority', 'wait')[0][1]), ['sub_wait', 'rem_wait']);
  assert.deepEqual(keys(wallGroups(snapshot, 'priority', 'urgent', 'runner')[0][1]), ['blocked', 'unattended']);
  assert.deepEqual(wallGroups({ panels: [null, 0, false, []] }), []);
  assert.deepEqual(wallGroups(null), []);
});

test('Persona seats smiths and architects before plan owners while keeping peers together', () => {
  const roles = ['commander', 'general', 'arch', 'forgemaster', 'software-architect',
    'vectl-orchestrator', 'forgemaster', 'advisor'];
  const raw = roles.map((id, i) => ({
    panel_key: String(i), host_id: 'runner', display_state: i < 4 ? 'working' : 'error', meta: { persona: id },
  }));
  const { panels } = projectSnapshot({ hosts: [], panels: raw }, { persona, personas });
  const groups = groupPanels(panels, 'persona', personas.roleName);
  assert.deepEqual(groups.map(g => g[3]), ['forgemaster', 'software-architect', 'vectl-orchestrator', 'advisor', 'general']);
  assert.deepEqual(groups.map(g => keys(g[1])), [['6', '3'], ['4', '2'], ['5', '0'], ['7'], ['1']]);
  assert.deepEqual(wallGroups({ panels: [...panels].reverse() }, 'persona', 'all', '', personas.roleName), groups);
  assert.deepEqual(names(wallGroups({ panels: raw }, 'persona', 'working')), ['forgemaster', 'arch', 'commander', 'general']);
  assert.equal(groupPanels(panels, 'urgency')[0][0], 'Needs attention');
  assert.equal(groupPanels(panels, 'priority')[0][1][0].panel_key, '5');
});

test('Canonical portrait aliases share one group and seating boundary while unknown roles stay distinct', () => {
  const roles = ['engineer', 'software-engineer', 'commander', 'architect', 'arch', 'custom-a', 'custom-b'];
  const { panels } = projectSnapshot({ hosts: [], panels: roles.map((id) => ({
    panel_key: id, host_id: 'runner', display_state: 'working', meta: { persona: id },
  })) }, { persona, personas });
  const groups = groupPanels(panels, 'persona', personas.roleName);
  assert.deepEqual(names(groups), ['Architect', 'Orchestrator', 'custom-a', 'custom-b', 'Software engineer']);
  const byId = (id) => panels.find((p) => p.panel_key === id);
  assert.equal(groupId(byId('engineer')), groupId(byId('software-engineer')));
  assert.equal(groupId(byId('architect')), groupId(byId('arch')));
  assert.notEqual(groupId(byId('custom-a')), groupId(byId('custom-b')));
  const unknown = groupPanels(panels.filter((p) => p.portraitId === 'unassigned'), 'persona', () => 'Specialist');
  assert.deepEqual(names(unknown), ['Specialist · custom-a', 'Specialist · custom-b']);
  const owner = byId('commander'), close = byId('arch'), peer = byId('architect');
  const team = workshopOrder([owner, close, peer], null, [{ owner, observers: [peer] }], 3);
  assert.deepEqual(team, [owner, peer, close]);
});

test('Mission captions use the shortest distinct checkout suffix, applying TV filters before grouping', () => {
  const active = panel('active', 'Service', {}, { cwd: '/src/stable/work/service', display_state: 'working' });
  const idle = { ...active, panel_key: 'idle', display_state: 'idle', age_sec: 10000 };
  const next = { ...active, panel_key: 'next', cwd: '/src/next/work/service' };
  const remote = { ...active, panel_key: 'remote', host_id: 'buildbox' };
  const panels = [idle, next, active, remote];
  const groups = wallGroups({ panels }, 'mission');
  assert.deepEqual(names(groups), ['service · buildbox', 'service · workstation · next/work/service',
    'service · workstation · stable/work/service']);
  assert.deepEqual(groups, groupPanels([...panels].reverse(), 'mission'));
  assert.deepEqual(keys(groups[2][1]), ['active', 'idle']);
  const filtered = wallGroups({ panels }, 'mission', 'idle', 'workstation');
  assert.deepEqual(names(filtered), ['service']);
  assert.equal(filtered[0][2], groups[2][2]);
  assert.deepEqual(filtered[0][1], [idle]);
  assert.deepEqual(names(wallGroups({ panels }, 'mission', 'all', 'buildbox')), ['service']);
});

test('Missing checkout metadata never joins a different repo, data source or unidentified panel', () => {
  const a = panel('a', 'Release', {}, { cwd: '' });
  const b = { ...a, panel_key: 'b', repo_name: 'docs' };
  const c = { ...a, panel_key: 'c', cwd: 'Release' };
  const d = { ...a, panel_key: 'd', plan: null };
  const e = { ...d, panel_key: 'e' };
  const groups = groupPanels([a, b, c, d, e, { ...a, panel_key: 'f' }], 'mission');
  assert.equal(groups.length, 5);
  assert.equal(new Set(names(groups)).size, 5);
  assert.deepEqual(keys(groups.find((g) => g[2] === groupId(a, 'mission'))[1]), ['a', 'f']);
  assert.deepEqual(names(groupPanels([{}], 'mission')), ['Unknown repo']);
  assert.deepEqual(names(groupPanels([{}], 'session')), ['Unknown host · Unknown session']);
  assert.deepEqual(names(groupPanels([{}], 'persona')), ['Agent']);
});

test('Repeated session names distinguish host, label-only rows and zero-valued IDs', () => {
  const a = panel('a', null, {}, { session_label: 'Shared', session_id: 0 });
  const b = { ...a, panel_key: 'b', session_id: 'Shared' };
  const c = { ...a, panel_key: 'c', session_id: null };
  const d = { ...a, panel_key: 'd', host_id: 'runner' };
  const groups = groupPanels([d, c, b, a], 'session');
  assert.equal(groups.length, 4);
  assert.equal(new Set(names(groups)).size, 4);
  assert.deepEqual(groupPanels([a, b, c, d], 'session'), groups);
  assert.equal(groupId({ ...a, session_label: 'Renamed' }, 'session'), groupId(a, 'session'));
});

test('Resting depends on current work and responsibility, never an elapsed-time cutoff', () => {
  const idle = { display_state: 'idle', age_sec: 0 };
  assert.equal(isResting(idle), true);
  assert.equal(isResting({ display_state: 'idle' }), true);
  assert.equal(isResting(idle, 1), false);
  for (const exception of [
    { display_state: 'done' }, { display_state: 'working' }, { stale: true }, { running: true },
    { meta: { rem: 1 } }, { meta: { sub: 1 } }, { meta: { tool: 'read' } },
    { detail: { in_flight: [{}] } }, { detail: { subagents: [{}] } }, { subagents: [{}] },
  ]) assert.equal(isResting({ ...idle, age_sec: 4000, ...exception }), false, JSON.stringify(exception));
  for (const plan of [{ complete: false }, { active }, { pipeline: [{ status: 'pending' }] }]) {
    assert.equal(isResting({ ...idle, plan }, 0, true), false);
    assert.equal(isResting({ ...idle, plan }, 0, false), true);
  }
  assert.equal(isResting({ ...idle, plan: { complete: true } }, 0, true), true);
});

test('A host named all is still individually selectable', () => {
  const snapshot = {panels: [{ host_id: 'all' }, { host_id: 'runner' }]};
  assert.equal(wallGroups(snapshot, 'host').length, 2);
  assert.deepEqual(wallGroups(snapshot, 'host', 'all', 'all').map(g => g[0]), ['all']);
});

test('Host groups follow fleet order when the roster is filtered', () => {
  const hosts = [{ host_id: 'runner' }, { host_id: 'buildbox' }];
  const panels = [
    { host_id: 'buildbox', panel_key: 'build', display_state: 'working' },
    { host_id: 'runner', panel_key: 'run', display_state: 'working' },
    { host_id: 'runner', panel_key: 'wait', display_state: 'sub_wait' },
  ];
  assert.deepEqual(names(groupPanels(panels, 'host', undefined, hosts)), ['runner', 'buildbox']);
  assert.deepEqual(names(wallGroups({ hosts, panels }, 'host', 'working')), ['runner', 'buildbox']);
});
