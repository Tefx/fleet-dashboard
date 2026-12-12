import assert from 'node:assert/strict';
import test from 'node:test';
import { assignAgentCallsigns, CALLSIGN_POOLS, formatRoleLabel, personaArchetype, personaBadge, personaCallsign,
  personaIcon, personaMonogram, personaRoleClass, SPRITE_ARCHETYPES, toRoman } from '../src/core/persona.mjs';

const roles = [
  ['orchestrator', 'commander'], ['vectl-planner', 'architect'], ['senior-engineer', 'forgemaster'],
  ['executor', 'crab'], ['pathway-auditor', 'detective'], ['software-engineer', 'engineer'],
];

test('persona roles and direct archetype names cover the six distinct sprite families', () => {
  assert.deepEqual(SPRITE_ARCHETYPES, roles.map(([, archetype]) => archetype));
  for (const [role, archetype] of roles) {
    assert.equal(personaArchetype(role), archetype);
    assert.equal(personaArchetype(archetype), archetype);
    assert.equal(personaIcon(role), personaBadge(role).icon);
    assert.equal(personaBadge(role).archetype, archetype);
  }
  assert.equal(new Set(roles.map(([role]) => personaIcon(role))).size, 6);
});

test('persona role classes follow the shared strategy across role families', () => {
  for (const [expected, personas] of [
    ['orchestrator', ['orchestrator', 'commander', ' Vectl-Orchestrator ']],
    ['advisor', ['architect', 'planner', 'vectl-planner', 'auditor', 'reviewer', 'verifier',
      'uiux', 'uiux-designer', 'advisor', 'gate-reviewer', 'pathway-auditor']],
    ['engineer', ['software-engineer', 'frontend-engineer', 'executor', 'forgemaster', 'devops-engineer',
      'senior-engineer', null, undefined, 'unknown']],
  ]) {
    for (const persona of personas) assert.equal(personaRoleClass(persona), expected, String(persona));
  }
});

test('geometry, role class and short labels share precedence across the web role families', () => {
  for (const [id, role, sprite, glyph, short] of [
    ['vectl-orchestrator-architect', 'orchestrator', 'commander', '◈', 'orch'],
    ['forgemaster', 'engineer', 'forgemaster', '❖', 'forge'],
    ['vectl-planner', 'advisor', 'architect', '△', 'plan'],
    ['arch', 'advisor', 'architect', '△', 'arch'],
    ['build-arc', 'advisor', 'architect', '△', 'arch'],
    ['rust-executor', 'engineer', 'crab', '⬡', 'exec'],
    ['rust-engineer', 'engineer', 'crab', '⬡', 'rust'],
    ['uiux-auditor', 'advisor', 'architect', '△', 'uiux'],
    ['gate-reviewer', 'advisor', 'detective', '⌖', 'rev'],
    ['integration-verifier', 'advisor', 'detective', '⌖', 'verif'],
    ['pathway-auditor', 'advisor', 'detective', '⌖', 'audit'],
    ['uiux-designer', 'advisor', 'architect', '△', 'uiux'],
    ['software-engineer', 'engineer', 'engineer', 'λ', 'eng'],
    ['archimedes', 'engineer', 'engineer', 'λ', 'py'],
    ['frontend-engineer', 'engineer', 'engineer', '◇', 'fe'],
    ['embedded-firmware-engineer', 'engineer', 'engineer', '≡', 'emb'],
    ['infra', 'engineer', 'engineer', '≡', 'ops'],
    ['devops-engineer', 'engineer', 'engineer', '≡', 'ops'],
    ['principal-engineer', 'engineer', 'forgemaster', '❖', 'prin'],
    ['senior-engineer', 'engineer', 'forgemaster', '❖', 'sr-eng'],
    ['advisory', 'advisor', 'architect', '△', 'arch'],
    ['proxy', 'advisor', 'detective', '⌖', 'proxy'],
    ['event-gateway', 'advisor', 'detective', '⌖', 'proxy'],
    ['task-relay', 'advisor', 'detective', '⌖', 'proxy'],
    ['general', 'engineer', 'engineer', 'λ', 'eng'],
  ]) {
    const input = ` ${id.toUpperCase()} `;
    assert.deepEqual([personaRoleClass(input), personaArchetype(input), personaMonogram(input), formatRoleLabel(input, ' Atlas ')],
      [role, sprite, glyph, `${glyph} ${short} · Atlas`], id);
    assert.equal(formatRoleLabel(input, null, false), `${glyph} ${id.toUpperCase()}`);
  }
  assert.equal(formatRoleLabel(null), 'λ eng');
  assert.equal(personaIcon('proxy'), '📡');
  assert.ok(CALLSIGN_POOLS.auditor.includes(personaCallsign('proxy', 'workstation')));
});

