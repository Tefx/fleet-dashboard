import { stripVTControlCharacters } from 'node:util';
import { palette, sprites } from '../core/sprites.mjs';
import { formatRoleLabel, personaArchetype, personaRoleClass } from '../core/persona.mjs';
import { subagentCount } from '../core/normalize.mjs';
import { classifyHostLoad } from '../core/host-sys.mjs';
import { buildCitoModel, decodeMesh } from '../core/cito-model.mjs';
import { layoutFor } from './input.mjs';

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const plain = (text) => stripVTControlCharacters(String(text ?? '')).replace(/[\p{Cc}\p{Bidi_Control}]/gu, ' ');
const reset = '\x1b[0m';
const sgr = (n) => `\x1b[${n}m`;
const urgent = (state) => ['blocked', 'error', 'unattended'].includes(state);
const tone = (state) => urgent(state) ? '1;31' : ({ working: 36, sub_wait: 35, rem_wait: 33, done: 32 }[state] ?? 39);
const states = { sub_wait: 'Waiting on agents', rem_wait: 'Waiting on reminders' };
const status = (value) => states[value] ?? (value ?? 'unknown').replaceAll('_', ' ');
const tabs = ['inspect', 'plan', 'cito'];
const cap = (name) => name[0].toUpperCase() + name.slice(1);
const tint = (color, text) => `${sgr(color)}${text}${reset}`;
const sample = (value, suffix = '', digits = 0) => Number.isFinite(value) ? `${value.toFixed(digits)}${suffix}` : '—';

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

function wrap(text, width) {
  if (width < 2) return [clipText(text, width)];
  const rows = [];
  let line = '', cells = 0;
  for (const word of plain(text).trim().split(/ +/)) {
    const size = visibleWidth(word);
    if (cells && cells + 1 + size > width) { rows.push(line); line = ''; cells = 0; }
    if (cells) { line += ' '; cells++; }
    if (size <= width) { line += word; cells += size; continue; }
    for (const { segment } of segmenter.segment(word)) {
      const step = glyphWidth(segment);
      if (cells + step > width) { rows.push(line); line = ''; cells = 0; }
      if (step > 0 || cells) { line += segment; cells += step; }
    }
  }
  return [...rows, line];
}

const rgb = Object.fromEntries(Object.entries(palette).filter(([, hex]) => hex).map(([key, hex]) =>
  [key, [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)).join(';')]));

function pixel(frame, x, y) {
  const keys = [frame[y][x], frame[y][x + 1], frame[y + 1][x], frame[y + 1][x + 1]];
  // Majority color of a 2×2 source tile, breaking ties in source order.
  return rgb[keys.reduce((best, key) => keys.filter((k) => k === key).length > keys.filter((k) => k === best).length ? key : best)];
}

export function renderHalfBlockSprite(frame) {
  return Array.from({ length: 5 }, (_, row) => {
    let text = '';
    for (let x = 0; x < 20; x += 2) {
      const top = pixel(frame, x, row * 4), bottom = pixel(frame, x, row * 4 + 2);
      text += top ? `${sgr(`38;2;${top}`)}${bottom ? sgr(`48;2;${bottom}`) : ''}▀${reset}` :
        bottom ? `${sgr(`38;2;${bottom}`)}▄${reset}` : ' ';
    }
    return text;
  });
}

const spriteCache = new WeakMap();
function spriteFor(panel, sleep = false) {
  const pose = sprites[personaArchetype(panel.meta?.persona)];
  const display = panel.display_state;
  const frames = pose[sleep ? 'sleep' : urgent(display) ? 'blocked' : display] ?? pose.idle;
  const frame = frames[0];
  if (!spriteCache.has(frame)) spriteCache.set(frame, renderHalfBlockSprite(frame));
  return spriteCache.get(frame);
}

const repo = (p) => p.repo_name || p.window_label || p.title || 'Agent';
function unreadCount(cito, panel) {
  const value = cito.panel_bindings[panel.panel_key];
  const known = (Array.isArray(value) ? value : [value]).map((row) => row?.unread_count).filter(Number.isFinite);
  return known.length ? known.reduce((sum, n) => sum + n, 0) : decodeMesh(panel.meta?.mesh)?.unread_count ?? 0;
}

