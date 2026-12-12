// Atlas addresses are shared by the day and night artwork. Callsigns are
// assigned on the full inventory, before filtering, sorting or paging.
const cast = new Map();
const personas = new Map();
function portrait(index, names, roles = []) {
  for (const name of names) cast.set(name.toLowerCase(), index);
  for (const role of roles) personas.set(role, index);
}

portrait(0, ['Cyrus'], ['vectl-orchestrator', 'orchestrator', 'commander']);
portrait(1, ['Nzinga']);
portrait(2, ['Augustus', 'Aurelius', 'Hadrian', 'Scipio', 'Tiberius', 'Valerius']);
portrait(3, ['Zhou Yu', 'Zhouyu', 'Ziyu']);
portrait(4, ['Daedalus']);
portrait(5, ['Kagu', 'Wayland', 'Brokkr', 'Sindri'], ['forgemaster']);
portrait(6, ['Imhotep']);
portrait(7, ['Pixel', 'Vector', 'Iris', 'Spectra', 'Loom', 'Canvas', 'Mirage', 'Vertex', 'Quanta']);
portrait(8, ['Ada', 'Pythia', 'Hydra', 'Serpens', 'Cobra', 'Mamba', 'Basilisk', 'Viper', 'Ophidia']);
portrait(9, ['Holmes', 'Dupin'], ['pathway-auditor', 'auditor', 'reviewer', 'detective', 'proxy']);
portrait(10, ['Zephyr', 'Swift', 'Beacon', 'Relay', 'Harbor', 'Compass'], ['devops-engineer', 'devops', 'infra']);
portrait(11, ['Ptolemy', 'Socrates', 'Seneca', 'Pascal', 'Leibniz', 'Cicero', 'Sage', 'Mentor'], ['advisor', 'advisory']);
portrait(12, ['Artemisia'], ['uiux-designer', 'uiux']);
portrait(13, ['Ferrum', 'Cobalt', 'Carbide', 'Kraken', 'Triton', 'Titan', 'Rook', 'Alloy', 'Chitin', 'Scylla', 'Anvil', 'Nautilus']);
portrait(14, ['Atlas', 'Turbine', 'Hermes']);
portrait(15, ['Wang Zhenyi'], ['senior-engineer']);
portrait(16, ['Volta', 'Turing'], ['principal-engineer', 'turing']);
portrait(17, ['Eliot', 'Marple'], ['doc-reviewer']);
portrait(18, ['Prism'], ['uiux-auditor']);
portrait(19, ['Portia', 'Veritas']);
portrait(20, ['Huang Daopo']);
portrait(21, ['Vitruvius', 'Vitruv', 'Argus']);
portrait(22, ['Cassandra', 'Sibyl'], ['blind-tester', 'tester']);
portrait(23, ['Justitia', 'Themis'], ['gate-reviewer']);
portrait(24, ['Altair', 'Nova', 'Orion', 'Lyra', 'Vega', 'Cygnus', 'Rigel', 'Sirius'], ['general']);
portrait(25, ['Euclid']);
portrait(26, ['Octavia', 'Minerva', 'Zenobia']);
portrait(27, ['Hopper', 'Grace Hopper']);
portrait(28, ['Archimedes'], ['archimedes']);
portrait(29, ['Leonidas', 'Cassian']);
portrait(30, ['Vaelor']);
portrait(31, ['Sylva'], ['vectl-planner', 'planner']);
portrait(32, ['Nyra'], ['software-engineer', 'engineer', 'python', 'python-engineer']);
portrait(33, ['Brakk'], ['executor', 'rust-engineer', 'rust', 'crab']);
portrait(34, ['Tink'], ['embedded-firmware-engineer', 'firmware-engineer']);
portrait(35, ['Sira'], ['software-architect', 'architect', 'arch']);
portrait(36, ['Cairn'], ['structural-auditor']);
portrait(37, ['Solenne'], ['integration-verifier', 'verifier']);
portrait(38, ['Pyrro']);
portrait(39, ['Glint'], ['frontend-engineer', 'frontend', 'typescript', 'node']);

const key = value => typeof value === 'string' ? value.trim().toLowerCase() : '';

// A Roman ordinal identifies another session of the same character. A
// private label keeps its exact display text and falls back to its role.
export function framePortrait(panel) {
  const name = key(panel?.callsign).replace(/\s+[ivxlcdm]+$/, '');
  const role = key(panel?.meta?.persona) || key(panel?.persona) || key(panel?.portraitId);
  const id = role.split('->').pop().trim().split('.')[0];
  return cast.get(name) ?? personas.get(id) ?? 24;
}

// Sheet positions are fixed across palettes. URLs come from the same authenticated
// query as the entry document, including inside the Tizen shell.
export function mountArtwork(wall, query = '') {
  for (const sheet of ['day', 'night', 'companions', 'landscape', 'guild-day', 'guild-night', 'bench',
    'party-a', 'party-b', 'party-c', 'party-d']) {
    wall.style.setProperty('--frame-' + sheet, 'url("/frame-' + sheet + '.webp' + query + '")');
  }
}

export function illustratedAvatar(panel, kind, pose, personas, original) {
  const id = personas.portraitId(panel);
  if (id === 'human' || id === 'shell') return original(panel, kind, pose);
  const index = framePortrait(panel);
  const sheet = Math.floor(index / 10);
  const portrait = document.createElement('span');
  portrait.className = 'pilot frame-portrait cast-' + id + ' frame-' + kind;
  portrait.dataset.cast = String(index);
  portrait.dataset.pose = pose || (panel.stale ? 'stale' : panel.thinking ? 'think' : panel.display_state || 'portrait');
  portrait.setAttribute('aria-hidden', 'true');
  const style = portrait.style;
  style.setProperty('--col', (index % 5 * 25) + '%');
  style.setProperty('--half', (Math.floor(index / 5) % 2 * 100) + '%');
  style.setProperty('--figure', 'var(--frame-party-' + 'abcd'[sheet] + ')');
  if (index < 30) {
    style.setProperty('--plate', index < 20 ? 'var(--edition)' : 'var(--frame-companions)');
    const row = Math.floor(index % 20 / 5) * 100 / 3;
    style.setProperty('--day-row', row + '%');
    style.setProperty('--night-row', (row + (index >= 20 ? 200 / 3 : 0)) + '%');
  } else {
    portrait.classList.add('frame-myth');
  }
  style.setProperty('--portrait-beat', -(performance.now() + index * 373) / 1000 + 's');
  return portrait;
}
