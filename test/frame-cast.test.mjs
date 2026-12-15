import assert from 'node:assert/strict';
import test from 'node:test';
import { assignAgentCallsigns, CALLSIGN_POOLS, personaCallsign } from '../src/core/persona.mjs';
import { composition, framePortrait, placeArtisan } from '../web/frame-cast.mjs';
import { portraits } from '../web/personas.mjs';

const names = [
  'Cyrus', 'Nzinga', 'Augustus', 'Zhou Yu', 'Daedalus',
  'Kagu', 'Imhotep', 'Pixel', 'Ada', 'Holmes',
  'Zephyr', 'Ptolemy', 'Artemisia', 'Ferrum', 'Atlas',
  'Wang Zhenyi', 'Volta', 'Eliot', 'Prism', 'Portia',
  'Huang Daopo', 'Vitruvius', 'Cassandra', 'Justitia', 'Altair',
  'Euclid', 'Octavia', 'Hopper', 'Archimedes', 'Leonidas',
  'Vaelor', 'Sylva', 'Nyra', 'Brakk', 'Tink',
  'Sira', 'Cairn', 'Solenne', 'Pyrro', 'Glint',
];

test('Frame art follows a callsign across sort, filter, session suffix and pose changes', () => {
  const panels = names.map((callsign, portraitVariant) => ({ callsign, portraitVariant }));
  for (const panel of panels.reverse()) {
    const expected = names.indexOf(panel.callsign);
    assert.equal(framePortrait(panel), expected);
    const ordinal = ' ' + panel.callsign.toUpperCase() + ' XIV ';
    assert.equal(framePortrait({ ...panel, callsign: ordinal, portraitVariant: 0, state: 'idle' }), expected);
  }
  assert.equal(framePortrait({ callsign: 'Grace Hopper' }), 27);
  assert.equal(framePortrait({ callsign: 'Ziyu' }), 3);
});

test('Unknown names use the exact profession, including a delegated persona or sparse panel', () => {
  const fallback = id => framePortrait({ callsign: 'Custom', meta: { persona: id } });
  const roles = portraits.map(({ id }) => fallback(id));
  assert.equal(new Set(roles).size, portraits.length);
  assert.equal(fallback('orchestrator -> SENIOR-ENGINEER.md'), 15);
  assert.equal(framePortrait({ persona: 'commander' }), 0);
  assert.equal(framePortrait({ portraitId: 'uiux-auditor' }), 18);
  assert.equal(framePortrait({ callsign: '__proto__', persona: 'tester' }), 22);
  assert.equal(fallback('vectl-orchestrator -> roles/software-architect.md'), 4);
  assert.equal(fallback('roles\\architect.md'), 4);
  assert.equal(framePortrait(null), 24);
  assert.equal(framePortrait({ callsign: 3, meta: { persona: {} } }), 24);
});

test('Working poses compose by identity across repeats and any seat order, never by default fallback', () => {
  const crew = ['orchestrator', 'orchestrator', 'architect', 'architect', 'forgemaster', 'general']
    .map((persona, i) => ({ persona, block_id: 'agent-' + i, repo_name: 'service' }));
  assignAgentCallsigns(crew);
  assert.deepEqual(crew.map(framePortrait), [0, 1, 4, 35, 5, 24]);
  for (let n = 1; n <= 5; n++) {
    assert.equal(composition(crew.slice(0, n)), 'atelier');
    assert.equal(composition(crew.slice(0, n).reverse()), 'atelier');
  }
  assert.equal(composition([crew[2], crew[0], crew[4]]), 'guild');
  assert.equal(composition([crew[5], { ...crew[5], callsign: 'Altair II' }]), 'atelier');
  assert.equal(composition(crew), '');
  for (const guest of [null, { human: true, persona: 'general' }, { kind: 'shell', persona: 'general' },
    { persona: 'unknown' }, { persona: 'tester' }, { persona: 'architect', callsign: 'Euclid' }]) {
    assert.equal(composition([crew[0], guest]), '');
  }
});

test('A mixed scroll uses working poses only for supported artists and updates their facing', () => {
  const facing = new Set();
  const style = new Map();
  const figure = { dataset: {}, style: { setProperty: (key, value) => style.set(key, value) },
    classList: { toggle: (key, enabled) => enabled ? facing.add(key) : facing.delete(key) } };
  assert.equal(placeArtisan(figure, 25, 1, 8), false);
  assert.equal(figure.dataset.artist, undefined);
  assert.equal(placeArtisan(figure, 4, 0, 8), true);
  assert.equal(figure.dataset.artist, '4');
  assert.equal(style.get('--artisan'), 'var(--frame-builders)');
  assert.equal(facing.has('turned'), true);
  assert.equal(placeArtisan(figure, 4, 7, 8), true);
  assert.equal(facing.has('turned'), false);
});

