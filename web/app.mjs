const query = new URL(import.meta.url).search;
export const ready = Promise.all([
  import('./focus-controller.mjs' + query),
  import('./canvas-widgets.mjs' + query),
  import('./cito-graph.mjs' + query),
  import('/api/persona.mjs' + query),
  import('./icons.mjs' + query),
  import('./markdown-inline.mjs' + query),
]).then((modules) => start(...modules));

const states = { idle: 'Idle', working: 'Work', sub_wait: 'Sub', rem_wait: 'Rem', done: 'Done',
  blocked: 'Blocked', error: 'Error', unattended: 'Unattended' };
const counters = [['blocked', 'Needs attention'], ['working', 'Working'], ['sub_wait', 'Sub-wait'],
  ['done', 'Done'], ['idle', 'Idle'], ['subagents', 'Subagents'], ['reminders', 'Reminders'], ['unread_count', 'Cito unread']];
const loadMarks = { elevated: '▲', nominal: '●', eco: '◌', stale: '◌', offline: '○', unavailable: '○' };
const svgNS = 'http://www.w3.org/2000/svg';
const hostLevels = new Map([['overloaded', 'OVER'], ['elevated', 'BUSY'], ['nominal', 'OK'], ['eco', 'eco'],
  ['stale', 'STALE'], ['offline', 'OFFLINE'], ['unavailable', 'Warming up']]);
const blockers = { blocked: 'Waiting for input', error: 'Agent run failed', unattended: 'Claimed plan steps need attention' };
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

