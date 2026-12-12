/** @typedef {'commander'|'architect'|'forgemaster'|'crab'|'detective'|'engineer'} SpriteArchetype */

export const SPRITE_ARCHETYPES = Object.freeze([
  'commander', 'architect', 'forgemaster', 'crab', 'detective', 'engineer',
]);

// Reserve a small, ordered cast for these exact personas. Other professions
// and aliases keep their existing project affinity and full name catalog.
const primary = new Map([
  ['orchestrator', ['Cyrus', 'Nzinga']], ['architect', ['Daedalus', 'Sira']],
  ['forgemaster', ['Kagu']], ['general', ['Altair']],
]);

// A shared sprite family can include several different professions. Keep
// their callsigns distinct so a planner cannot take a builder's identity.
const roles = {
  architect: ['Sira', 'Daedalus', 'Euclid'],
  planner: ['Sylva', 'Imhotep'],
  designer: ['Artemisia'],
  detective: ['Holmes', 'Dupin'],
  structural: ['Cairn', 'Vitruvius', 'Argus'],
  documents: ['Eliot', 'Marple'],
  usability: ['Prism'],
  verifier: ['Portia', 'Solenne'],
  tester: ['Cassandra', 'Sibyl'],
  gate: ['Justitia', 'Themis'],
  operations: ['Zephyr', 'Swift', 'Beacon', 'Relay', 'Harbor', 'Compass'],
  firmware: ['Tink', 'Atlas'],
  senior: ['Wang Zhenyi', 'Hopper', 'Huang Daopo'],
  principal: ['Volta', 'Turing'],
};

export const CALLSIGN_POOLS = Object.freeze({
  orchestrator: Object.freeze(['Aurelius', 'Augustus', 'Cassian', 'Cyrus', 'Hadrian', 'Leonidas', 'Vaelor', 'Octavia', 'Scipio', 'Tiberius', 'Zhou Yu', 'Nzinga']),
  architect: Object.freeze([...roles.architect, ...roles.planner, ...roles.designer]),
  forgemaster: Object.freeze(['Pyrro', 'Kagu']),
  rust: Object.freeze(['Ferrum', 'Brakk']),
  auditor: Object.freeze([...roles.detective, ...roles.structural, ...roles.documents, ...roles.usability,
    ...roles.verifier, ...roles.tester, ...roles.gate]),
  python: Object.freeze(['Pythia', 'Nyra', 'Ada', 'Serpens', 'Ophidia']),
  typescript: Object.freeze(['Glint', 'Pixel']),
  infra: Object.freeze([...roles.operations, ...roles.firmware]),
  senior: Object.freeze([...roles.senior, ...roles.principal]),
  advisory: Object.freeze(['Ptolemy', 'Socrates', 'Seneca', 'Pascal', 'Leibniz', 'Cicero', 'Sage', 'Mentor']),
  fallback: Object.freeze(['Nova', 'Orion', 'Lyra', 'Vega', 'Cygnus', 'Altair', 'Rigel', 'Sirius']),
});

const roman = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'],
  [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];

/** @param {number} n */
export function toRoman(n) {
  // Instance ordinals cannot exceed JavaScript's maximum array length.
  if (!Number.isSafeInteger(n) || n <= 0 || n > 0xffffffff) return '';
  let result = '';
  for (const [value, digit] of roman) {
    result += digit.repeat(Math.floor(n / value));
    n %= value;
  }
  return result;
}

const string = (value) => typeof value === 'string' ? value : '';

// Larva leases are reported as origin -> active. Artwork and callsigns
// follow the active role, even when it is a persona file path.
function activeRole(persona) {
  return string(persona).split('->').pop().trim().split(/[\\/]/).pop().replace(/\.md$/i, '') || 'agent';
}

function roleId(persona) {
  const id = activeRole(persona).toLowerCase();
  if (id === 'vectl-orchestrator') return 'orchestrator';
  if (id === 'software-architect') return 'architect';
  return id;
}