export function groupRoster(snapshot, ui) {
  const entries = new Map(), hangar = [];
  for (const panel of snapshot.panels) {
    if (ui.host !== null && panel.host_id !== ui.host) continue;
    const idleAge = panel.age_sec - (panel.state === 'done' ? 300 : 0);
    if (panel.display_state === 'idle' && idleAge > 900 && !panel.stale && !panel.meta?.rem &&
        !subagentCount(panel) && !unreadCount(snapshot.cito, panel)) {
      hangar.push(panel);
      continue;
    }
    const label = { mission: `${repo(panel)} · ${panel.host_id}`, attention: status(panel.display_state),
      host: panel.host_id, persona: panel.meta?.persona || 'Agent' }[ui.grouping];
    const id = ui.grouping === 'mission' ? JSON.stringify([label, panel.cwd || panel.plan?.project || panel.panel_key]) : label;
    if (!entries.has(id)) entries.set(id, { label, panels: [] });
    entries.get(id).panels.push(panel);
  }
  const rank = ['blocked', 'error', 'unattended', 'working', 'sub_wait', 'rem_wait', 'done', 'idle'].map(status);
  const groups = [...entries.values()].sort(({ label: a }, { label: b }) => ui.grouping === 'attention' ?
    rank.indexOf(a) - rank.indexOf(b) : a.localeCompare(b));
  if (hangar.length) groups.push({ label: 'Standby Hangar', panels: hangar, compact: true });
  return groups;
}

function progress(done, total) {
  if (!Number.isFinite(total) || total <= 0) return '—';
  const fill = Math.max(0, Math.min(8, Math.round(8 * (done ?? 0) / total)));
  return `${'━'.repeat(fill)}${'─'.repeat(8 - fill)} ${done ?? 0}/${total}`;
}

function runway({ plan, meta }) {
  if (personaRoleClass(meta?.persona) !== 'orchestrator') return `CTX ${sample(meta?.ctx, '%')}`;
  if (!plan) return 'Plan —';
  if (plan.complete) return 'Plan complete';
  const active = plan.active ?? plan.pipeline?.[0] ?? plan.phases?.[0];
  const ahead = Number.isFinite(plan.total_phases) && Number.isFinite(plan.done_phases) ?
    Math.max(0, plan.total_phases - plan.done_phases - Number(Boolean(active))) : null;
  return `${active?.id ?? 'Plan'} ${progress(active?.done ?? active?.done_steps ?? plan.rem_done_steps,
    active?.total ?? active?.total_steps ?? plan.rem_total_steps)}${ahead === null ? '' : ` · ${ahead} ahead`}`;
}

function stage(groups, selected, width, height, ui, waiting, cito) {
  const cards = [], headings = new Map();
  let end = 0;
  for (const { label, panels, compact } of groups) {
    headings.set(end++, label);
    for (const panel of panels) {
      const tall = !compact && height >= 6 && width >= 36;
      const count = tall ? 5 : 1;
      cards.push({ panel, row: end, count, tall, compact });
      end += count;
    }
  }
  const current = cards.find((card) => card.panel.panel_key === selected);
  // Keep the selected card on screen without storing geometry in the UI state.
  const start = height ? Math.min(Math.max(0, end - height), Math.max(0, (current?.row ?? 0) - Math.min(Math.floor(height / 3), height - (current?.count ?? 1)))) : 0;
  const lines = Array(height).fill(''), regions = [], visible = [];
  if (!cards.length && height) lines[0] = clipText(waiting ? 'Waiting for fleet data…' : 'No agents in this view.', width);
  for (const [row, label] of headings) {
    if (row >= start && row < start + height) lines[row - start] = tint(36, clipText(`─ ${label}`, width));
  }
  for (const { panel, row, count, tall, compact } of cards) {
    if (row + count <= start || row >= start + height) continue;
    const offset = row - start;
    const active = panel.panel_key === selected;
    const number = offset >= 0 && visible.length < 9 ? `${visible.length + 1}` : ' ';
    if (offset >= 0) visible.push(panel);
    const children = subagentCount(panel);
    const companions = (panel.companions ?? []).filter((c) => ui.shells || c.kind === 'vectl-top');
    const unread = unreadCount(cito, panel);
    const trail = [panel.stale && 'STALE', unread > 0 && `${unread} unread`, children > 0 && `↳ ${children} agent${children === 1 ? '' : 's'}`,
      panel.meta?.rem > 0 && `◷ ${panel.meta.rem}`, ...companions.map((c) => `${c.label || c.kind}${c.stale ? ' (stale)' : ''}`)].filter(Boolean);
    const title = `${active ? '›' : ' '} ${number} ${tall ? repo(panel) : panel.callsign || repo(panel)}`;
    const badge = compact && width >= 16 ? `${spriteFor(panel, true)[2].trimEnd()}${reset} ` : '';
    const summary = `${status(panel.display_state)}${trail.length ? ` · ${trail.join(' · ')}` : ''}`;
    const text = [title, `    ${formatRoleLabel(panel.meta?.persona, panel.callsign)} · ${panel.host_id}`, `    ${summary}`,
      `    ${runway(panel)}`, `    ${panel.meta?.tool || panel.message || panel.meta?.last || '—'}`];
    const sprite = tall ? spriteFor(panel) : [];
    for (let i = 0; i < count; i++) {
      const at = offset + i;
      if (at < 0 || at >= height) continue;
      const value = tall ? text[i] : `${title} · ${summary}`;
      lines[at] = `${tall ? `${sprite[i]} ` : badge}${tint(i === (tall ? 2 : 0) ? tone(panel.display_state) : i === 0 && active ? '1;39' : 39,
        clipText(value, width - (tall ? 11 : visibleWidth(badge))))}`;
    }
    regions.push({ type: 'panel', value: panel.panel_key, row: Math.max(0, offset), bottom: Math.min(height - 1, offset + count - 1), col: 1, end: width });
  }
  return { lines, regions, visible };
}

