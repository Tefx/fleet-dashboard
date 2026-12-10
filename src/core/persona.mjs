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

/** @typedef {'orchestrator'|'advisor'|'engineer'} RoleClass */
/** @typedef {[RegExp, keyof typeof CALLSIGN_POOLS, RoleClass, SpriteArchetype, string, string, string]} RoleStrategy */

// First match wins. Pool, class, sprite, terminal icon and web labels share this precedence.
/** @type {RoleStrategy[]} */
const strategies = [
  [/orchestrator|^commander$/, 'orchestrator', 'orchestrator', 'commander', '👑', '◈', 'orch'],
  [/forgemaster/, 'forgemaster', 'engineer', 'forgemaster', '🔨', '❖', 'forge'],
  [/planner/, 'architect', 'advisor', 'architect', '📐', '△', 'plan'],
  [/architect|-arc$|^arch$/, 'architect', 'advisor', 'architect', '📐', '△', 'arch'],
  [/executor/, 'rust', 'engineer', 'crab', '🔧', '⬡', 'exec'],
  [/rust|^crab$/, 'rust', 'engineer', 'crab', '🦀', '⬡', 'rust'],
  [/^uiux-auditor$/, 'auditor', 'advisor', 'architect', '🎨', '△', 'uiux'],
  [/reviewer/, 'auditor', 'advisor', 'detective', '🔍', '⌖', 'rev'],
  [/verifier/, 'auditor', 'advisor', 'detective', '🔍', '⌖', 'verif'],
  [/auditor|tester|arbiter|scorer|^detective$/, 'auditor', 'advisor', 'detective', '🔍', '⌖', 'audit'],
  [/uiux/, 'architect', 'advisor', 'architect', '🎨', '△', 'uiux'],
  [/^software-engineer$/, 'python', 'engineer', 'engineer', '🎧', 'λ', 'eng'],
  [/python|archimedes/, 'python', 'engineer', 'engineer', '🐍', 'λ', 'py'],
  [/node|typescript|frontend/, 'typescript', 'engineer', 'engineer', '🟩', '◇', 'fe'],
  [/embedded/, 'infra', 'engineer', 'engineer', '⚙', '≡', 'emb'],
  [/devops/, 'infra', 'engineer', 'engineer', '🚀', '≡', 'ops'],
  [/golang|ios|homeassistant|^infra$/, 'infra', 'engineer', 'engineer', '⚙', '≡', 'ops'],
  [/principal/, 'senior', 'engineer', 'forgemaster', '🔨', '❖', 'prin'],
  [/senior/, 'senior', 'engineer', 'forgemaster', '🔨', '❖', 'sr-eng'],
  [/advisor|advisory|turing|cofounder|se-expert|guide/, 'advisory', 'advisor', 'architect', '💡', '△', 'arch'],
  [/proxy|gateway|relay/, 'auditor', 'advisor', 'detective', '📡', '⌖', 'proxy'],
  [/(?:)/, 'fallback', 'engineer', 'engineer', '🎧', 'λ', 'eng'],
];

function strategy(id) {
  return strategies.find(([matches]) => matches.test(id));
}

/** @param {string|null} [persona] @returns {RoleClass} */
export function personaRoleClass(persona) {
  return strategy(roleId(persona))[2];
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
  return poolCallsign(string(identity).trim().toLowerCase() || 'workspace', id, CALLSIGN_POOLS[strategy(id)[1]]);
}

const roleAbbreviations = { integration: 'int', structural: 'struct', software: 'sw', frontend: 'fe', principal: 'princ',
  engineer: 'eng', architect: 'arch', orchestrator: 'orch', verifier: 'verif', auditor: 'aud', reviewer: 'rev' };
const abbreviatedRole = new RegExp(`\\b(${Object.keys(roleAbbreviations).join('|')})\\b`, 'gi');

/** @param {string|null} [persona] @param {string} [identity] */
export function personaBadge(persona, identity) {
  const role = string(persona).trim() || 'agent';
  const [, , , archetype, icon] = strategy(roleId(role));
  const base = role.replace(/^vectl-/i, '');
  const short = base.length <= 12 ? base : base.replace(/\bembedded-firmware\b/gi, 'emb-fw')
    .replace(abbreviatedRole, (name) => roleAbbreviations[name.toLowerCase()])
    .slice(0, 12).replace(/[-_\s]+$/, '') || base.slice(0, 12);
  return { archetype, icon, label: `${icon} ${role}`, short: `${icon}${short}`,
    ...(identity === undefined ? {} : { callsign: personaCallsign(role, identity) }) };
}

const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;

/** Assign callsigns in place without reordering the inventory. Shells are not agents. */
export function assignAgentCallsigns(panels, customNames = null) {
  const list = Array.isArray(panels) ? panels : [];
  const prototype = customNames && typeof customNames === 'object' ? Object.getPrototypeOf(customNames) : undefined;
  const names = prototype === Object.prototype || prototype === null ? customNames : null;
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
    const pool = CALLSIGN_POOLS[strategy(id)[1]];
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
      const override = names && [panel.block_id, panel.window_label, panel.repo_name]
        .filter((key) => typeof key === 'string' && Object.prototype.hasOwnProperty.call(names, key))
        .map((key) => names[key]).find((value) => string(value).trim());
      panel.callsign = override || (members.length > 1 ? `${name} ${toRoman(index + 1)}` : name);
    }
  }
  return list;
}
