const query = new URL(import.meta.url).search;
export const ready = Promise.all([
  import('./focus-controller.mjs' + query),
  import('./canvas-widgets.mjs' + query),
  import('./cito-graph.mjs' + query),
  import('/api/persona.mjs' + query),
  import('./icons.mjs' + query),
  import('./markdown-inline.mjs' + query),
]).then((modules) => start(...modules));

const states = { idle: 'Idle', working: 'Work', sub_wait: 'Sub', rem_wait: 'Wait', done: 'Done',
  blocked: 'Blocked', error: 'Error', unattended: 'Unattended' };
const counters = [['blocked', 'Needs attention'], ['working', 'Working'], ['sub_wait', 'Sub-wait'],
  ['done', 'Done'], ['idle', 'Idle'], ['subagents', 'Subagents'], ['reminders', 'Reminders'], ['unread_count', 'Cito unread']];
const loadMarks = { elevated: '▲', nominal: '●', eco: '◌', stale: '◌', offline: '○', unavailable: '○' };
const svgNS = 'http://www.w3.org/2000/svg';
const hostLevels = new Map([['overloaded', 'OVER'], ['elevated', 'BUSY'], ['nominal', 'OK'], ['eco', 'eco'],
  ['stale', 'STALE'], ['offline', 'OFFLINE'], ['unavailable', 'Warming up']]);
const blockers = { blocked: 'Waiting for input', error: 'Agent run failed', unattended: 'Claimed plan steps need attention' };
const blockerTags = new Map([['auth', 'Auth'], ['question', 'Question'], ['permission', 'Permission']]);
const get = (id) => document.getElementById(id);
const now = () => performance.now();
const label = (panel) => panel.title || (panel.block_label && panel.block_label !== 'shell' ? panel.block_label : '') ||
  panel.window_label || panel.session_label || panel.block_label || 'Agent panel';
const record = (value) => value != null && typeof value === 'object' && !Array.isArray(value);
const records = (value) => Array.isArray(value) ? value.filter(record) : [];
const string = (value) => typeof value === 'string' ? value : '';
const wasOmitted = (snapshot, section) => Array.isArray(snapshot?.omitted_sections) && snapshot.omitted_sections.includes(section);
const unavailable = (name) => element('p', `${name} omitted from this update`, 'muted');
const validSnapshot = (value) => value?.v === 1 && record(value.summary) && Array.isArray(value.hosts) &&
  value.hosts.every((host) => record(host) && typeof host.host_id === 'string') && Array.isArray(value.panels) &&
  value.panels.every((panel) => record(panel) && typeof panel.panel_key === 'string' && typeof panel.host_id === 'string') &&
  (value.snapshot_rev === undefined || (Number.isSafeInteger(value.snapshot_rev) && value.snapshot_rev >= 0));
const displayState = (panel) => panel.display_state ?? panel.effective_state;
const repo = (panel) => panel.repo_name || label(panel);
const repoBranch = (panel) => `${repo(panel)}${panel.meta?.branch ? `:${panel.meta.branch}` : ''}`;
const session = (panel) => panel.session_label || panel.session_id;
const amount = (value) => Number.isFinite(value) && value >= 0 ? value : 0;
const numeric = (value, digits = 0, suffix = '') => Number.isFinite(value) ? `${value.toFixed(digits)}${suffix}` : '—';
const cost = (value) => Number.isFinite(value) ? `$${value.toFixed(2)}` : '—';
const tokens = (value) => value >= 1000000 ? numeric(value / 1000000, 1, 'M') :
  value >= 1000 ? numeric(value / 1000, 1, 'k') : numeric(value);
const cleanStatus = (value) => typeof value === 'string' && value ? value.replace(/_/g, ' ') : 'unknown';
const age = (seconds) => !Number.isFinite(seconds) ? '' : seconds < 60 ? `${Math.floor(seconds)}s` :
  seconds < 3600 ? `${Math.floor(seconds / 60)}m` : `${Math.floor(seconds / 3600)}h`;
const duration = (ms) => ms < 1000 ? numeric(ms, 0, 'ms') : numeric(ms / 1000, 1, 's');
const shortId = (id) => typeof id === 'string' ? preview(id.split('/').pop().replace(/\.jsonl$/, ''), 18) : '—';
const omitted = (count) => element('p', `+${count} omitted`, 'muted');
const subagents = (panel) => records(panel?.detail?.subagents ?? panel?.subagents);
const phaseLabel = (phase) => phase.name ? `${phase.id}: ${phase.name}` : String(phase.id ?? '—');
const toolFailed = (tool) => tool.err === true || tool.is_error === true;
const toolKey = ({ id, started_at, name }) => JSON.stringify([id, started_at, name]);

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function setText(node, value) {
  if (node.textContent !== value) node.textContent = value;
}

// Use the ES2020-era DOM primitives available on Chromium M85.
function replace(node, ...children) {
  node.textContent = '';
  node.append(...children);
}

function oneLine(node) {
  node.title = node.textContent;
  node.classList.add('one-line');
}

function preview(text, max) {
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : text;
}

function formatCwdTail(cwd) {
  const parts = cwd.split('/').filter(Boolean);
  if (!parts.length) return cwd;
  const leaf = Array.from(parts.pop());
  const tail = leaf.length > 24 ? `${leaf.slice(0, 11).join('')}…${leaf.slice(-11).join('')}` : leaf.join('');
  const root = cwd.startsWith('/') ? '/' : '';
  if (parts.length < 2) return root + [...parts, tail].join('/');
  return `${cwd.startsWith('~/') ? '~/' : root}…/${tail}`;
}

function meter(done, claimed, total, context = false, steps = false) {
  const bar = element('span', undefined, 'meter');
  bar.setAttribute('aria-hidden', 'true');
  if (steps && Number.isInteger(total) && total >= 1 && total <= 12) {
    bar.classList.add('step-blocks');
    for (let i = 0; i < total; i++) bar.append(element('span', undefined,
      i < done ? 'step-done' : i < amount(done) + amount(claimed) ? 'step-claimed' : undefined));
    return bar;
  }
  const filled = Math.min(amount(done), amount(total));
  const reserved = Math.min(amount(claimed), amount(total) - filled);
  if (!filled && !reserved) return bar;
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('width', '100%');
  svg.setAttribute('height', '100%');
  let x = 0;
  for (const [value, ink] of [[filled, context ? (filled >= 85 ? 'danger' : filled >= 65 ? 'warning' : 'accent') : 'good'],
    [reserved, 'warning']]) {
    if (!value) continue;
    const segment = document.createElementNS(svgNS, 'rect');
    const percent = (value / total) * 100;
    segment.setAttribute('x', `${x}%`);
    segment.setAttribute('width', `${percent}%`);
    segment.setAttribute('height', '100%');
    segment.setAttribute('fill', `var(--${ink})`);
    svg.append(segment);
    x += percent;
  }
  bar.append(svg);
  return bar;
}

function forwardHorizon(plan) {
  const active = plan.active;
  const pipeline = records(plan.pipeline).filter(({ status }) => status !== 'done');
  const index = pipeline.findIndex(({ id }) => id === active?.id);
  const unlisted = amount(plan.more_phases);
  const other = pipeline.length - Number(index >= 0) + unlisted;
  // The producer limits its pipeline to the first unfinished phases. When the
  // active phase falls outside that slice, those omitted phases are not all ahead.
  if (active && index < 0 && unlisted > 0) {
    const trail = records(plan.phases);
    const at = trail.findIndex(({ id }) => id === active.id);
    if (at < 0) return { upcoming: [], ahead: 0, other: Math.max(0, other - 1) };
    const prior = trail.slice(0, at).filter(({ status }) => status !== 'done').length;
    return { upcoming: [], ahead: Math.max(0, other - prior - 1), other: Math.max(0, other - 1) };
  }
  return { upcoming: pipeline.slice(index + 1), ahead: unlisted, other };
}

function planProgress(plan, state) {
  if (!plan || state === 'idle') return;
  if (plan.complete) {
    if (state !== 'done') return;
    const trail = records(plan.phases);
    return [0, 0, 0, `✓ ${plan.last_phase?.id || trail[trail.length - 1]?.id || 'done'}`];
  }
  const active = plan.active;
  const done = amount(active?.done ?? plan.rem_done_steps ?? plan.done_steps);
  const total = active?.total ?? plan.rem_total_steps ?? plan.total_steps;
  if (!Number.isFinite(total)) return;
  const { other } = forwardHorizon(plan);
  const suffix = active ? ` · ${other ? `+${other}p` : 'final'}` : '';
  return [done, active?.claimed ?? plan.rem_claimed_steps, total, `${active?.id ? `${active.id} · ` : ''}${done}/${total}${suffix}`, false, Boolean(active)];
}

function contextProgress(ctx) {
  return [ctx, 0, 100, `CTX ${numeric(ctx, 0, '%')}`, true];
}

function progressContent(progress, className) {
  const [done, claimed, total, text, context, steps] = progress;
  const node = element('span', undefined, className);
  if (total > 0 || !text.startsWith('✓')) node.append(meter(done, claimed, total, context, steps));
  node.append(element('span', text));
  return node;
}

function previewHeading(heading, hidden) {
  if (hidden <= 0) return heading;
  const line = element('div', undefined, 'preview-heading');
  line.append(heading, omitted(hidden));
  return line;
}

function planContent(plan, compact = false, horizonLimit = Infinity) {
  const fragment = document.createDocumentFragment();
  const pipeline = records(plan.pipeline);
  const legacy = records(plan.phases);
  const phases = new Map(legacy.map((phase) => [phase.id, phase]));
  const active = record(plan.active) ? plan.active : undefined;
  const rich = plan.total_phases != null || active;
  for (const phase of [...(rich || !legacy.length ? pipeline : []), ...(active ? [active] : [])]) {
    phases.set(phase.id, { ...phases.get(phase.id), ...phase });
  }
  const rows = [...phases.values()];
  const heading = plan.project ? `Plan · ${plan.project}` : 'Plan';
  if (compact) {
    const phase = active ?? rows[0];
    const done = phase?.done ?? phase?.done_steps ?? plan.rem_done_steps;
    const total = phase?.total ?? phase?.total_steps ?? plan.rem_total_steps;
    const name = element('h4', plan.complete ? `${heading} ✓` :
      `${heading}${phase ? ` · ${phaseLabel(phase)}` : ''}${Number.isFinite(total) ? ` · ${amount(done)}/${total}` : ''}`);
    oneLine(name);
    fragment.append(name, meter(done, phase?.claimed ?? plan.rem_claimed_steps, total));
    if (horizonLimit >= 0) fragment.append(horizonContent(plan, horizonLimit));
    return fragment;
  }
  fragment.append(element('h3', heading), element('p', plan.complete ? 'Plan complete' :
    `${plan.rem_done_steps ?? 0}/${plan.rem_total_steps ?? 0} remaining-phase steps done`, 'muted'));
  if (plan.total_phases != null) fragment.append(element('p',
    `${plan.done_phases ?? 0}/${plan.total_phases} phases · ${plan.done_steps ?? 0}/${plan.total_steps ?? 0} steps complete`, 'muted'));
  const list = element('ul', undefined, 'plan-list');
  for (const phase of rows) {
    const done = phase.done ?? phase.done_steps ?? 0;
    const total = phase.total ?? phase.total_steps ?? 0;
    const row = element('li');
    row.append(element('span', `${phaseLabel(phase)} · ${cleanStatus(phase.status)} · ${done}/${total} steps`),
      meter(done, phase.claimed, total));
    list.append(row);
  }
  if (rows.length) fragment.append(list);
  fragment.append(horizonContent(plan));
  return fragment;
}

function horizonContent(plan, limit = Infinity) {
  const fragment = document.createDocumentFragment();
  const { upcoming, ahead } = plan.complete ? { upcoming: [], ahead: 0 } : forwardHorizon(plan);
  const shown = upcoming.slice(0, limit);
  const hidden = ahead + upcoming.length - shown.length;
  if (shown.length || hidden > 0) {
    const strip = element('p', undefined, 'forward-horizon');
    strip.setAttribute('aria-label', 'Forward horizon');
    shown.forEach((phase) => {
      if (strip.children.length) strip.append(' → ');
      strip.append(element('span', `○ ${phase.id} · ${amount(phase.done)}/${amount(phase.total)}`));
    });
    if (hidden > 0) strip.append(`${shown.length ? ' · ' : ''}+${hidden} ahead`);
    fragment.append(strip);
  }
  if (plan.done_phases > 0) fragment.append(element('p', `${plan.done_phases} ${plan.done_phases === 1 ? 'phase' : 'phases'} complete`, 'prior-phases muted'));
  return fragment;
}