test('role badges carry compact labels without a callsign unless a project is supplied', () => {
  assert.deepEqual(personaBadge('structural-auditor', 'alice'), {
    archetype: 'detective', icon: '🔍', label: '🔍 structural-auditor', short: '🔍struct-aud', callsign: 'Argus',
  });
  assert.deepEqual(personaBadge('vectl-orchestrator'), {
    archetype: 'commander', icon: '👑', label: '👑 vectl-orchestrator', short: '👑orchestrator',
  });
  for (const input of [undefined, null, '', 'unknown-role', 42]) {
    assert.equal(personaBadge(input).archetype, 'engineer');
    assert.ok(CALLSIGN_POOLS.fallback.includes(personaCallsign(input, 'alice')));
  }
});

test('primary roles keep a familiar first face and reuse their short lists across projects', () => {
  for (const [persona, first, second] of [
    ['vectl-orchestrator', 'Cyrus', 'Nzinga'], ['orchestrator', 'Cyrus', 'Nzinga'],
    ['software-architect', 'Daedalus', 'Sira'], ['architect', 'Daedalus', 'Sira'],
    ['forgemaster', 'Kagu'], ['general', 'Altair'],
  ]) {
    const projects = ['alice', 'buildbox', 'fleet', 'nunc', 'service'];
    const names = (list) => assignAgentCallsigns(list.map(repo_name => ({ persona, repo_name })))
      .map(panel => panel.callsign);
    for (const repo of projects) {
      assert.equal(personaCallsign(' ' + persona.toUpperCase() + ' ', repo), first);
      assert.deepEqual(names([repo]), [first]);
    }
    const expected = second
      ? [first, second, first + ' I', second + ' I', first + ' II']
      : [first, first + ' I', first + ' II', first + ' III', first + ' IV'];
    assert.deepEqual(names(projects), expected);
    assert.deepEqual(names(projects.reverse()).reverse(), expected);
  }
});

test('explicit callsigns take precedence over primary defaults, then other roles use free names', () => {
  const roster = [
    { persona: 'agent', repo_name: 'alice' },
    { persona: 'general', repo_name: 'buildbox' },
    { persona: 'architect', repo_name: 'core' },
    { persona: 'software-architect', repo_name: 'frontend' },
    { persona: 'forgemaster', repo_name: 'forge' },
    { persona: 'orchestrator', repo_name: 'ops' },
    { persona: 'vectl-orchestrator', repo_name: 'release' },
  ];
  const labels = { core: ' Daedalus III ', forge: 'Pyrro', ops: 'cyRUS' };
  const list = assignAgentCallsigns(roster, labels).map(panel => panel.callsign);
  assert.deepEqual(list.slice(1), ['Altair', labels.core, 'Sira', 'Pyrro', labels.ops, 'Nzinga']);
  assert.equal(new Set(list).size, list.length);
});

test('concurrent primary sessions use both faces even inside one project and honor delegated filenames', () => {
  for (const [persona, first, second] of [
    ['vectl-orchestrator', 'Cyrus', 'Nzinga'], ['software-architect', 'Daedalus', 'Sira'],
  ]) {
    const roster = ['e', 'a', 'd', 'b', 'c'].map(block_id => ({
      block_id, repo_name: 'service', persona: block_id === 'a'
        ? 'agent -> roles/' + persona.toUpperCase() + '.md' : persona.split('-')[1],
    }));
    assert.deepEqual(assignAgentCallsigns(roster).map(p => p.callsign),
      [first + ' II', first, second + ' I', second, first + ' I']);
    const fixed = { e: first, c: second + ' I' };
    assert.deepEqual(assignAgentCallsigns(roster, fixed).map(p => p.callsign),
      [first, first + ' I', first + ' II', second, second + ' I']);
  }
  assert.equal(personaCallsign('roles\\forgemaster.md'), 'Kagu');
  assert.equal(personaCallsign('agent -> general.md'), 'Altair');
});

test('other personas and legacy aliases retain FNV-1a project affinity', () => {
  assert.equal(personaCallsign('COMMANDER', ' Alice '), 'Augustus');
  assert.equal(personaCallsign('arch', 'service'), 'Sira');
  assert.equal(personaCallsign('planner', 'fleet'), 'Imhotep');
  assert.equal(personaCallsign('senior-engineer', 'workstation'), 'Wang Zhenyi');
  for (const [role, pool] of Object.entries({ orchestrator: 'orchestrator', 'vectl-planner': 'architect',
    forgemaster: 'forgemaster', executor: 'rust', 'gate-reviewer': 'auditor', 'software-engineer': 'python',
    'frontend-engineer': 'typescript', 'devops-engineer': 'infra', 'senior-engineer': 'senior', advisor: 'advisory',
    engineer: 'fallback' })) {
    assert.ok(CALLSIGN_POOLS[pool].includes(personaCallsign(role, 'workstation')), role);
  }
  assert.deepEqual([1, 2, 3, 4, 9, 49, 1994].map(toRoman), ['I', 'II', 'III', 'IV', 'IX', 'XLIX', 'MCMXCIV']);
  assert.deepEqual([0, -1, Infinity].map(toRoman), ['', '', '']);
});

