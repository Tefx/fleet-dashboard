/** @typedef {'commander'|'architect'|'forgemaster'|'crab'|'detective'|'engineer'} SpriteArchetype */

export const SPRITE_ARCHETYPES = Object.freeze([
  'commander', 'architect', 'forgemaster', 'crab', 'detective', 'engineer',
]);

/** @type {Map<string, SpriteArchetype>} */
const specialties = new Map([
  ['orchestrator', 'commander'], ['vectl-planner', 'architect'],
  ['software-architect', 'architect'], ['principal-engineer', 'forgemaster'],
  ['senior-engineer', 'forgemaster'], ['executor', 'crab'],
  ['pathway-auditor', 'detective'], ['structural-auditor', 'detective'],
  ['uiux-auditor', 'detective'], ['gate-reviewer', 'detective'],
  ['doc-reviewer', 'detective'], ['blind-tester', 'detective'],
  ['integration-verifier', 'detective'],
]);

const glyphs = Object.freeze({
  commander: '★', architect: '◇', forgemaster: '▲', crab: '✦', detective: '◉', engineer: '⚙',
});

/** @param {string|null} [persona] Larva persona ID. @returns {SpriteArchetype} */
export function personaArchetype(persona) {
  const id = typeof persona === 'string' ? persona.trim().toLowerCase() : '';
  return SPRITE_ARCHETYPES.includes(id) ? id : (specialties.get(id) ?? 'engineer');
}

/** @param {string|null} [persona] @returns {string} Plain, non-ANSI icon. */
export function personaIcon(persona) {
  return glyphs[personaArchetype(persona)];
}

function callsign(archetype, identity) {
  // FNV-1a over JS code units; not an identity key, just a repeatable label.
  let hash = 0x811c9dc5;
  for (let i = 0; i < identity.length; i++) {
    hash = Math.imul(hash ^ identity.charCodeAt(i), 0x01000193);
  }
  const suffix = ((hash >>> 0) % 1000).toString().padStart(3, '0');
  return `${archetype[0].toUpperCase()}${archetype.slice(1)}-${suffix}`;
}

/** @param {string|null} [persona] @param {string} [identity] Stable identity (e.g. panel_key). */
export function personaCallsign(persona, identity = '') {
  return callsign(personaArchetype(persona), identity);
}

/**
 * @param {string|null} [persona]
 * @param {string} [identity]
 * @returns {{archetype: SpriteArchetype, icon: string, callsign: string}}
 */
export function personaBadge(persona, identity = '') {
  const archetype = personaArchetype(persona);
  return { archetype, icon: glyphs[archetype], callsign: callsign(archetype, identity) };
}