function planSteps(active, rows, showLocked, createStatusIcon, formatRoleLabel, limit = Infinity) {
  const fragment = document.createDocumentFragment();
  const list = element('ol', undefined, 'dag');
  const eligible = rows.filter((step) => showLocked || !step.locked);
  for (const step of eligible.slice(0, limit)) {
    const row = element('li');
    const status = step.locked ? 'Locked' : cleanStatus(step.status);
    const kind = step.locked ? 'locked' : ['done', 'completed', 'skipped'].includes(step.status) ? 'done' : null;
    const state = element('span');
    state.title = status;
    state.append(kind ? createStatusIcon(kind) : document.createTextNode(
      ['claimed', 'in_progress'].includes(step.status) ? '▶' : '○'));
    if (limit === Infinity) state.append(` ${status}`);
    else state.setAttribute('aria-label', status);
    const chars = Array.from(string(step.id));
    const id = element('strong', limit !== Infinity && chars.length > 18 ?
      `…${chars.slice(-17).join('')}` : chars.join('') || '—', 'step-id');
    id.title = string(step.id);
    const name = element('span', string(step.name) || 'Unnamed step', 'step-title');
    if (limit !== Infinity) name.title = name.textContent;
    row.append(state, id, element('span', string(step.agent) ? formatRoleLabel(step.agent) : '—', 'step-agent'), name);
    const deps = Array.isArray(step.depends_on) ? step.depends_on.filter((dep) => typeof dep === 'string') : [];
    if (deps.length) {
      const dependencies = element('span', `← ${deps.join(', ')}`, 'muted dependencies');
      dependencies.title = dependencies.textContent;
      row.append(dependencies);
    }
    list.append(row);
  }
  if (limit === Infinity) fragment.append(element('h4', `Steps · ${phaseLabel(active)}`));
  if (list.children.length) fragment.append(list);
  else if (!eligible.length) fragment.append(element('p', rows.length ? 'All reported steps are locked' : 'No active steps reported', 'muted'));
  const hidden = amount(active.omitted_steps) + Math.max(0, eligible.length - limit);
  if (hidden) fragment.append(omitted(hidden));
  return fragment;
}

function memoryContent(nunc, prose, limit = 8, compact = false) {
  const section = element('section', undefined, 'nunc-memory');
  const list = element('ul');
  const slots = records(nunc.slots);
  section.append(element('h4', `Nunc memory${nunc.count != null ? ` · ${nunc.count}` : ''}`));
  for (const { id, head } of slots.slice(0, limit)) {
    const row = element('li');
    const text = prose('span', head, 'slot-head');
    if (compact) oneLine(text);
    row.append(element('span', string(id), 'slot-id'), text);
    list.append(row);
  }
  if (list.children.length) section.append(list);
  const hidden = (nunc.omitted ?? Math.max(0, amount(nunc.count) - slots.length)) + Math.max(0, slots.length - limit);
  if (hidden > 0) section.append(omitted(hidden));
  return section;
}