function inspect(panel) {
  if (!panel) return ['Select an agent to inspect.'];
  const meta = panel.meta ?? {}, detail = panel.detail ?? {};
  const { git, usage } = detail;
  const lines = [`${repo(panel)} · ${formatRoleLabel(meta.persona, panel.callsign, false)}`,
    `${panel.host_id} · ${panel.session_label || panel.window_label || 'Workspace'} · ${status(panel.display_state)}${panel.stale ? ' · STALE' : ''}`,
    [meta.model, meta.think, `CTX ${sample(meta.ctx, '%')}`, `Cache ${sample(meta.cache, '%')}`, `Cost ${sample(meta.cost, '', 2)}`].filter(Boolean).join(' · ')];
  if (usage) lines.push(`Tokens ↑${sample(usage.in_tok)} ↓${sample(usage.out_tok)} · ${sample(usage.turns)} turns`);
  if (urgent(panel.display_state)) lines.push(`! ${cap(status(panel.display_state))}: ${panel.message || meta.blocked_kind || 'Needs attention'}`);
  lines.push('', 'TASK INTENT', detail.intent || 'No intent reported.', '', `LIVE SUBAGENTS · ${subagentCount(panel)}`);
  for (const child of detail.subagents ?? []) lines.push(`↳ ${child.persona || 'Agent'} · ${child.phase || child.status || 'unknown'} · ${child.active_tool || '—'} · ${sample(child.age_s, 's')}`);
  lines.push('', 'RECENT TOOL TRAIL');
  for (const tool of detail.in_flight ?? []) lines.push(`› ${tool.name || 'Tool'} · ${tool.summary || 'running'}`);
  for (const tool of [...(detail.tools ?? [])].reverse()) lines.push(`${tool.err || tool.is_error ? '!' : '·'} ${tool.name || 'Tool'} · ${tool.summary || sample(tool.ms, 'ms')}`);
  if (!detail.in_flight?.length && !detail.tools?.length) lines.push(meta.tool || meta.last || 'No tools reported.');
  lines.push('', 'GIT', git ? `${git.branch || meta.branch || '—'} · dirty ${sample(git.dirty)} · +${sample(git.ins)}/−${sample(git.del)}${git.wt ? ' · worktree' : ''}` : 'No Git status reported.', panel.cwd || '');
  return lines;
}