test('the active role supplies the portrait and badge while the orchestrator retains its plan', () => {
  const delegated = 'vectl-orchestrator -> roles/software-architect.md';
  assert.equal(personaRoleClass(delegated), 'orchestrator');
  assert.equal(personaArchetype(delegated), 'architect');
  assert.equal(personaCallsign(delegated), 'Daedalus');
  assert.equal(personaIcon(delegated), '📐');
  assert.equal(personaMonogram(delegated), '△');
  assert.equal(formatRoleLabel(delegated), '△ arch');
  assert.equal(personaBadge(delegated).short, personaBadge('software-architect').short);
});

test('sparse snapshots reserve existing labels and sort missing names by stable panel key', () => {
  const rows = [
    { panel_key: 'a', callsign: 'Cyrus' }, { panel_key: 'b', callsign: 'Cyrus' },
    { panel_key: 'd', callsign: ' ' }, { panel_key: 'c' },
    { panel_key: 'e', callsign: '  Cyrus I  ' },
  ];
  const names = (entries) => assignAgentCallsigns(
    entries.map(row => ({ ...row, host_id: 'workstation', meta: { persona: 'orchestrator' } })),
    null, { preserveExisting: true },
  ).map(p => p.callsign);
  const expected = ['Cyrus', 'Cyrus', 'Nzinga I', 'Nzinga', '  Cyrus I  '];
  assert.deepEqual(names(rows), expected);
  assert.deepEqual(names(rows.reverse()).reverse(), expected);
});

test('fleet callsigns resolve collisions and number instances by block, host then session', () => {
  const role = { meta: { persona: 'orchestrator' }, repo_name: 'alice' };
  const roster = [
    { ...role, block_id: 'b', host_id: 'buildbox' },
    { ...role, block_id: 'a', host_id: 'workstation', session_id: 'bob' },
    { ...role, block_id: 'a', host_id: 'workstation', session_id: 'alice' },
    { ...role, block_id: 'a', host_id: 'buildbox', session_id: 'bob' },
    { ...role, repo_name: 'beacon' },
    { ...role, kind: 'shell' },
    { meta: { persona: {} }, repo_name: 5, title: {}, block_id: 0, host_id: [], session_id: 7 },
  ];
  const forward = assignAgentCallsigns(roster.map((panel) => ({ ...panel })));
  const backward = assignAgentCallsigns(roster.map((panel) => ({ ...panel })).reverse()).reverse();
  assert.deepEqual(forward, backward);
  assert.deepEqual(forward.slice(0, 6).map(({ callsign }) => callsign),
    ['Nzinga I', 'Cyrus I', 'Nzinga', 'Cyrus', 'Cyrus II', undefined]);
  assert.equal(forward[6].callsign, personaCallsign(undefined, 'workspace'));
  const forge = assignAgentCallsigns(roster.slice(0, 5).map(panel => ({ ...panel, persona: 'forgemaster' })));
  assert.deepEqual(forge.map(panel => panel.callsign), ['Kagu IV', 'Kagu III', 'Kagu II', 'Kagu I', 'Kagu V']);
});

test('custom callsigns use exact own keys in block, window, repository order', () => {
  const roster = [
    { block_id: 'block', window_label: 'Work Bench', repo_name: 'service' },
    { block_id: 'empty', window_label: 'Work Bench', repo_name: 'service' },
    { block_id: 'Block', window_label: 'work bench', repo_name: 'service' },
    { block_id: 'constructor', repo_name: 'Service' },
    { block_id: ' block', window_label: ' Work Bench', repo_name: ' service' },
    { block_id: 5, window_label: 'blank' },
    { block_id: 'block', kind: 'shell' },
  ];
  const assign = (names) => assignAgentCallsigns(roster.map((p) => ({ ...p })), names).map(({ callsign }) => callsign);
  const fallback = assign();
  const names = { block: 'Beacon', 'Work Bench': 'Relay', service: 'Harbor', empty: '', blank: ' ', 5: 'Wrong' };
  const expected = ['Beacon', 'Relay', 'Harbor', ...fallback.slice(3)];
  assert.deepEqual(assign(names), expected);
  assert.deepEqual(assign(Object.assign(Object.create(null), names)), expected);
  assert.deepEqual(assign(Object.create(names)), fallback);
  assert.deepEqual(assign(Object.assign([], names)), fallback);
});
