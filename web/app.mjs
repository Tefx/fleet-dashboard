const query = new URL(import.meta.url).search;
export const ready = Promise.all([
  import('./focus-controller.mjs' + query),
  import('./canvas-widgets.mjs' + query),
  import('./cito-graph.mjs' + query),
  import('/api/persona.mjs' + query),
  import('./icons.mjs' + query),
  import('./markdown-inline.mjs' + query),
  import('./roster.mjs' + query),
  import('./workbench.mjs' + query),
  import('/api/plan-history.mjs' + query),
  import('./feed.mjs' + query),
]).then((modules) => start(...modules));

const states = { idle: 'Idle', working: 'Work', sub_wait: 'Sub', rem_wait: 'Wait', done: 'Done',
  blocked: 'Blocked', error: 'Error', unattended: 'Unattended' };
const counters = [['blocked', 'Needs attention'], ['working', 'Working'], ['sub_wait', 'Sub-wait'],
  ['done', 'Done'], ['idle', 'Idle'], ['subagents', 'Subagents'], ['reminders', 'Reminders'], ['unread_count', 'Cito unread']];
const loadMarks = { elevated: '▲', nominal: '●', eco: '◌', stale: '◌', offline: '○', unavailable: '○' };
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
const cleanStatus = (value) => typeof value === 'string' && value ? value.replace(/_/g, ' ') : 'unknown';
const age = (seconds) => !Number.isFinite(seconds) ? '' : seconds < 60 ? `${Math.floor(seconds)}s` :
  seconds < 3600 ? `${Math.floor(seconds / 60)}m` : `${Math.floor(seconds / 3600)}h`;
const duration = (ms) => ms < 1000 ? numeric(ms, 0, 'ms') : numeric(ms / 1000, 1, 's');
const subagents = (panel) => records(panel?.detail?.subagents ?? panel?.subagents);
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