function curateIntent(prompt) {
  const wrapper = /^(?:Load and execute the\s+`?([\w-]+)`?\s+skill(?:\s*\([^\r\n]*?\))?|Execute bounded\s+[\s\S]*?\bfollowing the\s+`?([\w-]+)`?\s+contract)\s+for:\s*([\s\S]+)$/i.exec(prompt.trim());
  const goal = wrapper ? wrapper[3].split(/(?:(?<=[.!?])\s+|\r?\n\s*)1[.)]\s+/, 1)[0].trim() : '';
  const text = (goal || prompt).replace(/(^|[\s`('"\[])(?:[A-Za-z]:[\\/]|\/)(?!\/)([^\s`'"<>()[\]]+)/g,
    (path, lead, rest) => `${lead}${rest.split(/[\\/]/).filter(Boolean).pop() || '…'}`);
  return { tag: goal ? wrapper[1] || wrapper[2] : '', text };
}

function curateHeadline(panel) {
  const state = displayState(panel);
  if (blockers[state]) return panel.message || panel.meta?.blocked_kind || blockers[state];
  if (state === 'sub_wait') {
    const child = subagents(panel)[0];
    return child ? `${child.persona} · ${child.active_tool || (child.thinking ? 'Thinking' : cleanStatus(child.status))}` : 'Waiting for subagents';
  }
  if (state === 'rem_wait') return 'Waiting for reminders';
  const tool = records(panel.detail?.in_flight)[0];
  return tool?.summary || tool?.name || panel.meta?.tool || panel.meta?.last || panel.message || panel.detail?.intent || '';
}

function start({ createFocusState, updateFocus, isBackKey, isUrgentState, isCitoUncertain },
  { bakeSprites, spriteDataUrl, paintSprite, paintCompanionStrip, paintHostRack, paintSeismograph, paintHistory, spritePose },
  { hasCito, renderCito, normalizePanelBindings, updateCitoAges }, { personaArchetype, personaCallsign, personaRoleClass },
  { createStatusIcon, personaMonogram, formatRoleLabel }, markdown) {
  const { renderMarkdownInline, stripMarkdown } = markdown;
  const prose = (tag, text, className) => {
    const node = element(tag, undefined, className);
    node.append(renderMarkdownInline(text));
    return node;
  };
  const marked = (kind, text, className) => {
    const node = element('span', undefined, className);
    node.append(createStatusIcon(kind), String(text));
    return node;
  };
  const root = document.documentElement;
  const params = new URLSearchParams(window.location.search);
  const tv = params.get('mode') === 'tv';
  const embedTizen = tv && params.get('embed') === 'tizen';
  const mountId = embedTizen ? params.get('mount') : null;
  const embedded = Boolean(mountId && window.parent !== window);
  const post = (type, payload) => {
    if (embedded) window.parent.postMessage({ type, mountId, ...payload }, '*');
  };
  let overlayOpen = false;
  let booted = false;
  let hubLost = false;
  root.classList.toggle('embed-tizen', embedTizen);
  const wall = get('wall');
  const workbench = get('workbench');
  const stage = get('stage');
  const roster = get('roster');
  const hostStrip = get('host-strip');
  const pagination = get('pagination');
  const previousPage = get('previous');
  const nextPage = get('next');
  const banner = get('urgent');
  const right = workbench.parentElement;
  const views = [...get('views').querySelectorAll('button')];
  const hostControl = get('host-filter');
  const allHosts = hostControl.firstElementChild;
  const counts = get('fleet-counts');
  const connectionLabel = get('connection');
  const wide = window.matchMedia('(min-width: 1024px)');
  const phone = window.matchMedia('not all and (min-width: 744px)');
  const portraitScroll = new Map();
  const workbenchScroll = new Map();
  let landscape = wide.matches;
  const filterControl = get('filter');
  const groupControl = get('group');
  const pause = get('pause');
  const setup = get('chip-setup');
  const cycles = [
    [get('chip-group'), groupControl, 'Group'],
    [get('chip-filter'), filterControl, 'Show', ['all', 'active', 'urgent', 'working']],
    [get('chip-host'), hostControl, 'Host'],
  ];
  const mastheadControls = () => [...cycles.map(([chip]) => chip), setup, pause].filter(visible);
  const visible = (node) => node?.getClientRects().length > 0;
  const stageRows = () => [...roster.querySelectorAll('button')].filter(visible);
  const locked = element('button', 'Show locked');
  locked.type = 'button';
  locked.setAttribute('aria-controls', 'plan-steps');
  const countNodes = counters.map(([field, title], index) => {
    const counter = element('li');
    counter.dataset.counter = field;
    counter.title = title;
    const digits = document.createTextNode('');
    if (index === 5) counter.append('· ');
    counter.append(createStatusIcon(field), digits);
    counts.append(counter);
    return [counter, digits];
  });
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const WATCHDOG_MS = 35000;
  const compactTV = () => tv && window.innerHeight <= 920;
  let snapshot;
  let feed;
  let retry;
  let focusTimer;
  let connection = 'Connecting…';
  let pausedStreamLive;
  let spriteCache;
  let spriteRequest;
  let spriteAttempts = 0;
  let toolClockPausedAt;
  let toolClockOffset = 0;
  let toolObservations = new Map();
  const toolNow = (tick = now()) => (toolClockPausedAt ?? tick) - toolClockOffset;

  function observeTools() {
    if (!snapshot || wasOmitted(snapshot, 'inventory')) return;
    const at = toolNow();
    const observations = new Map();
    for (const panel of snapshot.panels) {
      const previous = toolObservations.get(panel.panel_key);
      if (panel.detail_omitted || (!panel.detail && wasOmitted(snapshot, 'detail'))) {
        if (previous) observations.set(panel.panel_key, previous);
        continue;
      }
      const samples = new Map();
      for (const tool of records(panel.detail?.in_flight)) {
        const elapsed = tool.elapsed_ms;
        if (!Number.isFinite(elapsed)) continue;
        const key = toolKey(tool);
        const prior = previous?.get(key);
        // Only a changed Rex sample can re-anchor a running tool. A Cito-only
        // publication (or recovery of an equivalent frame) repeats the sample.
        const keep = prior && (prior.elapsed === elapsed || toolClockPausedAt !== undefined);
        samples.set(key, keep ? prior : { elapsed, sampledAt: at,
          base: prior ? Math.max(elapsed, prior.base + at - prior.sampledAt) : elapsed });
      }
      if (samples.size) observations.set(panel.panel_key, samples);
    }
    toolObservations = observations;
  }
  let selectionNote = '';
  let focus = createFocusState(now());
  let selected = null;
  let currentPanel;
  let view = wide.matches || tv ? 'inspect' : 'stage';
  let showLocked = false;
  let planKey;
  let pulseKey;
  let timedTools = [];
  let intentBlock, ticketBlock;
  const intentSize = tv ? null : new ResizeObserver(() => intentBlock?.update());
  const ticketSize = tv ? null : new ResizeObserver(() => ticketBlock?.update());
  let page = 0;
  let pageCount = 1;
  let hostOptions;
  let hostKey;
  let charts = new Map();
  let citoKey;
  let detailKey;
  let ambientFit;
  const gallery = get('gallery-dateline');
  const shelfId = Symbol('standby');
  const hangar = element('div', undefined, 'standby-hangar');
  hangar.id = 'standby-hangar';
  const hangarToggle = element('button', undefined, 'hangar-toggle');
  hangarToggle.type = 'button';
  hangarToggle.setAttribute('aria-controls', hangar.id);
  let hangarOpen = false;
  hangarToggle.onclick = () => { hangarOpen = !hangarOpen; refresh(); };
  const cardNodes = new Map();
  const groupNodes = new Map();
  const pixels = (style, token) => parseFloat(style.getPropertyValue(token));

  function renderFleet(panels) {
    const summary = snapshot?.summary;
    for (const [i, [field, title]] of counters.entries()) {
      const count = field === 'unread_count' ? snapshot?.cito?.unread_count : field === 'blocked' && summary ?
        amount(summary.blocked) + amount(summary.error) + amount(summary.unattended) : summary?.[field];
      const [counter, digits] = countNodes[i];
      counter.hidden = i >= 5 && count === 0 && phone.matches;
      const reading = numeric(count);
      setText(digits, reading);
      counter.dataset.count = reading;
      counter.setAttribute('aria-label', `${title}: ${reading}`);
    }
    const ids = [...new Set([...(snapshot?.hosts ?? []).map(({ host_id }) => host_id), ...panels.map(({ host_id }) => host_id),
      ...(hostControl.selectedIndex > 0 ? [hostControl.options[hostControl.selectedIndex].textContent] : [])])].sort();
    const key = JSON.stringify(ids);
    if (key !== hostOptions) {
      hostOptions = key;
      const value = hostControl.value;
      replace(hostControl, allHosts, ...ids.map((id) => {
        const option = element('option', id);
        option.value = `host:${id}`;
        return option;
      }));
      hostControl.value = value;
    }
  }

  function rosterGroup(panel, by) {
    if (by === 'host') return [panel.host_id, panel.host_id];
    if (by === 'session') return [JSON.stringify([panel.host_id, panel.session_id ?? session(panel)]),
      [panel.host_id, session(panel) || 'Unknown session'].join(' · ')];
    if (by === 'persona') {
      const persona = string(panel.meta?.persona);
      return [persona || 'agent', `${personaMonogram(persona)} ${persona || 'Engineering'}`];
    }
    const state = displayState(panel);
    if (isUrgentState(state)) return [0, 'Needs attention'];
    if (state === 'working') return [1, 'Working'];
    if (state === 'sub_wait' || state === 'rem_wait') return [2, 'Waiting'];
    if (state === 'done') return [3, 'Done'];
    return [4, 'Idle'];
  }

  function panelUnread(panel) {
    return normalizePanelBindings(snapshot?.cito, panel.panel_key).reduce((sum, row) => sum + amount(row.unread_count), 0);
  }

  const idleAge = (panel) => panel.age_sec - (panel.state === 'done' ? 300 : 0);
  const idleException = (panel, unread = panelUnread(panel)) => unread > 0 ?
    [unread, 'unread', 'unread_count', 'Unread'] : panel.meta?.rem > 0 ?
      [panel.meta.rem, 'violet', 'rem_wait', 'Reminders'] : panel.stale ? ['', 'low-cache', 'stale', 'Stale'] : null;
  const canStandBy = (panel) => displayState(panel) === 'idle' && Number.isFinite(panel.age_sec) &&
    idleAge(panel) > 900 && !wasOmitted(snapshot, 'cito') && !idleException(panel);

  function missionKey(panel) {
    // A repo basename alone is not enough to identify a mission.
    const scope = panel.cwd ? ['cwd', panel.cwd] : panel.plan?.project ? ['project', panel.plan.project] : null;
    return scope ? JSON.stringify([panel.host_id, panel.repo_name ?? null, ...scope]) : undefined;
  }

  function grouped(panels) {
    const by = groupControl.value;
    const groups = new Map();
    const idleGroup = { id: null, title: 'Idle', rows: [] };
    const shelf = { id: shelfId, title: 'Standby Hangar', rows: [], shelf: true };
    for (const panel of panels) {
      const idle = displayState(panel) === 'idle';
      const standby = canStandBy(panel) && !(isPinned() && focus.panelKey === panel.panel_key);
      const row = { panel, idle, standby };
      if (by !== 'mission' && (standby || (tv && idle))) {
        (standby ? shelf : idleGroup).rows.push(row);
        continue;
      }
      const [id, title] = by === 'mission' ? [missionKey(panel) ?? panel.panel_key, repo(panel)] : rosterGroup(panel, by);
      if (!groups.has(id)) groups.set(id, { id, title, rows: [] });
      groups.get(id).rows.push(row);
    }
    if (by === 'mission') {
      const names = new Map();
      for (const group of groups.values()) {
        if (!names.has(group.title)) names.set(group.title, []);
        names.get(group.title).push(group);
      }
      for (const peers of names.values()) {
        if (peers.length < 2) continue;
        const locations = peers.map(({ rows: [{ panel }] }) => ({ host: panel.host_id,
          parents: panel.cwd ? panel.cwd.split('/').slice(0, -1).filter(Boolean) : [],
          scope: panel.cwd || panel.plan?.project || session(panel) || panel.panel_key, panel }));
        const crossHost = new Set(locations.map(({ host }) => host)).size > 1;
        locations.forEach(({ host, parents, scope, panel }, i) => {
          const sameHost = locations.filter((other, j) => i !== j && other.host === host);
          let context = host;
          if (sameHost.length) {
            let depth = 1;
            while (depth < parents.length && sameHost.some((other) =>
              other.parents.slice(-depth).join('/') === parents.slice(-depth).join('/'))) depth++;
            const suffix = parents.slice(-depth).join('/');
            const local = suffix && !sameHost.some((other) => other.parents.slice(-depth).join('/') === suffix) ?
              `${depth < parents.length ? '…/' : ''}${suffix}` : sameHost.some((other) => other.scope === scope) ?
                `${scope} · ${panel.panel_key}` : scope;
            context = crossHost ? `${local} · ${host}` : local;
          }
          peers[i].context = context;
        });
      }
    }
    const ordered = [...groups.values()].sort((a, b) => by === 'urgency' ? a.id - b.id : a.title.localeCompare(b.title));
    if (by === 'mission') for (const group of ordered) {
      if (group.rows.length > 1) {
        const leaders = group.rows.filter(({ panel }) => personaRoleClass(panel.meta?.persona) === 'orchestrator')
          .sort((a, b) => Number(a.idle) - Number(b.idle) || a.panel.panel_key.localeCompare(b.panel.panel_key));
        group.progress = leaders.map(({ panel }) => planProgress(panel.plan, displayState(panel))).find(Boolean);
        group.mission = true;
        group.counts = `· ${group.rows.filter(({ idle }) => !idle).length} active · ${group.rows.filter(({ standby }) => standby).length} standby`;
      }
      shelf.rows.push(...group.rows.filter(({ standby }) => standby));
    }
    if (idleGroup.rows.length) ordered.push(idleGroup);
    if (shelf.rows.length) ordered.push(shelf);
    return ordered.flatMap((group) => group.rows.filter(({ standby }) => !standby || group.shelf).map((row) => ({ ...row, group })));
  }

  const isPinned = () => focus.mode === 'user_pinned';
  const streamLive = () => feed?.streamLive === true;

  const shownAge = (panel) => age(displayState(panel) === 'idle' && Number.isFinite(panel.age_sec) ? Math.max(0, idleAge(panel)) : panel.age_sec);
  const roleLabel = (panel) => {
    const persona = string(panel.meta?.persona);
    return formatRoleLabel(persona, string(panel.callsign) || personaCallsign(persona, repo(panel)));
  };
  const titleLabel = (panel) => `${panel.window_index != null ? `${panel.window_index} ` : ''}${repoBranch(panel)}`;
  const matchesFilter = (panel) => {
    if (hostControl.value !== 'all' && `host:${panel.host_id}` !== hostControl.value) return false;
    const filter = filterControl.value;
    const state = displayState(panel);
    return filter === 'all' || (filter === 'active' && state !== 'idle') ||
      (filter === 'urgent' && isUrgentState(state)) || filter === state;
  };
  const repoCellFor = (panel, pressed = false, hideRepo = false) => {
    const node = element('span', undefined, 'repo-col');
    if (pressed) node.append('▶ ');
    if (panel.window_index != null) node.append(element('span', String(panel.window_index), 'window-index'), ' ');
    if (!hideRepo) node.append(repo(panel));
    if (panel.meta?.branch) node.append(element('span', `:${panel.meta.branch}`, 'branch'));
    return node;
  };

  function renderRoster(panels, followSelection) {
    const scoped = panels.filter(matchesFilter);
    const style = getComputedStyle(stage);
    const spriteSize = pixels(style, '--sprite');
    let visible = grouped(scoped);
    pagination.hidden = !tv || !visible.length;
    if (pagination.hidden) { page = 0; pageCount = 1; }
    if (tv && visible.length) {
      let budget = stage.clientHeight - hostStrip.offsetHeight - pagination.offsetHeight - gallery.offsetHeight;
      // Reserve the alert track while pinned if selecting another row could
      // reveal it. Otherwise one key could change the page boundary it crossed.
      if (isPinned() && banner.hidden && panels.some((panel) => !panel.stale && isUrgentState(displayState(panel)))) {
        const alertStyle = getComputedStyle(banner);
        budget -= pixels(alertStyle, 'min-height') + pixels(alertStyle, 'margin-bottom');
      }
      const height = { active: pixels(style, '--row-height'), idle: pixels(style, '--idle-height'),
        group: pixels(style, '--divider-height') };
      const pages = [[]];
      let used = 0;
      let previous;
      let shelfColumnsUsed = 0;
      const shelfColumns = pixels(style, '--hangar-columns');
      for (const row of visible) {
        const divider = previous?.group !== row.group;
        const heightOfRow = row.standby ? pixels(style, '--hangar-height') : row.idle ? height.idle : height.active;
        const sharesTrack = row.standby && !divider && shelfColumnsUsed % shelfColumns !== 0;
        const size = (sharesTrack ? 0 : heightOfRow) + (divider ? height.group : 0);
        let rows = pages[pages.length - 1];
        if (rows.length && used + size > budget) {
          pages.push(rows = []);
          used = height.group + heightOfRow;
          shelfColumnsUsed = 0;
        } else used += size;
        rows.push(row);
        if (row.standby) shelfColumnsUsed++;
        previous = row;
      }
      pageCount = pages.length;
      if (!isPinned() || followSelection) {
        const selectedPage = pages.findIndex((rows) => rows.some(({ panel }) => panel.panel_key === focus.panelKey));
        if (selectedPage >= 0 || !isPinned()) page = Math.max(0, selectedPage);
      }
      page = Math.min(page, pageCount - 1);
      visible = pages[page];
      const remaining = pages.slice(page + 1).reduce((sum, rows) => sum + rows.length, 0);
      setText(get('page'), `Page ${page + 1}/${pageCount} · +${remaining} more`);
      previousPage.disabled = page === 0;
      nextPage.disabled = page === pageCount - 1;
    }
    const activeElement = document.activeElement;
    const hadFocus = roster.contains(activeElement);
    const wantedRows = new Set();
    const wantedGroups = new Set();
    let index = 0;
    let previous;
    const place = (node) => {
      if (roster.children[index] !== node) roster.insertBefore(node, roster.children[index] ?? null);
      index++;
    };
    const shelfRows = [];
    for (const row of visible) {
      const { panel, group, idle, standby } = row;
      if (previous?.group !== group) {
        const id = group.id;
        const title = group.mission ? group.title : `${group.title} · ${group.rows.length}`;
        if (group.shelf && phone.matches && !tv) {
          setText(hangarToggle, `${hangarOpen ? 'Hide' : 'Show'} ${title}`);
          hangarToggle.setAttribute('aria-expanded', String(hangarOpen));
          place(hangarToggle);
        } else {
          if (!groupNodes.has(id)) groupNodes.set(id, element('h3', undefined, 'group-divider'));
          const heading = groupNodes.get(id);
          const stamp = JSON.stringify([title, group.context, group.counts, group.progress]);
          if (heading.dataset.stamp !== stamp) {
            const name = element('span', title, 'divider-label');
            const context = element('span', group.context, 'mission-context one-line');
            name.title = group.context ? `${title} · ${group.context}` : title;
            context.title = group.context || '';
            replace(heading, name, ...(group.context ? [' ', context] : []),
              ...(group.counts ? [' ', element('span', group.counts, 'divider-counts')] : []),
              ...(group.progress ? [progressContent(group.progress, 'row-progress')] : []));
            heading.dataset.stamp = stamp;
          }
          heading.classList.toggle('mission-ribbon', group.mission === true);
          place(heading);
          wantedGroups.add(id);
        }
        if (group.shelf) place(hangar);
      }
      previous = row;
      const key = panel.panel_key;
      wantedRows.add(key);
      let entry = cardNodes.get(key);
      if (!entry) {
        const button = element('button', undefined, 'agent-row');
        button.type = 'button';
        button.onclick = () => {
          if (tv) refresh({ type: 'select', panelKey: key });
          else {
            selected = key;
            changeView('inspect');
            if (!wide.matches) viewButton('inspect').focus({ preventScroll: true });
          }
        };
        entry = { button };
        cardNodes.set(key, entry);
      }
      renderRow(entry, panel, idle, spriteSize, standby, group);
      if (standby) shelfRows.push(entry.button);
      else place(entry.button);
    }
    if (shelfRows.length) {
      hangar.hidden = phone.matches && !tv && !hangarOpen;
      shelfRows.forEach((button, i) => {
        if (hangar.children[i] !== button) hangar.insertBefore(button, hangar.children[i] ?? null);
      });
    } else hangar.remove();
    if (!shelfRows.length || !phone.matches || tv) hangarToggle.remove();
    for (const [map, wanted, node] of [[cardNodes, wantedRows, (entry) => entry.button], [groupNodes, wantedGroups, (heading) => heading]]) {
      for (const [key, entry] of map) if (!wanted.has(key)) { node(entry).remove(); map.delete(key); }
    }
    if (hadFocus && !roster.contains(document.activeElement)) {
      if (tv) focusAt(stageDestination());
      else (roster.contains(activeElement) ? activeElement : cardNodes.get(visible[0]?.panel.panel_key)?.button ?? filterControl)
        .focus({ preventScroll: true });
    }
    const empty = get('empty-roster');
    empty.hidden = visible.length > 0;
    setText(empty, !snapshot || snapshot.bootstrapping ? 'Waiting for fleet data…' :
      wasOmitted(snapshot, 'inventory') ? 'Panel inventory omitted from this update' :
        snapshot.summary.complete_inventory ? 'No matching panels' : 'Panel inventory is unavailable or incomplete');
  }

  function renderRow(entry, panel, idle, spriteSize, standby, group) {
    const { button } = entry;
    const state = displayState(panel);
    const pressed = panel.panel_key === (tv ? focus.panelKey : selected);
    const heading = titleLabel(panel);
    const role = roleLabel(panel);
    const host = panel.host_id;
    const activity = idle ? '' : curateHeadline(panel);
    const elapsed = shownAge(panel);
    const stateText = [states[state], elapsed].filter(Boolean).join(' ');
    const meta = panel.meta ?? {};
    const roleClass = personaRoleClass(meta.persona);
    const plan = roleClass === 'orchestrator' && planProgress(panel.plan, state);
    const progress = plan && !group.progress ? plan : contextProgress(meta.ctx);
    const children = subagents(panel);
    const sub = Math.max(amount(meta.sub), children.length);
    const unread = panelUnread(panel);
    const dirty = panel.detail?.git?.dirty;
    const exception = idle && idleException(panel, unread);
    const badges = idle ? [] : [sub > 0 && [sub, 'cpu', 'subagents', 'Subagents'],
      meta.rem > 0 && [meta.rem, 'violet', 'rem_wait', 'Reminders'], unread > 0 && [unread, 'unread', 'unread_count', 'Unread'],
      Number.isFinite(meta.cache) && meta.cache < 25 && [numeric(meta.cache, 0, '%'), 'low-cache', 'cache', 'Cache'],
      roleClass === 'engineer' && dirty > 0 && [`±${dirty}`, 'muted', 'git', 'Dirty files'],
      roleClass === 'advisor' && state === 'working' && meta.think === 'xhigh' && ['', 'think', 'think', 'Extra-high thinking'],
      panel.stale && ['', 'low-cache', 'stale', 'Stale'],
      Number.isFinite(meta.cost) && meta.cost >= (tv ? 0.5 : 0.01) && [cost(meta.cost), 'vital-cost-row']].filter(Boolean);
    button.title = [heading, role, host, stripMarkdown(activity)].filter(Boolean).join(' · ');
    button.dataset.state = state;
    button.dataset.urgent = String(isUrgentState(state));
    button.dataset.idle = String(idle);
    button.setAttribute('aria-pressed', String(pressed));
    button.classList.toggle('standby-row', standby);
    entry.panel = panel;
    entry.standby = standby;
    entry.children = children;
    entry.sub = sub;
    const quietCast = tv && root.classList.contains('quiet-gallery') && idle;
    button.classList.toggle('resting-row', quietCast && !standby);
    const stamp = JSON.stringify([idle, standby, quietCast, sub, pressed, heading, role, host, stateText, progress,
      activity, badges, exception, spriteSize, Boolean(group.mission), spriteCache !== undefined]);
    if (idle) button.title += ` · ${stateText} · ${progress[3]}${exception ? ` · ${exception[3]}` : ''}`;
    if (entry.stamp === stamp) return;
    entry.stamp = stamp;
    const identity = element('span', undefined, 'row-identity');
    const repoCol = repoCellFor(panel, pressed, group.mission && Boolean(panel.window_index ?? panel.meta?.branch));
    const repoCell = idle ? element('span', undefined, 'idle-repo') : repoCol;
    const text = progress[3];
    if (idle) {
      repoCell.append(repoCol, element('span', `${stateText} · ${text}`, 'idle-metrics'));
      if (exception && !standby) {
        const [value, tone, kind, caption] = exception;
        const cue = marked(kind, value, `idle-exception ${tone}`);
        cue.setAttribute('aria-label', value ? `${caption}: ${value}` : caption);
        repoCell.append(cue);
      }
    }
    identity.append(repoCell, element('span', role, 'role-col'), element('span', host, 'host-col'));
    entry.companion = undefined;
    entry.paintKey = undefined;
    if (idle && !standby && !quietCast) {
      entry.canvas = undefined;
      replace(button, identity);
      return;
    }
    const size = standby && !quietCast ? (spriteSize === 120 ? 40 : 20) : spriteSize;
    const canvas = entry.canvas ?? element('canvas', undefined, 'character-sprite');
    if (canvas.width !== size) canvas.width = canvas.height = size;
    canvas.setAttribute('aria-hidden', 'true');
    entry.canvas = canvas;
    const dock = element('span', undefined, 'character-dock');
    const fallback = element('span', personaMonogram(meta.persona), 'sprite-fallback');
    fallback.setAttribute('aria-hidden', 'true');
    fallback.hidden = spriteCache?.has(personaArchetype(meta.persona)) === true;
    dock.append(canvas, fallback);
    if (standby) {
      const copy = element('span', undefined, 'standby-copy');
      copy.append(element('span', repo(panel), 'repo-col'), element('span', role, 'role-col'),
        element('span', `Idle ${shownAge(panel)}`, 'idle-metrics'));
      replace(button, dock, copy);
      return;
    }
    if (quietCast) { replace(button, dock, identity); return; }
    if (sub > 0) {
      const companion = entry.companion = element('canvas', undefined, 'companion-strip');
      const scale = spriteSize === 120 ? 2 : 1;
      companion.width = Math.max(spriteSize, 40 * scale);
      companion.height = 8 * scale;
      companion.setAttribute('aria-hidden', 'true');
      dock.append(companion);
    }
    const vitals = element('span', undefined, 'row-vitals');
    vitals.append(...badges.map(([reading, tone, kind, name]) => {
      if (!kind) return element('span', reading, tone);
      const readingNode = marked(kind, reading, tone);
      readingNode.title = [name, reading].filter(Boolean).join(': ');
      readingNode.setAttribute('aria-label', readingNode.title);
      return readingNode;
    }));
    const metrics = element('span', undefined, 'row-metrics');
    metrics.append(marked(state, ` ${stateText}`, 'row-state'), progressContent(progress, 'row-progress'), vitals);
    const copy = element('span');
    copy.append(identity, metrics, prose('span', activity, 'row-headline'));
    replace(button, dock, copy);
  }

  const ownsPlan = (panel) => record(panel?.plan) && personaRoleClass(panel.meta?.persona) === 'orchestrator';

  function renderInspect(panel, limits) {
    const detail = get('detail');
    const clipped = Boolean(limits);
    const { memory: memoryLimit = 8, children: childLimit = Infinity,
      trail: trailLimit = Infinity, steps: stepLimit = Infinity, horizon: horizonLimit = Infinity, intent: intentLimit = 1 } = limits ?? {};
    const meta = panel?.meta ?? {};
    const { model, think, ctx, win, cache, cost: panelCost, blocked_kind, mesh, sub } = meta;
    const links = normalizePanelBindings(snapshot?.cito, panel?.panel_key);
    const { usage, git, intent } = panel?.detail ?? {};
    const children = subagents(panel);
    const activeTools = records(panel?.detail?.in_flight);
    const completed = records(panel?.detail?.tools);
    const nuncOmitted = !record(panel?.nunc) && wasOmitted(snapshot, 'nunc');
    const citoOmitted = wasOmitted(snapshot, 'cito');
    const detailOmitted = panel?.detail_omitted || (!record(panel?.detail) && wasOmitted(snapshot, 'detail'));
    const key = JSON.stringify(panel ? [panel.panel_key, titleLabel(panel), roleLabel(panel), panel.host_id, session(panel), panel.companions,
      panel.stale, panel.cwd, displayState(panel), panel.message, model, think, ctx, win, cache, panelCost, blocked_kind, mesh, sub,
      usage, git, intent, children, activeTools.map(({ name, summary }) => [name, summary]), completed, panel.nunc,
      tv ? panel.plan : null, panel.meta?.persona, spriteCache !== undefined, detailOmitted, nuncOmitted, citoOmitted, links,
      clipped, childLimit, memoryLimit, trailLimit, stepLimit, horizonLimit, intentLimit, compactTV()] :
      [snapshot?.bootstrapping, selectionNote]);
    if (detailKey === key) return false;
    const samePanel = currentPanel?.panel_key === panel?.panel_key;
    detailKey = key;
    timedTools = [];
    const keepIntent = samePanel && intent === intentBlock?.prompt;
    const intentFocused = keepIntent && document.activeElement === intentBlock?.toggle;
    if (!keepIntent) {
      intentSize?.disconnect();
      intentBlock = typeof intent === 'string' && intent ? buildIntent(intent) : undefined;
    }
    const scroll = samePanel ? workbench.scrollTop : 0;
    const state = panel && displayState(panel);
    const fallback = blockers[state];
    const reasons = fallback ? [...new Set([panel.message !== fallback && panel.message,
      !blockerTags.has(blocked_kind) && blocked_kind, fallback].filter(Boolean))] : [];
    const ticket = state === 'unattended' ? 'Unattended claim' : state === 'error' ? 'Error' :
      blockerTags.get(blocked_kind) ?? 'Question';
    const ticketKey = !tv && fallback ? JSON.stringify([state, ticket, reasons]) : undefined;
    const keepTicket = samePanel && ticketKey === ticketBlock?.key;
    const ticketFocused = keepTicket && document.activeElement === ticketBlock?.toggle;
    if (!keepTicket) {
      ticketSize?.disconnect();
      ticketBlock = ticketKey ? buildTicket(state, ticket, reasons, false, ticketKey) : undefined;
    }
    if (!panel) {
      replace(detail, element('p', selectionNote || (!snapshot || snapshot.bootstrapping ? 'Waiting for fleet data…' :
        tv ? 'No active panels' : 'Select a panel to inspect'), 'muted'));
      return true;
    }
    const heading = element('div', undefined, 'wb-head');
    const identity = element('div', undefined, 'repo-col');
    const title = element('h3');
    const repoTitle = repoCellFor(panel);
    repoTitle.classList.remove('repo-col');
    title.append(repoTitle);
    oneLine(title);
    identity.append(title);
    const anchor = element('span', undefined, 'wb-anchor');
    anchor.append(element('span', [panel.host_id, session(panel)].filter(Boolean).join(' · '), 'host-col'));
    if (panel.stale) anchor.append(element('span', 'STALE', 'wb-stale'));
    heading.append(identity, element('span', roleLabel(panel), 'role-col'), anchor,
      element('span', [model, think].filter(Boolean).join(' • '), 'wb-model muted'));
    heading.title = [...Array.from(heading.children, (node) => node.textContent),
      ...records(panel.companions).map(({ kind, label }) => `[${label || kind}]`)].filter(Boolean).join(' · ');
    const vitals = element('dl', undefined, 'vitals-strip');
    const gauge = (percent, context) => {
      const node = element('span', undefined, 'vital-gauge');
      if (Number.isFinite(percent)) node.append(meter(percent, 0, 100, context));
      node.append(element('strong', numeric(percent, 0, '%')));
      return node;
    };
    const ctxReading = element('dd', undefined, 'vital-usage');
    ctxReading.append(gauge(ctx, true), ' ', element('span',
      `${tokens(usage?.ctx_tok)} / ${Number.isFinite(usage?.win_tok) ? tokens(usage.win_tok) : win || '—'}`));
    const cacheReading = element('dd', undefined, 'vital-usage');
    const activity = element('span', `↑${tokens(usage?.in_tok)} ↓${tokens(usage?.out_tok)} · ${numeric(usage?.turns)}t`);
    activity.title = `${tokens(usage?.in_tok)} input tokens · ${tokens(usage?.out_tok)} output tokens · ${numeric(usage?.turns)} turns`;
    cacheReading.append(gauge(cache, false), ' ', activity);
    if (Number.isFinite(usage?.cache_tok)) cacheReading.title = `${tokens(usage.cache_tok)} cached tokens`;
    const clean = git?.dirty === 0 && git.ins === 0 && git.del === 0;
    const diff = [git?.dirty, git?.ins, git?.del].some(Number.isFinite);
    const gitStatus = clean ? '✓ clean' : diff ?
      `±${numeric(git.dirty)} +${numeric(git.ins)}/−${numeric(git.del)}${git.wt === true ? ' wt' : ''}` : '—';
    const gitReading = element('dd', undefined, 'git-cwd');
    gitReading.title = [gitStatus, panel.cwd].filter(Boolean).join(' · ');
    const status = element('span', gitStatus, clean ? 'git-status git-clean' : 'git-status');
    if (diff && !clean) {
      const balance = element('span', undefined, 'git-balance');
      balance.setAttribute('aria-hidden', 'true');
      const total = amount(git.ins) + amount(git.del);
      if (total > 0) {
        const additions = element('span');
        additions.style.width = `${amount(git.ins) / total * 100}%`;
        balance.classList.add('has-diff');
        balance.append(additions);
      }
      status.append(balance);
    }
    gitReading.append(status);
    if (panel.cwd) {
      const tail = element('span', undefined, 'cwd-tail');
      const path = element('bdi', formatCwdTail(panel.cwd));
      path.dir = 'ltr';
      tail.append(path);
      gitReading.append(tail);
    }
    for (const [title, reading] of [['CTX', ctxReading], ['Cache · Tokens', cacheReading],
      ['Cost', element('dd', cost(panelCost), 'vital-cost')], ['Git / cwd', gitReading]]) {
      const cell = element('div');
      cell.append(element('dt', title), reading);
      vitals.append(cell);
    }
    const content = [heading];
    if (fallback) content.push(tv ? buildTicket(state, ticket, reasons, clipped).callout : ticketBlock.callout);
    content.push(vitals);
    const primary = element('div', undefined, 'detail-stack');
    if (tv && ownsPlan(panel)) {
      const section = element('section');
      if (clipped) section.className = 'spotlight-plan';
      section.append(planContent(panel.plan, clipped, horizonLimit));
      const active = panel.plan.active;
      if (record(active)) section.append(planSteps(active, records(active.steps), !clipped, createStatusIcon, formatRoleLabel,
        stepLimit));
      primary.append(section);
    }
    const childCount = Math.max(amount(sub), children.length);
    if (childCount) {
      const pending = Math.max(0, amount(sub) - children.length);
      const showPending = pending > 0 && childLimit > 0;
      const shown = children.slice(0, Math.max(Number(childLimit > 0 && children.length > 0), childLimit - Number(showPending)));
      const table = element('table', undefined, clipped ? 'subagents compact' : 'subagents');
      const header = element('tr');
      for (const title of ['Persona', 'Run', 'Activity', 'Age']) {
        const th = element('th', title);
        th.scope = 'col';
        header.append(th);
      }
      const thead = element('thead');
      const body = element('tbody');
      thead.append(header);
      for (const child of shown) {
        const row = element('tr');
        const runId = string(child.id).split('/').pop().replace(/\.jsonl$/, '');
        const id = element('td', runId ? `#${runId.slice(-4)}` : '—');
        const persona = string(child.persona);
        const roleCell = element('td');
        const kind = personaArchetype(persona);
        const frames = !compactTV() && (spriteCache?.companions?.get(kind) ?? spriteCache?.get(kind)?.get('idle'));
        if (frames?.length) {
          const img = element('img', undefined, 'child-sprite');
          img.src = spriteDataUrl(frames[0]);
          img.alt = '';
          roleCell.append(img);
        }
        roleCell.append(formatRoleLabel(persona, undefined, clipped));
        row.append(roleCell, id,
          element('td', [child.active_tool, child.thinking && 'Thinking'].filter(Boolean).join(' · ') || cleanStatus(child.status)),
          element('td', age(child.age_s) || '—'));
        if (clipped) [roleCell, row.children[2]].forEach((cell) => {
          const text = element('span');
          text.append(...cell.childNodes);
          oneLine(text);
          cell.append(text);
        });
        id.title = child.id || '';
        body.append(row);
      }
      if (showPending) {
        const row = element('tr');
        const count = element('td', `${pending} active subagent ${pending === 1 ? 'run' : 'runs'} in flight`, 'muted');
        count.colSpan = 4;
        if (clipped) oneLine(count);
        row.append(count);
        body.append(row);
      }
      table.append(thead, body);
      const section = element('section');
      section.append(previewHeading(element('h4', `Live subagents · ${childCount}`), childCount - shown.length - (showPending ? pending : 0)));
      if (body.children.length) section.append(table);
      primary.append(section);
    }
    if (memoryLimit >= 0) {
      if (record(panel.nunc)) primary.append(memoryContent(panel.nunc, prose, memoryLimit, clipped));
      else if (nuncOmitted) primary.append(unavailable('Nunc memory'));
    }
    if (!clipped && (links.length || mesh)) {
      const list = element('ul');
      const lines = links.map(({ hub, public_id, listener_id, unread_count }) => [hub,
        public_id || shortId(listener_id), unread_count > 0 && `${unread_count} unread`].filter(Boolean).join(' · '));
      for (const text of links.length ? lines : [mesh]) list.append(element('li', text));
      const section = element('section');
      section.append(element('h4', 'Cito bindings'), list);
      primary.append(section);
    }
    if (!clipped && citoOmitted) primary.append(unavailable('Cito bindings'));
    const tools = [...activeTools, ...completed];
    if (tools.length) {
      const list = element('ul', undefined, 'tool-trail');
      const shown = clipped ? tools.slice(0, trailLimit) : tools;
      for (const [index, tool] of shown.entries()) {
        const { name, summary, ms } = tool;
        const running = index < activeTools.length;
        const row = element('li');
        const elapsed = element('span', !running && Number.isFinite(ms) ? duration(ms) : '', 'tool-time');
        if (running) timedTools.push(elapsed);
        const toolName = element('span', name || 'Tool', 'tool-name');
        if (clipped) oneLine(toolName);
        row.append(toolName);
        if (running || toolFailed(tool)) row.append(element('span', running ? ' (running)' : ' (error)', 'tool-status'));
        row.append(elapsed);
        if (typeof summary === 'string' && summary && summary !== name) {
          const copy = prose('span', summary, 'tool-summary muted');
          if (clipped) oneLine(copy);
          row.append(copy);
        }
        list.append(row);
      }
      const trail = element('section', undefined, 'trail');
      const heading = element('h4', 'Recent tool trail');
      trail.append(previewHeading(heading, tools.length - shown.length));
      if (list.children.length) trail.append(list);
      primary.append(trail);
    }
    if (intentBlock && intentLimit) primary.append(intentBlock.section);
    if (primary.children.length) content.push(primary);
    if (detailOmitted) content.push(unavailable('Detail'));
    replace(detail, ...content);
    intentBlock?.update();
    ticketBlock?.update();
    if (intentFocused && intentBlock?.toggle && !intentBlock.toggle.hidden) focusAt(intentBlock.toggle);
    if (ticketFocused && !ticketBlock.toggle.hidden) focusAt(ticketBlock.toggle);
    if (workbench.scrollTop !== scroll) workbench.scrollTop = scroll;
    return true;
  }

  function buildTicket(state, label, reasons, clipped, key) {
    const callout = element('p', undefined, 'callout action-ticket');
    callout.dataset.state = state;
    const copy = tv ? callout : element('span', undefined, 'action-ticket-copy');
    copy.append(element('strong', label), ' ');
    reasons.forEach((reason, i) => {
      if (i) copy.append(' · ');
      copy.append(renderMarkdownInline(reason));
    });
    if (clipped) oneLine(callout);
    callout.title = reasons.map(stripMarkdown).join(' · ');
    if (tv) return { callout };
    copy.id = 'action-ticket-copy';
    const toggle = element('button', 'More', 'action-ticket-toggle');
    toggle.type = 'button';
    toggle.hidden = true;
    toggle.setAttribute('aria-controls', copy.id);
    toggle.setAttribute('aria-expanded', 'false');
    const update = () => {
      if (toggle.getAttribute('aria-expanded') === 'true' || !copy.clientHeight) return;
      // Measure without reserving toggle space, even after a resize or collapse.
      // Taking it out of flow (rather than hiding it) keeps keyboard focus.
      if (!toggle.hidden) toggle.style.position = 'absolute';
      const overflow = copy.scrollHeight > copy.clientHeight + 1;
      toggle.style.position = '';
      toggle.hidden = !overflow;
    };
    toggle.onclick = () => {
      const expanded = toggle.getAttribute('aria-expanded') === 'false';
      toggle.setAttribute('aria-expanded', String(expanded));
      copy.classList.toggle('action-ticket-expanded', expanded);
      setText(toggle, expanded ? 'Less' : 'More');
      update();
    };
    callout.append(copy, toggle);
    ticketSize.observe(copy);
    return { key, callout, toggle, update };
  }

  function buildIntent(prompt) {
    const { tag, text } = curateIntent(prompt);
    const section = element('section', undefined, 'task-intent');
    const copy = element('p', undefined, 'intent-text');
    copy.id = 'task-intent-text';
    if (tag) copy.append(element('span', tag, 'intent-tag mono'), ' ');
    copy.append(renderMarkdownInline(text));
    section.append(element('h4', tag ? 'Task intent' : 'Prompt preview'), copy);
    const toggle = tv ? null : element('button', 'More', 'intent-toggle');
    const update = () => {
      if (toggle && copy.clientHeight) toggle.hidden = toggle.getAttribute('aria-expanded') !== 'true' &&
        copy.scrollHeight <= copy.clientHeight + 1;
    };
    if (toggle) {
      toggle.type = 'button';
      toggle.hidden = true;
      toggle.setAttribute('aria-controls', copy.id);
      toggle.setAttribute('aria-expanded', 'false');
      toggle.onclick = () => {
        const expanded = toggle.getAttribute('aria-expanded') === 'false';
        toggle.setAttribute('aria-expanded', String(expanded));
        copy.classList.toggle('intent-expanded', expanded);
        setText(toggle, expanded ? 'Less' : 'More');
        update();
      };
      section.append(toggle);
      intentSize.observe(copy);
    }
    return { prompt, section, toggle, update };
  }

  const project = element('div');
  const steps = element('div');
  steps.id = 'plan-steps';
  const memory = element('div');
  const selection = element('p', undefined, 'muted');
  selection.setAttribute('role', 'status');
  const timeline = element('ol', undefined, 'pulse');
  timeline.setAttribute('aria-label', 'Recent fleet transitions');
  const emptyPulse = element('p', 'No transitions yet', 'muted');
  const pulse = element('section');
  pulse.id = 'pulse';
  const seismograph = element('canvas', undefined, 'seismograph');
  seismograph.height = 16;
  seismograph.setAttribute('role', 'img');
  const pulseHead = element('div', undefined, 'section-head');
  const pulseOmitted = omitted(0);
  pulseHead.append(element('h4', 'Fleet Pulse'), pulseOmitted, element('span', '15m · coverage unknown', 'pulse-caption muted'));
  pulse.append(pulseHead, seismograph, timeline, emptyPulse);
  let seismographKey;
  let pulseEvents;
  get('plan').append(project, locked, steps, memory);

  function renderPlan(panel) {
    const plan = record(panel?.plan) ? panel.plan : undefined;
    const nuncOmitted = wasOmitted(snapshot, 'nunc') && !record(panel?.nunc);
    const key = JSON.stringify([plan, panel?.nunc, nuncOmitted, showLocked, snapshot?.bootstrapping, selectionNote]);
    if (key === planKey) return;
    planKey = key;
    replace(project, plan ? planContent(plan) : element('p', !snapshot || snapshot.bootstrapping ?
      'Waiting for fleet data…' : selectionNote && !panel ? selectionNote : panel ? 'No plan for this panel' : 'No panel selected', 'muted'));
    const active = record(plan?.active) ? plan.active : undefined;
    const rows = records(active?.steps);
    const lockedCount = rows.filter(({ locked }) => locked).length;
    const hadLockedFocus = document.activeElement === locked;
    locked.hidden = lockedCount === 0;
    locked.setAttribute('aria-expanded', String(showLocked && lockedCount > 0));
    setText(locked, `${showLocked ? 'Hide' : 'Show'} locked (${lockedCount})`);
    if (hadLockedFocus && locked.hidden) views.find((button) => button.dataset.view === 'plan')?.focus({ preventScroll: true });
    replace(steps, ...(active ? [planSteps(active, rows, showLocked, createStatusIcon, formatRoleLabel)] : []));
    replace(memory, ...(record(panel?.nunc) ? [memoryContent(panel.nunc, prose, 8)] : nuncOmitted ? [unavailable('Nunc memory')] : []));
  }

  function renderPulse(panelKey, limit = Infinity) {
    const ambient = limit !== Infinity;
    const shed = wasOmitted(snapshot, 'events');
    const all = shed ? [] : records(snapshot?.events);
    const events = all.slice().reverse().slice(0, limit);
    const key = JSON.stringify([panelKey, all, limit, shed]);
    if (pulseKey === key) return false;
    pulseKey = key;
    pulseEvents = all;
    seismographKey = undefined;
    seismograph.setAttribute('aria-label', shed ? 'Fleet Pulse history omitted' : 'Fleet Pulse, last 15 minutes. Continuous coverage unknown.');
    timeline.classList.toggle('compact', ambient);
    const rows = events.map(({ ts, text, panel_key, from, to, kind }) => {
      const row = element('li');
      const date = new Date(ts);
      if (Number.isFinite(date.getTime())) {
        const time = element('time', date.toLocaleTimeString('en-GB'), 'muted');
        time.dateTime = date.toISOString();
        row.append(time);
      }
      const icon = kind === 'subagents_spawned' ? 'subagents' : kind === 'vectl_progress' ? kind : to ?? from;
      const message = text || (from === null ? 'Agent joined' : to === null ? 'Agent left' : `Agent → ${states[to] || to}`);
      const lead = { blocked: ' blocked: ', error: ' error: ', finished: ' finished: ' }[kind];
      const boundary = lead && typeof message === 'string' ? message.indexOf(lead) : -1;
      const copy = boundary < 0 ? prose('span', message) : prose('span', message.slice(0, boundary));
      if (boundary >= 0) copy.append(lead, renderMarkdownInline(message.slice(boundary + lead.length)));
      if (limit !== Infinity) oneLine(copy);
      row.append(createStatusIcon(icon), copy);
      if (panel_key === panelKey) row.dataset.selected = 'true';
      return row;
    });
    replace(timeline, ...rows);
    timeline.hidden = rows.length === 0;
    emptyPulse.hidden = all.length > 0;
    pulseOmitted.hidden = !ambient || events.length === all.length;
    setText(pulseOmitted, `+${all.length - events.length} omitted`);
    setText(emptyPulse, shed ? 'Fleet transitions omitted from this update' : 'No transitions yet');
    return true;
  }

  function renderAmbient(inspect, panelKey, panel) {
    // Start with the normal preview caps. Wrapped prose, omission badges and
    // the Cito dock can all change the actual space left for this column.
    const short = window.innerHeight < 1440;
    const shortLandscape = window.innerHeight <= 780;
    const plan = ownsPlan(panel);
    const limits = { intent: Number(Boolean(panel?.detail?.intent)), memory: short ? 2 : 3, children: short ? 1 : 3,
      trail: short ? plan ? 1 : 2 : 3, steps: short ? 3 : 4,
      pulse: plan && short ? 2 : compactTV() ? 4 : 5,
      horizon: plan && !panel.plan.complete ? forwardHorizon(panel.plan).upcoming.length : 0 };
    workbench.scrollTop = 0;
    const { width, top } = workbench.getBoundingClientRect();
    const height = workbench.clientHeight;
    const geometry = JSON.stringify([width, height, selection.offsetHeight, shortLandscape, limits]);
    if (ambientFit?.geometry === geometry) {
      const detailChanged = renderInspect(panel, ambientFit.limits);
      const pulseChanged = renderPulse(panelKey, ambientFit.limits.pulse);
      if (!detailChanged && !pulseChanged) return;
    }
    renderInspect(panel, limits);
    renderPulse(panelKey, limits.pulse);
    const overflows = () => inspect.getBoundingClientRect().bottom > top + height + 0.5;
    ambientFit = { geometry, limits };
    // Keep a live child row (or the summary-only in-flight row) and the
    // operational sections ahead of optional memory and phase outlook.
    // A negative limit drops the optional heading as well as its rows.
    for (const [minimum, priority] of [
      [0, ['intent']],
      [1, ['horizon', 'trail', 'memory', 'pulse', 'steps']],
      [shortLandscape ? -1 : 0, ['horizon', 'memory']],
      [0, ['trail', 'steps', 'pulse']],
      [1, ['children']],
      [-1, ['memory', 'horizon']],
    ]) {
      for (const name of priority) {
        while (limits[name] > minimum && overflows()) {
          limits[name]--;
          if (name === 'pulse') renderPulse(panelKey, limits.pulse);
          else renderInspect(panel, limits);
        }
        if (!overflows()) return;
      }
    }
  }

  function renderHosts(hosts, panels) {
    const cap = !tv && wide.matches && window.innerHeight <= 780 ? 2 : 3;
    const byHost = new Map();
    for (const panel of panels) {
      if (!byHost.has(panel.host_id)) byHost.set(panel.host_id, { blocked: 0, working: 0, idle: 0 });
      const counts = byHost.get(panel.host_id);
      const state = displayState(panel);
      if (isUrgentState(state)) counts.blocked++;
      // Match the producer's fleet working counter, which includes work displayed as sub-wait.
      if (panel.effective_state === 'working') counts.working++;
      if (state === 'idle') counts.idle++;
    }
    const shed = wasOmitted(snapshot, 'inventory');
    const live = pausedStreamLive ?? streamLive();
    const key = JSON.stringify([hosts.map(({ host_id, reachable, complete_inventory, load_level, stale, eco, sys, history }) =>
      [host_id, reachable, complete_inventory, load_level, stale, eco,
        sys && [sys.cpu_pct, sys.mem_pct, sys.mem_used_bytes, sys.mem_total_bytes, sys.load1 ?? sys.load_avg?.[0], sys.swap_gb, sys.pressure],
        Array.isArray(history) ? history.map((sample) => [sample?.cpu_pct, sample?.mem_pct]) : []]),
    [...byHost], cap, live, snapshot?.bootstrapping, shed]);
    if (hostKey === key) return;
    hostKey = key;
    hostStrip.hidden = hosts.length === 0 && !shed;
    const hostsView = get('hosts');
    const priority = ['overloaded', 'elevated', 'nominal', 'eco', 'stale', 'unavailable', 'offline'];
    const ranked = hosts.slice().sort((a, b) => Number(b.reachable) - Number(a.reachable) ||
      priority.indexOf(a.load_level ?? 'unavailable') - priority.indexOf(b.load_level ?? 'unavailable') ||
      a.host_id.localeCompare(b.host_id));
    const legend = element('span');
    legend.append(element('span', 'CPU', 'cpu'), element('span', ' / '), element('span', 'RAM', 'ram'));
    const head = element('div', undefined, 'section-head');
    head.append(element('h2', 'Host Telemetry · 15m'), legend);
    const hadFocus = hostStrip.contains(document.activeElement);
    if (hosts.length > cap) {
      const text = `+${hosts.length - cap} hosts`;
      const more = tv ? element('span', text, 'host-overflow') : element('button', `${text} →`);
      if (!tv) {
        more.type = 'button';
        more.onclick = () => {
          changeView('hosts');
          viewButton('hosts').focus({ preventScroll: true });
        };
      }
      head.append(more);
    }
    const previousCharts = charts;
    charts = new Map();
    const list = element('div', undefined, 'host-list');
    const inlineRows = [];
    ranked.forEach((host, i) => {
      const series = Array.isArray(host.history) ? host.history : [];
      const sys = host.sys ?? {};
      const loadValue = sys.load1 ?? sys.load_avg?.[0];
      const liveData = [sys.cpu_pct, sys.mem_pct, sys.mem_used_bytes, loadValue, sys.swap_gb].some(Number.isFinite) ||
        ['warn', 'critical', 'normal'].includes(sys.pressure);
      let level = snapshot.bootstrapping && !host.reachable ? 'unavailable' : !host.reachable ? 'offline' :
        !live || host.stale === true ? 'stale' : host.load_level ??
        (host.eco ? 'eco' : liveData ? 'nominal' : 'unavailable');
      if (level === 'unavailable' && series.some(Boolean)) level = 'stale';
      const state = hostLevels.get(level);
      const counts = byHost.get(host.host_id);
      const known = live && host.reachable && host.complete_inventory === true;
      const stat = (field) => known ? counts?.[field] ?? 0 : '—';
      const makeCanvas = (inline) => {
        const key = JSON.stringify([host.host_id, inline]);
        const previous = previousCharts.get(key);
        const canvas = previous?.canvas ?? element('canvas', `${host.host_id} CPU and RAM history`, inline ? 'sparkline' : undefined);
        canvas.setAttribute('role', 'img');
        canvas.setAttribute('aria-label', `${host.host_id}: CPU and RAM over 15 minutes. ${state}`);
        charts.set(key, { canvas, series, inline, paintKey: previous?.paintKey });
        return canvas;
      };
      const load = (text) => {
        const span = element('span', text, 'load-level');
        span.dataset.level = level;
        span.title = state;
        return span;
      };
      const cpu = numeric(sys.cpu_pct, 0, '%'), ram = numeric(sys.mem_pct, 0, '%');
      const memory = Number.isFinite(sys.mem_used_bytes) && Number.isFinite(sys.mem_total_bytes) ?
        [sys.mem_used_bytes / 2 ** 30, sys.mem_total_bytes / 2 ** 30] : null;
      const load1 = numeric(loadValue, 1);
      if (i < cap) {
        const row = element('div', undefined, 'host-row');
        const name = element('span', undefined, 'host-name');
        const health = load(loadMarks[level] ?? '');
        if (level === 'overloaded') health.append(createStatusIcon(level));
        name.append(health, ` ${host.host_id}`);
        name.title = host.host_id;
        const rack = element('canvas', undefined, 'host-rack');
        rack.setAttribute('aria-hidden', 'true');
        const summary = element('span', known ? undefined : '—', 'host-counts');
        if (known) ['blocked', 'working', 'idle'].forEach((field, index) => {
          if (index) summary.append('/');
          const count = marked(field, stat(field));
          count.dataset.countState = field;
          count.setAttribute('aria-label', `${field}: ${stat(field)}`);
          summary.append(count);
        });
        const readings = element('p', undefined, 'host-readings');
        if (liveData) {
          const mem = tv && memory ? ` (${memory.map((gb) => +gb.toFixed(1)).join('/')}G)` : '';
          readings.append(element('span', `C${cpu}`, 'cpu'), element('span', `R${ram}${mem}`, 'ram'), element('span', `L${load1}`),
            element('span', `sw${numeric(sys.swap_gb, 1, 'G')}`));
          const pressure = ['warn', 'critical'].includes(sys.pressure) ? sys.pressure : '';
          if (pressure) {
            const flag = load(pressure);
            flag.dataset.level = pressure === 'critical' ? 'overloaded' : 'elevated';
            readings.append(flag);
          }
          if (['stale', 'offline', 'eco'].includes(level)) readings.append(load(state));
        } else readings.append(load(state));
        const sparkline = makeCanvas(true);
        charts.get(JSON.stringify([host.host_id, true])).rack = { canvas: rack, host, level };
        row.append(rack, name, summary, readings, sparkline);
        inlineRows.push(row);
      }
      if (!tv) {
        const card = element('article', undefined, 'host');
        const head = element('header', undefined, 'host-head');
        head.append(element('h3', host.host_id, 'host-name'), load(state));
        const readings = element('p', undefined, 'host-readings');
        const mem = memory ? ` (${memory.map((gb) => numeric(gb, 1)).join('/')} GB)` : '';
        for (const text of [`CPU ${cpu}`, `RAM ${ram}${mem}`, `Load ${load1}`, `Swap ${numeric(sys.swap_gb, 1, ' GB')}`,
          `Pressure ${sys.pressure ?? '—'}`]) readings.append(element('span', text));
        card.append(head, element('p', `Blocked ${stat('blocked')} · Working ${stat('working')} · Idle ${stat('idle')}`, 'muted'),
          readings, makeCanvas(false));
        list.append(card);
      }
    });
    replace(hostStrip, head, ...(shed ? [unavailable('Host inventory')] : inlineRows));
    if (hadFocus) (hostStrip.querySelector('button') ?? hostControl).focus({ preventScroll: true });
    if (!tv) replace(hostsView, ...(hosts.length ? [element('h2', 'Hosts · 15m'), list] :
      [shed ? unavailable('Host inventory') : element('p', 'Host telemetry unavailable', 'muted')]));
  }

  function activityFrame(tick, dim) {
    return motion.matches || dim || root.classList.contains('quiet-gallery') || toolClockPausedAt !== undefined ?
      0 : Math.floor(tick / 1000) % 2;
  }

  function drawRack(rack, frame, dim, dark) {
    if (!rack) return;
    const { canvas, host, level } = rack;
    const size = canvas.clientWidth;
    if (!size) return;
    const key = JSON.stringify([size, dim, dark, level, host.sys?.cpu_pct, host.sys?.mem_pct, level === 'eco' ? frame : 0]);
    if (rack.key === key) return;
    canvas.width = size;
    canvas.height = size * 1.5;
    paintHostRack(canvas, host, { level, frame });
    rack.key = key;
  }

  function drawCharts(tick = now()) {
    const dim = root.classList.contains('gallery-dim');
    const dark = root.classList.contains('theme-dark');
    const frame = activityFrame(tick, dim);
    for (const chart of charts.values()) {
      const { canvas, series, inline, rack } = chart;
      drawRack(rack, frame, dim, dark);
      const { width, height } = canvas.getBoundingClientRect();
      if (!width || !height) continue;
      const key = JSON.stringify([width, height, window.devicePixelRatio, dim, dark,
        series.map((sample) => [sample?.cpu_pct, sample?.mem_pct])]);
      if (chart.paintKey === key) continue;
      paintHistory(canvas, series, { inline });
      chart.paintKey = key;
    }
  }

  function drawActivity(tick = now()) {
    const dim = root.classList.contains('gallery-dim');
    const dark = root.classList.contains('theme-dark');
    const frame = activityFrame(tick, dim);
    for (const { rack } of charts.values()) if (rack?.level === 'eco') drawRack(rack, frame, dim, dark);
    if (!stage.hidden) for (const entry of cardNodes.values()) {
      const { canvas, companion, panel, standby, children, sub } = entry;
      if (!canvas || (standby && hangar.hidden)) continue;
      const kind = personaArchetype(panel.meta?.persona);
      const pose = spritePose(panel, isUrgentState, { standby });
      const key = JSON.stringify([kind, pose, frame, Boolean(spriteCache), dim, dark,
        companion ? children.map(({ persona }) => personaArchetype(persona)) : null, sub]);
      if (entry.paintKey === key) continue;
      if (spriteCache) paintSprite(canvas, spriteCache, panel, frame, personaArchetype, isUrgentState, { standby });
      if (companion) paintCompanionStrip(companion, { cache: spriteCache, subagents: children, total: sub, frame, personaArchetype });
      entry.paintKey = key;
    }
    const width = seismograph.clientWidth;
    if (width) {
      const key = JSON.stringify([snapshot?.generated_at_ms, width, frame, dim, dark]);
      if (key !== seismographKey) {
        seismograph.width = width;
        // The bounded incoming ring does not certify continuous time coverage.
        paintSeismograph(seismograph, pulseEvents, { snapshot, frame });
        seismographKey = key;
      }
    }
    if (!get('inspect').hidden && timedTools.length) {
      const tools = records(currentPanel?.detail?.in_flight);
      const samples = toolObservations.get(currentPanel?.panel_key);
      const at = toolNow(tick);
      timedTools.forEach((node, i) => {
        const sample = samples?.get(toolKey(tools[i]));
        setText(node, sample ? duration(sample.base + at - sample.sampledAt) : '—');
      });
    }
  }

  const activeView = () => wide.matches && view === 'stage' ? 'inspect' : view;
  const viewButton = (name) => views.find((button) => button.dataset.view === name);

  function renderViews(panels) {
    const selectedPanelKey = tv ? focus.panelKey : selected;
    const panel = panels.find((row) => row.panel_key === selectedPanelKey);
    const inspect = get('inspect');
    const plan = get('plan');
    const cito = get('cito');
    const hosts = get('hosts');
    const current = activeView();
    const expanded = current === 'cito';
    const model = snapshot?.cito;
    const shed = wasOmitted(snapshot, 'cito');
    const citoUncertain = isCitoUncertain(model);
    const showCito = !shed && hasCito(model, citoUncertain);
    const inventoryShed = wasOmitted(snapshot, 'inventory');
    selectionNote = inventoryShed ? 'Panel inventory omitted from this update' : panel ?
      (matchesFilter(panel) ? '' : 'Selected panel is outside the current filter') : selectedPanelKey === null ? '' :
        snapshot?.summary.complete_inventory === true ? 'Selected panel departed' : 'Selected panel unavailable';
    const citoParent = expanded ? workbench : right;
    if (cito.parentElement !== citoParent) citoParent.append(cito);
    cito.classList.toggle('cito-dock', !expanded);
    stage.hidden = !tv && !wide.matches && current !== 'stage';
    inspect.hidden = !tv && current !== 'inspect';
    plan.hidden = tv || current !== 'plan';
    hosts.hidden = tv || current !== 'hosts';
    workbench.hidden = !expanded && inspect.hidden && plan.hidden && hosts.hidden;
    cito.hidden = !expanded && (!(showCito || shed) || (!tv && (!wide.matches || current === 'hosts')));
    workbench.classList.toggle('view-cito', expanded);
    right.classList.toggle('view-hosts', current === 'hosts');
    views.forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.view === current)));
    const destination = !inspect.hidden ? inspect : !plan.hidden ? plan : null;
    if (!plan.hidden) renderPlan(panel);
    if (destination) {
      if (selection.parentElement !== destination) destination.prepend(selection);
      selection.hidden = !panel || !selectionNote;
      setText(selection, panel ? selectionNote : '');
      if (pulse.parentElement !== destination) destination.append(pulse);
      if (tv && !isPinned()) renderAmbient(inspect, selectedPanelKey, panel);
      else {
        ambientFit = undefined;
        if (!inspect.hidden) renderInspect(panel);
        renderPulse(selectedPanelKey);
      }
      if (!inspect.hidden) currentPanel = panel;
    } else {
      pulse.remove();
      selection.remove();
    }
    const compact = window.innerHeight <= 780 && !expanded;
    const collapsed = wide.matches && window.innerHeight < 620 && !expanded;
    cito.classList.toggle('collapsed', collapsed);
    if (!cito.hidden) {
      const degraded = !(pausedStreamLive ?? streamLive()) || snapshot?.stale === true;
      const dim = root.classList.contains('gallery-dim');
      const quiet = root.classList.contains('quiet-gallery');
      const dockWidth = collapsed ? undefined : Math.floor(cito.getBoundingClientRect().width);
      const dockHeight = expanded ? (!tv && !wide.matches ? window.innerHeight : workbench.clientHeight) : cito.clientHeight;
      const staticGraph = motion.matches || toolClockPausedAt !== undefined;
      const joined = panels.map((panel) => ({ panel_key: panel.panel_key, display_state: displayState(panel),
        callsign: panel.callsign, repo_name: panel.repo_name, meta: { persona: panel.meta?.persona }, mission_key: missionKey(panel) }));
      const key = JSON.stringify([showCito ? model : null, joined, shed, degraded, staticGraph, dim, quiet, selectedPanelKey,
        compact, expanded, collapsed, dockWidth, dockHeight, Boolean(spriteCache)]);
      if (citoKey !== key) {
        if (showCito) {
          // Expanded signals scroll with their graph in the Workbench, not in a second viewport.
          renderCito(cito, model, degraded, staticGraph, { tv, compact, full: expanded, signalFeed: false, nowMs: Date.now(),
            citoUncertain, collapsed, width: dockWidth, dim, quiet, selectedPanelKey, markdown, panels: joined,
            spriteCache, spriteDataUrl, createStatusIcon, personaArchetype, personaMonogram,
            spritePose: (display_state) => spritePose({ display_state }, isUrgentState),
            onExpand: !tv && !expanded ? () => {
              changeView('cito');
              viewButton('cito').focus({ preventScroll: true });
            } : undefined });
        } else {
          replace(cito, shed ? unavailable('Cito topology') : element('p', 'No Cito activity available', 'muted'));
        }
        citoKey = key;
      }
    } else citoKey = undefined;
  }

  function refresh(action, repaint = true) {
    const before = focus;
    const result = tv ? updateFocus(focus, { now: now(), snapshot,
      sseConnected: streamLive() && !wasOmitted(snapshot, 'cito'), action, overlayOpen }) : null;
    if (tv) {
      clearTimeout(focusTimer);
      if (!document.hidden) focusTimer = setTimeout(() => refresh(undefined, false), Math.max(0, Math.ceil(result.nextAt - now())));
    }
    if (tv) focus = result.state;
    const ticking = streamLive() && !focus.paused;
    if (ticking && toolClockPausedAt !== undefined) {
      toolClockOffset += now() - toolClockPausedAt;
      toolClockPausedAt = undefined;
      observeTools();
    } else if (!ticking && toolClockPausedAt === undefined) {
      toolClockPausedAt = now();
    }
    const dim = tv && result.dim;
    const quiet = tv && result.quiet;
    const quietChanged = root.classList.contains('quiet-gallery') !== quiet;
    root.classList.toggle('quiet-gallery', quiet);
    gallery.hidden = !quiet;
    if (quiet) {
      const reminders = amount(snapshot.summary.reminders);
      setText(gallery, `All ${snapshot.panels.length} agents nominal${reminders ? ` · ${reminders} ${reminders === 1 ? 'reminder' : 'reminders'}` : ''}`);
    }
    const dimChanged = root.classList.contains('gallery-dim') !== dim;
    root.classList.toggle('gallery-dim', dim);
    if (dimChanged) post('fleet:power-state', { dim });
    if (tv) {
      const [x, y] = result.shift;
      if (wall.dataset.shiftX !== String(x)) wall.dataset.shiftX = String(x);
      if (wall.dataset.shiftY !== String(y)) wall.dataset.shiftY = String(y);
      wall.classList.toggle('pinned', isPinned());
      if (before.mode === 'user_pinned' && !isPinned()) document.activeElement?.blur?.();
      syncTvActive();
      pause.setAttribute('aria-pressed', String(focus.paused === true));
      setText(pause, focus.paused ? 'Resume' : 'Pause');
      const badge = get('focus-mode');
      setText(badge, isPinned() ? (focus.paused ? 'Paused' : 'Pinned') :
        focus.mode === 'auto_preempt' ? 'Needs attention' : 'Auto');
      banner.hidden = result.backgroundUrgent === 0;
      setText(banner, `${result.backgroundUrgent} other ${result.backgroundUrgent === 1 ? 'panel needs' : 'panels need'} attention`);
    }
    if (repaint || dimChanged || quietChanged || (tv && (focus.mode !== before.mode || focus.panelKey !== before.panelKey))) {
      const panels = snapshot?.panels ?? [];
      renderFleet(panels);
      renderHosts(snapshot?.hosts ?? [], panels);
      // An urgent banner can change the page budget on selection. Keep the
      // selected row visible if that repacks a page around it.
      renderRoster(panels, action?.type === 'select');
      renderViews(panels);
      if (tv) {
        renderChips();
        syncOverflow();
      }
      const tick = now();
      drawCharts(tick);
      drawActivity(tick);
      const status = streamLive() ? (snapshot.bootstrapping ? 'Warming up…' : snapshot.stale ? 'Stale inventory' : 'Live') : connection;
      setText(connectionLabel, `${status}${snapshot?.frame_truncated ? ' · Update truncated' : ''}`);
    }
  }

  function changeView(next) {
    const previous = activeView();
    if (previous !== next) {
      if (wide.matches) workbenchScroll.set(previous, workbench.scrollTop);
      else portraitScroll.set(previous, window.scrollY);
    }
    view = next;
    refresh();
    if (previous !== next) {
      if (wide.matches) workbench.scrollTop = workbenchScroll.get(next) ?? 0;
      else window.scrollTo(0, portraitScroll.get(next) ?? 0);
    }
  }

  function syncTvActive(target = document.activeElement) {
    wall.classList.toggle('tv-active', isPinned() || Boolean(target &&
      (stage.contains(target) || workbench.contains(target) || mastheadControls().includes(target))));
  }

  function syncOverflow() {
    const { scrollTop, clientHeight, scrollHeight } = workbench;
    workbench.dataset.overflowTop = String(scrollTop > 2);
    workbench.dataset.overflowBottom = String(scrollTop + clientHeight < scrollHeight - 2);
  }

  function focusAt(node) {
    node.focus({ preventScroll: true });
  }

  function stageDestination() {
    const spotlight = cardNodes.get(focus.panelKey)?.button;
    return (visible(spotlight) ? spotlight : null) ?? stageRows()[0] ?? mastheadControls()[0];
  }

  function selectRow(row) {
    const entry = [...cardNodes.values()].find(({ button }) => button === row);
    if (!entry) { focusAt(stageDestination()); return; }
    focusAt(row);
    refresh({ type: 'select', panelKey: entry.panel.panel_key });
  }

  function wakeToStage() {
    const target = stageDestination();
    if (roster.contains(target)) selectRow(target);
    else {
      refresh({ type: 'pin' });
      focusAt(target);
    }
  }

  function changePage(delta, last = false) {
    const destination = page + delta;
    if (destination < 0 || destination >= pageCount) return;
    page = destination;
    refresh({ type: 'pin' });
    const rows = stageRows();
    selectRow(rows[last ? rows.length - 1 : 0]);
  }

  function renderChips() {
    for (const [chip, control, prefix] of cycles) {
      const option = control.options[control.selectedIndex];
      const active = option !== control.options[0];
      const text = option.value === 'all' ? 'All' : option.textContent;
      const title = `${prefix}: ${text}`;
      if (chip.title !== title) chip.title = title;
      setText(chip, title);
      chip.dataset.active = String(active);
    }
  }

  function setTheme(dark) {
    root.classList.toggle('theme-dark', dark);
    document.querySelector('meta[name="theme-color"]').content = dark ? '#121211' : '#F4F1EA';
    drawCharts();
  }

  const keyCodes = { 13: 'Enter', 19: 'MediaPlayPause', 37: 'ArrowLeft',
    38: 'ArrowUp', 39: 'ArrowRight', 40: 'ArrowDown', 113: 'Setup', 415: 'MediaPlayPause',
    427: 'ChannelUp', 428: 'ChannelDown', 10135: 'Setup', 10252: 'MediaPlayPause' };
  const keyNames = new Map([['F2', 'Setup'], ['Tools', 'Setup'], ['MediaPlay', 'MediaPlayPause'], ['MediaPause', 'MediaPlayPause']]);

  function handleTvKey({ key, keyCode }, nativeEvent) {
    if (nativeEvent?.defaultPrevented || document.hidden) return;
    const command = isBackKey({ key, keyCode }) || key === 'Back' ? 'Back' : keyCodes[keyCode] || keyNames.get(key) || key;
    const active = document.activeElement;
    const rows = stageRows();
    const row = rows.indexOf(active);
    const masthead = mastheadControls();
    const chip = masthead.indexOf(active);
    const inWorkbench = workbench.contains(active);
    switch (command) {
      case 'Back':
        if (!overlayOpen) {
          // The first recovery control stands in for Stage when it has no wake target.
          if (inWorkbench || (chip >= 0 && active !== stageDestination())) wakeToStage();
          else if (isPinned()) refresh({ type: 'back' });
          else if (chip >= 0) active.blur();
          else {
            if (root.classList.contains('quiet-gallery') || root.classList.contains('gallery-dim')) refresh({ type: 'activity' });
            post('fleet:root-back');
          }
        }
        break;
      case 't': case 'T': {
        if (embedTizen) return;
        refresh({ type: 'activity' }, false);
        const dark = !root.classList.contains('theme-dark');
        setTheme(dark);
        try { localStorage.setItem('fleet.tv.theme', dark ? 'dark' : 'light'); } catch (_) { /* Storage may be disabled. */ }
        break;
      }
      case 'Setup':
        if (!embedded) return;
        refresh({ type: 'activity' }, false);
        post('fleet:open-hub-setup');
        break;
      case 'MediaPlayPause':
        if (row < 0 && chip < 0 && !inWorkbench) wakeToStage();
        refresh({ type: 'pause' });
        break;
      case 'ChannelUp': case 'ChannelDown':
        changePage(command === 'ChannelDown' ? 1 : -1);
        break;
      case 'Enter':
        if (nativeEvent && pagination.contains(active)) return; // Use the focused button's native click.
        if (row >= 0) refresh({ type: 'pause' });
        else if (chip >= 0) active.click();
        else if (!inWorkbench) wakeToStage();
        break;
      case 'ArrowLeft': case 'ArrowRight': case 'ArrowUp': case 'ArrowDown': {
        const up = command === 'ArrowUp';
        const vertical = up || command === 'ArrowDown';
        const delta = up || command === 'ArrowLeft' ? -1 : 1;
        if (inWorkbench) {
          if (command === 'ArrowLeft') wakeToStage();
          else {
            refresh({ type: 'pin' }, false);
            if (vertical) {
              const top = Math.max(0, Math.min(workbench.scrollHeight - workbench.clientHeight,
                workbench.scrollTop + delta * (window.innerWidth >= 2560 ? 240 : 120)));
              workbench.scrollTo({ top, behavior: motion.matches ? 'auto' : 'smooth' });
            }
          }
        } else if (chip >= 0) {
          if (command === 'ArrowDown') wakeToStage();
          else {
            refresh({ type: 'pin' });
            if (!vertical && masthead[chip + delta]) focusAt(masthead[chip + delta]);
          }
        } else if (row >= 0) {
          if (command === 'ArrowRight') {
            selectRow(active);
            focusAt(workbench);
          } else if (vertical) {
            if (rows[row + delta]) selectRow(rows[row + delta]);
            else if (up && page === 0) {
              refresh({ type: 'pin' });
              focusAt(masthead[0]);
            } else changePage(delta, up);
          }
        } else wakeToStage();
        break;
      }
      default:
        if (root.classList.contains('quiet-gallery') || root.classList.contains('gallery-dim')) refresh({ type: 'activity' }, false);
        return;
    }
    // The parent never observes a native key targeted inside its iframe. Cancel
    // native defaults (including Enter's synthesized click) on the child path.
    nativeEvent?.preventDefault();
  }

  groupControl.onchange = filterControl.onchange = hostControl.onchange = () => {
    page = 0;
    refresh(tv ? { type: 'pin' } : undefined);
    roster.scrollTop = 0;
  };
  locked.onclick = () => { showLocked = !showLocked; refresh(); };
  for (const button of views) button.onclick = () => changeView(button.dataset.view);
  pause.hidden = false;
  if (tv) {
    get('focus-mode').hidden = false;
    workbench.tabIndex = -1;
    pause.onclick = () => refresh({ type: 'pause' });
    previousPage.onclick = () => changePage(-1);
    nextPage.onclick = () => changePage(1);
    for (const [chip, control, , values] of cycles) chip.onclick = () => {
      const options = values ?? [...control.options].map((option) => option.value);
      control.value = options[(options.indexOf(control.value) + 1) % options.length];
      control.onchange();
    };
    if (embedTizen) setup.onclick = () => post('fleet:open-hub-setup');
    workbench.addEventListener('scroll', syncOverflow, { passive: true });
    wall.addEventListener('focusin', (event) => syncTvActive(event.target));
    wall.addEventListener('focusout', (event) => syncTvActive(event.relatedTarget));
    document.addEventListener('keydown', (event) => handleTvKey(event, event));
    if (embedded) {
      // The shell owns modal keys and transfers DOM focus out of the iframe
      // while a sheet is open. Suspend the pin lease for that handoff.
      let returnFocus;
      wall.addEventListener('focusin', (event) => { returnFocus = event.target; });
      const setOverlay = (open) => {
        if (open === overlayOpen) return;
        overlayOpen = open;
        refresh(undefined, false);
        if (!open && isPinned() && !wall.contains(document.activeElement)) {
          focusAt(visible(returnFocus) ? returnFocus : stageDestination());
        }
      };
      window.addEventListener('blur', () => setOverlay(true));
      window.addEventListener('focus', () => setOverlay(false));
      window.addEventListener('message', (event) => {
        const data = event.data;
        if (event.source !== window.parent || data?.mountId !== mountId) return;
        if (data.type === 'fleet:tizen-key' && typeof data.key === 'string' && Number.isInteger(data.keyCode)) {
          setOverlay(false);
          handleTvKey(data);
        } else if (data.type === 'fleet:set-theme' && (data.theme === 'light' || data.theme === 'dark')) {
          setTheme(data.theme === 'dark');
        }
      });
    }
    document.addEventListener('click', (event) => {
      if (!event.target.closest('button, select, label')) refresh({ type: 'pin' });
    });
    document.addEventListener('pointerdown', () => refresh({ type: 'activity' }, false), { passive: true });
    workbench.addEventListener('wheel', () => refresh({ type: 'activity' }, false), { passive: true });
  } else {
    pause.onclick = () => {
      const paused = pause.getAttribute('aria-pressed') !== 'true';
      // A deliberate freeze preserves the freshness of the last observation.
      pausedStreamLive = paused ? streamLive() : undefined;
      pause.setAttribute('aria-pressed', String(paused));
      setText(pause, paused ? 'Resume' : 'Pause');
      connect();
    };
  }
  if (!tv) {
    window.addEventListener('scroll', () => {
      if (!landscape && !wide.matches) portraitScroll.set(view, window.scrollY);
    }, { passive: true });
    workbench.addEventListener('scroll', () => {
      if (landscape && wide.matches && !workbench.hidden) workbenchScroll.set(activeView(), workbench.scrollTop);
    }, { passive: true });
  }
  window.addEventListener('resize', () => {
    const switched = wide.matches !== landscape;
    landscape = wide.matches;
    refresh();
    if (!tv && switched) {
      if (landscape) workbench.scrollTop = workbenchScroll.get(activeView()) ?? 0;
      else window.scrollTo(0, portraitScroll.get(view) ?? 0);
    }
  });
  motion.addEventListener('change', () => refresh());
  setInterval(() => {
    if (document.hidden) return;
    drawActivity();
    if (toolClockPausedAt === undefined && !get('cito').hidden) updateCitoAges(get('cito'));
  }, 1000);

  function disconnect() {
    clearTimeout(retry);
    if (!feed) return;
    clearTimeout(feed.watchdog);
    clearTimeout(feed.recoveryTimer);
    feed.source.close();
    feed.fallback.abort();
    feed.recovery?.abort();
    feed = undefined;
  }

  function connect() {
    disconnect();
    const paused = !tv && pause.getAttribute('aria-pressed') === 'true';
    connection = paused ? 'Paused' : snapshot ? 'Reconnecting…' : 'Connecting…';
    refresh();
    if (document.hidden || paused) return;
    const source = new EventSource('/api/stream' + query);
    const run = { source, fallback: new AbortController(), streamLive: false, revision: -1, nextRecovery: 0 };
    feed = run;
    let attemptNotified = false;
    function readyFromObservation() {
      if (booted && !hubLost) return;
      booted = true;
      hubLost = false;
      attemptNotified = false;
      announceReady();
    }
    function offline() {
      run.streamLive = false;
      connection = 'Offline · reconnecting…';
      hubLost = true;
      if (!attemptNotified) {
        attemptNotified = true;
        post('fleet:hub-lost');
      }
      refresh();
    }
    function restart() {
      if (feed !== run) return;
      clearTimeout(run.watchdog);
      run.source.close();
      offline();
      retry = setTimeout(connect, 5000);
    }
    function watchdog() {
      clearTimeout(run.watchdog);
      const deadline = now() + WATCHDOG_MS;
      const check = () => {
        const remaining = deadline - now();
        if (remaining <= 0) restart();
        else run.watchdog = setTimeout(check, Math.ceil(remaining));
      };
      run.watchdog = setTimeout(check, WATCHDOG_MS);
    }
    function commit(next) {
      run.revision = next.snapshot_rev ?? -1;
      snapshot = next;
      observeTools();
      refresh();
    }

    function recover() {
      if (feed !== run || !run.streamLive || run.recovery || run.recoveryTimer || run.revision < 0 ||
          run.attempted === run.revision || !Array.isArray(snapshot?.omitted_sections) || !snapshot.omitted_sections.length) return;
      const wait = run.nextRecovery - now();
      if (wait > 0) {
        run.recoveryTimer = setTimeout(() => { run.recoveryTimer = undefined; recover(); }, Math.ceil(wait));
        return;
      }
      const revision = run.attempted = run.revision;
      const abort = run.recovery = new AbortController();
      run.nextRecovery = now() + 1000;
      const deadline = setTimeout(() => abort.abort(), 4000);
      fetch('/api/snapshot' + query, { signal: abort.signal }).then(async (response) => {
        if (!response.ok) return;
        const next = await response.json();
        if (feed === run && run.streamLive && validSnapshot(next) && !next.frame_truncated && !next.omitted_sections?.length &&
            next.snapshot_rev >= revision && next.snapshot_rev >= run.revision) commit(next);
      }).catch(() => { /* The truncated frame remains explicitly incomplete. */ }).finally(() => {
        clearTimeout(deadline);
        run.recovery = undefined;
        recover();
      });
    }

    // EventSource discards comment heartbeats. Only a valid observation
    // verifies liveness, independently of the fallback and recovery requests.
    watchdog();
    getSprites();
    source.addEventListener('snapshot', (event) => {
      if (feed !== run) return;
      let next;
      try { next = JSON.parse(event.data); } catch { return; }
      if (!validSnapshot(next) || (next.snapshot_rev ?? -1) < run.revision) return;
      const wasLive = run.streamLive;
      run.streamLive = true;
      run.fallback.abort();
      watchdog();
      // A full observation of this revision already includes every section.
      if (next.snapshot_rev !== undefined && next.snapshot_rev === run.revision &&
          next.frame_truncated && !snapshot?.frame_truncated) refresh();
      else commit(next);
      // The shell parks in its lost phase until this mount reannounces readiness.
      readyFromObservation();
      if (!wasLive) getSprites();
      recover();
    });
    // Use a new attempt even for reconnectable SSE errors so the shell can
    // recheck reachability. Let the in-flight snapshot report auth or boot data.
    source.onerror = restart;
    fetch('/api/snapshot' + query, { signal: run.fallback.signal }).then(async (response) => {
      if (feed !== run || run.streamLive) return;
      if (response.status === 401 || response.status === 403) {
        disconnect();
        connection = 'Access denied. Open the authorized dashboard URL.';
        refresh();
        post('fleet:hub-lost', { authRequired: true });
        return;
      }
      if (!response.ok) { offline(); return; }
      const next = await response.json();
      if (feed !== run || run.streamLive || !validSnapshot(next)) return;
      commit(next);
      readyFromObservation();
    }).catch(() => {
      if (feed === run && !run.streamLive) offline();
    });
  }

  function getSprites() {
    if (spriteCache || spriteRequest || spriteAttempts >= 3) return;
    spriteAttempts++;
    const abort = new AbortController();
    const deadline = setTimeout(() => abort.abort(), 4000);
    spriteRequest = fetch('/api/sprites' + query, { signal: abort.signal }).then((response) => response.ok ? response.json() : null)
      .then((payload) => {
        if (payload?.v !== 1 || payload.width !== 20 || payload.height !== 20 || !record(payload.palette) || !record(payload.sprites)) return;
        const baked = bakeSprites(payload);
        if (!baked.size) return;
        spriteCache = baked;
        refresh();
      }).catch(() => { /* A missing sprite never hides panel status. */ }).finally(() => {
        clearTimeout(deadline);
        spriteRequest = undefined;
      });
  }

  function announceReady() {
    post('fleet:ready');
    post('fleet:power-state', { dim: root.classList.contains('gallery-dim') });
  }

  document.addEventListener('visibilitychange', connect);
  connect();
}
