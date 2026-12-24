import { homedir } from 'node:os';
import { stripVTControlCharacters } from 'node:util';
import { phaseHorizon, planActivity, progressCount } from '../core/plan-history.mjs';
import { personaMonogram } from '../core/persona.mjs';
import { subagentCount } from '../core/normalize.mjs';
import { classifyHostLoad } from '../core/host-sys.mjs';
import { buildCitoModel, decodeMesh } from '../core/cito-model.mjs';
import { layoutFor } from './input.mjs';
import { getKittySpriteSpec, renderHalfBlockSprite } from './kitty.mjs';

export { renderHalfBlockSprite };

const ESC = '\x1b[';
export const C = {
  reset: `${ESC}0m`,
  bold: `${ESC}1m`,
  dim: `${ESC}2m`,
  cyan: `${ESC}38;2;117;214;240m`,
  green: `${ESC}38;2;130;219;182m`,
  amber: `${ESC}38;2;255;202;129m`,
  red: `${ESC}38;2;255;131;135m`,
  violet: `${ESC}38;2;189;172;249m`,
  blue: `${ESC}38;2;179;191;250m`,
  slate: `${ESC}38;2;162;175;194m`,
  darkSlate: `${ESC}38;2;106;122;146m`,
  white: `${ESC}38;2;242;246;255m`,
  bgSelected: `${ESC}48;2;32;39;61m`,
  activeTab: `${ESC}48;2;185;176;255m${ESC}38;2;18;20;33m`,
  bgBar: `${ESC}48;2;23;29;41m`,
  bgUrgent: `${ESC}48;2;45;28;16m`,
};

const SGR_TOKEN_RE = /(\x1b\[[0-9;:]*m)/g;
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const plain = (text) => stripVTControlCharacters(String(text ?? '')).replace(/[\p{Cc}\p{Bidi_Control}]/gu, ' ');
const urgent = (state) => ['blocked', 'error', 'unattended'].includes(state);
const cap = (name) => name ? name[0].toUpperCase() + name.slice(1) : '';
const tabs = ['inspect', 'plan', 'cito'];

const STATE_LABEL = {
  blocked: 'Blocked', error: 'Error', unattended: 'Unattended', working: 'Working',
  sub_wait: 'Sub-wait', rem_wait: 'Rem-wait', done: 'Done', idle: 'Idle',
};

const STATE_COLOR = {
  blocked: C.amber,
  error: C.red,
  unattended: C.amber,
  working: C.cyan,
  sub_wait: C.violet,
  rem_wait: C.violet,
  done: C.green,
  idle: C.slate,
};

const PERSONA_NAMES = new Map([
  ['vectl-orchestrator', 'Orchestrator'], ['software-architect', 'Architect'],
  ['frontend-engineer', 'Frontend'], ['devops-engineer', 'DevOps'], ['vectl-planner', 'Planner'],
  ['embedded-firmware-engineer', 'Firmware engineer'],
  ['uiux-designer', 'UI/UX designer'], ['uiux-auditor', 'UI/UX auditor'],
]);
const roleName = (id) => PERSONA_NAMES.get(id) ?? cap(plain(id || 'Agent').replace(/[-_]/g, ' '));
const roleOf = (panel) => panel.kind === 'shell' ? 'Shell' : roleName(panel.meta?.persona);
const plural = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`;

const HOME_DIR = homedir();

function glyphWidth(glyph) {
  const base = glyph.codePointAt(0);
  if (/^[\p{Mark}\p{Default_Ignorable_Code_Point}]/u.test(glyph)) return 0;
  if (/\uFE0F|\u20E3|\p{Emoji_Presentation}/u.test(glyph)) return 2;
  return Number(base >= 0x1100 && (base <= 0x115f || base === 0x2329 || base === 0x232a ||
    (base >= 0x2e80 && base <= 0xa4cf && base !== 0x303f) || (base >= 0xa960 && base <= 0xa97c) ||
    (base >= 0xac00 && base <= 0xd7a3) || (base >= 0xf900 && base <= 0xfaff) ||
    (base >= 0xfe10 && base <= 0xfe6f) || (base >= 0xff01 && base <= 0xff60) ||
    (base >= 0xffe0 && base <= 0xffe6) || (base >= 0x16fe0 && base <= 0x18dff) ||
    (base >= 0x1aff0 && base <= 0x1b2ff) || (base >= 0x1f200 && base <= 0x1f2ff) ||
    (base >= 0x20000 && base <= 0x3fffd))) + 1;
}

export function visibleWidth(text) {
  let width = 0;
  for (const { segment } of segmenter.segment(plain(text))) width += glyphWidth(segment);
  return width;
}

export function clipText(text, cols) {
  if (cols <= 0) return '';
  let output = '', width = 0, previous = '';
  for (const { segment } of segmenter.segment(plain(text))) {
    const step = glyphWidth(segment);
    if (step === 0 && !output) continue;
    if (width + step > cols) return `${width === cols ? previous : output}…`;
    previous = output;
    output += segment;
    width += step;
  }
  return output;
}

export function truncateStyled(text, cols) {
  if (cols <= 0) return '';
  const str = String(text ?? '');
  if (visibleWidth(str) <= cols) return str;
  const parts = str.split(SGR_TOKEN_RE);
  let out = '';
  let width = 0;
  let styled = false;
  const budget = Math.max(0, cols - 1);
  for (const part of parts) {
    if (!part) continue;
    if (part.startsWith(ESC) && part.endsWith('m')) {
      out += part;
      styled = part !== C.reset;
      continue;
    }
    const cleanPart = part.replace(/[\p{Cc}\p{Bidi_Control}]/gu, ' ');
    for (const { segment } of segmenter.segment(cleanPart)) {
      const step = glyphWidth(segment);
      if (step === 0 && width === 0) continue;
      if (width + step > budget) {
        return `${out}…${styled ? C.reset : ''}`;
      }
      out += segment;
      width += step;
    }
  }
  return styled ? `${out}${C.reset}` : out;
}

function padStyled(text, cols, bg = '') {
  const truncated = truncateStyled(text, cols);
  const pad = Math.max(0, cols - visibleWidth(truncated));
  if (!bg) return `${truncated}${' '.repeat(pad)}`;
  const painted = truncated
    .replaceAll(C.darkSlate, C.slate)
    .replaceAll(C.reset, `${C.reset}${bg}`);
  return `${bg}${painted}${' '.repeat(pad)}${C.reset}`;
}

function wrapPlain(text, width, maxLines = Infinity) {
  if (width < 2) return [clipText(text, width)];
  const cleaned = plain(text).replace(/\s+/g, ' ').trim();
  if (!cleaned) return [''];
  const rows = [];
  let line = '', cells = 0;
  for (const word of cleaned.split(' ')) {
    const size = visibleWidth(word);
    if (cells && cells + 1 + size > width) {
      rows.push(line);
      line = '';
      cells = 0;
      if (rows.length >= maxLines) break;
    }
    if (cells) { line += ' '; cells++; }
    if (size <= width) { line += word; cells += size; continue; }
    for (const { segment } of segmenter.segment(word)) {
      const step = glyphWidth(segment);
      if (cells + step > width) {
        rows.push(line);
        line = '';
        cells = 0;
        if (rows.length >= maxLines) break;
      }
      if (step > 0 || cells) { line += segment; cells += step; }
    }
    if (rows.length >= maxLines) break;
  }
  if (line && rows.length < maxLines) rows.push(line);
  if (rows.length === maxLines && maxLines < Infinity) {
    const joined = rows.join(' ');
    if (joined.length < cleaned.length) {
      rows[rows.length - 1] = clipText(`${rows[rows.length - 1]}…`, width);
    }
  }
  return rows.length ? rows : [''];
}

export function formatCompactNum(value) {
  if (!Number.isFinite(value)) return '—';
  if (value < 1000) return String(Math.round(value));
  if (value >= 999_500_000) {
    const b = value / 1e9;
    return `${Number(b.toFixed(b < 10 ? 2 : 1))}B`;
  }
  if (value >= 999_500) {
    const m = value / 1e6;
    return `${Number(m.toFixed(m < 10 ? 2 : 1))}M`;
  }
  const k = value / 1e3;
  return `${Number(k.toFixed(k < 10 ? 2 : k < 100 ? 1 : 0))}k`;
}

export function formatAge(ageSec) {
  if (!Number.isFinite(ageSec) || ageSec < 0) return '';
  const s = Math.floor(ageSec);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function shortenPath(p) {
  const s = plain(p);
  if (!s) return '';
  return HOME_DIR && s.startsWith(HOME_DIR) ? `~${s.slice(HOME_DIR.length)}` : s;
}

function formatTime(ts) {
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const d = new Date(ts);
  const pad2 = (n) => String(n).padStart(2, '0');
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function renderSegmentedBar(done, claimed, total, size = 6) {
  if (!Number.isFinite(total) || total <= 0) return `${C.darkSlate}${'─'.repeat(size)}${C.reset}`;
  if (Number.isSafeInteger(total) && total * 2 - 1 <= size) {
    const length = Math.min(3, Math.max(1, Math.floor((size - total + 1) / total)));
    return Array.from({ length: total }, (_, index) => {
      const finished = index < done, running = index < (done ?? 0) + (claimed ?? 0);
      const color = finished ? C.green : running ? C.cyan : C.darkSlate;
      return color + (finished ? '━' : running ? '═' : '─').repeat(length);
    }).join(' ') + C.reset;
  }
  const d = Math.max(0, Math.min(size, Math.round(((done ?? 0) * size) / total)));
  const c = Math.max(0, Math.min(size - d, Math.round(((claimed ?? 0) * size) / total)));
  const rem = Math.max(0, size - d - c);
  return `${C.green}${'━'.repeat(d)}${C.cyan}${'╸'.repeat(c)}${C.darkSlate}${'─'.repeat(rem)}${C.reset}`;
}

function pair(left, right, width) {
  if (!right) return padStyled(left, width);
  const w = Math.min(visibleWidth(right), Math.floor(width * 0.65));
  return padStyled(left, width - w - 1) + ' ' + truncateStyled(right, w);
}

function ageLabel(value) {
  if (Number.isFinite(value) && value >= 60 && value < 3600) {
    return Math.floor(value / 60) + 'm ' + String(Math.floor(value) % 60).padStart(2, '0') + 's';
  }
  return formatAge(value) || '—';
}

function truncateCallsignPreservingRoman(callsign, maxCols) {
  const name = plain(callsign);
  if (visibleWidth(name) <= maxCols) return name;
  const suffix = name.match(/ ([IVXLCDM]+)$/)?.[0] || '';
  if (!suffix || visibleWidth(suffix) >= maxCols) return clipText(name, maxCols);
  return clipText(name.slice(0, -suffix.length), Math.max(1, maxCols - visibleWidth(suffix))) + suffix;
}

const GENERIC_WIN_RE = /^(?:Window [0-9a-f]{6,}|π\s*[-·]\s*.*|zsh.*|bash.*|fish.*)$/i;

function repoBase(panel) {
  return plain(panel.repo_name || panel.window_label || panel.title || 'Agent') || 'Agent';
}

function projectLabel(panel, repoCounts) {
  const base = repoBase(panel);
  const dup = (repoCounts.get(base) || 0) > 1;
  const win = plain(panel.window_label || '');
  const branch = plain(panel.detail?.git?.branch || panel.meta?.branch || '');
  if (dup && win && win.toLowerCase() !== base.toLowerCase() && !GENERIC_WIN_RE.test(win)) {
    return `${base}/${win}`;
  }
  if ((dup || (branch && branch !== 'main' && branch !== 'master')) && branch) {
    return `${base}:${branch}`;
  }
  if (dup && Number.isSafeInteger(panel.window_index)) {
    return `${base}#${panel.window_index}`;
  }
  return base;
}