function start({ createFocusState, updateFocus, isBackKey, isUrgentState, isCitoUncertain }, canvasWidgets,
  { hasCito, renderCito, normalizePanelBindings, updateCitoAges }, persona,
  { createStatusIcon }, markdown, { createRoster }, { createWorkbench }, { phaseHorizon }, stream) {
  const { bakeSprites, spriteDataUrl, paintSprite, paintCompanionStrip, paintHostRack, paintHistory, spritePose } = canvasWidgets;
  const { personaArchetype, personaCallsign, personaMonogram, formatRoleLabel } = persona;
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
  const rosterNode = get('roster');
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
  let snapshot;
  let feed;
  let retry;
  let focusTimer;
  let connection = 'Connecting…';
  let pausedStreamLive;
  let spriteCache;
  let feedPausedAt;
  let toolClockOffset = 0;
  let toolObservations = new Map();
  const toolNow = (tick = now()) => (feedPausedAt?.tick ?? tick) - toolClockOffset;
  const feedPaused = () => !streamLive();
  const animationPaused = () => motion.matches || feedPaused() || Boolean(focus.paused);

  function observeTools() {
    if (!snapshot || wasOmitted(snapshot, 'inventory')) return;
    const at = toolNow();
    const observations = new Map();
    for (const panel of snapshot.panels) {
      const previous = toolObservations.get(panel.panel_key);
      const staleAt = panel.stale === true ? previous?.staleAt ?? at : undefined;
      const resumeAfter = staleAt === undefined && previous?.staleAt !== undefined ? at - previous.staleAt : 0;
      const samples = new Map();
      const omitted = panel.detail_omitted || (!panel.detail && wasOmitted(snapshot, 'detail'));
      const elapsedByTool = omitted ? [...(previous?.samples ?? [])].map(([key, sample]) => [key, sample.elapsed]) :
        records(panel.detail?.in_flight).map((tool) => [toolKey(tool), tool.elapsed_ms]);
      for (const [key, elapsed] of elapsedByTool) {
        if (!Number.isFinite(elapsed)) continue;
        const prior = previous?.samples.get(key);
        // Equivalent Rex observations (including Cito-only publications) do not
        // re-anchor a live sample. Exclude stale time when that panel resumes.
        const sampledAt = (prior?.sampledAt ?? (staleAt ?? at)) + (prior ? resumeAfter : 0);
        const keep = prior && (prior.elapsed === elapsed || feedPausedAt !== undefined || staleAt !== undefined);
        samples.set(key, keep ? { ...prior, sampledAt } : { elapsed, sampledAt: staleAt ?? at,
          base: prior ? Math.max(elapsed, prior.base + at - sampledAt) : elapsed });
      }
      if (samples.size) observations.set(panel.panel_key, { samples, staleAt });
    }
    toolObservations = observations;
  }
  let focus = createFocusState(now());
  let selected = null;
  let view = wide.matches || tv ? 'inspect' : 'stage';
  let hostOptions;
  let hostKey;
  let charts = new Map();
  let citoKey;
  const gallery = get('gallery-dateline');

  function renderFleet(panels) {
    const summary = snapshot?.summary;
    const display = snapshot?.display_summary ?? summary;
    for (const [i, [field, title]] of counters.entries()) {
      const count = field === 'unread_count' ? snapshot?.cito?.unread_count : field === 'blocked' && display ?
        amount(display.blocked) + amount(display.error) + amount(display.unattended) :
        field === 'subagents' || field === 'reminders' ? summary?.[field] : display?.[field];
      const [counter, digits] = countNodes[i];
      counter.hidden = i >= 5 && count === 0 && phone.matches;
      const reading = numeric(count);
      setText(digits, reading);
      counter.dataset.count = reading;
      counter.setAttribute('aria-label', `${title}: ${reading}`);
    }
    const ids = [...new Set([...(snapshot?.hosts ?? []).map(({ host_id }) => host_id), ...panels.map(({ host_id }) => host_id),
      ...(hostControl.selectedIndex > 0 ? [hostControl.options[hostControl.selectedIndex].textContent] : [])])];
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

  const isPinned = () => focus.mode === 'user_pinned';
  const streamLive = () => feed?.streamLive === true;

  function renderHosts(hosts, panels) {
    const cap = !tv && wide.matches && window.innerHeight <= 780 ? 2 : 3;
    const byHost = new Map();
    for (const panel of panels) {
      if (!byHost.has(panel.host_id)) byHost.set(panel.host_id, { blocked: 0, working: 0, idle: 0 });
      const counts = byHost.get(panel.host_id);
      const state = displayState(panel);
      if (isUrgentState(state)) counts.blocked++;
      if (state === 'working') counts.working++;
      if (state === 'idle') counts.idle++;
    }
    const shed = wasOmitted(snapshot, 'inventory');
    const live = pausedStreamLive ?? streamLive();
    const filtered = tv ? hostControl.value : 'all';
    const key = JSON.stringify([hosts.map(({ host_id, reachable, complete_inventory, load_level, stale, eco, sys, history }) =>
      [host_id, reachable, complete_inventory, load_level, stale, eco,
        sys && [sys.cpu_pct, sys.mem_pct, sys.mem_used_bytes, sys.mem_total_bytes, sys.load1 ?? sys.load_avg?.[0],
          sys.swap_gb, sys.pressure, sys.cpu_temp_c, sys.gpu_temp_c, sys.battery_temp_c, sys.fan_rpm],
        Array.isArray(history) ? history.map((sample) => [sample?.cpu_pct, sample?.mem_pct]) : []]),
    [...byHost], cap, live, snapshot?.bootstrapping, shed, filtered]);
    if (hostKey === key) return;
    hostKey = key;
    hostStrip.hidden = hosts.length === 0 && !shed;
    const hostsView = get('hosts');
    const inlineHosts = new Set(hosts.slice(0, cap));
    const explicit = hosts.find(({ host_id }) => filtered === `host:${host_id}`);
    if (explicit && !inlineHosts.has(explicit)) {
      inlineHosts.delete(hosts[cap - 1]);
      inlineHosts.add(explicit);
    }
    const legend = element('span');
    legend.append(element('span', 'CPU', 'cpu'), element('span', ' / '), element('span', 'RAM', 'ram'));
    const head = element('div', undefined, 'section-head');
    head.append(element('h2', 'Host Telemetry · 15m'), legend);
    const hadFocus = hostStrip.contains(document.activeElement);
    if (hosts.length > cap) {
      const isUnfresh = (host) => !host.reachable ? !snapshot.bootstrapping : !live || host.stale === true;
      const hiddenUnfresh = hosts.filter((host) => !inlineHosts.has(host) && isUnfresh(host)).length;
      const text = `+${hosts.length - cap} hosts${hiddenUnfresh ? ` · ${hiddenUnfresh} offline/stale` : ''}`;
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
    hosts.forEach((host) => {
      const series = Array.isArray(host.history) ? host.history : [];
      const sys = host.sys ?? {};
      const sensors = canvasWidgets.hostSensorReadings(sys).map(([field, value]) => field + ' ' + value);
      const loadValue = sys.load1 ?? sys.load_avg?.[0];
      const liveData = [sys.cpu_pct, sys.mem_pct, sys.mem_used_bytes, loadValue, sys.swap_gb].some(Number.isFinite) ||
        ['warn', 'critical', 'normal'].includes(sys.pressure);
      let level = snapshot.bootstrapping && !host.reachable ? 'unavailable' : !host.reachable ? 'offline' :
        !live || host.stale === true ? 'stale' : host.load_level ??
        (host.eco ? 'eco' : liveData ? 'nominal' : 'unavailable');
      if (level === 'unavailable' && series.some(Boolean)) level = 'stale';
      const state = hostLevels.get(level);
      const counts = byHost.get(host.host_id);
      const known = !shed && live && host.reachable && host.complete_inventory === true;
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
      if (inlineHosts.has(host)) {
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
        if (sensors.length) readings.title = sensors.join(' · ');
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
          `Pressure ${sys.pressure ?? '—'}`, ...sensors]) readings.append(element('span', text));
        card.append(head, element('p', `Blocked ${stat('blocked')} · Working ${stat('working')} · Idle ${stat('idle')}`, 'muted'),
          readings, makeCanvas(false));
        list.append(card);
      }
    });
    replace(hostStrip, head, ...(shed ? [unavailable('Host inventory')] : inlineRows));
    if (hadFocus) (hostStrip.querySelector('button') ?? hostControl).focus({ preventScroll: true });
    if (!tv) {
      const historyLink = element('a', 'Sensor history');
      const historyQuery = new URLSearchParams(query);
      historyQuery.set('view', 'hosts');
      historyQuery.set('history', '1');
      historyLink.href = '/?' + historyQuery;
      const heading = element('div', undefined, 'section-head');
      heading.append(element('h2', 'Hosts · 15m'), historyLink);
      replace(hostsView, heading, hosts.length ? list :
        shed ? unavailable('Host inventory') : element('p', 'Host telemetry unavailable', 'muted'));
    }
  }

  function activityFrame(tick, dim) {
    return animationPaused() || dim || root.classList.contains('quiet-gallery') ?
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
    if (!stage.hidden) for (const entry of roster.spriteEntries()) {
      const { canvas, companion, panel, standby, children, sub } = entry;
      const kind = personaArchetype(panel.meta?.persona);
      const pose = spritePose(panel, isUrgentState, { standby });
      const key = JSON.stringify([kind, pose, frame, Boolean(spriteCache), dim, dark,
        companion ? children.map(({ persona }) => personaArchetype(persona)) : null, sub]);
      if (entry.paintKey === key) continue;
      if (spriteCache) paintSprite(canvas, spriteCache, panel, frame, personaArchetype, isUrgentState, { standby });
      if (companion) paintCompanionStrip(companion, { cache: spriteCache, subagents: children, total: sub, frame, personaArchetype });
      entry.paintKey = key;
    }
    const at = toolNow(tick);
    bench.drawActivity({ snapshot, frame, dim, dark, toolElapsed: (panelKey, tool) => {
      const observation = toolObservations.get(panelKey);
      const sample = observation?.samples.get(toolKey(tool));
      return sample ? duration(sample.base + (observation.staleAt ?? at) - sample.sampledAt) : '—';
    } });
  }

  const activeView = () => wide.matches && view === 'stage' ? 'inspect' : view;
  const viewButton = (name) => views.find((button) => button.dataset.view === name);

  const roleLabel = (panel) => {
    const role = string(panel.meta?.persona);
    return formatRoleLabel(role, string(panel.callsign) || personaCallsign(role, repo(panel)));
  };
  const titleLabel = (panel) => `${panel.window_index != null ? `${panel.window_index} ` : ''}${repoBranch(panel)}`;
  const repoCellFor = (panel, pressed = false, hideRepo = false) => {
    const node = element('span', undefined, 'repo-col');
    if (pressed) node.append('▶ ');
    if (panel.window_index != null) node.append(element('span', String(panel.window_index), 'window-index'), ' ');
    if (!hideRepo) node.append(repo(panel));
    if (panel.meta?.branch) node.append(element('span', `:${panel.meta.branch}`, 'branch'));
    return node;
  };

  const ui = { get, element, replace, setText, amount, numeric, cost, age, duration, displayState, string, states,
    records, record, cleanStatus, wasOmitted, unavailable, subagents, blockers, marked, prose, renderMarkdownInline, stripMarkdown };
  const panelLabels = { repo, session, titleLabel, roleLabel, repoCellFor };
  const bench = createWorkbench({ tv, workbench, ui, panelLabels, persona, canvasWidgets, phaseHorizon,
    createStatusIcon, normalizePanelBindings, focusAt, viewButton, onChange: () => refresh() });
  const roster = createRoster({ tv, phone, stage, roster: rosterNode, hostStrip, pagination, previousPage, nextPage, gallery, banner,
    hostControl, filterControl, groupControl, isUrgentState, normalizePanelBindings, persona, ui, panelLabels, progress: bench,
    visible, focusAt, firstControl: () => mastheadControls()[0], onChange: () => refresh(),
    onSelect: (panelKey) => {
      if (tv) refresh({ type: 'select', panelKey });
      else {
        changeView('inspect', panelKey);
        if (!wide.matches) viewButton('inspect').focus({ preventScroll: true });
      }
    } });

  function renderViews(panels) {
    const selectedPanelKey = tv ? focus.panelKey : selected;
    const panel = panels.find((row) => row.panel_key === selectedPanelKey);
    const inspect = get('inspect');
    const plan = get('plan');
    const cito = get('cito');
    const hosts = get('hosts');
    const current = activeView();
    const expanded = current === 'cito';
    // Give the graph only the hub's canonical projection, not the legacy rails and edges.
    const citoModel = snapshot?.cito;
    const { actors, routes, signals, topology_counts, lifecycle, db_status, source, unread_count } = citoModel ?? {};
    const model = citoModel && { actors, routes, signals, topology_counts, lifecycle, db_status, source, unread_count };
    const shed = wasOmitted(snapshot, 'cito');
    const citoUncertain = isCitoUncertain(model);
    const showCito = !shed && hasCito(model, citoUncertain);
    const inventoryShed = wasOmitted(snapshot, 'inventory');
    const selectionNote = inventoryShed ? 'Panel inventory omitted from this update' : panel ?
      (roster.matchesFilter(panel) ? '' : 'Selected panel is outside the current filter') : selectedPanelKey === null ? '' :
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
    bench.render({ snapshot, panelKey: selectedPanelKey, panel, selectionNote, spriteCache,
      view: !inspect.hidden ? 'inspect' : !plan.hidden ? 'plan' : null, ambient: tv && !isPinned() });
    const compact = window.innerHeight <= 780 && !expanded;
    const collapsed = !tv && wide.matches && window.innerHeight < 620 && !expanded;
    cito.classList.toggle('collapsed', collapsed);
    if (!cito.hidden) {
      const degraded = feedPaused() || citoUncertain;
      const dim = root.classList.contains('gallery-dim');
      const quiet = root.classList.contains('quiet-gallery');
      const dockWidth = collapsed ? undefined : Math.floor(cito.getBoundingClientRect().width);
      const dockHeight = expanded ? (!tv && !wide.matches ? window.innerHeight : workbench.clientHeight) : cito.clientHeight;
      const staticGraph = animationPaused();
      const joined = panels.map((panel) => ({ panel_key: panel.panel_key, display_state: displayState(panel), stale: Boolean(panel.stale),
        callsign: panel.callsign, repo_name: panel.repo_name, meta: { persona: panel.meta?.persona }, mission_key: roster.missionKey(panel) }));
      const key = JSON.stringify([showCito ? model : null, joined, shed, degraded, feedPaused(), staticGraph, dim, quiet, selectedPanelKey,
        compact, expanded, collapsed, dockWidth, dockHeight, Boolean(spriteCache)]);
      if (citoKey !== key) {
        if (showCito) {
          // Expanded signals scroll with their graph in the Workbench, not in a second viewport.
          renderCito(cito, model, degraded, staticGraph, { tv, compact, full: expanded, nowMs: feedPausedAt?.wall ?? Date.now(),
            citoUncertain, collapsed, width: dockWidth, dim, quiet, selectedPanelKey, markdown, panels: joined,
            spriteCache, spriteDataUrl, createStatusIcon, personaArchetype, personaMonogram,
            spritePose: (display_state) => spritePose({ display_state }, isUrgentState),
            onExpand: !tv && !expanded ? () => {
              changeView('cito');
              viewButton('cito').focus({ preventScroll: true });
            } : undefined });
        } else {
          const hadFocus = cito.contains(document.activeElement);
          replace(cito, shed ? unavailable('Cito topology') : element('p', 'No Cito activity available', 'muted'));
          if (hadFocus && !tv) focusAt(viewButton('cito'));
        }
        citoKey = key;
      }
    } else citoKey = undefined;
  }

  function refresh(action, repaint = true, followSelection = true) {
    const before = focus;
    const result = tv ? updateFocus(focus, { now: now(), snapshot,
      sseConnected: streamLive() && !wasOmitted(snapshot, 'cito'), action, overlayOpen }) : null;
    if (tv) {
      clearTimeout(focusTimer);
      if (!document.hidden) focusTimer = setTimeout(() => refresh(undefined, false), Math.max(0, Math.ceil(result.nextAt - now())));
    }
    if (tv) focus = result.state;
    if (!feedPaused() && feedPausedAt) {
      toolClockOffset += now() - feedPausedAt.tick;
      feedPausedAt = undefined;
      observeTools();
    } else if (feedPaused() && !feedPausedAt) {
      feedPausedAt = { tick: now(), wall: Date.now() };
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
      roster.render(panels, { snapshot, panelKey: tv ? focus.panelKey : selected, pinned: isPinned(), followSelection, spriteCache });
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

  const scrollKey = () => JSON.stringify([activeView(), selected]);

  function saveScroll() {
    const positions = landscape ? workbenchScroll : portraitScroll;
    const key = scrollKey();
    positions.delete(key);
    positions.set(key, landscape ? workbench.scrollTop : window.scrollY);
    if (positions.size > 128) positions.delete(positions.keys().next().value);
  }

  function restoreScroll() {
    if (landscape) workbench.scrollTop = workbenchScroll.get(scrollKey()) ?? 0;
    else window.scrollTo(0, portraitScroll.get(scrollKey()) ?? 0);
  }

  function changeView(next, panelKey = selected) {
    const previous = scrollKey();
    saveScroll();
    selected = panelKey;
    view = next;
    refresh();
    if (previous !== scrollKey()) restoreScroll();
  }

  function syncTvActive(target = document.activeElement) {
    wall.classList.toggle('tv-active', isPinned() || Boolean(target &&
      (stage.contains(target) || workbench.contains(target) || mastheadControls().includes(target))));
  }

  function tvScrollOwner() {
    return workbench.scrollHeight > workbench.clientHeight + 1 && getComputedStyle(workbench).overflowY !== 'visible'
      ? workbench : document.scrollingElement || root;
  }

  function syncOverflow() {
    const { scrollTop, clientHeight, scrollHeight } = tvScrollOwner();
    const cue = landscape ? workbench : root;
    cue.dataset.overflowTop = String(isPinned() && scrollTop > 2);
    cue.dataset.overflowBottom = String(isPinned() && scrollTop + clientHeight < scrollHeight - 2);
  }

  function focusAt(node) {
    node.focus({ preventScroll: true });
  }

  function focusTvStageControl(node, action) {
    focusAt(node);
    // Selection can repack the roster. Measure the focused control after repaint.
    if (action) refresh(action);
    if (landscape) return;
    const { top, bottom } = document.activeElement.getBoundingClientRect();
    const lowerEdge = window.innerHeight - 12;
    const offset = top < 12 ? top - 12 : bottom > lowerEdge ? bottom - lowerEdge : 0;
    if (offset) window.scrollBy({ top: offset, behavior: 'auto' });
    syncOverflow();
  }

  function stageDestination() {
    return roster.destination(focus.panelKey);
  }

  function selectRow(row) {
    const panelKey = roster.keyForRow(row);
    if (panelKey) focusTvStageControl(row, { type: 'select', panelKey });
    else focusTvStageControl(stageDestination());
  }

  function wakeToStage() {
    const target = stageDestination();
    if (rosterNode.contains(target)) selectRow(target);
    else {
      refresh({ type: 'pin' });
      focusTvStageControl(target);
    }
  }

  function changePage(delta, last = false) {
    if (!roster.movePage(delta)) {
      refresh({ type: 'activity' }, false);
      return;
    }
    refresh({ type: 'pin' }, true, false);
    const rows = roster.rows();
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
    const rows = roster.rows();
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
              tvScrollOwner().scrollBy({ top: delta * (window.innerWidth >= 2560 ? 240 : 120),
                behavior: motion.matches ? 'auto' : 'smooth' });
            }
          }
        } else if (chip >= 0) {
          if (command === 'ArrowDown') wakeToStage();
          else {
            refresh({ type: 'pin' });
            if (!vertical && masthead[chip + delta]) focusTvStageControl(masthead[chip + delta]);
          }
        } else if (row >= 0) {
          if (command === 'ArrowRight') {
            selectRow(active);
            focusAt(workbench);
          } else if (vertical) {
            if (rows[row + delta]) selectRow(rows[row + delta]);
            else if (up && roster.onFirstPage()) {
              refresh({ type: 'pin' });
              focusTvStageControl(masthead[0]);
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
    roster.resetPage();
    refresh(tv ? { type: 'pin' } : undefined, true, false);
    rosterNode.scrollTop = 0;
  };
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
    window.addEventListener('scroll', syncOverflow, { passive: true });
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
      if (!landscape && !wide.matches) saveScroll();
    }, { passive: true });
    workbench.addEventListener('scroll', () => {
      if (landscape && wide.matches && !workbench.hidden) saveScroll();
    }, { passive: true });
  }
  window.addEventListener('resize', () => {
    const switched = wide.matches !== landscape;
    landscape = wide.matches;
    refresh();
    if (!tv && switched) restoreScroll();
  });
  motion.addEventListener('change', () => refresh());
  setInterval(() => {
    if (document.hidden) return;
    drawActivity();
    if (!feedPaused() && !get('cito').hidden) updateCitoAges(get('cito'));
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
    const source = stream.openSnapshotStream(query);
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
      disconnect();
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
      run.nextRecovery = now() + 15000;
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
    stream.listenForSnapshots(source, validSnapshot, (next) => {
      if (feed !== run) return;
      run.streamLive = true;
      run.fallback.abort();
      watchdog();
      // A full observation of this revision already includes every section.
      const recovered = next.snapshot_rev === run.revision && next.frame_truncated && !snapshot?.frame_truncated;
      if ((next.snapshot_rev ?? -1) < run.revision || recovered) refresh();
      else commit(next);
      // The shell parks in its lost phase until this mount reannounces readiness.
      readyFromObservation();
      recover();
    }, restart);
    // Retire the whole attempt on SSE failure. A fallback may bootstrap the
    // shell only while its own attempt is still current.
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

  function getSprites(attempt = 1) {
    const abort = new AbortController();
    const deadline = setTimeout(() => abort.abort(), 4000);
    fetch('/api/sprites' + query, { signal: abort.signal }).then((response) => response.ok ? response.json() : null)
      .then((payload) => {
        if (payload?.v !== 1 || payload.width !== 20 || payload.height !== 20 || !record(payload.palette) || !record(payload.sprites)) return;
        const baked = bakeSprites(payload);
        if (!baked.size) return;
        spriteCache = baked;
        refresh();
      }).catch(() => { /* A missing sprite never hides panel status. */ }).finally(() => {
        clearTimeout(deadline);
        if (!spriteCache && attempt < 3) setTimeout(() => getSprites(attempt + 1), 500 * attempt);
      });
  }

  function announceReady() {
    post('fleet:ready');
    post('fleet:power-state', { dim: root.classList.contains('gallery-dim') });
  }

  document.addEventListener('visibilitychange', connect);
  connect();
  getSprites();
}
