import assert from 'node:assert/strict';
import test from 'node:test';
import { assignAgentCallsigns, CALLSIGN_POOLS, personaArchetype, personaBadge, personaCallsign,
  personaIcon, personaRoleClass, SPRITE_ARCHETYPES, toRoman } from '../src/core/persona.mjs';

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

test('FNV-1a uses project affinity and selects from all role pools', () => {
  assert.equal(personaCallsign('ORCHESTRATOR', ' Alice '), 'Augustus');
  assert.equal(personaCallsign('orchestrator', 'buildbox'), 'Scipio');
  for (const [role, pool] of Object.entries({ orchestrator: 'orchestrator', 'vectl-planner': 'architect',
    forgemaster: 'forgemaster', executor: 'rust', 'gate-reviewer': 'auditor', 'software-engineer': 'python',
    'frontend-engineer': 'typescript', 'devops-engineer': 'infra', 'senior-engineer': 'senior', advisor: 'advisory',
    engineer: 'fallback' })) {
    assert.ok(CALLSIGN_POOLS[pool].includes(personaCallsign(role, 'workstation')), role);
  }
  assert.deepEqual([1, 2, 3, 4, 9, 49, 1994].map(toRoman), ['I', 'II', 'III', 'IV', 'IX', 'XLIX', 'MCMXCIV']);
  assert.deepEqual([0, -1, Infinity].map(toRoman), ['', '', '']);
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
  assert.equal(personaCallsign('orchestrator', 'beacon'), 'Augustus', 'fixtures collide before pool probing');
  const forward = assignAgentCallsigns(roster.map((panel) => ({ ...panel })));
  const backward = assignAgentCallsigns(roster.map((panel) => ({ ...panel })).reverse()).reverse();
  assert.deepEqual(forward, backward);
  assert.deepEqual(forward.slice(0, 6).map(({ callsign }) => callsign),
    ['Augustus IV', 'Augustus III', 'Augustus II', 'Augustus I', 'Cassian', undefined]);
  assert.equal(forward[6].callsign, personaCallsign(undefined, 'workspace'));
});
