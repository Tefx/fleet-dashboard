import assert from 'node:assert/strict';
import test from 'node:test';
import { personaArchetype, personaBadge, personaCallsign, personaIcon, SPRITE_ARCHETYPES } from '../src/core/persona.mjs';

const roles = [
  ['orchestrator', 'commander'], ['vectl-planner', 'architect'], ['senior-engineer', 'forgemaster'],
  ['executor', 'crab'], ['pathway-auditor', 'detective'], ['software-engineer', 'engineer'],
];

test('persona roles and direct archetype names cover the six distinct sprite families', () => {
  assert.deepEqual(SPRITE_ARCHETYPES, roles.map(([, archetype]) => archetype));
  for (const [role, archetype] of roles) {
    assert.equal(personaArchetype(role), archetype);
    assert.equal(personaArchetype(archetype), archetype);
    assert.equal(personaIcon(role), personaIcon(archetype));
    assert.equal(personaBadge(role, 'alice').archetype, archetype);
  }
  assert.equal(new Set(roles.map(([role]) => personaIcon(role))).size, 6);
});

test('callsigns repeat by identity and unknown or absent persona IDs degrade to engineer', () => {
  const station = '["workstation","alice"]';
  const buildbox = '["buildbox","alice"]';
  for (const input of [undefined, null, '', 'unknown-role']) {
    assert.deepEqual(personaBadge(input, station), personaBadge('engineer', station));
  }
  const badge = personaBadge('orchestrator', station);
  assert.deepEqual(badge, { archetype: 'commander', icon: personaIcon('orchestrator'),
    callsign: personaCallsign('orchestrator', station) });
  assert.match(badge.callsign, /^Commander-[0-9]{3}$/);
  assert.equal(personaCallsign('commander', station), badge.callsign);
  assert.notEqual(personaCallsign('orchestrator', buildbox), badge.callsign);
});