/** @typedef {'orchestrator'|'advisor'|'engineer'} RoleClass */
/** @typedef {[RegExp, keyof typeof CALLSIGN_POOLS, RoleClass, SpriteArchetype, string, string, string, string[]?]} RoleStrategy */

// First match wins. Pool, class, sprite, terminal icon and web labels share this precedence.
/** @type {RoleStrategy[]} */
const strategies = [
  [/orchestrator|^commander$/, 'orchestrator', 'orchestrator', 'commander', '👑', '◈', 'orch'],
  [/forgemaster/, 'forgemaster', 'engineer', 'forgemaster', '🔨', '❖', 'forge'],
  [/planner/, 'architect', 'advisor', 'architect', '📐', '△', 'plan', roles.planner],
  [/architect|-arc$|^arch$/, 'architect', 'advisor', 'architect', '📐', '△', 'arch', roles.architect],
  [/executor/, 'rust', 'engineer', 'crab', '🔧', '⬡', 'exec'],
  [/rust|^crab$/, 'rust', 'engineer', 'crab', '🦀', '⬡', 'rust'],
  [/^uiux-auditor$/, 'auditor', 'advisor', 'architect', '🎨', '△', 'uiux', roles.usability],
  [/^gate-reviewer$/, 'auditor', 'advisor', 'detective', '🔍', '⌖', 'rev', roles.gate],
  [/^doc-reviewer$/, 'auditor', 'advisor', 'detective', '🔍', '⌖', 'rev', roles.documents],
  [/reviewer/, 'auditor', 'advisor', 'detective', '🔍', '⌖', 'rev', roles.detective],
  [/verifier/, 'auditor', 'advisor', 'detective', '🔍', '⌖', 'verif', roles.verifier],
  [/^structural-auditor$/, 'auditor', 'advisor', 'detective', '🔍', '⌖', 'audit', roles.structural],
  [/tester/, 'auditor', 'advisor', 'detective', '🔍', '⌖', 'audit', roles.tester],
  [/auditor|arbiter|scorer|^detective$/, 'auditor', 'advisor', 'detective', '🔍', '⌖', 'audit', roles.detective],
  [/uiux/, 'architect', 'advisor', 'architect', '🎨', '△', 'uiux', roles.designer],
  [/^software-engineer$/, 'python', 'engineer', 'engineer', '🎧', 'λ', 'eng'],
  [/python|archimedes/, 'python', 'engineer', 'engineer', '🐍', 'λ', 'py'],
  [/node|typescript|frontend/, 'typescript', 'engineer', 'engineer', '🟩', '◇', 'fe'],
  [/embedded/, 'infra', 'engineer', 'engineer', '⚙', '≡', 'emb', roles.firmware],
  [/devops/, 'infra', 'engineer', 'engineer', '🚀', '≡', 'ops', roles.operations],
  [/golang|ios|homeassistant|^infra$/, 'infra', 'engineer', 'engineer', '⚙', '≡', 'ops', roles.operations],
  [/principal/, 'senior', 'engineer', 'forgemaster', '🔨', '❖', 'prin', roles.principal],
  [/senior/, 'senior', 'engineer', 'forgemaster', '🔨', '❖', 'sr-eng', roles.senior],
  [/advisor|advisory|turing|cofounder|se-expert|guide/, 'advisory', 'advisor', 'architect', '💡', '△', 'arch'],
  [/proxy|gateway|relay/, 'auditor', 'advisor', 'detective', '📡', '⌖', 'proxy', roles.detective],
  [/(?:)/, 'fallback', 'engineer', 'engineer', '🎧', 'λ', 'eng'],
];

function strategy(id) {
  return strategies.find(([matches]) => matches.test(id));
}

function callsignPool(id) {
  if (id === 'archimedes') return ['Archimedes'];
  if (id === 'turing') return ['Turing'];
  const match = strategy(id);
  return match[7] || CALLSIGN_POOLS[match[1]];
}

/** @param {string|null} [persona] @returns {RoleClass} */
export function personaRoleClass(persona) {
  // Ownership and wait-state precedence still apply to the full lease.
  return strategy(string(persona).trim().toLowerCase() || 'agent')[2];
}