function planLines(panel, snapshot, locked) {
  const plan = panel?.plan;
  const lines = ['PHASE PIPELINE'];
  if (plan) {
    lines.push(`${plan.project || 'Project'} · ${plan.done_phases ?? '—'}/${plan.total_phases ?? '—'} phases`);
    const phases = new Map();
    for (const phase of [...(plan.phases ?? []), ...(plan.pipeline ?? []), ...(plan.active ? [plan.active] : [])]) phases.set(phase.id, phase);
    for (const phase of phases.values()) lines.push(`${phase.id === plan.active?.id ? '▶' : '○'} ${phase.id} ${phase.name || ''} · ${progress(phase.done ?? phase.done_steps, phase.total ?? phase.total_steps)}`);
    if (plan.more_phases > 0) lines.push(`+${plan.more_phases} phases not shown`);
  } else lines.push('No Vectl plan reported for this agent.');
  if (plan?.active) {
    lines.push('', `ACTIVE DAG · ${plan.active.id}`);
    const steps = plan.active.steps ?? [];
    for (const step of steps.filter((entry) => locked || !entry.locked)) lines.push(
      `${step.locked ? 'Locked' : cap(status(step.status))} · ${step.id} ${step.name || ''}${step.agent ? ` · ${step.agent}` : ''}${step.depends_on?.length ? ` ← ${step.depends_on.join(', ')}` : ''}`);
    const hidden = locked ? 0 : steps.filter((step) => step.locked).length;
    if (hidden) lines.push(`${hidden} locked · [l] show`);
    if (plan.active.omitted_steps > 0) lines.push(`+${plan.active.omitted_steps} steps not reported`);
  }
  const nunc = panel?.nunc;
  lines.push('', `NUNC MEMORY${nunc ? ` · ${nunc.count ?? nunc.slots?.length ?? 0}` : ''}`);
  for (const { id, head } of nunc?.slots ?? []) lines.push(`${id} · ${head || '—'}`);
  if (!nunc) lines.push('No memory reported.');
  if (nunc?.omitted > 0) lines.push(`+${nunc.omitted} slots not reported`);
  lines.push('', 'FLEET PULSE');
  for (const event of [...snapshot.events].reverse()) lines.push(`· ${event.text || event.action || 'Status changed'}`);
  if (!snapshot.events.length) lines.push('No fleet events yet.');
  lines.push('', 'HOST LOAD', ...snapshot.hosts.map((host) => hostStrip([host], snapshot.generated_at_ms)));
  return lines;
}

function citoLines(cito) {
  const names = new Map(cito.actors.map(({ id, label }) => [id, label]));
  const lines = ['CITO ROUTES'];
  for (const route of cito.routes) lines.push(`${names.get(route.from) ?? 'Peer'} ${route.bidirectional ? '↔' : '→'} ${names.get(route.to) ?? 'Peer'}${route.unread ? ` · ${route.unread} unread` : ''}`);
  if (!cito.routes.length) lines.push(cito.source === 'disabled' ? 'No Cito observations available.' : 'No routes reported.');
  if (cito.topology_counts.omitted_active_routes) lines.push(`+${cito.topology_counts.omitted_active_routes} active routes not shown`);
  if (cito.topology_counts.standby_count) lines.push(`${cito.topology_counts.standby_count} on standby`);
  lines.push('', 'TELEGRAPH LEDGER');
  for (const signal of cito.signals) lines.push(`${signal.unread ? '●' : '·'} ${names.get(signal.fromActor) || signal.from_label || '—'} → ${names.get(signal.toActor) || signal.to_label || '—'}${signal.text ? `: ${signal.text}` : ''}`);
  if (!cito.signals.length) lines.push('No signals reported.');
  return lines;
}

function hostStrip(hosts, now) {
  return hosts.map((host) => {
    const level = classifyHostLoad(host, now);
    const sys = host.sys;
    return `${host.host_id} ${level.toUpperCase()} · CPU ${sample(sys?.cpu_pct, '%')} RAM ${sample(sys?.mem_pct, '%')} Load1 ${sample(sys?.load1, '', 2)}`;
  }).join('  │  ') || 'No hosts';
}

function chips(items, width, row, col, regions) {
  const output = [];
  let used = 0;
  for (const [type, label, value, active] of items) {
    const w = visibleWidth(label);
    if (used + w > width) continue;
    regions.push({ type, value, row, col: col + used, end: col + used + w - 1 });
    output.push(tint(active ? '1;7' : 39, plain(label)));
    used += w + 1;
  }
  return output.join(' ');
}