function unreadCount(cito, panel) {
  const value = cito?.panel_bindings?.[panel.panel_key];
  const known = (Array.isArray(value) ? value : [value]).map((row) => row?.unread_count).filter(Number.isFinite);
  return known.length ? known.reduce((sum, n) => sum + n, 0) : decodeMesh(panel.meta?.mesh)?.unread_count ?? 0;
}

function tidyHeadline(raw) {
  return plain(raw)
    .replace(/^#{1,6}\s+/u, '')
    .replace(/\*\*|__/g, '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function curateHeadline(panel) {
  const state = panel.display_state;
  if (state === 'blocked' || state === 'error') {
    return tidyHeadline(panel.message || (state === 'blocked' ? 'Waiting for input' : 'Open pane for error details'));
  }
  if (state === 'unattended') return 'Outstanding claim without subagents or reminders';
  const op = panel.detail?.in_flight?.[0];
  const activity = op?.summary || op?.name || panel.meta?.tool || panel.message || panel.meta?.last;
  if (activity) return tidyHeadline(activity);
  return state === 'done' ? 'Ready for review' : state === 'working' ? 'Reasoning…' : cap(statusText(state));
}

function statusText(value) {
  const map = { sub_wait: 'Waiting on agents', rem_wait: 'Waiting on reminders' };
  return map[value] ?? (value ?? 'unknown').replaceAll('_', ' ');
}

export function groupRoster(snapshot, ui) {
  const entries = new Map(), hangar = [], shells = [];
  const cito = snapshot.cito ?? buildCitoModel();
  for (const panel of snapshot.panels ?? []) {
    if (ui.host !== null && panel.host_id !== ui.host) continue;
    const idleAge = (panel.age_sec ?? 0) - (panel.state === 'done' ? 300 : 0);
    if (panel.display_state === 'idle' && idleAge > 900 && !panel.stale && !panel.meta?.rem &&
        !subagentCount(panel) && !unreadCount(cito, panel)) {
      hangar.push(panel);
      continue;
    }
    const label = {
      mission: `${repoBase(panel)} · ${panel.host_id}`,
      attention: statusText(panel.display_state),
      host: panel.host_id,
      persona: roleOf(panel),
    }[ui.grouping] ?? `${repoBase(panel)} · ${panel.host_id}`;
    const id = ui.grouping === 'mission'
      ? JSON.stringify([label, panel.cwd || panel.plan?.project || panel.panel_key])
      : ui.grouping === 'persona' ? panel.meta?.persona || 'agent' : label;
    if (!entries.has(id)) entries.set(id, { label, panels: [] });
    entries.get(id).panels.push(panel);
  }
  if (ui.shells) {
    for (const sh of snapshot.shells ?? []) {
      if (ui.host !== null && sh.host_id !== ui.host) continue;
      shells.push(sh);
    }
  }
  const rank = ['blocked', 'error', 'unattended', 'working', 'sub_wait', 'rem_wait', 'done', 'idle'].map(statusText);
  const hosts = snapshot.hosts ?? [];
  const hostRanks = new Map(ui.grouping === 'host' ? hosts.map((h, i) => [h.host_id, i]) : []);
  const hostRank = (id) => hostRanks.get(id) ?? hosts.length;
  const groups = [...entries.values()].sort(({ label: a }, { label: b }) => {
    if (ui.grouping === 'attention') return rank.indexOf(a) - rank.indexOf(b);
    const order = ui.grouping === 'host' ? hostRank(a) - hostRank(b) : 0;
    return order || a.localeCompare(b);
  });
  if (hangar.length) groups.push({ label: 'STANDBY', panels: hangar, compact: true });
  if (shells.length) groups.push({ label: 'STANDALONE SHELLS', panels: shells, compact: true });
  return groups;
}

function sectionDivider(label, width, rightChip = null, rowNum = 0, colOffset = 1, regions = null) {
  if (!rightChip) {
    const head = clipText(`── ${label} `, width);
    const fill = Math.max(0, width - visibleWidth(head));
    return `${C.slate}${head}${'─'.repeat(fill)}${C.reset}`;
  }
  const chipW = visibleWidth(rightChip.label);
  const leftBudget = Math.max(0, width - chipW - 1);
  const head = clipText(`── ${label} `, leftBudget);
  const fill = Math.max(0, leftBudget - visibleWidth(head));
  if (regions && rowNum > 0 && chipW <= width) {
    regions.push({
      type: rightChip.type,
      value: rightChip.value,
      row: rowNum,
      col: colOffset + width - chipW,
      end: colOffset + width - 1,
    });
  }
  return `${C.slate}${head}${'─'.repeat(fill)}${C.reset} ${rightChip.style ?? C.cyan}${rightChip.label}${C.reset}`;
}

function sparkline(history, field, width) {
  const samples = history ?? [];
  const bars = '▁▂▃▄▅▆▇█';
  let chart = '';
  for (let i = 0; i < width; i++) {
    const from = Math.floor(i * samples.length / width);
    const to = Math.floor((i + 1) * samples.length / width);
    const values = samples.slice(from, to).map((s) => s?.[field]);
    // Don't interpolate downtime or missing telemetry.
    chart += values.length && values.every(Number.isFinite)
      ? bars[Math.min(7, Math.max(0, Math.floor(Math.max(...values) * 8 / 100)))] : ' ';
  }
  return chart;
}

function renderHostDock(snapshot, width, ui, compact, regions, charts) {
  const hosts = (snapshot.hosts ?? []).map((h) => ({ ...h, level: classifyHostLoad(h, snapshot.generated_at_ms) }));
  if (!hosts.length) return [];
  const counts = new Map();
  for (const p of snapshot.panels ?? []) {
    if (!counts.has(p.host_id)) counts.set(p.host_id, { blocked: 0, working: 0, idle: 0, total: 0 });
    const c = counts.get(p.host_id);
    c.total++;
    if (urgent(p.display_state)) c.blocked++;
    else if (p.display_state === 'idle') c.idle++;
    else c.working++;
  }
  const iconColor = (level) => level === 'offline' || level === 'overloaded' ? C.red
    : level === 'elevated' ? C.amber : level === 'nominal' ? C.green : C.slate;
  const iconChar = (level) => level === 'offline' ? '✕' : level === 'overloaded' ? '▲'
    : level === 'elevated' ? '◆' : level === 'nominal' ? '●' : '○';
  const lines = [];
  if (!compact) lines.push(sectionDivider('Host Telemetry' + (charts ? ' · 15 min' : ''), width));
  const limit = compact ? 1 : Math.min(3, hosts.length);
  const hostColW = width >= 66 ? 12 : width >= 54 ? 10 : 8;
  const showCounters = !compact && width >= 56;
  const loadLabel = width >= 50 ? 'Load1' : 'Ld';
  for (let i = 0; i < limit; i++) {
    const h = hosts[i];
    const c = counts.get(h.host_id) ?? { blocked: 0, working: 0, idle: 0, total: 0 };
    const selected = ui.host === h.host_id;
    const hostName = clipText(h.host_id, hostColW);
    const padHost = `${hostName}${' '.repeat(Math.max(0, hostColW - visibleWidth(hostName)))}`;
    const stats = showCounters
      ? `${C.slate}${plural(c.total, 'agent')}${C.reset}${c.blocked ? C.amber + ' !' + c.blocked + C.reset : ''}`
      : `${C.slate}${c.total}ag${C.reset}`;
    const sys = h.sys;
    let metrics = h.reachable
      ? `${C.slate}CPU${C.reset} ${C.darkSlate}—${C.reset} ${C.slate}RAM${C.reset} ${C.darkSlate}—${C.reset}${compact ? '' : ` ${C.slate}${loadLabel}${C.reset} ${C.darkSlate}—${C.reset}`}`
      : `${iconColor(h.level)}${h.level}${C.reset}`;
    if (sys && h.reachable) {
      const cpuC = sys.cpu_pct >= 85 ? C.red : sys.cpu_pct >= 70 ? C.amber : C.white;
      const ramC = sys.mem_pct >= 90 ? C.red : sys.mem_pct >= 80 ? C.amber : C.white;
      const cpu = Number.isFinite(sys.cpu_pct) ? `${cpuC}${Math.round(sys.cpu_pct)}%${C.reset}` : `${C.darkSlate}—${C.reset}`;
      const ram = Number.isFinite(sys.mem_pct) ? `${ramC}${Math.round(sys.mem_pct)}%${C.reset}` : `${C.darkSlate}—${C.reset}`;
      const ld = Number.isFinite(sys.load1) ? ` ${C.slate}${loadLabel}${C.reset} ${C.white}${sys.load1.toFixed(1)}${C.reset}` : ` ${C.slate}${loadLabel}${C.reset} ${C.darkSlate}—${C.reset}`;
      const pres = width >= 64 && sys.pressure && sys.pressure !== 'normal'
        ? ` ${sys.pressure === 'critical' ? C.red : C.amber}${sys.pressure}${C.reset}` : '';
      const swap = width >= 70 && Number.isFinite(sys.swap_gb) && sys.swap_gb >= 1
        ? ` ${sys.swap_gb >= 4 ? C.amber : C.slate}sw${sys.swap_gb.toFixed(1)}G${C.reset}` : '';
      metrics = `${C.slate}CPU${C.reset} ${cpu} ${C.slate}RAM${C.reset} ${ram}${compact ? '' : `${ld}${pres}${swap}`}`;
    }
    const overflow = compact && hosts.length > 1 ? ` ${C.slate}+${plural(hosts.length - 1, 'host')}${C.reset}` : '';
    const line = `${iconColor(h.level)}${iconChar(h.level)}${C.reset} ${selected ? `${C.bold}${C.cyan}` : C.white}${padHost}${C.reset} ${stats} ${C.darkSlate}·${C.reset} ${metrics}${overflow}`;
    const rowNum = 1 + lines.length;
    const sensors = [];
    if (h.reachable && sys) {
      for (const [field, label] of [['cpu_temp_c', 'CPU'], ['gpu_temp_c', 'GPU'], ['battery_temp_c', 'Battery']]) {
        if (Number.isFinite(sys[field])) sensors.push(label + ' ' + sys[field] + '°C');
      }
      if (Number.isFinite(sys.fan_rpm)) sensors.push('Fan ' + Math.round(sys.fan_rpm) + ' RPM');
    }
    if (charts) {
      const barWidth = Math.min(60, width - 48);
      const host = `${iconColor(h.level)}${iconChar(h.level)}${C.reset} ${C.bold}${padHost}${C.reset}`;
      const state = h.level === 'nominal' ? stats : `${iconColor(h.level)}${h.level}${C.reset}`;
      for (const [j, field] of ['cpu_pct', 'mem_pct'].entries()) {
        const value = h.reachable && Number.isFinite(sys?.[field]) ? Math.round(sys[field]) + '%' : '—';
        const tone = j ? C.violet : C.cyan;
        const bar = sparkline(h.history, field, barWidth);
        const start = padStyled(j ? '  ' + state : host, 18);
        const metric = j ? sys?.swap_gb : sys?.load1;
        const tail = (j ? 'Swap ' : 'Load ') + (h.reachable && Number.isFinite(metric) ? metric.toFixed(1) + (j ? ' GB' : '') : '—');
        const pressure = j && sys?.pressure && sys.pressure !== 'normal' ? '  ' + plain(sys.pressure) : '';
        const label = j ? 'RAM' : 'CPU';
        const text = `${start}${tone}${label} ${C.white}${value.padStart(4)}  ${tone}${bar}${C.reset}   ${tail}${pressure}`;
        lines.push(padStyled(text, width, selected ? C.bgSelected : ''));
      }
    } else {
      let summary = line;
      if (compact) for (const reading of sensors) {
        if (visibleWidth(summary) + 2 + visibleWidth(reading) <= width) summary += '  ' + reading;
      }
      lines.push(padStyled(summary, width, selected ? C.bgSelected : ''));
    }
    if (!compact && sensors.length) for (const text of wrapPlain(sensors.join('  ·  '), width - 2)) {
      lines.push(padStyled('  ' + text, width, selected ? C.bgSelected : ''));
    }
    regions.push({ type: 'host_pick', value: h.host_id, row: rowNum, bottom: lines.length, col: 1, end: width });
  }
  return lines;
}

/** Multi-line Cito Mesh topology dock (fitted inside right Workbench column or narrow pill). */
function renderCitoBusDock(cito, width, height, selectedKey, tick, rowStart, colStart, regions, nowMs) {
  if (height <= 0 || width <= 0) return [];
  const unread = cito.unread_count ?? '—';
  const routes = cito.routes ?? [];
  const signals = cito.signals ?? [];
  const actors = cito.actors ?? [];
  const names = new Map(actors.map(({ id, label }) => [id, label]));
  const rails = new Map(actors.map(({ id, rail }) => [id, rail || 'local']));
  const routeWord = routes.length === 1 ? 'route' : 'routes';
  const summaryStr = `Cito · ${unread} unread · ${routes.length} ${routeWord}`;

  if (height === 1) {
    const btn = '[c Cito]';
    const btnW = visibleWidth(btn);
    const leftText = `${unread > 0 ? C.violet : C.cyan}⇄ ${summaryStr}${C.reset}${cito.lifecycle ? ' · ' + plain(cito.lifecycle) : ''}`;
    if (width > btnW + 8) {
      regions.push({ type: 'cito', value: 'cito', row: rowStart, col: colStart + width - btnW, end: colStart + width - 1 });
      return [`${padStyled(leftText, width - btnW - 1)} ${C.cyan}${btn}${C.reset}`];
    }
    return [padStyled(leftText, width)];
  }

  const lines = [];
  lines.push(sectionDivider(`◈ ${summaryStr}`, width, { type: 'cito', value: 'cito', label: '[c:Expand]', style: C.cyan }, rowStart, colStart, regions));
  if (signals.length > 1 && height >= 5) {
    for (const signal of signals.slice(0, Math.floor((height - 1) / 2))) {
      const from = plain(names.get(signal.fromActor) || signal.from_label || 'Peer');
      const to = plain(names.get(signal.toActor) || signal.to_label || 'Peer');
      const age = Number.isFinite(signal.ts) ? ageLabel((nowMs - signal.ts) / 1000) : '';
      const head = `${signal.unread ? C.violet + '●' : C.slate + '○'}${C.reset}  ${C.bold}${from}${C.reset} → ${to}`;
      const row = rowStart + lines.length;
      regions.push({ type: 'cito', row, bottom: row + 1, col: colStart, end: colStart + width - 1 });
      lines.push(pair(head, age, width), padStyled(`${C.slate}   ${tidyHeadline(signal.text || 'Preview unavailable')}${C.reset}`, width));
    }
    return lines;
  }

  const midW = 7;
  const laneW = Math.max(6, Math.floor((width - midW) / 2));
  const rightW = Math.max(6, width - laneW - midW);
  if (height >= 4) {
    const railHead = `${C.darkSlate}${'Local'.padEnd(laneW)}${' '.repeat(midW)}${'Remote'.padStart(rightW)}${C.reset}`;
    lines.push(padStyled(railHead, width));
  }

  const laneCap = Math.max(0, height - lines.length - 1);
  const pulseR = ['──▶', '─▸─', '──▶', '▸──'][Math.abs(tick) % 4];
  const pulseB = ['◀─▶', '◂─▸', '◀─▶', '─⇄─'][Math.abs(tick) % 4];
  const shown = routes.slice(0, laneCap);
  for (const r of shown) {
    const fromLabel = plain(names.get(r.from) || 'Peer');
    const toLabel = plain(names.get(r.to) || 'Peer');
    const fromRail = rails.get(r.from) || 'local';
    const selected = Boolean(selectedKey && (r.from_panel_key === selectedKey || r.to_panel_key === selectedKey));
    const fg = r.unread ? C.violet : selected ? C.cyan : C.white;
    const arrow = r.bidirectional ? pulseB : pulseR;
    const lhs = fromRail === 'remote' ? toLabel : fromLabel;
    const rhs = fromRail === 'remote' ? fromLabel : toLabel;
    const leftCell = padStyled(`${fg}${clipText(lhs, laneW)}${C.reset}`, laneW);
    const midCell = `${fg}  ${arrow}  ${C.reset}`;
    const rightCell = `${fg}${clipText(rhs, rightW)}${C.reset}`;
    const rightPad = Math.max(0, rightW - visibleWidth(rightCell));
    lines.push(padStyled(`${leftCell}${midCell}${' '.repeat(rightPad)}${rightCell}`, width, selected ? C.bgSelected : ''));
  }
  const hiddenRoutes = Math.max(0, routes.length - shown.length) + (cito.topology_counts?.omitted_active_routes || 0);
  if (hiddenRoutes > 0 && lines.length < height - 1) {
    lines.push(padStyled(`${C.slate}[+${hiddenRoutes} more ${hiddenRoutes === 1 ? 'route' : 'routes'} · c]${C.reset}`, width));
  } else if (!routes.length && lines.length < height - 1) {
    lines.push(padStyled(`${C.darkSlate}${cito.source === 'disabled' ? 'Cito disabled' : 'No active routes'}${C.reset}`, width));
  }
  while (lines.length < height - 1) lines.push(padStyled('', width));

  // Bottom line of Cito bus: latest telegraph envelope
  const latest = signals[0];
  if (latest) {
    const from = plain(names.get(latest.fromActor) || latest.from_label || 'peer');
    const to = plain(names.get(latest.toActor) || latest.to_label || 'peer');
    const badge = latest.unread ? `${C.violet}● unread${C.reset}` : latest.acknowledged ? `${C.green}✓ ack${C.reset}` : `${C.slate}sent${C.reset}`;
    const msg = latest.text ? ` ${C.slate}· ${tidyHeadline(latest.text)}${C.reset}` : '';
    lines.push(padStyled(`${latest.unread ? C.violet : C.cyan}${from} → ${to}${C.reset} ${badge}${msg}`, width));
  } else {
    lines.push(padStyled(`${C.darkSlate}No signal traffic · ${cito.lifecycle}${C.reset}`, width));
  }
  return lines.slice(0, height);
}

// Use the same columns for the header and the data. A narrow Stage drops metrics
// before truncating the state; the full detail remains available in Inspect.
function stageColumns(width) {
  const lead = width >= 54 ? 8 : 3;
  const role = width >= 74 ? 17 : width >= 54 ? 13 : width >= 36 ? 10 : 0;
  const state = width >= 48 ? 12 : 9;
  const age = width >= 54 ? 8 : width >= 37 ? 5 : 0;
  const ctx = width >= 60 ? 5 : 0;
  const activity = Math.max(1, width - lead - role - state - age - ctx);
  return { lead, role, activity, state, age, ctx };
}

function renderStagePanel(panel, columns, width, number, selected, ui, cito, repos, sprite) {
  const { lead, role, activity, state, age, ctx } = columns;
  const meta = panel.meta ?? {};
  const attention = urgent(panel.display_state);
  const tone = STATE_COLOR[panel.display_state] ?? C.slate;
  const roleLabel = roleOf(panel);
  const host = plain(panel.host_id);
  const left = ui.grouping === 'host' ? host : roleLabel.length >= role ? roleLabel.replace(/ engineer$/, ' eng.') : roleLabel;
  const right = ui.grouping === 'host' ? roleLabel : host;
  const name = truncateCallsignPreservingRoman(panel.callsign || roleLabel, Math.max(1, role - 1));
  const project = projectLabel(panel, repos);
  const branch = plain(panel.detail?.git?.branch || meta.branch);
  const suffix = branch && project === repoBase(panel) ? ` ${C.slate}/ ${branch}` : '';
  const status = STATE_LABEL[panel.display_state] ?? statusText(panel.display_state);
  const cost = meta.cost ?? panel.detail?.usage?.cost;
  const costText = Number.isFinite(cost) ? `$${cost.toFixed(2)}` : '';
  const usage = Number.isFinite(meta.ctx) ? Math.round(meta.ctx) : null;
  const percent = usage === null ? '—' : `${usage}%`;
  const contextTone = usage >= 85 ? C.red : usage >= 70 ? C.amber : C.white;
  const unread = unreadCount(cito, panel);
  const runs = subagentCount(panel);
  const { primary: plan, additional, omitted } = runningPhases(panel.plan);
  const concurrent = additional.length + omitted;
  const companions = (panel.companions ?? []).filter((c) => ui.shells || c.kind === 'vectl-top');
  const badges = [
    panel.stale && `${C.red}STALE${C.reset}`,
    unread > 0 && `${C.violet}${unread} new${C.reset}`,
    plan ? `${C.violet}${plain(plan.id)} ${phaseCount(plan)}${concurrent ? ' +' + concurrent : ''}${C.reset}` :
      omitted && `${C.violet}${omitted} in progress${C.reset}`,
    runs && `${C.cyan}${plural(runs, 'run')}${C.reset}`,
    meta.rem > 0 && `${C.amber}${meta.rem} rem${C.reset}`,
    ...companions.map((c) => `${C.cyan}${plain(c.label || c.kind)}${c.stale ? '?' : ''}${C.reset}`),
  ].filter(Boolean).join(' ');
  const marker = selected ? `${C.bold}${C.violet}›${number}${C.reset}` : `${C.slate} ${number}${C.reset}`;
  const field = (v, n) => n > 0 ? padStyled(v, n - 1) + ' ' : '';
  const prefix = (i) => (i ? '   ' : marker + ' ') + (lead > 3 ? sprite[i] + ' ' : '');
  const projectLabelText = `${C.white}${project}${suffix}${C.reset}`;
  const badgeRoom = Math.max(0, activity - Math.min(visibleWidth(project), 10) - 2);
  const proj = badges && badgeRoom >= 5 ? pair(`${C.white}${project}${C.reset}`, truncateStyled(badges, badgeRoom), activity - 1)
    : projectLabelText;
  const upper = prefix(0) + field(`${C.bold}${C.white}${left}${C.reset}`, role) + field(proj, activity) +
    field(`${attention ? C.bold : ''}${tone}${status}${C.reset}`, state) +
    field(`${C.slate}${age >= 8 ? ageLabel(panel.age_sec) : formatAge(panel.age_sec)}${C.reset}`, age) +
    (ctx ? `${contextTone}${percent.padStart(ctx)}${C.reset}` : '');
  const location = right + (Number.isSafeInteger(panel.window_index) ? ' #' + panel.window_index : '');
  const lower = prefix(1) + field(`${C.slate}${name}${C.reset}`, role) +
    field(`${attention ? tone : C.slate}${curateHeadline(panel)}${C.reset}`, activity) +
    pair(`${C.slate}${location}${C.reset}`, age ? costText : '', state + age + ctx);
  return [upper, lower].map((s) => padStyled(s, width, selected ? C.bgSelected : ''));
}

function stage(groups, selectedKey, width, height, ui, snapshot, cito, useKitty, topOffset) {
  const repos = new Map();
  for (const p of snapshot.panels ?? []) repos.set(repoBase(p), (repos.get(repoBase(p)) || 0) + 1);
  const lines = Array(height).fill(''), regions = [], visible = [], kittyPlacements = [];
  const result = { lines, regions, visible, kittyPlacements };
  if (!height) return result;
  if (!groups.length) {
    lines[0] = `${C.slate}${clipText(snapshot.bootstrapping ? 'Waiting for fleet data…' : 'No agents in this view.', width)}${C.reset}`;
    return result;
  }

  const columns = stageColumns(width);
  const { lead, role, activity, state, age, ctx } = columns;
  const tall = width >= 32 && height >= 3;
  const heading = tall && height >= 5 && groups.some((group) => !group.compact);
  const slots = [];
  for (const group of groups) {
    const { panels, compact, label } = group;
    const count = compact || !tall ? 1 : 2;
    const across = compact && label === 'STANDBY' && width >= 80 ? 2 : 1;
    // In Persona mode the first column already carries the group on every row.
    if (height > count && (compact || ui.grouping === 'mission')) {
      slots.push({ heading: label, total: panels.length, count: 1 });
    }
    for (let i = 0; i < panels.length; i += across) {
      slots.push({ members: panels.slice(i, i + across), count, across });
    }
  }
  const capacity = height - Number(heading);
  const current = slots.findIndex((row) => row.members?.some((p) => p.panel_key === selectedKey));
  let start = Math.max(0, current), used = slots[start].count;
  while (start && used + slots[start - 1].count <= Math.ceil(capacity / 2)) used += slots[--start].count;
  let end = Math.max(0, current) + 1;
  while (end < slots.length && used + slots[end].count <= capacity) used += slots[end++].count;
  if (slots[end - 1].heading) used -= slots[--end].count;
  while (start && used + slots[start - 1].count <= capacity) used += slots[--start].count;
  let row = 0;
  if (heading) {
    let head = ' '.repeat(lead);
    const column = (text, size, key) => {
      if (!size) return;
      const here = ui.grouping === key;
      const col = visibleWidth(head) + 1;
      if (key) regions.push({ type: 'group', value: key, row: topOffset, col, end: col + size - 1 });
      head += padStyled(`${here ? C.bold + C.blue : C.slate}${text}${here ? ' ↑' : ''}${C.reset}`, size - 1) + ' ';
    };
    column(ui.grouping === 'host' ? 'HOST' : 'PERSONA', role, ui.grouping === 'host' ? 'host' : 'persona');
    column(activity >= 21 ? 'PROJECT / ACTIVITY' : 'PROJECT', activity, 'mission');
    column('STATE', state, 'attention');
    column('AGE', age);
    column(' CTX', ctx);
    lines[row++] = head;
  }

  // Space out two-line rows only when the entire selection fits.
  let extra = Math.max(0, capacity - used);
  const twoLine = slots.slice(start, end).filter((slot) => slot.count === 2).length;
  let activeRow = 0;
  for (const slot of slots.slice(start, end)) {
    if (slot.heading) {
      lines[row++] = sectionDivider(`${slot.heading} · ${slot.total}`, width);
      continue;
    }
    const w = Math.floor(width / slot.across);
    const y = row + topOffset;
    for (const [j, panel] of slot.members.entries()) {
      const selected = panel.panel_key === selectedKey;
      const number = visible.length < 9 ? String(visible.length + 1) : '·';
      visible.push(panel);
      regions.push({ type: 'panel', value: panel.panel_key, row: y, bottom: y + slot.count - 1, col: 1 + j * w, end: (j + 1) * w });
      if (slot.count === 1) {
        const prefix = `${selected ? C.violet + '›' : C.slate + ' '}${number}${C.reset}`;
        const who = truncateCallsignPreservingRoman(panel.callsign || roleOf(panel), 10);
        const project = projectLabel(panel, repos);
        const host = plain(panel.host_id);
        const state = STATE_LABEL[panel.display_state] || 'Shell';
        const context = Number.isFinite(panel.meta?.ctx) && w >= 40 ? ' ' + Math.round(panel.meta.ctx) + '%' : '';
        const detail = panel.display_state === 'idle' ? formatAge(panel.age_sec) + context : state;
        const content = `${prefix} ${padStyled(who, 10)} ${project} ${C.slate}${host}${C.reset}`;
        const text = pair(content, detail, w - 1);
        lines[row] += padStyled(text, w, selected ? C.bgSelected : '');
      } else {
        const spec = getKittySpriteSpec(panel, ui.tick);
        const sprite = useKitty || lead <= 3 ? ['    ', '    '] : renderHalfBlockSprite(spec.grid, '', true);
        if (useKitty && lead > 3) kittyPlacements.push({ ...spec, row: y, col: 4, cols: 4, rows: 2 });
        const [a, b] = renderStagePanel(panel, columns, width, number, selected, ui, cito, repos, sprite);
        lines[row] = a;
        lines[row + 1] = b;
      }
    }
    row += slot.count;
    if (slot.count === 2 && ++activeRow < twoLine && extra >= twoLine - activeRow) {
      row++;
      extra--;
    }
  }
  if (row < height && (start || end < slots.length)) {
    lines[row] = `${C.slate}${start ? '↑ ' : ''}${end < slots.length ? '↓ ' : ''}More agents · j/k or scroll${C.reset}`;
  }
  return result;
}

function inspectContent(panel, cito, width, nowMs) {
  if (!panel) return { pinned: [`${C.slate}Select an agent to inspect.${C.reset}`], body: [] };
  const meta = panel.meta ?? {};
  const detail = panel.detail ?? {};
  const branch = detail.git?.branch || meta.branch || '';
  const modelPart = plain([meta.model, meta.think].filter(Boolean).join(' '));
  const locPart = `${panel.session_label || panel.window_label || 'Workspace'}${Number.isSafeInteger(panel.window_index) ? `#${panel.window_index}` : ''}`;
  const archIcon = personaMonogram(meta.persona);
  const who = `${archIcon} ${plain(panel.callsign)} · ${roleOf(panel)}`;
  const anchor = `${C.bold}${C.white}${repoBase(panel)}${branch ? `:${plain(branch)}` : ''}${C.reset}`;
  const pinned = [pair(anchor, plain(locPart), width), pair(who, modelPart, width)];

  const stateColor = STATE_COLOR[panel.display_state] ?? C.slate;
  const age = ageLabel(panel.age_sec);
  const statusRow = `${stateColor}${STATE_LABEL[panel.display_state] ?? statusText(panel.display_state)} ${age}${C.reset} ${C.slate}· ${plain(panel.host_id)}${panel.stale ? ` · ${C.red}STALE${C.reset}` : ''}${C.reset}`;
  pinned.push(truncateStyled(statusRow, width));

  if (urgent(panel.display_state)) {
    const why = curateHeadline(panel);
    for (const line of wrapPlain(`› ${why}`, width, 2)) {
      pinned.push(`${stateColor}${line}${C.reset}`);
    }
  }
  pinned.push(`${C.darkSlate}${'─'.repeat(width)}${C.reset}`);

  const body = [], links = [];
  const pushSection = (heading) => {
    if (body.length) body.push('');
    body.push(sectionDivider(heading, width));
  };

  pushSection('TASK INTENT');
  if (detail.intent) {
    for (const row of wrapPlain(tidyHeadline(detail.intent), Math.max(8, width - 2), 4)) {
      body.push(`  ${C.white}${row}${C.reset}`);
    }
  } else {
    body.push(`  ${C.darkSlate}(no task intent reported)${C.reset}`);
  }

  const { primary: a, additional, omitted } = runningPhases(panel.plan);
  if (a || omitted) pushSection('VECTL · CURRENT');
  if (a) {
    for (let i = -1; i <= 1; i++) links.push([body.length + i, 'tab', 'plan']);
    body.push(truncateStyled(`  ${C.white}${phaseName(a)}${C.reset}`, width));
    body.push(truncateStyled(`  ${renderSegmentedBar(a.done ?? a.done_steps, a.claimed, a.total ?? a.total_steps, 8)} ${C.bold}${C.white}${phaseCount(a)}${C.reset} ${C.slate}steps · p Plan${C.reset}`, width));
    for (const phase of additional) {
      links.push([body.length, 'tab', 'plan']);
      body.push(phaseLine('Parallel', phase, width, C.violet));
    }
  }
  if (omitted) body.push(omittedWork(omitted));

  const subCount = subagentCount(panel);
  const remCount = meta.rem || 0;
  if (subCount > 0 || remCount > 0 || detail.subagents?.length) {
    pushSection(`LARVA · LIVE SUBAGENTS · ${subCount}${remCount ? `  ·  ${remCount} rem` : ''}`);
    for (const child of detail.subagents ?? []) {
      const phase = child.phase || child.status || 'active';
      const tool = child.active_tool || (child.thinking ? 'thinking' : '—');
      const ageStr = Number.isFinite(child.age_s) ? `${Math.round(child.age_s)}s` : '';
      body.push(truncateStyled(`  ${C.violet}↳${C.reset} ${C.white}${child.persona || 'Agent'}${C.reset} ${C.slate}· ${phase} · ${C.cyan}${tool}${C.reset}${ageStr ? ` ${C.slate}· ${ageStr}${C.reset}` : ''}`, width));
    }
    if (!detail.subagents?.length) body.push(`  ${C.slate}${subCount} active subagent${subCount === 1 ? '' : 's'}${C.reset}`);
  }

  const rawBindings = cito?.panel_bindings?.[panel.panel_key];
  const bindings = (Array.isArray(rawBindings) ? rawBindings : rawBindings ? [rawBindings] : []).filter(Boolean);
  if (bindings.length) {
    pushSection('⇄ CITO BINDINGS');
    for (const b of bindings) {
      const hub = plain(b.hub || 'local');
      const rawId = plain(b.public_id || b.publicId || b.listener_id || b.listenerId || b.id || 'listener');
      const shortId = rawId.replace(/(?:[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}|[\da-f]{16,})$/i, (t) => `${t.slice(0, 6)}…`);
      const u = b.unread_count ?? b.unreadCount ?? 0;
      const uText = u > 0 ? `${C.violet}● ${u} unread${C.reset}` : `${C.darkSlate}0 unread${C.reset}`;
      body.push(truncateStyled(`  ${C.cyan}${hub}${C.reset} ${C.slate}· ${shortId} · ${uText}`, width));
    }
  }

  pushSection('RECENT TOOL TRAIL');
  const inFlight = detail.in_flight ?? [];
  const tools = detail.tools ?? [];
  if (!inFlight.length && !tools.length) {
    const fallback = meta.tool || meta.last;
    body.push(truncateStyled(`  ${fallback ? `${C.white}${tidyHeadline(fallback)}` : `${C.darkSlate}(no tool trail reported)`}${C.reset}`, width));
  } else {
    for (const op of inFlight) {
      const el = formatDuration(op.elapsed_ms ?? (Number.isFinite(op.started_at) ? Math.max(0, nowMs - op.started_at) : NaN));
      body.push(truncateStyled(`  ${C.cyan}↻ ${op.name || 'Tool'}${C.reset}${el ? ` ${C.slate}${el}${C.reset}` : ''}${op.summary ? ` ${C.white}· ${op.summary}${C.reset}` : ''}`, width));
    }
    for (const op of [...tools].reverse().slice(0, 8)) {
      const err = Boolean(op.err || op.is_error);
      const dur = formatDuration(op.ms);
      body.push(truncateStyled(`  ${err ? `${C.red}×` : `${C.green}✓`}${C.reset} ${C.white}${op.name || 'Tool'}${C.reset}${dur ? ` ${C.slate}${dur}${C.reset}` : ''}${op.summary ? ` ${C.slate}· ${op.summary}${C.reset}` : ''}`, width));
    }
  }

  pushSection('GIT & USAGE');
  const git = detail.git;
  const dirtyText = git
    ? (git.dirty === 0 ? `${C.green}Clean (±0)${C.reset}` : `${C.amber}±${git.dirty} files${C.reset} (${C.green}+${git.ins ?? 0}${C.reset} ${C.red}-${git.del ?? 0}${C.reset})`)
    : `${C.darkSlate}No Git status${C.reset}`;
  const pathText = panel.cwd ? `${C.slate}${shortenPath(panel.cwd)}${C.reset}` : '';
  const wt = git?.wt ? ` ${C.violet}· wt${C.reset}` : '';
  body.push(truncateStyled(`  ${dirtyText}${pathText ? ` ${C.darkSlate}·${C.reset} ${pathText}` : ''}${wt}`, width));

  const usage = detail.usage;
  const cost = Number.isFinite(meta.cost) ? `$${meta.cost.toFixed(2)}` : Number.isFinite(usage?.cost) ? `$${usage.cost.toFixed(2)}` : '';
  if (usage) {
    const ctxTok = usage.ctx_tok ?? usage.ctx;
    const winTok = usage.win_tok ?? usage.win;
    const ctxStr = Number.isFinite(ctxTok) && Number.isFinite(winTok) && winTok > 0
      ? `CTX ${formatCompactNum(ctxTok)}/${formatCompactNum(winTok)} (${Math.round((100 * ctxTok) / winTok)}%)`
      : Number.isFinite(meta.ctx) ? `CTX ${Math.round(meta.ctx)}%` : '';
    const turns = Number.isFinite(usage.turns) ? `Turns ${usage.turns}` : '';
    body.push(truncateStyled(`  ${C.white}${[turns, ctxStr, cost].filter(Boolean).join(' · ')}${C.reset}`, width));
    const inTok = usage.in_tok ?? usage.input;
    const outTok = usage.out_tok ?? usage.output;
    const cacheTok = usage.cache_tok ?? usage.cacheRead;
    const hitPct = Number.isFinite(meta.cache) ? `${Math.round(meta.cache)}% hit`
      : Number.isFinite(inTok) && Number.isFinite(cacheTok) && inTok + cacheTok > 0
        ? `${Math.round((100 * cacheTok) / (inTok + cacheTok))}% hit` : '';
    const tokParts = [
      Number.isFinite(inTok) && `In ${formatCompactNum(inTok)}`,
      Number.isFinite(cacheTok) && `Cache ${formatCompactNum(cacheTok)}${hitPct ? ` (${hitPct})` : ''}`,
      Number.isFinite(outTok) && `Out ${formatCompactNum(outTok)}`,
    ].filter(Boolean);
    if (tokParts.length) body.push(truncateStyled(`  ${C.slate}${tokParts.join(' · ')}${C.reset}`, width));
  } else {
    const summaryLine = [
      Number.isFinite(meta.ctx) && `CTX ${Math.round(meta.ctx)}%`,
      Number.isFinite(meta.cache) && `Cache ${Math.round(meta.cache)}%`,
      cost,
    ].filter(Boolean).join(' · ');
    if (summaryLine) body.push(truncateStyled(`  ${C.slate}${summaryLine}${C.reset}`, width));
  }

  appendMemory(body, panel, width);
  if (panel.companions?.length) {
    pushSection('COMPANIONS');
    for (const companion of panel.companions) body.push('  ' + plain(companion.label || companion.kind) + (companion.stale ? ' · STALE' : ''));
  }
  return { pinned, body, links };
}

function runningPhases(plan) {
  const { parallel = [], parallelExtra = 0 } = plan ? phaseHorizon(plan) : {};
  const active = plan && !plan.complete && plan.active;
  return { primary: active || parallel[0], additional: active ? parallel : parallel.slice(1), omitted: parallelExtra };
}

const omittedWork = (n) => `${C.amber}+${plural(n, 'running phase')} · details omitted${C.reset}`;
const phaseCount = (phase) => `${phase.done ?? phase.done_steps ?? '—'}/${phase.total ?? phase.total_steps ?? '—'}`;
const phaseName = (phase) => [plain(phase.id), plain(phase.name)].filter(Boolean).join('  ');
const recentEvents = (events, now) => (events ?? []).filter((event) => event.ts <= now && event.ts >= now - 900_000).reverse();

function phaseLine(label, phase, width, tone, extra = '') {
  const isCurrent = label === 'Current' || label === 'Parallel';
  const left = `${tone}${label.padEnd(7)} ${C.reset}${isCurrent ? C.bold + C.white : C.slate}${phaseName(phase)}${C.reset}`;
  const right = `${isCurrent ? C.green : tone}${phaseCount(phase)}${C.reset}${extra}`;
  return pair(left, right, width);
}

function appendMemory(body, panel, width) {
  const memory = panel?.nunc;
  const count = memory?.count ?? panel?.meta?.nunc_count ?? memory?.slots?.length;
  if (!memory && !count) return;
  body.push('', sectionDivider(`NUNC MEMORY · ${plural(count ?? 0, 'slot')}`, width));
  for (const slot of memory?.slots ?? []) {
    const id = plain(slot.id);
    const lines = wrapPlain(shortenPath(slot.head || '—'), width - 11);
    for (const [i, line] of lines.entries()) {
      body.push(`${C.violet}${padStyled(i ? '' : id, 10)}${C.reset} ${line}`);
    }
  }
  if (!memory?.slots?.length) body.push(`${C.slate}Slot headers unavailable${C.reset}`);
  if (memory?.omitted > 0) body.push(`${C.slate}+${plural(memory.omitted, 'slot')} omitted${C.reset}`);
}

function appendSession(body, panel, width) {
  if (!panel) return;
  const m = panel.meta ?? {}, detail = panel.detail ?? {};
  const session = [plain(panel.host_id), plain(panel.session_label), Number.isSafeInteger(panel.window_index) ? '#' + panel.window_index : ''].filter(Boolean).join(' ');
  const who = `${C.bold}${C.white}${plain(panel.callsign)}${C.reset}  ${C.slate}${roleOf(panel)}${C.reset}`;
  const model = plain([m.model, m.think].filter(Boolean).join(' '));
  body.push('', sectionDivider(`SESSION · ${session}`, width), pair(who, model, width));
  const state = panel.display_state;
  const tone = STATE_COLOR[state] ?? C.slate;
  const status = state === 'blocked' ? 'Waiting for input' : STATE_LABEL[state] || statusText(state);
  const banner = urgent(state) ? C.bgUrgent : C.bgBar;
  const heading = `${C.bold}${tone} ${status}${panel.stale ? ' · STALE' : ''}${C.reset}`;
  body.push(padStyled(pair(heading, ageLabel(panel.age_sec) + ' ', width), width, banner));
  for (const line of wrapPlain(curateHeadline(panel), width - 2, urgent(state) ? Infinity : 2)) {
    body.push(padStyled(` ${C.white}${line}${C.reset}`, width, banner));
  }
  const u = detail.usage ?? {};
  const ctx = u.ctx_tok ?? u.ctx, win = u.win_tok ?? u.win, cost = m.cost ?? u.cost;
  const metrics = [
    Number.isFinite(ctx) && Number.isFinite(win) ? `Context ${formatCompactNum(ctx)}/${formatCompactNum(win)}`
      : Number.isFinite(m.ctx) && `CTX ${m.ctx}%`,
    Number.isFinite(m.cache) && `Cache ${m.cache}%`,
    Number.isFinite(u.turns) && `Turns ${formatCompactNum(u.turns)}`,
    Number.isFinite(cost) && `Cost $${cost.toFixed(2)}`,
  ].filter(Boolean);
  if (metrics.length) body.push('', ...wrapPlain(metrics.join('   '), width));
  const git = detail.git;
  if (git) {
    const files = Number.isFinite(git.dirty) ? git.dirty === 0 ? 'Clean' : plural(git.dirty, 'file') : '—';
    const branch = plain(git.branch || m.branch);
    body.push(`Git  ${files}   ${C.green}+${git.ins ?? '—'}${C.reset}  ${C.red}-${git.del ?? '—'}${C.reset}   ${C.slate}${repoBase(panel)}${branch ? '/' + branch : ''}${C.reset}`);
  }
  const runs = subagentCount(panel);
  if (runs || m.rem) {
    body.push('', sectionDivider(`LARVA · ${plural(runs, 'run')} · ${plural(m.rem || 0, 'reminder')}`, width));
    const children = detail.subagents ?? panel.subagents ?? [];
    for (const child of children) {
      const tool = child.thinking ? 'Thinking' : child.active_tool || child.phase;
      const name = `${C.cyan}●${C.reset} ${padStyled(roleName(child.persona), 17)}`;
      const id = width >= 55 ? ` ${C.slate}${clipText(child.id, 10)}${C.reset}` : '';
      const state = [plain(child.status), ageLabel(child.age_s)].filter(Boolean).join('  ');
      body.push(pair(`${name}${id}  ${plain(tool)}`, `${C.cyan}${state}${C.reset}`, width));
    }
    if (runs > children.length) body.push(`${C.slate}+${runs - children.length} without run details${C.reset}`);
  }
  appendMemory(body, panel, width);
}

function appendSteps(body, active, locked, width) {
  const steps = active.steps ?? [];
  const isLocked = (step) => step.locked || step.status === 'locked';
  const count = steps.filter(isLocked).length;
  const toggle = count ? `${count} locked · l ${locked ? 'Hide' : 'Show'}` : '';
  body.push('', sectionDivider('OPEN STEPS', width, toggle ? { label: toggle, style: C.blue } : null));
  for (const step of steps) {
    if (isLocked(step) && !locked) continue;
    const claimed = ['claimed', 'in_progress'].includes(step.status);
    const status = isLocked(step) ? 'Locked' : claimed ? 'Claimed' : cap(plain(step.status || 'Unknown'));
    const tone = isLocked(step) ? C.slate : claimed ? C.cyan : C.white;
    const name = `${plain(step.id)}  ${plain(step.name)}`;
    const firstWidth = Math.max(8, width - visibleWidth(status) - 2);
    const [first, ...rest] = wrapPlain(name, firstWidth);
    body.push(pair(`${tone}${claimed ? C.bold : ''}${first}${C.reset}`, `${tone}${status}${C.reset}`, width));
    for (const more of rest) body.push(`  ${tone}${more}${C.reset}`);
    const owner = step.agent ? roleName(step.agent) : '';
    const depends = step.depends_on?.length ? 'After ' + step.depends_on.map(plain).join(', ') : '';
    if (!depends && !owner) continue;
    if (visibleWidth(owner + depends) + 5 <= width && visibleWidth(depends) < width * 0.65) {
      body.push(`${C.slate}${pair('   ' + owner, depends, width)}${C.reset}`);
    } else {
      for (const part of [owner, depends].filter(Boolean)) {
        for (const line of wrapPlain(part, width - 3)) body.push(`${C.slate}   ${line}${C.reset}`);
      }
    }
  }
  if (active.omitted_steps > 0) body.push(`${C.amber}+${plural(active.omitted_steps, 'step')} omitted · v Vectl${C.reset}`);
  else if (!steps.length) body.push(`${C.slate}No open steps reported.${C.reset}`);
}

function planContent(panel, snapshot, locked, width, { history, nowMs = snapshot.generated_at_ms } = {}) {
  const pinned = [], body = [], links = [];
  const plan = panel?.plan;
  if (plan) {
    const recent = history?.recent(panel, nowMs) ?? (plan.recent_phases ?? [])
      .filter((p) => p.ts <= nowMs && p.ts >= nowMs - 900_000).sort((a, b) => b.ts - a.ts);
    const count = progressCount(planActivity(snapshot, panel, nowMs));
    const title = `${C.violet}${C.bold}VECTL${C.reset} / ${C.bold}${plain(plan.project) || repoBase(panel)}${C.reset}  ${C.slate}${plain(panel.host_id)}${C.reset}`;
    const activity = count > 0 ? `${C.green}+${count} in 15m${C.reset}` : '';
    pinned.push(pair(title, panel.stale ? `${C.amber}STALE${C.reset}` : activity, width));
    const completed = (row) => phaseLine('Done', row, width, C.green, ` · ${formatAge((nowMs - row.ts) / 1000)} ago`);
    if (recent.length) pinned.push(completed(recent[0]));
    if (plan.complete) {
      pinned.push(`${C.green}Plan complete${C.reset}`);
    } else {
      const active = plan.active;
      const { parallel = [], parallelExtra = 0, otherClaims, future, other, extra } = phaseHorizon(plan);
      if (active) {
        const claim = active.claimed > 0 ? `  ${C.cyan}${active.claimed} claimed${C.reset}` : '';
        pinned.push(phaseLine('Current', active, width, C.violet, (width >= 42 ? ' done' : '') + claim));
        if (width >= 36) {
          const cells = Math.min(width - 9, 37, Math.max(6, (active.total || 0) * 4 - 1));
          pinned.push('        ' + renderSegmentedBar(active.done ?? active.done_steps, active.claimed, active.total ?? active.total_steps, cells));
        }
      } else if (!parallel.length && !parallelExtra) pinned.push(`${C.slate}Current phase unavailable${C.reset}`);
      for (const phase of parallel) {
        const claim = phase.claimed > 0 ? `  ${C.cyan}${phase.claimed} claimed${C.reset}` : '';
        pinned.push(phaseLine(!active && phase === parallel[0] ? 'Current' : 'Parallel', phase, width, C.violet, claim));
      }
      if (parallelExtra) pinned.push(omittedWork(parallelExtra));
      if (otherClaims) pinned.push(`${C.cyan}${plural(otherClaims, 'step')} claimed in other phases${C.reset}`);
      if (future.length) pinned.push(phaseLine('Next', future[0], width, C.slate));
      if (active) {
        if (active.steps?.some((step) => step.locked || step.status === 'locked')) links.push([body.length + 1, 'locked']);
        appendSteps(body, active, locked, width);
      }
      if (future.length > 1 || other.length || extra > 0) {
        body.push('', sectionDivider('MORE OPEN PHASES', width));
        for (const row of future.slice(1)) body.push(phaseLine('Later', row, width, C.slate));
        for (const row of other) body.push(phaseLine('Other', row, width, C.slate));
        if (extra) body.push(`${C.slate}+${plural(extra, 'phase')} omitted · v Vectl${C.reset}`);
      }
    }
    if (plan.omitted > 0) body.push(`${C.slate}${plural(plan.omitted, 'phase')} missing from history${C.reset}`);
    if (recent.length > 1) body.push('', sectionDivider('ALSO COMPLETED · 15 MIN', width), ...recent.slice(1).map(completed));
  } else pinned.push(`${C.slate}No Vectl plan reported for this session.  d Inspect${C.reset}`);
  if (panel) links.push([body.length + 1, 'tab', 'inspect']);
  appendSession(body, panel, width);
  body.push('', sectionDivider('FLEET PULSE · 15 MIN', width));
  const events = recentEvents(snapshot.events, nowMs).slice(0, 12);
  if (!events.length) body.push(`${C.slate}No recent transitions observed.${C.reset}`);
  for (const ev of events) body.push(`${C.slate}${formatTime(ev.ts)}${C.reset}  ${plain(ev.text || ev.action || 'Status changed')}`);
  return { pinned, body, links };
}

function citoContent(cito, selectedKey, tick, width) {
  const names = new Map((cito.actors ?? []).map(({ id, label }) => [id, label]));
  const pinned = [
    truncateStyled(`${C.bold}${C.white}◈ CITO MESH${C.reset} ${C.slate}· ${cito.unread_count ?? '—'} unread · ${(cito.routes ?? []).length} routes · ${cito.lifecycle}${C.reset}`, width),
    `${C.darkSlate}${'─'.repeat(width)}${C.reset}`,
  ];
  const body = [`${C.slate}CITO ROUTES${C.reset}`], links = [];
  const panels = new Map((cito.actors ?? []).map(({ id, panel_key }) => [id, panel_key]));
  const pulseGlyph = ['→', '⇢', '⇒', '→'][Math.abs(tick) % 4];
  const biGlyph = ['↔', '⇄', '⇔', '↔'][Math.abs(tick) % 4];

  for (const route of cito.routes ?? []) {
    const from = names.get(route.from) ?? 'Peer';
    const to = names.get(route.to) ?? 'Peer';
    const selected = selectedKey && (route.from_panel_key === selectedKey || route.to_panel_key === selectedKey);
    const arrow = route.bidirectional ? biGlyph : pulseGlyph;
    const color = route.unread ? C.violet : selected ? C.cyan : C.white;
    const line = `  ${route.unread ? `${C.violet}● ` : ''}${color}${from} ${arrow} ${to}${C.reset}${route.unread ? ` ${C.violet}· ${route.unread} unread${C.reset}` : ''}`;
    body.push(padStyled(line, width, selected ? C.bgSelected : ''));
  }
  if (!(cito.routes ?? []).length) {
    body.push(`  ${C.darkSlate}${cito.source === 'disabled' ? 'No Cito observations available.' : 'No active routes.'}${C.reset}`);
  }
  if (cito.topology_counts?.omitted_active_routes) {
    body.push(`  ${C.slate}+${cito.topology_counts.omitted_active_routes} active routes omitted${C.reset}`);
  }
  if (cito.topology_counts?.standby_count) {
    body.push(`  ${C.slate}${cito.topology_counts.standby_count} on standby${C.reset}`);
  }

  body.push('', `${C.slate}TELEGRAPH LEDGER${C.reset}`);
  for (const sig of cito.signals ?? []) {
    const target = panels.get(sig.fromActor) || panels.get(sig.toActor);
    if (target) links.push([body.length, 'inspect_panel', target]);
    const from = names.get(sig.fromActor) || sig.from_label || '—';
    const to = names.get(sig.toActor) || sig.to_label || '—';
    const badge = sig.unread ? `${C.violet}● unread${C.reset}` : sig.acknowledged ? `${C.green}✓ ack${C.reset}` : `${C.slate}sent${C.reset}`;
    const msg = sig.text ? `${C.white}: ${tidyHeadline(sig.text)}${C.reset}` : '';
    body.push(truncateStyled(`  ${sig.unread ? C.violet : C.white}${from} → ${to}${C.reset}${msg} ${C.darkSlate}·${C.reset} ${badge}`, width));
  }
  if (!(cito.signals ?? []).length) body.push(`  ${C.darkSlate}No signals reported.${C.reset}`);
  return { pinned, body, links };
}

function renderChips(items, width, row, col, regions, rightAlign = false) {
  const admitted = [];
  const full = items.reduce((sum, [, label]) => sum + visibleWidth(label), 0);
  const spacing = full + (items.length - 1) * 2 <= width ? 2 : 1;
  let used = 0;
  for (const [type, label, value, active, customStyle] of items) {
    const w = visibleWidth(label);
    const gap = admitted.length ? spacing : 0;
    if (used + gap + w > width) continue;
    admitted.push({ type, label: plain(label), value, active, customStyle, w });
    used += gap + w;
  }
  const startOffset = rightAlign ? Math.max(0, width - used) : 0;
  let cursor = startOffset;
  const out = [];
  for (const [i, item] of admitted.entries()) {
    if (i) cursor += spacing;
    const x = col + cursor;
    if (item.type === 'move') {
      regions.push({ type: 'move', value: 1, row, col: x, end: x + 1 },
        { type: 'move', value: -1, row, col: x + 2, end: x + item.w - 1 });
    } else regions.push({ type: item.type, value: item.value, row, col: x, end: x + item.w - 1 });
    const label = item.active ? `${C.bold}${C.activeTab}${item.label}` :
      item.label.replace(/^(\s*\S+)/, `${C.blue}${C.bold}$1${C.reset}${item.customStyle ?? C.slate}`);
    out.push(label + C.reset);
    cursor += item.w;
  }
  return { text: out.join(' '.repeat(spacing)), width: used };
}

function buildInlineHeader(leftStyled, chipItems, totalW, row, colStart, regions) {
  const leftW = visibleWidth(leftStyled);
  const availForChips = Math.max(0, totalW - leftW - 1);
  if (availForChips < 6 || !chipItems.length) return padStyled(leftStyled, totalW);
  const right = renderChips(chipItems, availForChips, row, colStart + totalW - availForChips, regions, true);
  const gap = Math.max(1, totalW - leftW - right.width);
  return padStyled(`${leftStyled}${' '.repeat(gap)}${right.text}`, totalW);
}

function helpFrame(layout, panels, selected, hosts, cols, rows, at) {
  const keys = [
    ['j/k  ↓/↑', 'Select or scroll by one row'],
    ['PgUp/Dn', 'Move one page'],
    ['←  Esc', 'Return to Stage / leave Zen'],
    ['d  →', 'Inspect selected session'],
    ['p  l', 'Plan / toggle locked steps'],
    ['c', 'Cito / previous view'],
    ['Tab  [ ]', 'Cycle Workbench tabs'],
    ['1–9', 'Stage: open visible session'],
    ['1–3', 'Workbench: select tab'],
    ['s  h', 'Group / filter by host'],
    ['a  z', 'Shells / Zen (wide only)'],
    ['Enter', 'Open selected pane in Rex'],
    ['v', 'Focus or start Vectl monitor'],
    ['w  r', 'Rex window / refresh'],
    ['q  Ctrl+C', 'Return to Rex / exit Fleet'],
  ];
  const width = Math.min(56, cols), top = Math.max(0, Math.floor((rows - keys.length - 4) / 2));
  const left = ' '.repeat(Math.max(0, Math.floor((cols - width) / 2)));
  const lines = Array(rows).fill('');
  const entries = keys.flatMap(([k, v]) => wrapPlain(v, width - 11).map((text, i) =>
    `${C.bold}${C.blue}${(i ? '' : k).padEnd(11)}${C.reset}${text}`));
  const pageSize = Math.max(1, rows - top - 2);
  const maxScroll = Math.max(0, entries.length - pageSize);
  const scroll = Math.min(maxScroll, at || 0);
  const title = maxScroll ? 'HELP · ↑ ↓ Scroll' : 'KEYBOARD SHORTCUTS';
  const cards = [sectionDivider(title, width), ...entries.slice(scroll, scroll + pageSize)];
  for (const [i, text] of cards.slice(0, Math.max(0, rows - top - 1)).entries()) {
    lines[top + i] = left + padStyled(text, width);
  }
  if (rows) lines[Math.min(rows - 1, top + cards.length + 1)] = left + padStyled('Esc  Close help     Ctrl+C  Exit', width, C.bgSelected);
  return { lines, layout, panels, selected, hosts, scroll, maxScroll, pageSize, regions: [], visible: [], kittyPlacements: [] };
}

function stageSummary(panels, width) {
  const agents = panels.filter((p) => p.kind !== 'shell');
  const total = (fn) => agents.reduce((n, p) => n + Number(fn(p) || 0), 0);
  const count = (...states) => total((p) => states.includes(p.display_state));
  const n = count('blocked', 'error', 'unattended');
  const compact = width < 77;
  const cells = [
    [n, n === count('blocked') ? 'blocked' : 'urgent', C.amber],
    [count('working'), compact ? 'work' : 'working', C.cyan],
    [count('sub_wait', 'rem_wait'), compact ? 'wait' : 'waiting', C.violet],
    [count('done'), 'done', C.green],
    [count('idle'), 'idle', C.slate],
    [total(subagentCount), 'runs', C.slate],
    [total((p) => p.meta?.rem), compact ? 'rem' : 'reminders', C.slate],
  ];
  const entries = cells.map(([value, label, tone]) => `${value ? tone : C.darkSlate}${value} ${value === 1 && ['runs','reminders'].includes(label) ? label.slice(0,-1) : label}${C.reset}`);
  return entries.join(compact ? ' ' : '  ');
}

function pulseDock(snapshot, now, panels, width, firstRow, regions) {
  const keys = new Set(panels.map((p) => p.panel_key));
  const lines = [sectionDivider('FLEET PULSE · 15 MIN', width)];
  for (const event of recentEvents(snapshot.events, now).slice(0, 2)) {
    const tone = urgent(event.to) ? C.amber : event.to === 'done' ? C.green : C.cyan;
    const time = ageLabel((now - event.ts) / 1000);
    const who = padStyled(plain(event.actor), 12);
    const detail = event.reason ? `  ${C.slate}${plain(event.reason)}${C.reset}` : '';
    if (keys.has(event.panel_key)) {
      regions.push({ type: 'inspect_panel', value: event.panel_key, row: firstRow + lines.length, col: 1, end: width });
    }
    lines.push(padStyled(`${C.slate}${time.padStart(7)}${C.reset}  ${C.bold}${who}${C.reset} ${tone}${plain(event.action || event.text)}${C.reset}${detail}`, width));
  }
  return lines;
}

export function renderCockpit(snapshot, ui, { cols, rows }, notice = '', opts = {}) {
  const cito = snapshot.cito ?? buildCitoModel();
  const groups = groupRoster({ ...snapshot, cito }, ui);
  const panels = groups.flatMap((group) => group.panels);
  const selected = panels.find((panel) => panel.panel_key === ui.selected) ?? panels[0];
  const hosts = (snapshot.hosts ?? []).map((host) => host.host_id);
  const layout = layoutFor({ cols, rows }, ui);
  if (ui.help) return helpFrame(layout, panels, selected, hosts, cols, rows, ui.helpScroll);
  const stageOn = layout.dual || layout.surface === 'stage';
  const workOn = layout.dual || layout.surface === 'workbench';
  const stageWidth = layout.dual ? layout.splitCol - 1 : cols;
  const workWidth = layout.dual ? cols - layout.splitCol : cols;
  const workCol = layout.dual ? layout.splitCol + 1 : 1;
  const regions = [];
  const now = opts.nowMs ?? snapshot.generated_at_ms;
  const citoAvailable = cito.source !== 'disabled' && (cito.routes?.length || cito.signals?.length || cito.unread_count || cito.actors?.length);
  const locked = ['locked', `l Locked ${ui.locked ? 'on' : 'off'}`];
  const expand = ['help', '? Help', null, false, C.blue];
  const stageActions = [
    ...(stageOn && stageWidth >= 74 ? [['move', 'j/k Select']] : []),
    ['open', 'Enter Open', null, false, C.blue], ['vectl', 'v Vectl'], ['window', 'w Win'],
    ['refresh', 'r Refresh'], ['shells', 'a Shells', null, ui.shells], ...(layout.wide ? [['zen', 'z Zen', null, Boolean(ui.zen)]] : []),
  ];
  const filters = [
    ['sort', `s ${cap(ui.grouping)}`, null, false, C.blue],
    ui.host ? ['host_clear', `h ${clipText(ui.host, 10)} ×`, ui.host, true] : ['host', 'h All hosts', null, false, C.blue],
  ];
  const tabButtons = tabs.map((tab, i) => ['tab', ` ${i+1} ${cap(tab)} `, tab, ui.tab === tab && workOn, C.blue]);
  const compactTabs = tabs.map((tab, i) => ['tab', `${i+1} ${cap(tab).slice(0, 3)}`, tab, ui.tab === tab && workOn]);
  const zone = (active, label) => `${active ? C.bold + C.violet + '●' : C.slate + '○'} ${label}${ui.zen ? ' · ZEN' : ''}${C.reset}`;
  const benchLabel = zone(ui.focus === 'workbench', 'WORKBENCH · ' + cap(ui.tab));
  const stageLabel = zone(ui.focus === 'stage', 'STAGE');
  const top = [];
  if (!layout.dual) {
    const title = stageOn ? stageLabel : benchLabel;
    const buttons = [['tab', 'Stage', 'stage', stageOn], ...(cols >= 58 ? tabButtons : compactTabs)];
    if (cols >= 64) top.push(buildInlineHeader(title, buttons, cols, 1, 1, regions));
    else {
      top.push(padStyled(title, cols));
      top.push(padStyled(renderChips(buttons, cols, 2, 1, regions).text, cols));
    }
  }

  const left = [], right = [];
  let stageArea = { visible: [], kittyPlacements: [] };
  if (stageOn) {
    if (layout.dual) {
      const count = panels.filter((p) => p.kind !== 'shell').length;
      const meta = `${plural(count, 'agent')} / ${plural(ui.host ? 1 : hosts.length, 'host')}`;
      const stale = snapshot.stale ? `  ${C.amber}STALE` : '';
      left.push(buildInlineHeader(`${stageLabel}   ${C.slate}${meta}${stale}${C.reset}`, filters, stageWidth, 1, 1, regions));
      regions.push({ type: 'tab', value: 'stage', row: 1, col: 1, end: 7 });
      left.push(padStyled(stageSummary(panels, stageWidth), stageWidth));
      if (rows >= 34) left.push('');
    } else {
      left.push(...top);
      const short = `${panels.length} shown${snapshot.stale ? ' · STALE' : ''}`;
      left.push(buildInlineHeader(cols >= 92 ? stageSummary(panels, cols - 28) : short, filters, cols, left.length + 1, 1, regions));
    }
    const compact = rows < 26;
    const charts = rows >= 36 && stageWidth >= 74 && snapshot.hosts?.some((h) => h.history?.some(Boolean));
    const hostRegions = [];
    const dock = rows < 10 ? [] : renderHostDock(snapshot, stageWidth, ui, compact, hostRegions, charts);
    const pulseHeight = rows >= 34 && stageWidth >= 62 ? Math.min(2, recentEvents(snapshot.events, now).length) : 0;
    const showCito = !layout.dual && citoAvailable && rows >= 10;
    const budget = rows - left.length - dock.length - 1 - (pulseHeight ? pulseHeight + 1 : 0) - (showCito ? 1 : 0);
    stageArea = stage(groups, selected?.panel_key, stageWidth, Math.max(0, budget), ui, snapshot, cito, opts.useKitty, left.length + 1);
    regions.push(...stageArea.regions);
    left.push(...stageArea.lines);
    if (pulseHeight) left.push(...pulseDock(snapshot, now, panels, stageWidth, left.length + 1, regions));
    for (const hit of hostRegions) regions.push({ ...hit, row: hit.row + left.length, bottom: hit.bottom + left.length });
    left.push(...dock);
    if (showCito) left.push(...renderCitoBusDock(cito, stageWidth, 1, selected?.panel_key, ui.tick, left.length + 1, 1, regions, now));
    const stageButtons = layout.dual ? stageActions : [...stageActions.slice(0, 2), ['back', 'Esc Back'], ...stageActions.slice(2)];
    const footer = notice ? `${C.bold}${C.amber}${clipText(notice, stageWidth)}${C.reset}`
      : renderChips([...stageButtons, expand], stageWidth, rows, 1, regions).text;
    left.push(padStyled(footer, stageWidth, C.bgBar));
  }

  let scroll = 0, maxScroll = 0, pageSize = 1;
  if (workOn) {
    if (layout.dual) {
      right.push(buildInlineHeader(benchLabel, workWidth >= 53 ? tabButtons : compactTabs, workWidth, 1, workCol, regions));
      regions.push({ type: 'tab', value: ui.tab, row: 1, col: workCol, end: workCol + 10 });
      if (rows >= 34) right.push(`${C.darkSlate}${'─'.repeat(workWidth)}${C.reset}`);
    } else right.push(...top);
    const showCito = ui.tab !== 'cito' && citoAvailable && rows >= 10;
    const citoRows = !showCito ? 0 : !layout.dual ? 1 : rows >= 34 ? 7 : rows >= 26 ? 5 : 1;
    const height = Math.max(0, rows - right.length - citoRows - 1);
    const doc = ui.tab === 'plan' ? planContent(selected, snapshot, ui.locked, workWidth, opts)
      : ui.tab === 'cito' ? citoContent(cito, selected?.panel_key, ui.tick || 0, workWidth)
        : inspectContent(selected, cito, workWidth, now);
    // Leave at least one scrollable line in a short window.
    const fixed = Math.min(doc.pinned.length, Math.max(0, height - 1));
    const body = doc.pinned.slice(fixed).concat(doc.body);
    pageSize = Math.max(1, height - fixed);
    maxScroll = Math.max(0, body.length - pageSize);
    scroll = Math.max(0, Math.min(maxScroll, ui.scroll[ui.tab] ?? 0));
    const firstRow = right.length + doc.pinned.length + 1 - scroll;
    for (const [index, type, value] of doc.links ?? []) {
      const row = firstRow + index;
      if (row > right.length + fixed && row <= right.length + height) {
        regions.push({ type, value, row, col: workCol, end: workCol + workWidth - 1 });
      }
    }
    right.push(...doc.pinned.slice(0, fixed), ...body.slice(scroll, scroll + pageSize));
    while (right.length < rows - citoRows - 1) right.push('');
    if (citoRows) {
      right.push(...renderCitoBusDock(cito, workWidth, citoRows, selected?.panel_key, ui.tick, right.length + 1, workCol, regions, now));
      while (right.length < rows - 1) right.push('');
    }
    const controls = [
      ['views', 'Tab Views', null, false, C.blue],
      ...(ui.tab === 'plan' && selected?.plan?.active ? [locked] : []),
      ...(scroll > 0 ? [['scroll', '↑', -1, false, C.cyan]] : []),
      ...(scroll < maxScroll ? [['scroll', '↓', 1, false, C.cyan]] : []),
      ['cito', 'c Cito'],
      layout.dual ? ['return', 'q Back'] : ['back', 'Esc Back'], expand,
      ...(!layout.dual ? stageActions : []),
    ];
    const footer = notice && !layout.dual ? `${C.amber}${clipText(notice, workWidth)}${C.reset}`
      : renderChips(controls, workWidth, rows, workCol, regions).text;
    right.push(padStyled(footer, workWidth, C.bgBar));
  }
  const lines = Array.from({ length: rows }, (_, i) => {
    if (!layout.dual) return padStyled((stageOn ? left : right)[i] ?? '', cols);
    return `${padStyled(left[i] ?? '', stageWidth)}${C.darkSlate}│${C.reset}${padStyled(right[i] ?? '', workWidth)}`;
  });
  return { lines, layout, panels, selected, visible: stageArea.visible, hosts, scroll, maxScroll, pageSize,
    regions: regions.filter((region) => region.row <= rows && region.end <= cols),
    kittyPlacements: stageArea.kittyPlacements };
}