/** @param {string|null} [persona] Larva persona ID. @returns {SpriteArchetype} */
export function personaArchetype(persona) {
  return strategy(roleId(persona))[3];
}

/** @param {string|null} [persona] @returns {string} Plain, non-ANSI icon. */
export function personaIcon(persona) {
  return strategy(roleId(persona))[4];
}

/** @param {string|null} [persona] */
export function personaMonogram(persona) {
  return strategy(roleId(persona))[5];
}

/** @param {string|null} [persona] @param {string|null} [callsign] */
export function formatRoleLabel(persona, callsign, short = true) {
  const name = string(persona).trim();
  const [, , , , , monogram, abbreviation] = strategy(roleId(name));
  const suffix = string(callsign).trim();
  return `${monogram} ${short || !name ? abbreviation : name}${suffix ? ` · ${suffix}` : ''}`;
}

function poolCallsign(project, id, pool) {
  if (pool.length === 1) return pool[0];
  // Match the HUD's FNV-1a over JS code units (a label, not an identity key).
  const key = `${project}::${id}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 0x01000193);
  const initial = /[a-z]/.exec(project)?.[0];
  const affinity = pool.filter((name) => name[0].toLowerCase() === initial);
  const options = affinity.length ? affinity : pool;
  return options[(hash >>> 0) % options.length];
}

/** @param {string|null} [persona] @param {string} [identity] Stable project or panel identity. */
export function personaCallsign(persona, identity = '') {
  const id = roleId(persona);
  if (primary.has(id)) return primary.get(id)[0];
  return poolCallsign(string(identity).trim().toLowerCase() || 'workspace', id, callsignPool(id));
}

const roleAbbreviations = { integration: 'int', structural: 'struct', software: 'sw', frontend: 'fe', principal: 'princ',
  engineer: 'eng', architect: 'arch', orchestrator: 'orch', verifier: 'verif', auditor: 'aud', reviewer: 'rev' };
const abbreviatedRole = new RegExp(`\\b(${Object.keys(roleAbbreviations).join('|')})\\b`, 'gi');

/** @param {string|null} [persona] @param {string} [identity] */
export function personaBadge(persona, identity) {
  const role = string(persona).trim() || 'agent';
  const [, , , archetype, icon] = strategy(roleId(role));
  const base = activeRole(role).replace(/^vectl-/i, '');
  const short = base.length <= 12 ? base : base.replace(/\bembedded-firmware\b/gi, 'emb-fw')
    .replace(abbreviatedRole, (name) => roleAbbreviations[name.toLowerCase()])
    .slice(0, 12).replace(/[-_\s]+$/, '') || base.slice(0, 12);
  return { archetype, icon, label: `${icon} ${role}`, short: `${icon}${short}`,
    ...(identity === undefined ? {} : { callsign: personaCallsign(role, identity) }) };
}

const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;

// Some callsigns share a portrait. Prefer an unoccupied silhouette before
// reusing one under a different name.
const uniform = new Map([
  ['Augustus', 'Aurelius', 'Hadrian', 'Scipio', 'Tiberius', 'Valerius'],
  ['Cassian', 'Leonidas'],
  ['Octavia', 'Minerva', 'Zenobia'],
  ['Ada', 'Pythia', 'Serpens', 'Ophidia'],
  ['Vitruvius', 'Argus', 'Vitruv'],
  ['Hopper', 'Grace Hopper'],
  ['Zhou Yu', 'Zhouyu', 'Ziyu'],
].flatMap(group => group.map(name => [name.toLowerCase(), group[0]])));

function allocateNames(groups, assigned) {
  const names = new Map(), uniforms = new Set();
  const silhouette = key => uniform.get(key) || key;
  const uses = name => names.get(name.toLowerCase()) || 0;
  const reserve = name => {
    const base = name.toLowerCase().replace(/\s+[ivxlcdm]+$/, '');
    names.set(base, uses(base) + 1);
    uniforms.add(silhouette(base));
  };
  assigned.forEach(reserve);
  for (const group of groups) {
    const cast = primary.get(group.id);
    if (cast) {
      // Reuse the least occupied face. Ties follow the cast order.
      group.name = cast.reduce((best, name) => uses(name) < uses(best) ? name : best);
      reserve(group.name);
      continue;
    }
    const pool = callsignPool(group.id);
    const start = pool.indexOf(poolCallsign(group.project, group.id, pool));
    group.choices = pool.slice(start).concat(pool.slice(0, start));
  }
  // Give every project its first pick before a collision in an earlier
  // project takes it. Reuse faces only after each available one is on stage.
  const place = choose => {
    for (const group of groups) {
      if (group.name) continue;
      group.name = choose(group.choices);
      if (group.name) reserve(group.name);
    }
  };
  const freeFace = name => !uniforms.has(silhouette(name.toLowerCase()));
  const freeName = name => !names.has(name.toLowerCase());
  place(([first]) => freeFace(first) && first);
  place(choices => choices.find(freeFace));
  place(([first]) => freeName(first) && first);
  place(choices => choices.find(freeName) || choices[0]);
}

/** Assign callsigns in place without reordering the inventory. Shells are not agents.
 * A sparse client snapshot can reserve all names already supplied by the hub. */
export function assignAgentCallsigns(panels, customNames = null, { preserveExisting = false } = {}) {
  const list = Array.isArray(panels) ? panels : [];
  const prototype = customNames && typeof customNames === 'object' ? Object.getPrototypeOf(customNames) : undefined;
  const names = prototype === Object.prototype || prototype === null ? customNames : null;
  const groups = new Map();
  const overrides = new Set();
  const assigned = new Set();
  for (const panel of list) {
    if (!panel || typeof panel !== 'object' || panel.kind === 'shell') continue;
    let override = names && [panel.block_id, panel.window_label, panel.repo_name]
      .filter((key) => typeof key === 'string' && Object.prototype.hasOwnProperty.call(names, key))
      .map((key) => names[key]).find((value) => string(value).trim());
    if (!override && preserveExisting && string(panel.callsign).trim()) override = panel.callsign;
    if (override) {
      overrides.add(panel);
      panel.callsign = override;
      assigned.add(override.trim().toLowerCase());
    }
    const cwdName = string(panel.cwd).split(/[\\/]/).filter(Boolean).pop();
    const project = ([panel.repo_name, cwdName, panel.window_label, panel.title]
      .map((value) => string(value).trim()).find(Boolean) || 'workspace').toLowerCase();
    const id = roleId(string(panel.persona).trim() || panel.meta?.persona);
    const key = JSON.stringify([project, id]);
    if (!groups.has(key)) groups.set(key, { project, id, members: [] });
    groups.get(key).members.push(panel);
  }

  const ordered = [...groups.values()]
    .sort((a, b) => compare(a.project, b.project) || compare(a.id, b.id))
    .flatMap(group => {
      group.members.sort((a, b) => compare(string(a.block_id), string(b.block_id)) ||
        compare(string(a.host_id), string(b.host_id)) || compare(string(a.session_id), string(b.session_id)) ||
        compare(string(a.panel_key), string(b.panel_key)));
      const automatic = group.members.filter(panel => !overrides.has(panel));
      if (!automatic.length) return [];
      // Two-face casts distinguish simultaneous sessions within a project.
      if (primary.get(group.id)?.length > 1) return automatic.map(panel => ({ ...group, members: [panel] }));
      return group;
    });
  allocateNames(ordered, assigned);
  const nextOrdinal = new Map();
  for (const { name, members } of ordered) {
    let ordinal = nextOrdinal.get(name) || 0;
    for (const [index, panel] of members.entries()) {
      if (overrides.has(panel)) continue;
      ordinal = Math.max(ordinal, members.length > 1 ? index + 1 : 0);
      let candidate = ordinal ? `${name} ${toRoman(ordinal)}` : name;
      while (assigned.has(candidate.toLowerCase())) candidate = `${name} ${toRoman(++ordinal)}`;
      panel.callsign = candidate;
      assigned.add(candidate.toLowerCase());
      nextOrdinal.set(name, ++ordinal);
    }
  }
  return list;
}