export function renderCockpit(snapshot, ui, { cols, rows }, notice = '') {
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
  const separateHost = !layout.dual && rows >= 12;
  const height = Math.max(0, rows - 6 - Number(separateHost)), regions = [];
  const left = stageOn ? stage(groups, selected?.panel_key, stageWidth, height, ui, snapshot.bootstrapping, cito) : { lines: [], regions: [], visible: [] };
  regions.push(...left.regions.map((region) => ({ ...region, row: region.row + 4, bottom: region.bottom + 4 })));
  const content = !workOn ? [] : (ui.tab === 'plan' ? planLines(selected, snapshot, ui.locked) :
    ui.tab === 'cito' ? citoLines(cito) : inspect(selected)).flatMap((line) => wrap(line, workWidth));
  const maxScroll = Math.max(0, content.length - height);
  const scroll = Math.max(0, Math.min(maxScroll, ui.scroll[ui.tab] ?? 0));
  const columns = (l, r) => layout.dual ? `${l}${' '.repeat(Math.max(0, stageWidth - visibleWidth(l)))}${tint(90, '│')}${r}` : stageOn ? l : r;
  const header = columns(stageOn ? tint(ui.focus === 'stage' ? '1;36' : 39, clipText(`${ui.focus === 'stage' ? '●' : '○'} STAGE${ui.zen ? ' · ZEN' : ''}`, stageWidth)) : '',
    workOn ? tint(ui.focus === 'workbench' ? '1;36' : 39, clipText(`${ui.focus === 'workbench' ? '●' : '○'} WORKBENCH · ${cap(ui.tab)}${ui.zen ? ' · ZEN' : ''}`, workWidth)) : '');
  const workTabs = tabs.map((tab) => ['tab', `[${cap(tab)}]`, tab, ui.tab === tab]);
  const primary = layout.dual ? columns(chips([['sort', `[s ${cap(ui.grouping)}]`], ['host', `[h ${ui.host ?? 'All hosts'}]`]], stageWidth, 3, 1, regions),
    chips(workTabs, workWidth, 3, workCol, regions)) :
    chips([['tab', '[Stage]', 'stage', stageOn], ...workTabs.map(([kind, label, id, active]) => [kind, label, id, active && workOn])], cols, 3, 1, regions);
  const liveHosts = ui.host === null ? snapshot.hosts : snapshot.hosts.filter((host) => host.host_id === ui.host);
  const hostLoad = hostStrip(liveHosts, snapshot.generated_at_ms);
  const dock = `Cito · ${cito.unread_count ?? '?'} unread · ${cito.routes.length} routes · ${cito.lifecycle}${separateHost ? '' : `   │   ${hostLoad}`}`;
  const filters = !notice && !layout.dual && stageOn ? chips([['sort', `[s ${cap(ui.grouping)}]`], ['host', `[h ${ui.host ?? 'All hosts'}]`]], cols, Math.max(rows - 1, 5), 1, regions) : '';
  const footer = chips([['back', '[Esc Back]'], ['open', '[Enter Open]'], ['vectl', '[v Vectl]'],
    ...(workOn && ui.tab === 'plan' ? [['locked', `[l Locked ${ui.locked ? 'on' : 'off'}]`]] : []),
    ...(workOn && scroll > 0 ? [['scroll', '[↑ Page]', -1]] : []), ...(workOn && scroll < maxScroll ? [['scroll', '[↓ Page]', 1]] : []),
    ['window', '[w Window]'], ['refresh', '[r Refresh]']], cols, Math.max(rows, 6), 1, regions);
  const lines = [tint('1;39', clipText(`FLEET COCKPIT  ·  ${snapshot.summary.hosts_reachable}/${snapshot.hosts.length} hosts  ·  ${panels.length} agents${snapshot.stale ? '  ·  STALE' : ''}`, cols)),
    header, primary, ...Array.from({ length: height }, (_, i) => columns(left.lines[i] ?? '', clipText(content[scroll + i] ?? '', workWidth))),
    tint(36, clipText(dock, cols)), ...(separateHost ? [tint(36, clipText(hostLoad, cols))] : []),
    notice ? tint('1;33', clipText(notice, cols)) :
      filters || clipText('j/k Move  ·  Tab Views  ·  z Zen  ·  a Shells  ·  c Cito  ·  q Return', cols), footer].slice(0, rows);
  return { lines, layout, panels, selected, visible: left.visible, hosts: snapshot.hosts.map((host) => host.host_id),
    scroll, maxScroll, pageSize: Math.max(1, height), regions: regions.filter((region) => region.row <= rows) };
}
