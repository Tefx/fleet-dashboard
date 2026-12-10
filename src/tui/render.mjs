import { homedir } from 'node:os';
import { stripVTControlCharacters } from 'node:util';
import { formatRoleLabel, personaArchetype } from '../core/persona.mjs';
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
  cyan: `${ESC}38;5;45m`,
  green: `${ESC}38;5;42m`,
  amber: `${ESC}38;5;214m`,
  red: `${ESC}38;5;196m`,
  violet: `${ESC}38;5;141m`,
  blue: `${ESC}38;5;75m`,
  slate: `${ESC}38;5;245m`,
  darkSlate: `${ESC}38;5;240m`,
  white: `${ESC}38;5;255m`,
  bgSelected: `${ESC}48;5;236m`,
  bgUrgent: `${ESC}48;2;45;28;16m`,
};

const SGR_TOKEN_RE = /(\x1b\[[0-9;:]*m)/g;
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const plain = (text) => stripVTControlCharacters(String(text ?? '')).replace(/[\p{Cc}\p{Bidi_Control}]/gu, ' ');
const urgent = (state) => ['blocked', 'error', 'unattended'].includes(state);
const cap = (name) => name ? name[0].toUpperCase() + name.slice(1) : '';
const tabs = ['inspect', 'plan', 'cito'];

const STATE_LABEL = {
  blocked: '🛑 Need',
  error: '❌ Error',
  unattended: '⚠️ Unattended',
  working: '⚡ Work',
  sub_wait: '📡 Sub',
  rem_wait: '⏰ Wait',
  done: '🎉 Done',
  idle: '💤 Idle',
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

const PERSONA_EMOJI = {
  commander: '👑',
  architect: '📐',
  forgemaster: '🔨',
  crab: '🦀',
  detective: '🔍',
  engineer: '⚡',
};

const PERSONA_SHORT = {
  'vectl-orchestrator': 'orch',
  'software-architect': 'arch',
  forgemaster: 'frg',
  'python-engineer': 'py',
  'rust-engineer': 'rs',
  'frontend-engineer': 'ts',
  'uiux-designer': 'ui',
  'uiux-auditor': 'ui',
  'pathway-auditor': 'aud',
  'structural-auditor': 'aud',
  'gate-reviewer': 'gate',
  'vectl-planner': 'plan',
  executor: 'exec',
  general: 'gen',
};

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
  const d = Math.max(0, Math.min(size, Math.round(((done ?? 0) * size) / total)));
  const c = Math.max(0, Math.min(size - d, Math.round(((claimed ?? 0) * size) / total)));
  const rem = Math.max(0, size - d - c);
  return `${C.green}${'━'.repeat(d)}${C.cyan}${'╸'.repeat(c)}${C.darkSlate}${'─'.repeat(rem)}${C.reset}`;
}

function renderProgressBar(panel, mini = false) {
  const plan = panel.plan;
  if (plan?.active) {
    const a = plan.active;
    const done = a.done ?? a.done_steps ?? 0;
    const total = a.total ?? a.total_steps ?? 0;
    const claimed = a.claimed ?? 0;
    const ahead = !mini && Number.isFinite(plan.total_phases) && Number.isFinite(plan.done_phases)
      ? Math.max(0, plan.total_phases - plan.done_phases - 1)
      : null;
    const prefix = !mini && a.id ? `${C.slate}${a.id}${C.reset} ` : '';
    const tail = ahead !== null ? ` ${C.slate}· ${ahead} ahead${C.reset}` : '';
    return `${prefix}${renderSegmentedBar(done, claimed, total, mini ? 4 : 6)} ${C.white}${done}/${total}${C.reset}${tail}`;
  }
  if (plan && Number.isFinite(plan.total_phases) && plan.total_phases > 0) {
    const done = plan.done_phases ?? 0;
    const total = plan.total_phases;
    return plan.complete || done === total
      ? `${C.green}✓${total}p${C.reset}`
      : `${C.slate}📋${done}/${total}p${C.reset}`;
  }
  const ctx = panel.meta?.ctx;
  if (!Number.isFinite(ctx)) return `${C.darkSlate}${mini ? '—' : 'CTX —'}${C.reset}`;
  const pct = Math.max(0, Math.min(100, Math.round(ctx)));
  const size = mini ? 4 : 6;
  const fill = Math.round((pct * size) / 100);
  const color = pct >= 85 ? C.red : pct >= 75 ? C.amber : C.cyan;
  return `${color}${mini ? '' : 'CTX '}${'▰'.repeat(fill)}${'▱'.repeat(size - fill)} ${pct}%${C.reset}`;
}

function truncateCallsignPreservingRoman(callsign, maxCols) {
  const name = plain(callsign);
  if (visibleWidth(name) <= maxCols) return name;
  const suffix = name.match(/ ([IVXLCDM]+)$/)?.[0] || '';
  if (!suffix || visibleWidth(suffix) >= maxCols) return clipText(name, maxCols);
  return clipText(name.slice(0, -suffix.length), Math.max(1, maxCols - visibleWidth(suffix))) + suffix;
}

function compactRole(panel, maxCols) {
  if (panel.kind === 'shell' || panel.kind === 'vectl-top') {
    return panel.kind === 'vectl-top' ? `${C.cyan}📊 vectl${C.reset}` : `${C.slate}🐚 shell${C.reset}`;
  }
  const persona = panel.meta?.persona || '';
  const arch = personaArchetype(persona);
  const icon = PERSONA_EMOJI[arch] || '🤖';
  const short = PERSONA_SHORT[persona] || persona.slice(0, 4) || 'agt';
  const name = panel.callsign || formatRoleLabel(persona, '', true);
  const prefix = `${icon}${short} · `;
  const fullW = visibleWidth(prefix) + visibleWidth(name);
  if (fullW <= maxCols) return `${C.slate}${icon}${short} · ${C.white}${name}${C.reset}`;
  const iconOnlyPrefix = `${icon} `;
  if (maxCols < visibleWidth(prefix) + 5) {
    return `${icon} ${C.white}${truncateCallsignPreservingRoman(name, Math.max(1, maxCols - visibleWidth(iconOnlyPrefix)))}${C.reset}`;
  }
  return `${C.slate}${icon}${short}${C.darkSlate}·${C.white}${truncateCallsignPreservingRoman(name, Math.max(1, maxCols - visibleWidth(icon) - visibleWidth(short) - 1))}${C.reset}`;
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

function hostPill(panel) {
  if (panel.host_id === 'local') return `${C.slate}💻Loc${C.reset}`;
  const host = plain(panel.host_id || 'remote');
  return `${C.violet}🌐${host.length > 12 ? host.slice(0, 11) + '…' : host}${C.reset}`;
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
  if (state === 'unattended') return 'Plan has claimed steps with 0 subagents & 0 reminders';
  if (state === 'idle') return tidyHeadline(panel.meta?.last || 'Idle');
  if (panel.meta?.tool) return `🔧 ${tidyHeadline(panel.meta.tool)}`;
  if (panel.detail?.in_flight?.length) {
    const op = panel.detail.in_flight[0];
    return `↻ ${op.name || 'Tool'}${op.summary ? ` · ${tidyHeadline(op.summary)}` : ''}`;
  }
  if (panel.meta?.last) return tidyHeadline(panel.meta.last);
  return state === 'done' ? 'Completed turn — ready for review' : '💭 Reasoning…';
}

function jumpLabel(panel) {
  const kind = panel.meta?.blocked_kind || panel.kind || '';
  if (panel.display_state === 'blocked') {
    if (kind === 'permission') return '[⏎ Approve]';
    if (kind === 'question' || kind === 'auth') return '[⏎ Answer]';
  }
  return '[⏎ Open]';
}

function displayPlanStepId(stepId, phaseId) {
  const id = plain(stepId || '');
  const pid = plain(phaseId || '');
  if (!id) return '';
  if (pid) {
    for (const sep of ['.', '-', '/']) {
      const prefix = `${pid}${sep}`;
      if (id.startsWith(prefix) && id.length > prefix.length) return id.slice(prefix.length);
    }
  }
  return id;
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
      persona: panel.meta?.persona || 'Agent',
    }[ui.grouping] ?? `${repoBase(panel)} · ${panel.host_id}`;
    const id = ui.grouping === 'mission'
      ? JSON.stringify([label, panel.cwd || panel.plan?.project || panel.panel_key])
      : label;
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
  const groups = [...entries.values()].sort(({ label: a }, { label: b }) => ui.grouping === 'attention'
    ? rank.indexOf(a) - rank.indexOf(b)
    : a.localeCompare(b));
  if (hangar.length) groups.push({ label: '💤 STANDBY HANGAR', panels: hangar, compact: true });
  if (shells.length) groups.push({ label: '🐚 STANDALONE SHELLS', panels: shells, compact: true });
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

function renderHostDock(snapshot, width, ui, compact, rowStart, colStart, regions) {
  const hosts = snapshot.hosts ?? [];
  if (!hosts.length) return [];
  const priority = ['offline', 'overloaded', 'elevated', 'stale', 'unavailable', 'eco', 'nominal'];
  const counts = new Map();
  for (const p of snapshot.panels ?? []) {
    if (!counts.has(p.host_id)) counts.set(p.host_id, { blocked: 0, working: 0, idle: 0, total: 0 });
    const c = counts.get(p.host_id);
    c.total++;
    if (urgent(p.display_state)) c.blocked++;
    else if (p.display_state === 'idle') c.idle++;
    else c.working++;
  }
  const ranked = hosts.map((h) => ({ ...h, level: classifyHostLoad(h, snapshot.generated_at_ms) })).sort((a, b) =>
    priority.indexOf(a.level) - priority.indexOf(b.level) || (b.sys?.load1 ?? 0) - (a.sys?.load1 ?? 0));
  const iconColor = (level) => level === 'offline' || level === 'overloaded' ? C.red
    : level === 'elevated' ? C.amber : level === 'nominal' ? C.green : C.slate;
  const iconChar = (level) => level === 'offline' ? '✕' : level === 'overloaded' ? '▲'
    : level === 'elevated' ? '◆' : level === 'nominal' ? '●' : '○';
  const lines = [];
  if (!compact) lines.push(sectionDivider('Host Telemetry', width));
  const limit = compact ? 1 : Math.min(3, ranked.length);
  const hostColW = width >= 66 ? 12 : width >= 54 ? 10 : 8;
  const showCounters = !compact && width >= 56;
  const loadLabel = width >= 50 ? 'Load1' : 'Ld';
  for (let i = 0; i < limit; i++) {
    const h = ranked[i];
    const c = counts.get(h.host_id) ?? { blocked: 0, working: 0, idle: 0, total: 0 };
    const selected = ui.host === h.host_id;
    const hostName = clipText(h.host_id, hostColW);
    const padHost = `${hostName}${' '.repeat(Math.max(0, hostColW - visibleWidth(hostName)))}`;
    const stats = showCounters
      ? `${c.blocked ? C.red : C.darkSlate}🛑${c.blocked}${C.reset} ${c.working ? C.cyan : C.darkSlate}⚡${c.working}${C.reset} ${c.idle ? C.slate : C.darkSlate}💤${c.idle}${C.reset}`
      : `${C.slate}${c.total}ag${C.reset}`;
    const sys = h.sys;
    let metrics = h.reachable
      ? `${C.slate}CPU${C.reset} ${C.darkSlate}—${C.reset} ${C.slate}RAM${C.reset} ${C.darkSlate}—${C.reset}${compact ? '' : ` ${C.slate}${loadLabel}${C.reset} ${C.darkSlate}—${C.reset}`}`
      : `${iconColor(h.level)}${h.level}${C.reset}`;
    if (sys) {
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
    const overflow = compact && ranked.length > 1 ? ` ${C.slate}+${ranked.length - 1}h${C.reset}` : '';
    const line = `${iconColor(h.level)}${iconChar(h.level)}${C.reset} ${selected ? `${C.bold}${C.cyan}` : C.white}${padHost}${C.reset} ${stats} ${C.darkSlate}·${C.reset} ${metrics}${overflow}`;
    const rowNum = rowStart + lines.length;
    regions.push({ type: 'host_pick', value: h.host_id, row: rowNum, col: colStart, end: colStart + width - 1 });
    lines.push(padStyled(line, width, selected ? C.bgSelected : ''));
  }
  return lines;
}

/** Multi-line Cito Mesh topology dock (fitted inside right Workbench column or narrow pill). */
function renderCitoBusDock(cito, width, height, selectedKey, tick, rowStart, colStart, regions) {
  if (height <= 0 || width <= 0) return [];
  const unread = cito.unread_count ?? 0;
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
    const leftText = `${unread > 0 ? C.violet : C.cyan}⇄ ${summaryStr}${C.reset} ${C.slate}· ${cito.lifecycle}${C.reset}`;
    if (width > btnW + 8) {
      regions.push({ type: 'cito', value: 'cito', row: rowStart, col: colStart + width - btnW, end: colStart + width - 1 });
      return [`${padStyled(leftText, width - btnW - 1)} ${C.cyan}${btn}${C.reset}`];
    }
    return [padStyled(leftText, width)];
  }

  const lines = [];
  lines.push(sectionDivider(`◈ ${summaryStr}`, width, { type: 'cito', value: 'cito', label: '[c:Expand]', style: C.cyan }, rowStart, colStart, regions));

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

function stage(groups, selectedKey, width, height, ui, snapshot, cito, useKitty, topOffset) {
  const repoCounts = new Map();
  for (const p of snapshot.panels ?? []) {
    const r = repoBase(p);
    repoCounts.set(r, (repoCounts.get(r) || 0) + 1);
  }
  const cards = [], headings = new Map();
  let end = 0;
  for (const { label, panels, compact } of groups) {
    const headingRow = end++;
    headings.set(headingRow, { label, renderedCards: 0 });
    for (const panel of panels) {
      const tall = !compact && height >= 6 && width >= 40;
      const count = tall ? 5 : 1;
      cards.push({ panel, row: end, count, tall, compact, headingRow });
      end += count;
    }
  }
  const current = cards.find((card) => card.panel.panel_key === selectedKey);
  let start = height
    ? Math.min(Math.max(0, end - height), Math.max(0, (current?.row ?? 0) - Math.min(Math.floor(height / 3), Math.max(0, height - (current?.count ?? 1)))))
    : 0;
  const clippedTop = cards.find((c) => c.tall && c.row < start && c.row + c.count > start);
  if (clippedTop && current && clippedTop.panel.panel_key !== current.panel.panel_key) {
    start = clippedTop.row + clippedTop.count;
  }

  const lines = Array(height).fill('');
  const regions = [];
  const visible = [];
  const kittyPlacements = [];
  const tick = ui.tick || 0;

  if (!cards.length && height) {
    lines[0] = `${C.slate}${clipText(snapshot.bootstrapping ? 'Waiting for fleet data…' : 'No agents in this view.', width)}${C.reset}`;
    return { lines, regions, visible, kittyPlacements };
  }

  const spriteWidth = useKitty ? 12 : 10;

  for (const { panel, row, count, tall, headingRow } of cards) {
    if (row + count <= start || row >= start + height) continue;
    const offset = row - start;
    const active = panel.panel_key === selectedKey;
    if (tall && offset + count > height && !active) continue;
    headings.get(headingRow).renderedCards++;

    const isUrgent = urgent(panel.display_state);
    const bg = active ? C.bgSelected : isUrgent ? C.bgUrgent : '';
    const color = STATE_COLOR[panel.display_state] ?? C.slate;
    const number = offset >= 0 && visible.length < 9 ? `${visible.length + 1}` : '·';
    if (offset >= 0) visible.push(panel);

    const children = subagentCount(panel);
    const companions = (panel.companions ?? []).filter((c) => ui.shells || c.kind === 'vectl-top');
    const unread = unreadCount(cito, panel);
    const age = formatAge(panel.age_sec);
    const stateBadge = `${STATE_LABEL[panel.display_state] ?? statusText(panel.display_state)}${age ? ` ${age}` : ''}`;

    if (!tall) {
      const proj = projectLabel(panel, repoCounts);
      const role = compactRole(panel, 18);
      const host = hostPill(panel);
      const bar = panel.kind === 'shell' ? '' : ` ${renderProgressBar(panel, true)}`;
      const comp = companions.length ? ` ${C.cyan}${companions.map((c) => c.label).join(',')}${C.reset}` : '';
      const barChar = active ? `${color}▸${C.reset}` : ' ';
      const rowText = `${barChar} ${C.slate}[${number}]${C.reset} ${C.white}${clipText(proj, 18)}${C.reset} ${role} ${host} ${color}${stateBadge}${C.reset}${bar}${comp}`;
      lines[offset] = padStyled(rowText, width, bg);
      regions.push({ type: 'panel', value: panel.panel_key, row: offset + topOffset, bottom: offset + topOffset, col: 1, end: width });
      continue;
    }

    const contentW = Math.max(10, width - spriteWidth - 1);
    const fullyVisible = offset >= 0 && offset + count <= height;
    const spec = getKittySpriteSpec(panel, tick, false);
    const kittyOk = Boolean(useKitty && fullyVisible);
    const fallbackSprite = kittyOk ? null : renderHalfBlockSprite(spec.grid, bg);
    if (kittyOk) {
      kittyPlacements.push({ ...spec, row: offset + topOffset, col: 1, cols: 12, rows: 5 });
    }

    const hostStr = hostPill(panel);
    const hostW = visibleWidth(hostStr);
    const lead = `${color}${active ? '▸' : ' '}${C.reset}${C.slate}[${number}]${C.reset} `;
    const leadW = visibleWidth(lead);
    const midBudget = Math.max(6, contentW - leadW - hostW - 2);
    const projBudget = Math.max(4, Math.min(22, Math.floor(midBudget * 0.54)));
    const projText = clipText(projectLabel(panel, repoCounts), projBudget);
    const roleBudget = Math.max(4, midBudget - visibleWidth(projText) - 1);
    const roleText = compactRole(panel, roleBudget);
    const leftId = `${lead}${C.bold}${C.white}${projText}${C.reset} ${roleText}`;
    const idGap = Math.max(1, contentW - visibleWidth(leftId) - hostW);
    const line0 = `${leftId}${' '.repeat(idGap)}${hostStr}`;

    const cache = panel.meta?.cache;
    const cost = panel.meta?.cost;
    const extras = [
      panel.stale && `${C.red}STALE${C.reset}`,
      Number.isFinite(cache) && cache < 25 && Number.isFinite(cost) && cost >= 2 && `${C.amber}cache ${Math.round(cache)}%${C.reset}`,
      children > 0 && `${C.violet}🤖${children}${C.reset}`,
      panel.meta?.rem > 0 && `${C.amber}⏰${panel.meta.rem}${C.reset}`,
      unread > 0 && `${C.violet}●${unread}${C.reset}`,
      ...companions.map((c) => `${C.cyan}${c.label || c.kind}${c.stale ? '?' : ''}${C.reset}`),
    ].filter(Boolean).join(' ');
    const line1 = `${color}${stateBadge}${C.reset}  ${renderProgressBar(panel, false)}${extras ? `  ${extras}` : ''}`;

    const headlineColor = isUrgent ? color : panel.display_state === 'done' ? C.green : C.white;
    const wrappedHead = wrapPlain(curateHeadline(panel), Math.max(4, contentW - 2), 2);
    const line2 = `${color}▎${C.reset} ${headlineColor}${wrappedHead[0] || '—'}${C.reset}`;
    const line3 = wrappedHead[1] ? `${color}▎${C.reset} ${headlineColor}${wrappedHead[1]}${C.reset}` : '';

    let line4 = '';
    if (active && offset + 4 >= 0 && offset + 4 < height) {
      const btns = [
        { type: 'open_panel', label: jumpLabel(panel), style: C.cyan },
        { type: 'inspect_panel', label: '[🔎 Inspect]', style: C.slate },
      ];
      if (panel.plan || companions.some((c) => c.kind === 'vectl-top')) {
        btns.push({ type: 'vectl_panel', label: '[📊 Vectl]', style: C.violet });
      }
      let cursor = spriteWidth + 2;
      const parts = [];
      for (const b of btns) {
        const bw = visibleWidth(b.label);
        if (cursor + bw - 1 > width) break;
        regions.push({ type: b.type, value: panel.panel_key, row: offset + 4 + topOffset, col: cursor, end: cursor + bw - 1 });
        parts.push(`${b.style}${b.label}${C.reset}`);
        cursor += bw + 2;
      }
      line4 = parts.join('  ');
    }

    const bodyRows = [line0, line1, line2, line3, line4];
    for (let i = 0; i < count; i++) {
      const at = offset + i;
      if (at < 0 || at >= height) continue;
      const padHalf = ' '.repeat(Math.max(0, spriteWidth - 10));
      const spritePrefix = kittyOk
        ? `${bg}${' '.repeat(spriteWidth + 1)}${C.reset}`
        : `${bg}${padHalf}${fallbackSprite[i]}${bg} ${C.reset}`;
      lines[at] = `${spritePrefix}${padStyled(bodyRows[i], contentW, bg)}`;
    }

    regions.push({
      type: 'panel',
      value: panel.panel_key,
      row: Math.max(0, offset) + topOffset,
      bottom: Math.min(height - 1, offset + count - 1) + topOffset,
      col: 1,
      end: width,
    });
  }

  // Only paint group headings that actually have at least one rendered card below them (zero orphan headers!).
  for (const [row, info] of headings) {
    if (info.renderedCards > 0 && row >= start && row < start + height) {
      lines[row - start] = sectionDivider(info.label, width);
    }
  }

  const aboveCount = cards.filter((c) => c.row + c.count <= start).length;
  const belowCount = cards.filter((c) => c.row >= start + height || (c.tall && c.row - start + c.count > height && c.panel.panel_key !== selectedKey)).length;
  if ((aboveCount > 0 || belowCount > 0) && height > 1 && !lines[height - 1]) {
    const hints = [aboveCount ? `↑ ${aboveCount} above` : '', belowCount ? `↓ ${belowCount} more` : ''].filter(Boolean).join(' · ');
    lines[height - 1] = `${C.slate}${clipText(`${hints} · j/k or scroll`, width)}${C.reset}`;
  }

  return { lines, regions, visible, kittyPlacements };
}

function inspectContent(panel, cito, width, nowMs) {
  if (!panel) return { pinned: [`${C.slate}Select an agent to inspect.${C.reset}`], body: [] };
  const meta = panel.meta ?? {};
  const detail = panel.detail ?? {};
  const branch = detail.git?.branch || meta.branch || '';
  const modelPart = `${meta.model || 'model?'}${meta.think ? `•${meta.think}` : ''}`;
  const locPart = `${panel.session_label || panel.window_label || 'Workspace'}${Number.isSafeInteger(panel.window_index) ? `#${panel.window_index}` : ''}`;
  const archIcon = PERSONA_EMOJI[personaArchetype(meta.persona)] || '🤖';
  const who = panel.callsign ? `${archIcon} ${panel.callsign}` : formatRoleLabel(meta.persona, '', false);
  const anchor = `${C.bold}${C.white}${repoBase(panel)}${branch ? `:${branch}` : ''}${C.reset} ${C.slate}· ${who} · ${modelPart} · ${locPart}${C.reset}`;
  const pinned = [truncateStyled(anchor, width)];

  const stateColor = STATE_COLOR[panel.display_state] ?? C.slate;
  const age = formatAge(panel.age_sec);
  const statusRow = `${stateColor}${STATE_LABEL[panel.display_state] ?? statusText(panel.display_state)}${age ? ` ${age}` : ''}${C.reset} ${C.slate}· ${panel.host_id}${panel.stale ? ` · ${C.red}STALE${C.reset}` : ''}${C.reset}`;
  pinned.push(truncateStyled(statusRow, width));

  if (urgent(panel.display_state)) {
    const why = panel.message || meta.blocked_kind || 'Needs attention';
    for (const line of wrapPlain(`🛑 ${why}`, width, 2)) {
      pinned.push(`${stateColor}${line}${C.reset}`);
    }
  }
  pinned.push(`${C.darkSlate}${'─'.repeat(width)}${C.reset}`);

  const body = [];
  const pushSection = (heading) => {
    if (body.length) body.push('');
    body.push(`${C.slate}${heading}${C.reset}`);
  };

  pushSection('🎯 TASK INTENT');
  if (detail.intent) {
    for (const row of wrapPlain(tidyHeadline(detail.intent), Math.max(8, width - 2), 4)) {
      body.push(`  ${C.white}${row}${C.reset}`);
    }
  } else {
    body.push(`  ${C.darkSlate}(no task intent reported)${C.reset}`);
  }

  if (panel.plan?.active) {
    const a = panel.plan.active;
    pushSection('📋 ACTIVE PHASE');
    body.push(truncateStyled(`  ${C.white}${a.id}${a.name ? ` · ${a.name}` : ''}${C.reset}`, width));
    body.push(truncateStyled(`  ${renderSegmentedBar(a.done ?? a.done_steps, a.claimed, a.total ?? a.total_steps, 8)} ${C.bold}${C.white}${a.done ?? a.done_steps ?? 0}/${a.total ?? a.total_steps ?? 0}${C.reset} ${C.slate}steps · [Tab] Plan${C.reset}`, width));
  }

  const subCount = subagentCount(panel);
  const remCount = meta.rem || 0;
  if (subCount > 0 || remCount > 0 || detail.subagents?.length) {
    pushSection(`🤖 LIVE SUBAGENTS · ${subCount}${remCount ? `  ·  ⏰ ${remCount} rem` : ''}`);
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

  pushSection('⏱ RECENT TOOL TRAIL');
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
      body.push(truncateStyled(`  ${err ? `${C.red}❌` : `${C.green}✓`}${C.reset} ${C.white}${op.name || 'Tool'}${C.reset}${dur ? ` ${C.slate}${dur}${C.reset}` : ''}${op.summary ? ` ${C.slate}· ${op.summary}${C.reset}` : ''}`, width));
    }
  }

  pushSection('🌿 GIT & USAGE');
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

  return { pinned, body };
}

function planContent(panel, snapshot, locked, width) {
  const pinned = [];
  if (panel) {
    const branch = panel.detail?.git?.branch || panel.meta?.branch || '';
    const archIcon = PERSONA_EMOJI[personaArchetype(panel.meta?.persona)] || '🤖';
    const who = panel.callsign ? `${archIcon} ${panel.callsign}` : formatRoleLabel(panel.meta?.persona, '', false);
    pinned.push(truncateStyled(`${C.bold}${C.white}${repoBase(panel)}${branch ? `:${branch}` : ''}${C.reset} ${C.slate}· ${who}${C.reset}`, width));
  }
  pinned.push(`${C.darkSlate}${'─'.repeat(width)}${C.reset}`);

  const body = [];
  const plan = panel?.plan;
  body.push(`${C.slate}📋 PHASE PIPELINE${C.reset}`);
  if (plan) {
    body.push(truncateStyled(`  ${C.white}${plan.project || 'Vectl'}${C.reset} ${C.slate}· ${plan.done_phases ?? '—'}/${plan.total_phases ?? '—'} phases done${C.reset}`, width));
    const phases = new Map();
    for (const ph of [...(plan.phases ?? []), ...(plan.pipeline ?? []), ...(plan.active ? [plan.active] : [])]) phases.set(ph.id, ph);
    for (const ph of phases.values()) {
      const isActive = ph.id === plan.active?.id;
      const done = ph.done ?? ph.done_steps ?? 0;
      const total = ph.total ?? ph.total_steps ?? 0;
      const bar = renderSegmentedBar(done, ph.claimed ?? 0, total, 6);
      body.push(truncateStyled(
        `  ${isActive ? `${C.cyan}▶` : `${C.slate}○`}${C.reset} ${bar} ${isActive ? C.bold + C.white : C.slate}${done}/${total}${C.reset}  ${isActive ? C.white : C.slate}${ph.id}${ph.name ? ` ${ph.name}` : ''}${C.reset}`,
        width,
      ));
    }
    if (plan.more_phases > 0) body.push(`  ${C.slate}+${plan.more_phases} phases omitted · [v] full vectl-top${C.reset}`);
  } else {
    body.push(`  ${C.darkSlate}No Vectl plan reported for this agent.${C.reset}`);
  }

  if (plan?.active) {
    const a = plan.active;
    body.push('', `${C.slate}⚡ ACTIVE DAG · ${a.id}${C.reset}`);
    const steps = a.steps ?? [];
    for (const step of steps) {
      if (step.locked && !locked) continue;
      const active = step.status === 'claimed' || step.status === 'in_progress';
      const icon = step.locked ? `${C.slate}🔒${C.reset}` : active ? `${C.cyan}⚡${C.reset}` : `${C.slate}· ${C.reset}`;
      const sid = displayPlanStepId(step.id, a.id);
      const agent = step.agent ? `${C.slate}${step.agent}${C.reset} · ` : '';
      const deps = step.depends_on?.length
        ? ` ${C.darkSlate}← ${step.depends_on.map((d) => displayPlanStepId(d, a.id) || d).join(', ')}${C.reset}`
        : '';
      const lockLabel = step.locked ? `${C.slate}Locked · ${C.reset}` : '';
      body.push(truncateStyled(`  ${icon} ${lockLabel}${active ? C.cyan : C.slate}${sid}${C.reset}${agent ? ` ${agent}` : ''}${step.name ? ` ${active ? C.white : C.slate}${step.name}${C.reset}` : ''}${deps}`, width));
    }
    const hidden = locked ? 0 : steps.filter((s) => s.locked).length;
    const notes = [
      a.done > 0 && `+${a.done} done`,
      hidden > 0 && `+${hidden} locked ([l] show)`,
      a.omitted_steps > 0 && `+${a.omitted_steps} steps omitted`,
    ].filter(Boolean);
    if (notes.length) body.push(truncateStyled(`  ${C.slate}${notes.join(' · ')}${C.reset}`, width));
  }

  const nunc = panel?.nunc;
  body.push('', `${C.slate}📝 NUNC MEMORY${nunc ? ` · ${nunc.count ?? nunc.slots?.length ?? 0} slots` : ''}${C.reset}`);
  if (nunc?.slots?.length) {
    for (const { id, head } of nunc.slots) {
      body.push(truncateStyled(`  ${C.slate}${id} · ${C.white}${shortenPath(head || '—')}${C.reset}`, width));
    }
    if (nunc.omitted > 0) body.push(`  ${C.slate}+${nunc.omitted} slots omitted${C.reset}`);
  } else {
    body.push(`  ${C.darkSlate}${nunc ? 'Slot headers unavailable' : 'No memory reported.'}${C.reset}`);
  }

  body.push('', sectionDivider('📡 FLEET PULSE', width));
  const evs = [...(snapshot.events ?? [])].reverse().slice(0, 12);
  if (evs.length) {
    for (const ev of evs) {
      const ts = formatTime(ev.ts);
      body.push(truncateStyled(`  ${ts ? `${C.darkSlate}${ts}${C.reset} ` : ''}${C.white}${ev.text || ev.action || 'Status changed'}${C.reset}`, width));
    }
  } else {
    body.push(`  ${C.darkSlate}No recent transitions.${C.reset}`);
  }

  return { pinned, body };
}

function citoContent(cito, selectedKey, tick, width) {
  const names = new Map((cito.actors ?? []).map(({ id, label }) => [id, label]));
  const pinned = [
    truncateStyled(`${C.bold}${C.white}◈ CITO MESH${C.reset} ${C.slate}· ${cito.unread_count ?? 0} unread · ${(cito.routes ?? []).length} routes · ${cito.lifecycle}${C.reset}`, width),
    `${C.darkSlate}${'─'.repeat(width)}${C.reset}`,
  ];
  const body = [`${C.slate}CITO ROUTES${C.reset}`];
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
    const from = names.get(sig.fromActor) || sig.from_label || '—';
    const to = names.get(sig.toActor) || sig.to_label || '—';
    const badge = sig.unread ? `${C.violet}● unread${C.reset}` : sig.acknowledged ? `${C.green}✓ ack${C.reset}` : `${C.slate}sent${C.reset}`;
    const msg = sig.text ? `${C.white}: ${tidyHeadline(sig.text)}${C.reset}` : '';
    body.push(truncateStyled(`  ${sig.unread ? C.violet : C.white}${from} → ${to}${C.reset}${msg} ${C.darkSlate}·${C.reset} ${badge}`, width));
  }
  if (!(cito.signals ?? []).length) body.push(`  ${C.darkSlate}No signals reported.${C.reset}`);
  return { pinned, body };
}

function renderChips(items, width, row, col, regions, rightAlign = false) {
  const admitted = [];
  let used = 0;
  for (const [type, label, value, active, customStyle] of items) {
    const w = visibleWidth(label);
    const gap = admitted.length ? 1 : 0;
    if (used + gap + w > width) continue;
    admitted.push({ type, label: plain(label), value, active, customStyle, w });
    used += gap + w;
  }
  const startOffset = rightAlign ? Math.max(0, width - used) : 0;
  let cursor = startOffset;
  const out = [];
  for (const [i, item] of admitted.entries()) {
    if (i) cursor += 1;
    regions.push({ type: item.type, value: item.value, row, col: col + cursor, end: col + cursor + item.w - 1 });
    const style = item.active ? `${C.bold}${C.bgSelected}${C.white}` : (item.customStyle ?? C.slate);
    out.push(`${style}${item.label}${C.reset}`);
    cursor += item.w;
  }
  return { text: out.join(' '), width: used };
}

function buildInlineHeader(leftStyled, chipItems, totalW, row, colStart, regions) {
  const leftW = visibleWidth(leftStyled);
  const availForChips = Math.max(0, totalW - leftW - 1);
  if (availForChips < 6 || !chipItems.length) return padStyled(leftStyled, totalW);
  const right = renderChips(chipItems, availForChips, row, colStart + totalW - availForChips, regions, true);
  const gap = Math.max(1, totalW - leftW - right.width);
  return padStyled(`${leftStyled}${' '.repeat(gap)}${right.text}`, totalW);
}

export function renderCockpit(snapshot, ui, { cols, rows }, notice = '', opts = {}) {
  const useKitty = Boolean(opts.useKitty);
  const cito = snapshot.cito ?? buildCitoModel();
  const groups = groupRoster({ ...snapshot, cito }, ui);
  const panels = groups.flatMap((group) => group.panels);
  const selected = panels.find((panel) => panel.panel_key === ui.selected) ?? panels[0];
  const layout = layoutFor({ cols, rows }, ui);
  const stageOn = layout.dual || layout.surface === 'stage';
  const workOn = layout.dual || layout.surface === 'workbench';
  const stageWidth = layout.dual ? layout.splitCol - 1 : cols;
  const workWidth = layout.dual ? cols - layout.splitCol : cols;
  const workCol = layout.dual ? layout.splitCol + 1 : 1;
  const regions = [];

  const summary = snapshot.summary ?? {};
  const disp = snapshot.display_summary ?? {};
  const urgentN = (disp.blocked || 0) + (disp.error || 0) + (disp.unattended || 0);
  const workN = (disp.working || 0) + (disp.sub_wait || 0) + (disp.rem_wait || 0);
  const doneN = disp.done || 0;
  const idleN = disp.idle || 0;
  const subN = summary.subagents || 0;
  const remN = summary.reminders || 0;
  const pill = (ic, n, col) => `${n ? col : C.darkSlate}${ic}${n}${C.reset}`;
  const counters = [
    pill('🛑', urgentN, C.red),
    pill('⚡', workN, C.cyan),
    pill('🎉', doneN, C.green),
    pill('💤', idleN, C.slate),
    pill('🤖', subN, C.violet),
    pill('⏰', remN, C.amber),
  ].join(' ');

  const stageFilters = [
    ['sort', `[s:${cap(ui.grouping)}]`],
    ui.host ? ['host_clear', `[${clipText(ui.host, 10)} ×]`, ui.host, true] : ['host', '[h:All]'],
    ...(ui.shells ? [['shells', '[a:Sh]', null, true]] : []),
  ];
  const workTabs = tabs.map((tab, idx) => ['tab', `[${idx + 1}:${cap(tab)}]`, tab, ui.tab === tab && workOn]);
  const workTabsCompact = tabs.map((tab, idx) => ['tab', `[${idx + 1}:${cap(tab).slice(0, 3)}]`, tab, ui.tab === tab && workOn]);

  // ── DUAL-COLUMN DESKTOP LAYOUT (continuous vertical divider Row 1..Row H, zero redundant chrome) ──
  if (layout.dual) {
    const leftTopLines = [];
    const stageDot = ui.focus === 'stage' ? `${C.bold}${C.cyan}● STAGE${C.reset}` : `${C.slate}○ STAGE${C.reset}`;
    const stageMeta = `${C.slate}· ${summary.hosts_reachable ?? 0}/${(snapshot.hosts ?? []).length}h · ${panels.length}ag${snapshot.stale ? ` · ${C.red}STALE` : ''}${C.reset}`;
    leftTopLines.push(buildInlineHeader(`${stageDot} ${stageMeta}`, stageFilters, stageWidth, 1, 1, regions));
    leftTopLines.push(padStyled(counters, stageWidth));

    const hostCount = (snapshot.hosts ?? []).length;
    const hostCompact = rows < 26;
    const hostDockRows = hostCount === 0 ? 0 : hostCompact ? 1 : Math.min(3, hostCount) + 1;
    const stageFooterRows = 1;
    const stageBodyH = Math.max(0, rows - leftTopLines.length - hostDockRows - stageFooterRows);

    const stageArea = stage(groups, selected?.panel_key, stageWidth, stageBodyH, ui, snapshot, cito, useKitty, leftTopLines.length + 1);
    regions.push(...stageArea.regions);

    const hostDockStartRow = leftTopLines.length + stageBodyH + 1;
    const hostDockLines = hostDockRows > 0
      ? renderHostDock(snapshot, stageWidth, ui, hostCompact, hostDockStartRow, 1, regions)
      : [];

    // Single crisp Stage footer row
    const stageFooterRow = rows;
    let stageFooterLine;
    if (notice) {
      stageFooterLine = padStyled(`${C.bold}${C.amber}${clipText(notice, stageWidth)}${C.reset}`, stageWidth);
    } else {
      const leftBtns = renderChips([
        ['open', '[⏎ Open]', null, false, C.cyan],
        ['vectl', '[v Vectl]'],
        ['window', '[w Win]'],
        ['refresh', '[r Ref]'],
      ], stageWidth, stageFooterRow, 1, regions);
      const hint = `${C.darkSlate}a Shells · z Zen${C.reset}`;
      const gap = stageWidth - leftBtns.width - visibleWidth(hint);
      stageFooterLine = gap >= 2
        ? padStyled(`${leftBtns.text}${' '.repeat(gap)}${hint}`, stageWidth)
        : padStyled(leftBtns.text, stageWidth);
    }

    const leftCol = [
      ...leftTopLines,
      ...Array.from({ length: stageBodyH }, (_, i) => padStyled(stageArea.lines[i] ?? '', stageWidth)),
      ...hostDockLines,
      stageFooterLine,
    ].slice(0, rows);

    // Right Column: Row 1 (WORKBENCH header + inline Tabs) -> Body -> Cito Bus Dock -> 1-row Footer
    const workDot = ui.focus === 'workbench'
      ? `${C.bold}${C.cyan}● WORKBENCH · ${cap(ui.tab)}${C.reset}`
      : `${C.slate}○ WORKBENCH · ${cap(ui.tab)}${C.reset}`;
    const tabSet = workWidth - visibleWidth(workDot) >= 29 ? workTabs : workTabsCompact;
    const rightTopLine = buildInlineHeader(workDot, tabSet, workWidth, 1, workCol, regions);

    const showCitoBus = ui.tab !== 'cito';
    const citoBusRows = !showCitoBus ? 0 : rows >= 34 ? 7 : rows >= 26 ? 5 : 1;
    const rightFooterRows = 1;
    const workAreaH = Math.max(0, rows - 1 - citoBusRows - rightFooterRows);

    const workDoc = ui.tab === 'plan'
      ? planContent(selected, snapshot, ui.locked, workWidth)
      : ui.tab === 'cito'
        ? citoContent(cito, selected?.panel_key, ui.tick || 0, workWidth)
        : inspectContent(selected, cito, workWidth, snapshot.generated_at_ms || Date.now());
    const pinnedRows = workDoc.pinned.slice(0, workAreaH);
    const scrollCap = Math.max(0, workAreaH - pinnedRows.length);
    const maxScroll = Math.max(0, workDoc.body.length - scrollCap);
    const scroll = Math.max(0, Math.min(maxScroll, ui.scroll[ui.tab] ?? 0));
    const workBodyLines = [
      ...pinnedRows,
      ...workDoc.body.slice(scroll, scroll + scrollCap),
    ];

    const citoBusStartRow = 1 + workAreaH + 1;
    const citoBusLines = showCitoBus
      ? renderCitoBusDock(cito, workWidth, citoBusRows, selected?.panel_key, ui.tick || 0, citoBusStartRow, workCol, regions)
      : [];

    // Single crisp Workbench footer row
    const rightFooterRow = rows;
    const rightHint = `${C.darkSlate}[Tab] Views${maxScroll > 0 ? ' · scroll' : ''}${C.reset}`;
    const rightFooterLine = buildInlineHeader(rightHint, [
      ...(ui.tab === 'plan' ? [['locked', `[l Locked:${ui.locked ? 'on' : 'off'}]`]] : []),
      ...(scroll > 0 ? [['scroll', '[↑]', -1, false, C.cyan]] : []),
      ...(scroll < maxScroll ? [['scroll', '[↓]', 1, false, C.cyan]] : []),
      ['back', '[q Back]'],
    ], workWidth, rightFooterRow, workCol, regions);

    const rightCol = [
      rightTopLine,
      ...Array.from({ length: workAreaH }, (_, i) => padStyled(workBodyLines[i] ?? '', workWidth)),
      ...citoBusLines,
      rightFooterLine,
    ].slice(0, rows);

    const lines = Array.from({ length: rows }, (_, i) =>
      `${padStyled(leftCol[i] ?? '', stageWidth)}${C.darkSlate}│${C.reset}${padStyled(rightCol[i] ?? '', workWidth)}`);

    return {
      lines,
      layout,
      panels,
      selected,
      visible: stageArea.visible,
      hosts: (snapshot.hosts ?? []).map((host) => host.host_id),
      scroll,
      maxScroll,
      pageSize: Math.max(1, scrollCap),
      regions: regions.filter((region) => region.row <= rows),
      kittyPlacements: stageArea.kittyPlacements,
    };
  }

  // ── SINGLE-COLUMN (NARROW OR ZEN) LAYOUT ──
  const topLines = [];
  const surfaceLabel = stageOn
    ? `${C.bold}${C.cyan}● STAGE${ui.zen ? ' · ZEN' : ''}${C.reset}`
    : `${C.bold}${C.cyan}● WORKBENCH · ${cap(ui.tab)}${ui.zen ? ' · ZEN' : ''}${C.reset}`;
  const navTabs = [
    ['tab', '[Stage]', 'stage', stageOn],
    ...(cols >= 62 ? workTabs : workTabsCompact),
  ];
  if (cols >= 66) {
    topLines.push(buildInlineHeader(surfaceLabel, navTabs, cols, 1, 1, regions));
  } else {
    topLines.push(padStyled(surfaceLabel, cols));
    topLines.push(padStyled(renderChips(navTabs, cols, 2, 1, regions).text, cols));
  }
  if (stageOn) {
    const filterRow = topLines.length + 1;
    topLines.push(buildInlineHeader(counters, stageFilters, cols, filterRow, 1, regions));
  }

  const hostCount = (snapshot.hosts ?? []).length;
  const showHosts = stageOn && hostCount > 0;
  const hostCompact = rows < 24;
  const hostDockRows = !showHosts ? 0 : hostCompact ? 1 : Math.min(3, hostCount) + 1;
  const showCitoPill = ui.tab !== 'cito' || stageOn;
  const citoPillRows = showCitoPill ? 1 : 0;
  const footerRows = 1;
  const bodyH = Math.max(0, rows - topLines.length - hostDockRows - citoPillRows - footerRows);

  const stageArea = stageOn
    ? stage(groups, selected?.panel_key, cols, bodyH, ui, snapshot, cito, useKitty, topLines.length + 1)
    : { lines: [], regions: [], visible: [], kittyPlacements: [] };
  regions.push(...stageArea.regions);

  const workDoc = !workOn
    ? { pinned: [], body: [] }
    : ui.tab === 'plan'
      ? planContent(selected, snapshot, ui.locked, cols)
      : ui.tab === 'cito'
        ? citoContent(cito, selected?.panel_key, ui.tick || 0, cols)
        : inspectContent(selected, cito, cols, snapshot.generated_at_ms || Date.now());
  const pinnedRows = workDoc.pinned.slice(0, bodyH);
  const scrollCap = Math.max(0, bodyH - pinnedRows.length);
  const maxScroll = Math.max(0, workDoc.body.length - scrollCap);
  const scroll = Math.max(0, Math.min(maxScroll, ui.scroll[ui.tab] ?? 0));
  const workBodyLines = [...pinnedRows, ...workDoc.body.slice(scroll, scroll + scrollCap)];

  const hostDockStartRow = topLines.length + bodyH + 1;
  const hostDockLines = hostDockRows > 0
    ? renderHostDock(snapshot, cols, ui, hostCompact, hostDockStartRow, 1, regions)
    : [];
  const citoRow = hostDockStartRow + hostDockLines.length;
  const citoLines = showCitoPill
    ? renderCitoBusDock(cito, cols, 1, selected?.panel_key, ui.tick || 0, citoRow, 1, regions)
    : [];

  const footerRow = rows;
  const footerLine = notice
    ? padStyled(`${C.bold}${C.amber}${clipText(notice, cols)}${C.reset}`, cols)
    : padStyled(renderChips([
      ['back', '[Esc Back]'],
      ['open', '[Enter Open]', null, false, C.cyan],
      ['vectl', '[v Vectl]'],
      ...(workOn && ui.tab === 'plan' ? [['locked', `[l Locked:${ui.locked ? 'on' : 'off'}]`]] : []),
      ...(workOn && scroll > 0 ? [['scroll', '[↑]', -1, false, C.cyan]] : []),
      ...(workOn && scroll < maxScroll ? [['scroll', '[↓]', 1, false, C.cyan]] : []),
      ['window', '[w Win]'],
      ['refresh', '[r Ref]'],
    ], cols, footerRow, 1, regions).text, cols);

  const bodyLines = Array.from({ length: bodyH }, (_, i) =>
    padStyled(stageOn ? (stageArea.lines[i] ?? '') : (workBodyLines[i] ?? ''), cols));

  const lines = [
    ...topLines,
    ...bodyLines,
    ...hostDockLines,
    ...citoLines,
    footerLine,
  ].slice(0, rows);

  return {
    lines,
    layout,
    panels,
    selected,
    visible: stageArea.visible,
    hosts: (snapshot.hosts ?? []).map((host) => host.host_id),
    scroll,
    maxScroll,
    pageSize: Math.max(1, scrollCap),
    regions: regions.filter((region) => region.row <= rows),
    kittyPlacements: stageArea.kittyPlacements,
  };
}