function meter(done, claimed, total, context = false) {
  const bar = element('span', undefined, 'meter');
  bar.setAttribute('aria-hidden', 'true');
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

function panelProgress(panel) {
  const plan = panel.plan;
  if (plan) {
    const done = plan.done_steps ?? plan.rem_done_steps;
    const total = plan.total_steps ?? plan.rem_total_steps;
    if (plan.complete) return [1, 0, 1, `✓${plan.total_phases ?? ''}p`, false];
    if (Number.isFinite(total)) return [done, plan.rem_claimed_steps, total, `${amount(done)}/${total}`, false];
  }
  const ctx = panel.meta?.ctx;
  return [ctx, 0, 100, `CTX ${numeric(ctx, 0, '%')}`, true];
}

function previewHeading(heading, hidden) {
  if (hidden <= 0) return heading;
  const line = element('div', undefined, 'preview-heading');
  line.append(heading, omitted(hidden));
  return line;
}

function planContent(plan, compact = false) {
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
  const totalPhases = plan.total_phases ?? Math.max(rows.length, pipeline.length + amount(plan.more_phases),
    legacy.length + amount(plan.omitted));
  const heading = plan.project ? `Plan · ${plan.project}` : 'Plan';
  if (compact) {
    const phase = active ?? rows[0];
    const hidden = Math.max(0, totalPhases - Number(Boolean(phase)));
    const done = phase?.done ?? phase?.done_steps ?? plan.rem_done_steps;
    const total = phase?.total ?? phase?.total_steps ?? plan.rem_total_steps;
    const name = element('h4', plan.complete ? `${heading} ✓` :
      `${heading}${phase ? ` · ${phaseLabel(phase)}` : ''}${Number.isFinite(total) ? ` · ${amount(done)}/${total}` : ''}`);
    oneLine(name);
    fragment.append(previewHeading(name, hidden), meter(done, phase?.claimed ?? plan.rem_claimed_steps, total));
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
  const hidden = Math.max(0, totalPhases - rows.length);
  if (hidden) fragment.append(omitted(hidden));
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
    const id = element('strong', typeof step.id === 'string' ? preview(step.id, 18) : '—', 'step-id');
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
  fragment.append(list.children.length ? list : element('p', rows.length ? 'All reported steps are locked' : 'No active steps reported', 'muted'));
  const hidden = amount(active.omitted_steps) + Math.max(0, eligible.length - limit);
  if (hidden) fragment.append(omitted(hidden));
  return fragment;
}

function memoryContent(nunc, prose, limit = Infinity) {
  const section = element('section');
  const list = element('ul');
  const slots = records(nunc.slots);
  section.append(element('h4', `Nunc memory${nunc.count != null ? ` · ${nunc.count}` : ''}`));
  for (const { id, head } of slots.slice(0, limit)) {
    const row = element('li');
    row.append(element('span', string(id), 'slot-id'), prose('span', head));
    if (limit !== Infinity) oneLine(row);
    list.append(row);
  }
  if (slots.length) section.append(list);
  const hidden = (nunc.omitted ?? Math.max(0, amount(nunc.count) - slots.length)) + Math.max(0, slots.length - limit);
  if (hidden > 0) section.append(omitted(hidden));
  return section;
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
  { bakeSprites, paintSprite, paintHistory, spritePose },
  { hasCito, renderCito, normalizePanelBindings, updateCitoAges }, { personaArchetype, personaBadge },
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
  const stageRows = () => [...roster.querySelectorAll('.agent-row')].filter(visible);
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
  let page = 0;
  let pageCount = 1;
  let hostOptions;
  let hostKey;
  let charts = new Map();
  let citoKey;
  let detailKey;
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

  function grouped(panels) {
    const by = groupControl.value || 'urgency';
    const groups = new Map();
    const idleGroup = { id: null, title: 'Idle', rows: [] };
    for (const panel of panels) {
      const idle = displayState(panel) === 'idle';
      if (tv && idle) {
        idleGroup.rows.push({ panel, idle });
        continue;
      }
      const [id, title] = rosterGroup(panel, by);
      if (!groups.has(id)) groups.set(id, { id, title, rows: [] });
      groups.get(id).rows.push({ panel, idle });
    }
    const ordered = [...groups.values()].sort((a, b) => by === 'urgency' ? a.id - b.id : a.title.localeCompare(b.title));
    if (idleGroup.rows.length) ordered.push(idleGroup);
    return ordered.flatMap((group) => group.rows.map((row) => ({ ...row, group })));
  }

  const isPinned = () => focus.mode === 'user_pinned';
  const streamLive = () => feed?.streamLive === true;

  const stateAge = (panel) => {
    const state = displayState(panel);
    return [states[state], age(panel.age_sec)].filter(Boolean).join(' ');
  };
  const roleLabel = (panel) => {
    const persona = string(panel.meta?.persona);
    return formatRoleLabel(persona, string(panel.callsign) || personaBadge(persona, repo(panel)).callsign);
  };
  const titleLabel = (panel) => `${panel.window_index != null ? `[#${panel.window_index}] ` : ''}${repoBranch(panel)}`;
  const matchesFilter = (panel) => {
    if (hostControl.value !== 'all' && `host:${panel.host_id}` !== hostControl.value) return false;
    const filter = filterControl.value;
    const state = displayState(panel);
    return filter === 'all' || (filter === 'active' && state !== 'idle') ||
      (filter === 'urgent' && isUrgentState(state)) || filter === state;
  };
  const repoCellFor = (panel, pressed = false) => {
    const node = element('span', undefined, 'repo-col');
    if (pressed) node.append('▶ ');
    if (panel.window_index != null) node.append(element('span', `[#${panel.window_index}] `, 'window-index'));
    node.append(repo(panel));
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
      let budget = stage.clientHeight - hostStrip.offsetHeight - pagination.offsetHeight;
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
      for (const row of visible) {
        const size = row.idle ? height.idle : height.active;
        let divider = previous?.group !== row.group;
        let rows = pages[pages.length - 1];
        if (rows.length && used + size + (divider ? height.group : 0) > budget) {
          pages.push(rows = []);
          used = 0;
          divider = true;
        }
        rows.push(row);
        used += size + (divider ? height.group : 0);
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
    for (const row of visible) {
      const { panel, group, idle } = row;
      if (previous?.group !== group) {
        const id = group.id;
        if (!groupNodes.has(id)) groupNodes.set(id, element('h3', undefined, 'group-divider'));
        const heading = groupNodes.get(id);
        setText(heading, `${group.title} · ${group.rows.length}`);
        place(heading);
        wantedGroups.add(id);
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
      renderRow(entry, panel, idle, spriteSize);
      place(entry.button);
    }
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

  function renderRow(entry, panel, idle, spriteSize) {
    const { button } = entry;
    const state = displayState(panel);
    const pressed = panel.panel_key === (tv ? focus.panelKey : selected);
    const heading = titleLabel(panel);
    const role = roleLabel(panel);
    const host = panel.host_id;
    const activity = idle ? '' : curateHeadline(panel);
    const progress = panelProgress(panel);
    const stateText = stateAge(panel);
    const meta = panel.meta ?? {};
    const sub = Math.max(amount(meta.sub), subagents(panel).length);
    const unread = normalizePanelBindings(snapshot?.cito, panel.panel_key).reduce((sum, row) => sum + amount(row.unread_count), 0);
    const badges = idle ? [] : [sub > 0 && [`sub ${sub}`, 'cpu'], meta.rem > 0 && [`rem ${meta.rem}`, 'violet'],
      unread > 0 && [unread, 'unread', 'unread_count'], meta.cost > 0 && Number.isFinite(meta.cost) && [cost(meta.cost), 'muted'],
      Number.isFinite(meta.cache) && meta.cache < 25 && [`cache ${numeric(meta.cache, 0, '%')}`, 'low-cache'],
      panel.stale && ['STALE', 'low-cache']].filter(Boolean);
    button.title = [heading, role, host, stripMarkdown(activity)].filter(Boolean).join(' · ');
    button.dataset.state = state;
    button.dataset.urgent = String(isUrgentState(state));
    button.dataset.idle = String(idle);
    button.setAttribute('aria-pressed', String(pressed));
    entry.panel = panel;
    const tightIdle = idle && !tv && (phone.matches || (wide.matches && window.innerWidth <= 1240));
    const stamp = JSON.stringify([idle, tightIdle, pressed, heading, role, host, stateText, progress, activity, badges, spriteSize]);
    if (idle) button.title += ` · ${stateText} · ${progress[3]}`;
    if (entry.stamp === stamp) return;
    entry.stamp = stamp;
    const identity = element('span', undefined, 'row-identity');
    const repoCol = repoCellFor(panel, pressed);
    const repoCell = idle ? element('span', undefined, 'idle-repo') : repoCol;
    const [done, claimed, total, text, context] = progress;
    if (idle) repoCell.append(repoCol, marked(state, ` ${tightIdle ? age(panel.age_sec) || 'Idle' : stateText} · ${text}`, 'idle-metrics'));
    identity.append(repoCell, element('span', role, 'role-col'), element('span', host, 'host-col'));
    if (idle) {
      entry.canvas = undefined;
      entry.paintKey = undefined;
      replace(button, identity);
      return;
    }
    const canvas = entry.canvas ?? element('canvas');
    if (canvas.width !== spriteSize) {
      canvas.width = canvas.height = spriteSize;
      entry.paintKey = undefined;
    }
    canvas.setAttribute('aria-hidden', 'true');
    entry.canvas = canvas;
    const progressLabel = element('span', undefined, 'row-progress');
    progressLabel.append(meter(done, claimed, total, context), element('span', text));
    const vitals = element('span', undefined, 'row-vitals');
    vitals.append(...badges.map(([reading, tone, kind]) => kind ? marked(kind, reading, tone) : element('span', reading, tone)));
    const metrics = element('span', undefined, 'row-metrics');
    metrics.append(marked(state, ` ${stateText}`, 'row-state'), progressLabel, vitals);
    const copy = element('span');
    copy.append(identity, metrics, prose('span', activity, 'row-headline'));
    replace(button, canvas, copy);
  }

  function renderInspect(panel) {
    const detail = get('detail');
    const clipped = tv && !isPinned();
    const meta = panel?.meta ?? {};
    const { model, think, ctx, win, cache, cost: panelCost, blocked_kind, mesh, sub } = meta;
    const rowLimit = compactTV() ? 2 : 3;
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
      tv ? panel.plan : null, detailOmitted, nuncOmitted, citoOmitted, links, clipped, rowLimit] :
      [snapshot?.bootstrapping, selectionNote]);
    if (detailKey === key) return;
    const samePanel = currentPanel?.panel_key === panel?.panel_key;
    detailKey = key;
    timedTools = [];
    const scroll = samePanel ? workbench.scrollTop : 0;
    if (!panel) {
      replace(detail, element('p', selectionNote || (!snapshot || snapshot.bootstrapping ? 'Waiting for fleet data…' :
        tv ? 'No active panels' : 'Select a panel to inspect'), 'muted'));
      return;
    }
    const state = displayState(panel);
    const heading = element('div', undefined, 'wb-head');
    const identity = element('div', undefined, 'repo-col');
    const title = element('h3');
    const repoTitle = repoCellFor(panel);
    repoTitle.classList.remove('repo-col');
    title.append(repoTitle);
    oneLine(title);
    identity.append(title);
    heading.append(identity, element('span', roleLabel(panel), 'role-col'),
      element('span', [panel.host_id, session(panel), panel.stale && 'STALE'].filter(Boolean).join(' · '), 'host-col'),
      element('span', [model, think].filter(Boolean).join(' • '), 'wb-model muted'));
    heading.title = [...Array.from(heading.children, (node) => node.textContent),
      ...records(panel.companions).map(({ kind, label }) => `[${label || kind}]`)].filter(Boolean).join(' · ');
    const vitals = element('dl', undefined, 'vitals-strip');
    const gitStatus = git ? `±${numeric(git.dirty)} +${numeric(git.ins)}/−${numeric(git.del)}${git.wt === true ? ' wt' : ''}` : '';
    for (const [title, value] of [
      ['CTX', `${tokens(usage?.ctx_tok)} / ${Number.isFinite(usage?.win_tok) ? tokens(usage.win_tok) : win || '—'} · ${numeric(ctx, 0, '%')}`],
      ['Turns · I/C/O', `${numeric(usage?.turns)} · ${tokens(usage?.in_tok)} / ${numeric(cache, 0, '%')} / ${tokens(usage?.out_tok)}`],
      ['Cost', cost(panelCost)], ['Git / cwd', panel.cwd || gitStatus || '—'],
    ]) {
      const cell = element('div');
      const reading = element('dd', value, title === 'Cost' ? 'vital-cost' : undefined);
      reading.title = value;
      if (title === 'Git / cwd' && panel.cwd) {
        reading.title = [gitStatus, panel.cwd].filter(Boolean).join(' · ');
        reading.className = 'git-cwd';
        const tail = element('span', undefined, 'cwd-tail');
        const path = element('bdi', formatCwdTail(panel.cwd));
        path.dir = 'ltr';
        tail.append(path);
        replace(reading, element('span', gitStatus, 'git-status'), tail);
      } else if (clipped && title !== 'Cost') oneLine(reading);
      if (title.startsWith('Turns') && Number.isFinite(usage?.cache_tok)) reading.title += ` · ${tokens(usage.cache_tok)} cached tokens`;
      cell.append(element('dt', title), reading);
      vitals.append(cell);
    }
    const content = [heading, vitals];
    if (blockers[state]) {
      const reasons = [...new Set([blockers[state], blocked_kind, panel.message].filter(Boolean))];
      const callout = element('p', undefined, 'callout');
      reasons.forEach((reason, i) => {
        if (i) callout.append(' · ');
        callout.append(renderMarkdownInline(reason));
      });
      if (clipped) oneLine(callout);
      callout.title = reasons.map(stripMarkdown).join(' · ');
      content.push(callout);
    }
    const primary = element('div', undefined, 'detail-stack');
    const secondary = clipped ? element('div', undefined, 'detail-stack') : primary;
    if (record(panel.plan) && tv) {
      const section = element('section');
      if (clipped) section.className = 'spotlight-plan';
      section.append(planContent(panel.plan, clipped));
      const active = panel.plan.active;
      if (record(active)) section.append(planSteps(active, records(active.steps), !clipped, createStatusIcon, formatRoleLabel,
        clipped ? rowLimit + 1 : Infinity));
      if (clipped) primary.append(section);
      else content.push(section);
    }
    if (typeof intent === 'string' && intent) {
      const section = element('section');
      const text = prose('p', intent, 'intent-text');
      if (clipped) oneLine(text);
      section.append(element('h4', 'Task intent'), text);
      primary.append(section);
    }
    const childCount = Math.max(amount(sub), children.length);
    if (childCount) {
      const pending = Math.max(0, amount(sub) - children.length);
      const shown = clipped ? children.slice(0, rowLimit - Number(pending > 0)) : children;
      const table = element('table', undefined, clipped ? 'subagents compact' : 'subagents');
      const header = element('tr');
      for (const title of ['Persona', 'Run', 'Activity', 'Age']) {
        const th = element('th', title);
        th.scope = 'col';
        if (clipped) oneLine(th);
        header.append(th);
      }
      const thead = element('thead');
      const body = element('tbody');
      thead.append(header);
      for (const child of shown) {
        const row = element('tr');
        const id = element('td', shortId(child.id));
        row.append(element('td', formatRoleLabel(string(child.persona), undefined, clipped)), id,
          element('td', [child.active_tool, child.thinking && 'Thinking'].filter(Boolean).join(' · ') || cleanStatus(child.status)),
          element('td', age(child.age_s) || '—'));
        if (clipped) Array.from(row.children).forEach(oneLine);
        id.title = child.id || '';
        body.append(row);
      }
      if (pending > 0) {
        const row = element('tr');
        const count = element('td', `${pending} active subagent ${pending === 1 ? 'run' : 'runs'} in flight`, 'muted');
        count.colSpan = 4;
        if (clipped) oneLine(count);
        row.append(count);
        body.append(row);
      }
      table.append(thead, body);
      const section = element('section');
      section.append(previewHeading(element('h4', `Live subagents · ${childCount}`), children.length - shown.length), table);
      secondary.append(section);
    }
    if (!clipped && (links.length || mesh)) {
      const list = element('ul');
      const lines = links.map(({ hub, public_id, listener_id, unread_count }) => [hub,
        public_id || shortId(listener_id), unread_count > 0 && `${unread_count} unread`].filter(Boolean).join(' · '));
      for (const text of links.length ? lines : [mesh]) list.append(element('li', text));
      const section = element('section');
      section.append(element('h4', 'Cito bindings'), list);
      secondary.append(section);
    }
    if (!clipped && citoOmitted) secondary.append(unavailable('Cito bindings'));
    const tools = [...activeTools, ...completed];
    if (tools.length) {
      const list = element('ul', undefined, 'tool-trail');
      const shown = clipped ? tools.slice(0, rowLimit) : tools;
      for (const [index, tool] of shown.entries()) {
        const { name, summary, ms } = tool;
        const running = index < activeTools.length;
        const row = element('li');
        const elapsed = element('span', !running && Number.isFinite(ms) ? duration(ms) : '', 'tool-time');
        if (running) timedTools.push(elapsed);
        row.append(element('span', name || 'Tool', 'tool-name'));
        if (running) row.append(' (running)');
        else if (toolFailed(tool)) row.append(' (error)');
        row.append(elapsed);
        if (typeof summary === 'string' && summary && summary !== name) row.append(' · ', prose('span', summary, 'muted'));
        if (clipped) oneLine(row);
        list.append(row);
      }
      const trail = element('section', undefined, 'trail');
      trail.append(previewHeading(element('h4', 'Recent tool trail'), tools.length - shown.length), list);
      primary.append(trail);
    }
    if (record(panel.nunc)) secondary.append(memoryContent(panel.nunc, prose, clipped ? rowLimit : 8));
    else if (nuncOmitted) secondary.append(unavailable('Nunc memory'));
    if (clipped) {
      const columns = element('div', undefined, 'spotlight-columns');
      columns.append(primary, secondary);
      content.push(columns);
    } else if (primary.children.length) content.push(primary);
    if (detailOmitted) content.push(unavailable('Detail'));
    replace(detail, ...content);
    workbench.scrollTop = scroll;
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
  pulse.append(element('h4', 'Fleet Pulse'), timeline, emptyPulse);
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

  function renderPulse(panelKey) {
    const limit = tv && !isPinned() ? (compactTV() ? 4 : 5) : Infinity;
    const events = records(snapshot?.events).reverse().slice(0, limit);
    const shed = wasOmitted(snapshot, 'events');
    const key = JSON.stringify([panelKey, events, limit, shed]);
    if (pulseKey === key) return;
    pulseKey = key;
    timeline.classList.toggle('compact', limit === 4);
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
    emptyPulse.hidden = !timeline.hidden;
    setText(emptyPulse, shed ? 'Fleet transitions omitted from this update' : 'No transitions yet');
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
    const key = JSON.stringify([hosts.map(({ host_id, reachable, complete_inventory, load_level, stale, eco, sys, history }) =>
      [host_id, reachable, complete_inventory, load_level, stale, eco,
        sys && [sys.cpu_pct, sys.mem_pct, sys.mem_used_bytes, sys.mem_total_bytes, sys.load1 ?? sys.load_avg?.[0], sys.swap_gb, sys.pressure],
        Array.isArray(history) ? history.map((sample) => [sample?.cpu_pct, sample?.mem_pct]) : []]),
    [...byHost], cap, streamLive(), snapshot?.bootstrapping, shed]);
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
    if (!tv && hosts.length > cap) {
      const more = element('button', `+${hosts.length - cap} hosts →`);
      more.type = 'button';
      more.onclick = () => {
        changeView('hosts');
        viewButton('hosts').focus({ preventScroll: true });
      };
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
        !streamLive() || host.stale === true ? 'stale' : host.load_level ??
        (host.eco ? 'eco' : liveData ? 'nominal' : 'unavailable');
      if (level === 'unavailable' && series.some(Boolean)) level = 'stale';
      const state = hostLevels.get(level);
      const counts = byHost.get(host.host_id);
      const known = streamLive() && host.reachable && host.complete_inventory === true;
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
        row.append(name, summary, readings, makeCanvas(true));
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

  function drawCharts() {
    const dim = root.classList.contains('gallery-dim');
    const dark = root.classList.contains('theme-dark');
    for (const chart of charts.values()) {
      const { canvas, series, inline } = chart;
      const { width, height } = canvas.getBoundingClientRect();
      if (!width || !height) continue;
      const key = JSON.stringify([width, height, window.devicePixelRatio, dim, dark,
        series.map((sample) => [sample?.cpu_pct, sample?.mem_pct])]);
      if (chart.paintKey === key) continue;
      paintHistory(canvas, series, { inline });
      chart.paintKey = key;
    }
  }

  function drawActivity() {
    const tick = now();
    const frame = motion.matches || root.classList.contains('gallery-dim') || toolClockPausedAt !== undefined ? 0 : Math.floor(tick / 1000) % 2;
    if (!stage.hidden && spriteCache) for (const entry of cardNodes.values()) {
      const { canvas, panel } = entry;
      if (!canvas) continue;
      const kind = personaArchetype(panel.meta?.persona);
      const pose = spritePose(panel, isUrgentState);
      const key = `${kind}:${pose}:${frame}`;
      if (entry.paintKey === key) continue;
      paintSprite(canvas, spriteCache, panel, frame, personaArchetype, isUrgentState);
      entry.paintKey = key;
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
    if (!inspect.hidden) { renderInspect(panel); currentPanel = panel; }
    if (!plan.hidden) renderPlan(panel);
    if (destination) {
      if (selection.parentElement !== destination) destination.prepend(selection);
      selection.hidden = !panel || !selectionNote;
      setText(selection, panel ? selectionNote : '');
      if (pulse.parentElement !== destination) destination.append(pulse);
      renderPulse(selectedPanelKey);
    } else {
      pulse.remove();
      selection.remove();
    }
    const compact = window.innerHeight <= 780 && !expanded;
    const collapsed = wide.matches && window.innerHeight < 620 && !expanded;
    cito.classList.toggle('collapsed', collapsed);
    if (!cito.hidden) {
      const degraded = !streamLive() || snapshot?.stale === true;
      const galleryDim = root.classList.contains('gallery-dim');
      const dockWidth = collapsed ? undefined : Math.floor(cito.getBoundingClientRect().width);
      const staticGraph = motion.matches || galleryDim || toolClockPausedAt !== undefined;
      const key = JSON.stringify([showCito ? model : null, shed, degraded, staticGraph, selectedPanelKey, compact, expanded,
        collapsed, dockWidth]);
      if (citoKey !== key) {
        if (showCito) {
          const fitted = renderCito(cito, model, degraded, staticGraph, { tv, compact, full: expanded,
            citoUncertain, collapsed, width: dockWidth, galleryDim, selectedPanelKey, markdown,
            onExpand: !tv && !expanded ? () => {
              changeView('cito');
              viewButton('cito').focus({ preventScroll: true });
            } : undefined });
          // Expanded signals scroll with their graph in the Workbench, not in a second viewport.
          const signals = cito.querySelector('.signal-feed');
          signals?.classList.remove('signal-feed');
          signals?.removeAttribute('tabindex');
          const title = cito.querySelector('.cito-head h2');
          if (title && model.unread_count > 0) {
            title.textContent = title.textContent.replace(/●\d+ unread$/, '');
            title.append(marked('unread_count', ` ${model.unread_count} unread`, 'unread'));
          }
          citoKey = collapsed || fitted ? key : undefined;
        } else {
          replace(cito, shed ? unavailable('Cito topology') : element('p', 'No Cito activity available', 'muted'));
          citoKey = key;
        }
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
    if (repaint || dimChanged || (tv && (focus.mode !== before.mode || focus.panelKey !== before.panelKey))) {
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
      drawCharts();
      drawActivity();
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
          else post('fleet:root-back');
        }
        break;
      case 't': case 'T': {
        if (embedTizen) return;
        const dark = root.classList.toggle('theme-dark');
        try { localStorage.setItem('fleet.tv.theme', dark ? 'dark' : 'light'); } catch (_) { /* Storage may be disabled. */ }
        drawCharts();
        break;
      }
      case 'Setup':
        if (!embedded) return;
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
      default: return;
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
          root.classList.toggle('theme-dark', data.theme === 'dark');
          drawCharts();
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
      pause.setAttribute('aria-pressed', String(paused));
      setText(pause, paused ? 'Resume' : 'Pause');
      connect();
    };
  }
  if (!tv) {
    window.addEventListener('scroll', () => {
      if (!landscape && !wide.matches) portraitScroll.set(view, window.scrollY);
    }, { passive: true });
    let pulseSettleTimer;
    workbench.addEventListener('scroll', () => {
      if (!landscape || !wide.matches || workbench.hidden) return;
      const viewAtScroll = activeView();
      const offset = workbench.scrollTop;
      workbenchScroll.set(viewAtScroll, offset);
      clearTimeout(pulseSettleTimer);
      if (window.innerWidth >= 1280 || !pulse.isConnected || timeline.hidden) return;
      pulseSettleTimer = setTimeout(() => {
        if (!wide.matches || window.innerWidth >= 1280 || workbench.hidden || activeView() !== viewAtScroll ||
            workbench.scrollTop !== offset || !pulse.isConnected || timeline.hidden) return;
        const { top, bottom } = workbench.getBoundingClientRect();
        const remaining = bottom - timeline.getBoundingClientRect().bottom;
        if (remaining < -1) return;
        // The native scroll limit can land inside the first visible Pulse row.
        // Spend the tail padding to reveal that row without hiding the last one.
        for (const row of timeline.children) {
          const bounds = row.getBoundingClientRect();
          if (bounds.bottom <= top) continue;
          const clipped = top - bounds.top;
          if (clipped > 1 && clipped <= remaining + 1) workbench.scrollTop -= clipped;
          break;
        }
      }, 120);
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
        drawActivity();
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
