/** @typedef {'commander'|'architect'|'forgemaster'|'crab'|'detective'|'engineer'} SpriteArchetype */

export const SPRITE_ARCHETYPES = Object.freeze([
  'commander', 'architect', 'forgemaster', 'crab', 'detective', 'engineer',
]);

export const CALLSIGN_POOLS = Object.freeze({
  orchestrator: Object.freeze(['Aurelius', 'Augustus', 'Cassian', 'Cyrus', 'Hadrian', 'Leonidas', 'Minerva', 'Octavia', 'Scipio', 'Tiberius', 'Valerius', 'Zenobia']),
  architect: Object.freeze(['Brunel', 'Bernini', 'Daedalus', 'Euclid', 'Gaudi', 'Hypatia', 'Imhotep', 'Mercator', 'Palladio', 'Vitruv', 'Wren']),
  forgemaster: Object.freeze(['Vulcan', 'Hephaest', 'Brokkr', 'Sindri', 'Wayland', 'Ptah', 'Brigid', 'Goibniu', 'Tubal', 'Ilmari', 'Kagu']),
  rust: Object.freeze(['Ferrum', 'Cobalt', 'Carbide', 'Kraken', 'Triton', 'Titan', 'Rook', 'Alloy', 'Chitin', 'Scylla', 'Anvil', 'Nautilus']),
  auditor: Object.freeze(['Holmes', 'Poirot', 'Marple', 'Dupin', 'Veritas', 'Argus', 'Themis', 'Portia', 'Sentinel', 'Nemesis', 'Candide', 'Justitia']),
  python: Object.freeze(['Pythia', 'Ada', 'Guido', 'Hydra', 'Serpens', 'Cobra', 'Mamba', 'Basilisk', 'Viper', 'Ophidia']),
  typescript: Object.freeze(['Prism', 'Pixel', 'Vector', 'Iris', 'Spectra', 'Loom', 'Canvas', 'Mirage', 'Vertex', 'Quanta']),
  infra: Object.freeze(['Atlas', 'Beacon', 'Hermes', 'Relay', 'Harbor', 'Turbine', 'Swift', 'Compass', 'Gopher', 'Zephyr']),
  senior: Object.freeze(['Turing', 'Hopper', 'Knuth', 'Lamport', 'Shannon', 'Dijkstra', 'Liskov', 'Ritchie', 'Babbage', 'Noether']),
  advisory: Object.freeze(['Socrates', 'Seneca', 'Pascal', 'Leibniz', 'Voltaire', 'Cicero', 'Sage', 'Mentor']),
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
const roleId = (persona) => string(persona).trim().toLowerCase() || 'agent';

function strategy(id) {
  if (id === 'commander' || id.includes('orchestrator')) return 'orchestrator';
  if (id.includes('forgemaster')) return 'forgemaster';
  if (/planner|architect|-arc$/.test(id)) return 'architect';
  if (/rust|executor/.test(id) || id === 'crab') return 'rust';
  if (/auditor|reviewer|verifier|tester|arbiter|scorer/.test(id) || id === 'detective') return 'auditor';
  if (id.includes('uiux')) return 'architect';
  if (/python|archimedes/.test(id) || id === 'software-engineer') return 'python';
  if (/node|typescript|frontend/.test(id)) return 'typescript';
  if (/golang|devops|ios|embedded|homeassistant/.test(id)) return 'infra';
  if (/senior|principal/.test(id)) return 'senior';
  if (/advisor|turing|cofounder|se-expert|guide/.test(id)) return 'advisory';
  return 'fallback';
}

/** @param {string|null} [persona] @returns {'orchestrator'|'advisor'|'engineer'} */
export function personaRoleClass(persona) {
  switch (strategy(roleId(persona))) {
    case 'orchestrator': return 'orchestrator';
    case 'architect':
    case 'auditor':
    case 'advisory': return 'advisor';
    default: return 'engineer';
  }
}

/** @type {Record<string, [SpriteArchetype, string]>} */
const badges = {
  orchestrator: ['commander', '👑'], architect: ['architect', '📐'], forgemaster: ['forgemaster', '🔨'],
  rust: ['crab', '🦀'], auditor: ['detective', '🔍'], python: ['engineer', '🐍'],
  typescript: ['engineer', '🟩'], infra: ['engineer', '⚙'], fallback: ['engineer', '🎧'],
};

/** @returns {[SpriteArchetype, string]} */
function roleBadge(id) {
  const pool = strategy(id);
  if (id === 'senior-engineer' || id === 'principal-engineer') return badges.forgemaster;
  if (pool === 'rust' && id.includes('executor')) return ['crab', '🔧'];
  if (pool === 'architect' && id.includes('uiux')) return ['architect', '🎨'];
  if (pool === 'advisory' && id.includes('advisor')) return ['architect', '💡'];
  if (pool === 'infra' && id.includes('devops')) return ['engineer', '🚀'];
  if (id === 'software-engineer') return badges.fallback;
  return badges[pool] ?? badges.fallback;
}

/** @param {string|null} [persona] Larva persona ID. @returns {SpriteArchetype} */
export function personaArchetype(persona) {
  return roleBadge(roleId(persona))[0];
}

/** @param {string|null} [persona] @returns {string} Plain, non-ANSI icon. */
export function personaIcon(persona) {
  return roleBadge(roleId(persona))[1];
}

function poolCallsign(project, id, pool) {
  if (id === 'archimedes') return 'Archimedes';
  if (id === 'turing') return 'Turing';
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
  return poolCallsign(string(identity).trim().toLowerCase() || 'workspace', id, CALLSIGN_POOLS[strategy(id)]);
}

const roleAbbreviations = { integration: 'int', structural: 'struct', software: 'sw', frontend: 'fe', principal: 'princ',
  engineer: 'eng', architect: 'arch', orchestrator: 'orch', verifier: 'verif', auditor: 'aud', reviewer: 'rev' };
const abbreviatedRole = new RegExp(`\\b(${Object.keys(roleAbbreviations).join('|')})\\b`, 'gi');

/** @param {string|null} [persona] @param {string} [identity] */
export function personaBadge(persona, identity) {
  const role = string(persona).trim() || 'agent';
  const [archetype, icon] = roleBadge(roleId(role));
  const base = role.replace(/^vectl-/i, '');
  const short = base.length <= 12 ? base : base.replace(/\bembedded-firmware\b/gi, 'emb-fw')
    .replace(abbreviatedRole, (name) => roleAbbreviations[name.toLowerCase()])
    .slice(0, 12).replace(/[-_\s]+$/, '') || base.slice(0, 12);
  return { archetype, icon, label: `${icon} ${role}`, short: `${icon}${short}`,
    ...(identity === undefined ? {} : { callsign: personaCallsign(role, identity) }) };
}

const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;

/** Assign callsigns in place without reordering the inventory. Shells are not agents. */
export function assignAgentCallsigns(panels) {
  const list = Array.isArray(panels) ? panels : [];
  const groups = new Map();
  for (const panel of list) {
    if (!panel || typeof panel !== 'object' || panel.kind === 'shell') continue;
    const cwdName = string(panel.cwd).split(/[\\/]/).filter(Boolean).pop();
    const project = ([panel.repo_name, cwdName, panel.window_label, panel.title]
      .map((value) => string(value).trim()).find(Boolean) || 'workspace').toLowerCase();
    const id = roleId(string(panel.persona).trim() || panel.meta?.persona);
    const key = JSON.stringify([project, id]);
    if (!groups.has(key)) groups.set(key, { project, id, members: [] });
    groups.get(key).members.push(panel);
  }

  const usedByPool = new Map();
  const ordered = [...groups.values()].sort((a, b) => compare(a.project, b.project) || compare(a.id, b.id));
  for (const { project, id, members } of ordered) {
    const pool = CALLSIGN_POOLS[strategy(id)];
    if (!usedByPool.has(pool)) usedByPool.set(pool, new Set());
    const used = usedByPool.get(pool);
    let name = poolCallsign(project, id, pool);
    const start = pool.indexOf(name);
    if (start !== -1 && id !== 'turing' && used.has(name)) {
      for (let step = 1; step < pool.length; step++) {
        const candidate = pool[(start + step) % pool.length];
        if (!used.has(candidate)) { name = candidate; break; }
      }
    }
    used.add(name);
    members.sort((a, b) => compare(string(a.block_id), string(b.block_id)) ||
      compare(string(a.host_id), string(b.host_id)) || compare(string(a.session_id), string(b.session_id)));
    for (const [index, panel] of members.entries()) {
      panel.callsign = members.length > 1 ? `${name} ${toRoman(index + 1)}` : name;
    }
  }
  return list;
}
