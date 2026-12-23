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
portrait(4, ['Daedalus'], ['software-architect', 'architect', 'arch']);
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
portrait(35, ['Sira']);
portrait(36, ['Cairn'], ['structural-auditor']);
portrait(37, ['Solenne'], ['integration-verifier', 'verifier']);
portrait(38, ['Pyrro']);
portrait(39, ['Glint'], ['frontend-engineer', 'frontend', 'typescript', 'node']);

const key = value => typeof value === 'string' ? value.trim().toLowerCase() : '';

// A Roman ordinal identifies another session of the same character. A
// private label keeps its exact display text and falls back to its role.
function roleId(panel) {
  const role = key(panel?.meta?.persona) || key(panel?.persona) || key(panel?.portraitId);
  return role.split('->').pop().trim().split(/[\\/]/).pop().replace(/\.md$/, '');
}

export function framePortrait(panel) {
  const name = key(panel?.callsign).replace(/\s+[ivxlcdm]+$/, '');
  return cast.get(name) ?? personas.get(roleId(panel)) ?? 24;
}

// A working pose includes its hands and tool. Register it by the ink bounds
// of the original plate (the third builder starts left of the nominal grid).
const artisans = new Map([
  [0, ['builders', 0, 719, false]], [1, ['builders', 719, 710, false]],
  [4, ['builders', 1429, 743, true]], [24, ['makers', 0, 724, false]],
  [35, ['makers', 724, 724, true]], [5, ['makers', 1448, 724, true]],
]);

export function composition(panels) {
  if (!panels.length || panels.length > 5) return '';
  const ids = panels.map(framePortrait);
  // A custom persona with no known portrait must not take the navigator's seat.
  if (panels.some((p, i) => !p || p.human || p.kind === 'human' || p.kind === 'shell' ||
      ![0, 4, 5, 24].includes(personas.get(roleId(p))) || !artisans.has(ids[i]))) return '';
  if (ids.join() === '4,0,5') return 'guild';
  return 'atelier';
}

export function placeArtisan(figure, index, seat, count) {
  const pose = artisans.get(index);
  if (!pose) return false;
  const [sheet, x, width, left] = pose;
  figure.style.setProperty('--artisan', 'var(--frame-' + sheet + ')');
  figure.dataset.artist = String(index);
  figure.style.setProperty('--spread', 2172 * 100 / width + '%');
  figure.style.setProperty('--offset', x * 100 / (2172 - width) + '%');
  figure.style.setProperty('--artisan-ratio', String(width / 724));
  const side = 2 * seat - count + 1;
  figure.classList.toggle('turned', Boolean(side && (side > 0) !== left));
  return true;
}

// Stage the ensemble around a common center without changing seating or
// remote order. Kagu faces left on the source plate. Frontal portraits and
// the central figure keep their original orientation.
export function facingInward(index, seat, count) {
  if (index === 22 || index === 8 || seat * 2 === count - 1) return false;
  return (seat * 2 > count - 1) !== (index === 5);
}

// The two ends of a single engraved opening. Keep the line widths and
// corner leaves in proportion to the height even on a very wide wall.
export function engraving(end) {
  const svg = tag => document.createElementNS('http://www.w3.org/2000/svg', tag);
  const corner = svg('svg');
  corner.setAttribute('class', 'wcarving ' + end);
  corner.setAttribute('viewBox', '0 0 64 100');
  corner.setAttribute('preserveAspectRatio', 'none');
  const ink = (d, fill, stroke, weight) => {
    const line = svg('path');
    line.setAttribute('d', d);
    line.setAttribute('fill', fill);
    if (stroke) {
      line.setAttribute('stroke', stroke);
      line.setAttribute('stroke-width', weight);
    }
    corner.append(line);
  };
  const wood = 'var(--wood)', brass = 'var(--brass)', edge = 'var(--edge)';
  ink('M0 0H64V1C28 1 5 11 2.2 37V86L4 90V94L9 100H0Z', wood);
  ink('M1 98V34C1 10 22 .6 62 .6M2 34C7 5 32 1 64 1', 'none', brass, '.42');
  ink('M2 83V37C4 13 22 1 64 1M2.9 88V36C5 14 22 1.8 64 1.8', 'none', edge, '.25');
  ink('M2.3 1.7H34Q9 4.1 2.3 23Z', 'none', brass, '.3');
  ink('M3.3 3.1Q6 5.9 5.6 9.5Q3 8.1 3.3 3.1M3.3 3Q9 3 11 5.9Q7.6 6.4 3.3 3' +
    'M3.4 16Q6.8 12.9 5 10Q2.9 12 3.4 16M21.1 2.8Q15.4 2.4 11.8 5.3Q15.5 6 21.1 2.8', brass);
  ink('M9.25 6.25L10 7.8L11.75 8.2L10 9L9.25 10.9L8.45 9L6.7 8.2L8.45 7.8Z', edge);
  ink('M.35 30H4.3L3.7 31.4H.35M.6 33H3.6L2 36ZM.35 89H4.3L3.9 87H.35M.4 92H5.8L5.4 90H.4', wood, brass, '.28');
  ink('M1 37V85M.6 95L3 95 5 98M2.55 84L3.4 86 1.7 86Z', 'none', brass, '.3');
  return corner;
}

// Sheet positions are fixed across palettes. URLs come from the same authenticated
// query as the entry document, including inside the Tizen shell.
export function mountArtwork(wall, query = '') {
  for (const sheet of ['mini', 'day', 'night', 'companions', 'landscape', 'guild-day', 'guild-night',
    'atelier-day', 'atelier-night', 'builders', 'makers', 'tools',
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
  // One small atlas holds day, night, companion and fantasy portraits in
  // source order. An idle face must never trigger a full scenery download.
  const mini = Math.floor(index / 5) + (index >= 20 ? 4 : 0) + (index >= 30 ? 2 : 0);
  style.setProperty('--mini-day', mini * 100 / 13 + '%');
  style.setProperty('--mini-night', (mini + (index < 20 ? 4 : index < 30 ? 2 : 0)) * 100 / 13 + '%');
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