test('All named pools have explicit portraits and the hub chooses role-compatible identities', () => {
  const allowed = {
    orchestrator: [0, 1, 2, 3, 26, 29, 30], architect: [4, 6, 12, 25, 31, 35], forgemaster: [5, 38], rust: [13, 33],
    auditor: [9, 17, 18, 19, 21, 22, 23, 36, 37], python: [8, 32], typescript: [7, 39], infra: [10, 14, 34],
    senior: [15, 16, 20, 27], advisory: [11], fallback: [24],
  };
  for (const [pool, entries] of Object.entries(CALLSIGN_POOLS)) {
    for (const callsign of entries) {
      assert.ok(allowed[pool].includes(framePortrait({ callsign, persona: pool === 'fallback' ? 'tester' : 'general' })), callsign);
    }
  }
  const multiple = {
    'vectl-orchestrator': [0, 1], 'vectl-planner': [6, 31], 'software-architect': [4, 35],
    'senior-engineer': [15, 20, 27], forgemaster: [5], executor: [13, 33], 'software-engineer': [8, 32],
    'frontend-engineer': [7, 39], 'embedded-firmware-engineer': [14, 34], 'structural-auditor': [21, 36],
    'integration-verifier': [19, 37],
  };
  for (const { id } of portraits) {
    const compatible = multiple[id] || [framePortrait({ persona: id })];
    const fleet = assignAgentCallsigns(Array.from('abcdefghijklmnopqrstuvwxyz', repo_name => ({ repo_name, persona: id })));
    assert.equal(new Set(fleet.map(p => p.callsign)).size, fleet.length, id);
    assert.deepEqual(new Set(fleet.map(framePortrait)), new Set(compatible), id);
    const peers = assignAgentCallsigns(compatible.map((_, i) => ({ persona: id, repo_name: 'sample-' + i })));
    assert.equal(new Set(peers.map(framePortrait)).size, compatible.length, id + ' should prefer unused characters');
    for (const panel of fleet) {
      assert.ok(compatible.includes(framePortrait({ callsign: panel.callsign })), id + ' ' + panel.callsign);
      const base = personaCallsign(id, panel.repo_name);
      assert.ok(compatible.includes(framePortrait({ callsign: base })), id + ' ' + base);
    }
  }
});

test('Independent plans keep distinct commander portraits and reserve configured names first', () => {
  const panel = repo_name => ({ repo_name, meta: { persona: 'vectl-orchestrator' } });
  const projects = ['cito', 'nunc', 'agent', 'fleet', 'platform', 'ledger', 'workstation'];
  const cast = entries => assignAgentCallsigns(entries.map(panel)).map(framePortrait);
  assert.deepEqual(cast(projects), [1, 0, 0, 0, 1, 1, 0]);
  assert.deepEqual(cast(projects.slice().reverse()).reverse(), cast(projects));
  const collisions = ['agent', 'alice', 'beacon', 'buildbox', 'cito', 'nunc'];
  const addresses = cast(collisions);
  assert.deepEqual(new Set(addresses), new Set([0, 1]));
  assert.equal(addresses[4], 0, 'reuse both silhouettes in a large inventory');
  const labels = { first: '  Cyrus III  ', second: 'Private label' };
  const roster = assignAgentCallsigns([panel('cito'), panel('first'), panel('second')], labels);
  assert.deepEqual(roster.slice(1).map(p => p.callsign), Object.values(labels));
  assert.notEqual(framePortrait(roster[0]), 0);
  assert.equal(framePortrait(roster[1]), 0);
});

test('Fantasy members appear as first choices without manual labels or crowded groups', () => {
  const pairs = [
    ['vectl-orchestrator', 'workstation'], ['vectl-planner', 'fleet'], ['software-engineer', 'fleet'],
    ['executor', 'workstation'], ['embedded-firmware-engineer', 'workstation'], ['software-architect', 'service'],
    ['structural-auditor', 'core'], ['integration-verifier', 'workstation'], ['forgemaster', 'fleet'],
    ['frontend-engineer', 'workstation'],
  ];
  const roster = pairs.map(([persona, repo_name]) => ({ persona, repo_name }));
  assert.deepEqual(assignAgentCallsigns(roster).map(p => p.callsign), [0, 31, 32, 33, 34, 4, 36, 37, 5, 39].map(i => names[i]));
  assert.equal(personaCallsign('software-architect', 'delivery'), 'Daedalus');
  assert.equal(personaCallsign('forgemaster', 'agent'), 'Kagu');
  for (const [project, expected] of [['service', 'Serpens'], ['release-checks', 'Ophidia'], ['project-alpha', 'Pythia']]) {
    const sessions = ['archive-0', 'buildbox-4', 'runner-4', project].map(repo_name => ({ persona: 'software-engineer', repo_name }));
    assert.equal(assignAgentCallsigns(sessions)[3].callsign, expected);
  }
});
