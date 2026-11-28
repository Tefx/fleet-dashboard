const query = new URL(import.meta.url).search;
export const ready = Promise.all([
  import('./focus-controller.mjs' + query),
  import('./canvas-widgets.mjs' + query),
  import('./cito-graph.mjs' + query),
  import('/api/persona.mjs' + query),
]).then((modules) => start(...modules));

const states = { idle: 'Idle', working: 'Work', sub_wait: 'Sub', rem_wait: 'Rem', done: 'Done',
  blocked: 'Blocked', error: 'Error', unattended: 'Unattended' };
const counters = [['blocked', '🛑', 'Needs attention'], ['working', '⚡', 'Working'], ['sub_wait', '📡', 'Sub-wait'],
  ['done', '🎉', 'Done'], ['idle', '💤', 'Idle'], ['subagents', '🤖', 'Subagents'], ['reminders', '⏰', 'Reminders'],
  ['unread_count', '⇄', 'Cito unread']];
const stateIcons = { blocked: '🛑', error: '❌', unattended: '⚠️', working: '⚡', sub_wait: '📡',
  rem_wait: '⏰', done: '🎉', idle: '💤' };
const loadIcons = { overloaded: '🔥', elevated: '▲', nominal: '●', eco: '◌', stale: '◌', offline: '○', unavailable: '○' };
const hostLevels = new Map([['overloaded', 'OVER'], ['elevated', 'BUSY'], ['nominal', 'OK'], ['eco', 'eco'],
  ['stale', 'STALE'], ['offline', 'OFFLINE'], ['unavailable', 'Warming up']]);
const blockers = { blocked: 'Waiting for input', error: 'Agent run failed', unattended: 'Claimed plan steps need attention' };
const get = (id) => document.getElementById(id);
const now = () => performance.now();
const label = (panel) => panel.title || (panel.block_label && panel.block_label !== 'shell' ? panel.block_label : '') ||
  panel.window_label || panel.session_label || panel.block_label || 'Agent panel';
const records = (value) => Array.isArray(value) ? value.filter((row) => row && typeof row === 'object') : [];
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
const subagents = (panel) => records(panel.detail?.subagents ?? panel.subagents);
const bindings = (model, key) => {
  const value = model?.panel_bindings?.[key];
  return Array.isArray(value) ? value : value ? [value] : [];
};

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
  node.style.whiteSpace = 'nowrap';
  node.style.overflow = 'hidden';
  node.style.textOverflow = 'ellipsis';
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
  for (const [value, tone] of [[filled, context ? (filled >= 85 ? 'high' : filled >= 65 ? 'claimed' : 'context') : 'complete'],
    [reserved, 'claimed']]) {
    if (value === 0) continue;
    const segment = element('span', undefined, tone);
    segment.setAttribute('style', `width:${(value / total) * 100}%`);
    bar.append(segment);
  }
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
  const rich = plan.total_phases != null || plan.active;
  for (const phase of [...(rich || !legacy.length ? pipeline : []), plan.active].filter(Boolean)) {
    phases.set(phase.id, { ...phases.get(phase.id), ...phase });
  }
  const rows = [...phases.values()];
  const totalPhases = plan.total_phases ?? Math.max(rows.length, pipeline.length + amount(plan.more_phases),
    legacy.length + amount(plan.omitted));
  const heading = plan.project ? `Plan · ${plan.project}` : 'Plan';
  if (compact) {
    const phase = plan.active ?? rows[0];
    const hidden = Math.max(0, totalPhases - Number(Boolean(phase)));
    const done = phase?.done ?? phase?.done_steps ?? plan.rem_done_steps;
    const total = phase?.total ?? phase?.total_steps ?? plan.rem_total_steps;
    const name = element('h4', plan.complete ? `${heading} ✓` :
      `${heading}${phase ? ` · ${phase.id}` : ''}${Number.isFinite(total) ? ` · ${amount(done)}/${total}` : ''}`);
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
    row.append(element('span', `${phase.id} · ${cleanStatus(phase.status)} · ${done}/${total} steps${phase.name ? ` · ${phase.name}` : ''}`),
      meter(done, phase.claimed, total));
    list.append(row);
  }
  if (rows.length) fragment.append(list);
  const hidden = Math.max(0, totalPhases - rows.length);
  if (hidden) fragment.append(omitted(hidden));
  return fragment;
}

function planSteps(active, rows, showLocked, personaBadge, limit = Infinity) {
  const fragment = document.createDocumentFragment();
  const list = element('ol', undefined, 'dag');
  const eligible = rows.filter((step) => showLocked || !step.locked);
  for (const step of eligible.slice(0, limit)) {
    const row = element('li');
    const status = step.locked ? 'Locked' : cleanStatus(step.status);
    const icon = step.locked ? '🔒' : ['done', 'completed', 'skipped'].includes(step.status) ? '✓' :
      ['claimed', 'in_progress'].includes(step.status) ? '▶' : '○';
    const id = element('strong', typeof step.id === 'string' ? preview(step.id, 18) : '—');
    id.title = step.id;
    const name = element('span', step.name || 'Unnamed step', 'step-title');
    if (limit !== Infinity) name.title = name.textContent;
    row.append(element('span', limit === Infinity ? `${icon} ${status}` : icon), id,
      element('span', step.agent ? personaBadge(step.agent).short : '—', 'step-agent'), name);
    if (step.depends_on?.length) {
      const dependencies = element('span', `← ${step.depends_on.join(', ')}`, 'muted');
      if (limit !== Infinity) oneLine(dependencies);
      row.append(dependencies);
    }
    list.append(row);
  }
  if (limit === Infinity) fragment.append(element('h4', `Steps · ${active.id}${active.name ? ` · ${active.name}` : ''}`));
  fragment.append(list.children.length ? list : element('p', rows.length ? 'All reported steps are locked' : 'No active steps reported', 'muted'));
  const hidden = amount(active.omitted_steps) + Math.max(0, eligible.length - limit);
  if (hidden) fragment.append(omitted(hidden));
  return fragment;
}

function memoryContent(nunc, limit = Infinity) {
  const section = element('section');
  const list = element('ul');
  const slots = records(nunc.slots);
  section.append(element('h4', `Nunc memory${nunc.count != null ? ` · ${nunc.count}` : ''}`));
  for (const { id, head } of slots.slice(0, limit)) {
    const row = element('li', `${id} · ${head}`);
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

function start({ createFocusState, updateFocus, isBackKey, isUrgentState }, { bakeSprites, paintSprite, paintHistory },
  { hasCito, renderCito }, { personaArchetype, personaBadge }) {
  const root = document.documentElement;
  const tv = root.classList.contains('tv');
  const wall = get('wall');
  const workbench = get('workbench');
  const stage = get('stage');
  const roster = get('roster');
  const hostStrip = get('host-strip');
  const pagination = get('pagination');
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
  const locked = element('button', 'Show locked');
  locked.type = 'button';
  locked.setAttribute('aria-controls', 'plan-steps');
  const countNodes = counters.map(([field, , title]) => {
    const counter = element('li');
    counter.dataset.counter = field;
    counter.title = title;
    counts.append(counter);
    return counter;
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
  let inlineCharts = [];
  let fullCharts = [];
  let citoKey;
  let detailKey;
  const cardNodes = new Map();
  const groupNodes = new Map();
  const pixels = (style, token) => parseFloat(style.getPropertyValue(token));

  function renderFleet(panels) {
    // Keep Pause beside the status on portrait layouts instead of wrapping it alone.
    counts.style.flexBasis = !wide.matches && !phone.matches ? 'calc(100% - 190px)' : '';
    connectionLabel.style.flexBasis = wide.matches ? '' : phone.matches ? 'calc(100% - 100px)' : 'auto';
    const summary = snapshot?.summary;
    for (const [i, [field, icon, title]] of counters.entries()) {
      const count = field === 'unread_count' ? snapshot?.cito?.unread_count : field === 'blocked' && summary ?
        amount(summary.blocked) + amount(summary.error) + amount(summary.unattended) : summary?.[field];
      const counter = countNodes[i];
      counter.hidden = i >= 5 && count === 0 && phone.matches;
      setText(counter, `${i === 5 ? '· ' : ''}${icon}${numeric(count)}`);
      counter.setAttribute('aria-label', `${title}: ${numeric(count)}`);
      if (field === 'blocked') counter.style.color = count ? '' : 'var(--subtle)';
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
    if (by === 'persona') return [panel.meta?.persona || 'agent', personaBadge(panel.meta?.persona).label];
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
    for (const panel of panels) {
      const [id, title] = rosterGroup(panel, by);
      if (!groups.has(id)) groups.set(id, { id, title, panels: [] });
      groups.get(id).panels.push(panel);
    }
    return [...groups.values()].sort((a, b) => by === 'urgency' ? a.id - b.id : a.title.localeCompare(b.title))
      .flatMap((group) => group.panels.map((panel) => ({ group, panel })));
  }

  const isPinned = () => focus.mode === 'user_pinned';
  const streamLive = () => feed?.streamLive === true;

  const stateAge = (panel) => {
    const state = displayState(panel);
    return [stateIcons[state], states[state], age(panel.age_sec)].filter(Boolean).join(' ');
  };
  const roleLabel = (panel) => {
    const badge = personaBadge(panel.meta?.persona, repo(panel));
    return `${badge.short} · ${panel.callsign ?? badge.callsign}`;
  };
  const titleLabel = (panel) => `${panel.window_index != null ? `[#${panel.window_index}] ` : ''}${repoBranch(panel)}`;
  const hostLabel = (panel) => `${panel.host_id === 'local' ? '💻' : '🌐'}${panel.host_id}`;

  function renderRoster(panels) {
    const filter = filterControl.value;
    const scoped = panels.filter((panel) => {
      if (hostControl.value !== 'all' && `host:${panel.host_id}` !== hostControl.value) return false;
      const state = displayState(panel);
      return filter === 'all' || (filter === 'active' && state !== 'idle') ||
        (filter === 'urgent' && isUrgentState(state)) || filter === state;
    });
    const style = getComputedStyle(stage);
    const spriteSize = pixels(style, '--sprite');
    let visible = grouped(scoped).map((row) => ({ ...row, idle: displayState(row.panel) === 'idle' }));
    pagination.hidden = !tv || !visible.length;
    if (tv && visible.length) {
      const budget = stage.clientHeight - hostStrip.offsetHeight - pagination.offsetHeight;
      const height = { active: pixels(style, '--row-height'), idle: pixels(style, '--idle-height'),
        group: pixels(style, '--divider-height') };
      // Keep active groups first. An idle continuation gets its own divider,
      // even when it belongs to the same persona/host as an active group.
      visible.sort((a, b) => Number(a.idle) - Number(b.idle));
      const pages = [[]];
      let used = 0;
      let previous;
      for (const row of visible) {
        const size = row.idle ? height.idle : height.active;
        let divider = previous?.group !== row.group || previous?.idle !== row.idle;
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
      if (!isPinned()) page = Math.max(0, pages.findIndex((rows) => rows.some(({ panel }) => panel.panel_key === focus.panelKey)));
      page = Math.min(page, pageCount - 1);
      visible = pages[page];
      get('previous').setAttribute('aria-disabled', String(page === 0));
      get('next').setAttribute('aria-disabled', String(page + 1 >= pageCount));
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
      if (previous?.group !== group || (tv && previous?.idle !== idle)) {
        const id = JSON.stringify([group.id, tv && idle]);
        if (!groupNodes.has(id)) groupNodes.set(id, element('h3', undefined, 'group-divider'));
        const heading = groupNodes.get(id);
        const count = tv ? group.panels.filter((item) => (displayState(item) === 'idle') === idle).length : group.panels.length;
        setText(heading, `${group.title} · ${count}`);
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
      (roster.contains(activeElement) ? activeElement : cardNodes.get(visible[0]?.panel.panel_key)?.button ?? filterControl)
        .focus({ preventScroll: true });
    }
    const empty = get('empty-roster');
    empty.hidden = visible.length > 0;
    setText(empty, !snapshot || snapshot.bootstrapping ? 'Waiting for fleet data…' :
      snapshot.summary.complete_inventory ? 'No matching panels' : 'Panel inventory is unavailable or incomplete');
  }

  function renderRow(entry, panel, idle, spriteSize) {
    const { button } = entry;
    const state = displayState(panel);
    const pressed = panel.panel_key === (tv ? focus.panelKey : selected);
    const heading = titleLabel(panel);
    const role = roleLabel(panel);
    const host = hostLabel(panel);
    const activity = idle ? '' : curateHeadline(panel);
    const progress = panelProgress(panel);
    const stateText = stateAge(panel);
    const meta = panel.meta ?? {};
    const sub = Math.max(amount(meta.sub), subagents(panel).length);
    const unread = bindings(snapshot?.cito, panel.panel_key).reduce((sum, row) => sum + amount(row.unread_count), 0);
    const badges = idle ? [] : [sub > 0 && [`sub ${sub}`, 'cpu'], meta.rem > 0 && [`rem ${meta.rem}`, 'violet'],
      unread > 0 && [`●${unread}`, 'unread'], meta.cost > 0 && Number.isFinite(meta.cost) && [cost(meta.cost), 'muted'],
      Number.isFinite(meta.cache) && meta.cache < 25 && [`cache ${numeric(meta.cache, 0, '%')}`, 'low-cache'],
      panel.stale && ['STALE', 'low-cache']].filter(Boolean);
    button.title = [heading, role, panel.host_id, activity].filter(Boolean).join(' · ');
    button.dataset.state = state;
    button.dataset.urgent = String(isUrgentState(state));
    button.dataset.idle = String(idle);
    button.setAttribute('aria-pressed', String(pressed));
    entry.panel = panel;
    const stamp = JSON.stringify([idle, pressed, heading, role, host, stateText, progress, activity, badges, spriteSize]);
    if (idle) button.title += ` · ${stateText} · ${progress[3]}`;
    if (entry.stamp === stamp) return;
    entry.stamp = stamp;
    const identity = element('span', undefined, 'row-identity');
    const repoCol = element('span', `${pressed ? '▶ ' : ''}${heading}`, 'repo-col');
    const repoCell = idle ? element('span', undefined, 'idle-repo') : repoCol;
    const [done, claimed, total, text, context] = progress;
    if (idle) repoCell.append(repoCol, element('span', `${stateText} · ${text}`, 'idle-metrics'));
    identity.append(repoCell, element('span', role, 'role-col'), element('span', host, 'host-col'));
    if (idle) {
      entry.canvas = undefined;
      replace(button, identity);
      return;
    }
    const canvas = entry.canvas ?? element('canvas');
    if (canvas.width !== spriteSize) canvas.width = canvas.height = spriteSize;
    canvas.setAttribute('aria-hidden', 'true');
    entry.canvas = canvas;
    const progressLabel = element('span', undefined, 'row-progress');
    progressLabel.append(meter(done, claimed, total, context), element('span', text));
    const vitals = element('span', undefined, 'row-vitals');
    vitals.append(...badges.map(([reading, tone]) => element('span', reading, tone)));
    const metrics = element('span', undefined, 'row-metrics');
    metrics.append(element('span', stateText, 'row-state'), progressLabel, vitals);
    const copy = element('span');
    copy.append(identity, metrics, element('span', activity, 'row-headline'));
    replace(button, canvas, copy);
  }

  function renderInspect(panel) {
    const detail = get('detail');
    const clipped = tv && !isPinned();
    const meta = panel?.meta ?? {};
    const { model, think, ctx, win, cache, cost: panelCost, blocked_kind, mesh, sub } = meta;
    const rowLimit = compactTV() ? 2 : 3;
    const links = bindings(snapshot?.cito, panel?.panel_key);
    const key = JSON.stringify([panel, clipped, rowLimit, wide.matches, links, snapshot?.bootstrapping, tv ? focus.panelKey : selected]);
    if (detailKey === key) return;
    const samePanel = currentPanel?.panel_key === panel?.panel_key;
    detailKey = key;
    timedTools = [];
    const scroll = samePanel ? workbench.scrollTop : 0;
    if (!panel) {
      replace(detail, element('p', !snapshot || snapshot.bootstrapping ? 'Waiting for fleet data…' :
        (tv ? (isPinned() && focus.panelKey !== null ? 'Pinned panel unavailable' : 'No active panels') :
          (selected !== null ? 'Selected panel unavailable' : 'Select a panel to inspect')), 'muted'));
      return;
    }
    const state = displayState(panel);
    const extras = [session(panel), [model, think].filter(Boolean).join(' • '), panel.stale && 'STALE',
      ...records(panel.companions).map(({ kind, label }) => `[${label || kind}]`)].filter(Boolean);
    const anchor = [titleLabel(panel), roleLabel(panel), hostLabel(panel), stateAge(panel)];
    const heading = element('h3');
    heading.style.display = 'flex';
    heading.style.gap = '8px';
    heading.style.alignItems = 'baseline';
    for (const [i, text] of anchor.entries()) {
      const part = element('span', text, ['repo-col', 'role-col', 'host-col', 'muted'][i]);
      if (i !== 0) part.style.fontSize = 'var(--telemetry-font)';
      if (i < 3) oneLine(part);
      else { part.style.flexShrink = '0'; part.style.whiteSpace = 'nowrap'; }
      heading.append(part);
    }
    if (wide.matches && extras.length) {
      const tail = element('span', extras.join(' · '), 'muted');
      tail.style.minWidth = '0';
      tail.style.flex = '1 4 0';
      tail.style.fontSize = 'var(--telemetry-font)';
      oneLine(tail);
      heading.append(tail);
    }
    heading.title = [...anchor, ...extras].join(' · ');
    const { usage, git } = panel.detail ?? {};
    const vitals = element('dl', undefined, 'vitals-strip');
    const gitStatus = git ? `±${numeric(git.dirty)} +${numeric(git.ins)}/−${numeric(git.del)}${git.wt ? ' wt' : ''}` : '';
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
      const reason = [...new Set([blockers[state], blocked_kind, panel.message].filter(Boolean))].join(' · ');
      const callout = element('p', reason, 'callout');
      if (clipped) oneLine(callout);
      callout.title = reason;
      content.push(callout);
    }
    const primary = element('div', undefined, 'detail-stack');
    const secondary = clipped ? element('div', undefined, 'detail-stack') : primary;
    if (panel.plan && tv) {
      const section = element('section');
      if (clipped) section.className = 'spotlight-plan';
      section.append(planContent(panel.plan, clipped));
      const active = panel.plan.active;
      if (active) section.append(planSteps(active, records(active.steps), !clipped, personaBadge, clipped ? rowLimit + 1 : Infinity));
      if (clipped) primary.append(section);
      else content.push(section);
    }
    const intent = panel.detail?.intent;
    if (typeof intent === 'string' && intent) {
      const section = element('section');
      const text = element('p', intent, 'intent-text');
      if (clipped) oneLine(text);
      section.append(element('h4', 'Task intent'), text);
      primary.append(section);
    }
    const children = subagents(panel);
    const childCount = Math.max(amount(sub), children.length);
    if (childCount) {
      const pending = Math.max(0, amount(sub) - children.length);
      const shown = clipped ? children.slice(0, rowLimit - Number(pending > 0)) : children;
      const table = element('table', undefined, 'subagents');
      const header = element('tr');
      if (clipped) table.style.tableLayout = 'fixed';
      for (const [i, title] of ['Persona', 'Run', 'Activity', 'Age'].entries()) {
        const th = element('th', title);
        th.scope = 'col';
        if (clipped) {
          th.style.width = ['25%', '23%', '38%', '14%'][i];
          oneLine(th);
        }
        header.append(th);
      }
      const thead = element('thead');
      const body = element('tbody');
      thead.append(header);
      for (const child of shown) {
        const row = element('tr');
        const id = element('td', shortId(child.id));
        row.append(element('td', personaBadge(child.persona)[clipped ? 'short' : 'label']), id,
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
    const active = records(panel.detail?.in_flight);
    const completed = records(panel.detail?.tools);
    const tools = [...active.map((tool) => ({ ...tool, running: true })), ...completed];
    if (tools.length) {
      const list = element('ul', undefined, 'tool-trail');
      const shown = clipped ? tools.slice(0, rowLimit) : tools;
      for (const tool of shown) {
        const { name, summary, ms, err, is_error, started_at, running } = tool;
        const row = element('li');
        const elapsed = element('span', Number.isFinite(ms) ? duration(ms) : '', 'tool-time');
        const time = typeof started_at === 'string' ? Date.parse(started_at) : started_at;
        if (running && Number.isFinite(time)) timedTools.push({ elapsed, time });
        row.append(element('span', `${name || 'Tool'}${running ? ' (running)' : err || is_error ? ' (error)' : ''}`), elapsed);
        if (summary && summary !== name) row.append(element('span', ` · ${tv ? summary : preview(summary, 200)}`, 'muted'));
        if (clipped) oneLine(row);
        list.append(row);
      }
      const trail = element('section', undefined, 'trail');
      trail.append(previewHeading(element('h4', 'Recent tool trail'), tools.length - shown.length), list);
      primary.append(trail);
    }
    if (panel.nunc) secondary.append(memoryContent(panel.nunc, clipped ? rowLimit : Infinity));
    if (clipped) {
      const columns = element('div', undefined, 'spotlight-columns');
      columns.append(primary, secondary);
      content.push(columns);
    } else if (primary.children.length) content.push(primary);
    if (panel.detail_omitted) content.push(element('p', 'Detail omitted from this update', 'muted'));
    replace(detail, ...content);
    workbench.scrollTop = scroll;
  }

  const project = element('div');
  const steps = element('div');
  steps.id = 'plan-steps';
  const memory = element('div');
  const timeline = element('ol', undefined, 'pulse');
  timeline.tabIndex = 0;
  timeline.setAttribute('aria-label', 'Recent fleet transitions');
  const emptyPulse = element('p', 'No transitions yet', 'muted');
  const pulse = element('section');
  pulse.id = 'pulse';
  pulse.append(element('h4', 'Fleet Pulse'), timeline, emptyPulse);
  get('plan').append(project, locked, steps, memory);

  function renderPlan(panel) {
    const plan = panel?.plan;
    const key = JSON.stringify([panel?.panel_key, plan, panel?.nunc, showLocked, snapshot?.bootstrapping]);
    if (key === planKey) return;
    planKey = key;
    replace(project, plan ? planContent(plan) : element('p', !snapshot || snapshot.bootstrapping ?
      'Waiting for fleet data…' : panel ? 'No plan for this panel' : 'No panel selected', 'muted'));
    const active = plan?.active;
    const rows = records(active?.steps);
    const lockedCount = rows.filter(({ locked }) => locked).length;
    const hadLockedFocus = document.activeElement === locked;
    locked.hidden = lockedCount === 0;
    locked.setAttribute('aria-expanded', String(showLocked && lockedCount > 0));
    setText(locked, `${showLocked ? 'Hide' : 'Show'} locked (${lockedCount})`);
    if (hadLockedFocus && locked.hidden) views.find((button) => button.dataset.view === 'plan')?.focus({ preventScroll: true });
    replace(steps, ...(active ? [planSteps(active, rows, showLocked, personaBadge)] : []));
    replace(memory, ...(panel?.nunc ? [memoryContent(panel.nunc)] : []));
  }

  function renderPulse(panelKey) {
    const events = records(snapshot?.events);
    const limit = tv && !isPinned() ? (compactTV() ? 4 : 5) : Infinity;
    const key = JSON.stringify([panelKey, events, limit]);
    if (pulseKey === key) return;
    pulseKey = key;
    const scroll = timeline.scrollTop;
    const rows = events.reverse().slice(0, limit).map(({ ts, text, panel_key, from, to, kind }) => {
      const row = element('li');
      if (limit === 4) row.style.padding = '1px 0';
      const date = new Date(ts);
      if (Number.isFinite(date.getTime())) {
        const time = element('time', date.toLocaleTimeString('en-GB'), 'muted');
        time.dateTime = date.toISOString();
        row.append(time);
      }
      const icon = kind === 'subagents_spawned' ? '🤖' : kind === 'vectl_progress' ? '✅' : stateIcons[to];
      const message = text || (from === null ? 'Agent joined' : to === null ? 'Agent left' : `Agent → ${states[to] || to}`);
      const copy = element('span', `${icon ? `${icon} ` : ''}${message}`);
      if (limit !== Infinity) { copy.style.minWidth = '0'; oneLine(copy); }
      row.append(copy);
      if (panel_key === panelKey) row.dataset.selected = 'true';
      return row;
    });
    replace(timeline, ...rows);
    timeline.hidden = rows.length === 0;
    emptyPulse.hidden = !timeline.hidden;
    if (timeline.hidden && document.activeElement === timeline) views.find((button) => button.dataset.view === 'plan')?.focus();
    timeline.scrollTop = scroll;
  }

  function renderHosts(hosts, panels) {
    const cap = !tv && wide.matches && window.innerHeight <= 780 ? 2 : 3;
    const byHost = new Map();
    for (const panel of panels) {
      if (!byHost.has(panel.host_id)) byHost.set(panel.host_id, { blocked: 0, working: 0, idle: 0 });
      const counts = byHost.get(panel.host_id);
      const state = displayState(panel);
      if (isUrgentState(state)) counts.blocked++;
      if (panel.effective_state === 'working') counts.working++;
      if (state === 'idle') counts.idle++;
    }
    const key = JSON.stringify([hosts, [...byHost], cap, streamLive(), snapshot?.bootstrapping]);
    if (hostKey === key) return;
    hostKey = key;
    hostStrip.hidden = hosts.length === 0;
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
    inlineCharts = [];
    fullCharts = [];
    const list = element('div', undefined, 'host-list');
    const inlineRows = [];
    ranked.forEach((host, i) => {
      const series = host.history ?? [];
      const sys = host.sys ?? {};
      const liveData = Number.isFinite(sys.cpu_pct) || Number.isFinite(sys.mem_pct);
      let level = snapshot.bootstrapping && !host.reachable ? 'unavailable' : !host.reachable ? 'offline' :
        !streamLive() || host.complete_inventory !== true ? 'stale' : host.load_level ??
        (host.eco ? 'eco' : liveData ? 'nominal' : 'unavailable');
      if (level === 'unavailable' && series.some(Boolean)) level = 'stale';
      const state = hostLevels.get(level);
      const counts = byHost.get(host.host_id);
      const known = streamLive() && host.reachable && host.complete_inventory === true;
      const stat = (field) => known ? counts?.[field] ?? 0 : '—';
      const makeCanvas = (inline) => {
        const canvas = element('canvas', `${host.host_id} CPU and RAM history`, inline ? 'sparkline' : undefined);
        canvas.setAttribute('role', 'img');
        canvas.setAttribute('aria-label', `${host.host_id}: CPU and RAM over 15 minutes. ${state}`);
        (inline ? inlineCharts : fullCharts).push({ canvas, series, inline });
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
      const load1 = numeric(sys.load1 ?? sys.load_avg?.[0], 1);
      if (i < cap) {
        const row = element('div', undefined, 'host-row');
        const name = element('span', undefined, 'host-name');
        name.append(load(loadIcons[level]), element('span', ` ${host.host_id}`));
        name.title = host.host_id;
        const summary = element('span', known ? `🛑${stat('blocked')} ⚡${stat('working')} 💤${stat('idle')}` : '—', 'host-counts');
        const readings = element('p', undefined, 'host-readings');
        if (liveData && !['eco', 'offline'].includes(level)) {
          const mem = tv && memory ? ` (${memory.map((gb) => +gb.toFixed(1)).join('/')}G)` : '';
          readings.append(element('span', `C${cpu} `, 'cpu'), element('span', `R${ram}${mem} `, 'ram'), element('span', `L${load1}`));
          if (sys.swap_gb > 0) readings.append(element('span', ` sw${numeric(sys.swap_gb, 1, 'G')}`));
          if (sys.pressure === 'warn' || sys.pressure === 'critical') {
            const pressure = load(` ${sys.pressure}`);
            pressure.dataset.level = sys.pressure === 'critical' ? 'overloaded' : 'elevated';
            readings.append(pressure);
          }
          if (level === 'stale') readings.append(load(' STALE'));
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
    replace(hostStrip, head, ...inlineRows);
    if (hadFocus) (hostStrip.querySelector('button') ?? hostControl).focus({ preventScroll: true });
    if (!tv) replace(hostsView, ...(hosts.length ? [element('h2', 'Hosts · 15m'), list] :
      [element('p', 'Host telemetry unavailable', 'muted')]));
  }

  function drawCharts() {
    for (const { canvas, series, inline } of [...inlineCharts, ...fullCharts]) paintHistory(canvas, series, { inline });
  }

  function drawActivity() {
    const frame = motion.matches || root.classList.contains('gallery-dim') || !streamLive() ? 0 : Math.floor(now() / 1000) % 2;
    if (!stage.hidden) for (const { canvas, panel } of cardNodes.values()) {
      if (canvas) paintSprite(canvas, spriteCache, panel, frame, personaArchetype, isUrgentState);
    }
    if (!get('inspect').hidden) {
      const wallMs = Date.now();
      for (const { elapsed, time } of timedTools) setText(elapsed, duration(Math.max(0, wallMs - time)));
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
    const showCito = hasCito(model);
    stage.hidden = !tv && !wide.matches && current !== 'stage';
    inspect.hidden = !tv && current !== 'inspect';
    plan.hidden = tv || current !== 'plan';
    hosts.hidden = tv || current !== 'hosts';
    workbench.hidden = inspect.hidden && plan.hidden && hosts.hidden;
    cito.hidden = !expanded && (!showCito || (!tv && (!wide.matches || current === 'hosts')));
    right.classList.toggle('view-cito', expanded);
    right.classList.toggle('view-hosts', current === 'hosts');
    views.forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.view === current)));
    const destination = !inspect.hidden ? inspect : !plan.hidden ? plan : null;
    if (!inspect.hidden) { renderInspect(panel); currentPanel = panel; }
    if (!plan.hidden) renderPlan(panel);
    if (destination) {
      if (pulse.parentElement !== destination) destination.append(pulse);
      renderPulse(selectedPanelKey);
    } else pulse.remove();
    const compact = window.innerHeight <= 780 && !expanded;
    const collapsed = wide.matches && window.innerHeight < 620 && !expanded;
    cito.classList.toggle('collapsed', collapsed);
    if (!cito.hidden) {
      const degraded = !streamLive() || snapshot?.stale === true;
      const galleryDim = root.classList.contains('gallery-dim');
      const dockWidth = collapsed ? undefined : Math.round(cito.getBoundingClientRect().width);
      const key = JSON.stringify([model, degraded, motion.matches, galleryDim, selectedPanelKey, compact, expanded,
        collapsed, dockWidth]);
      if (citoKey !== key) {
        if (showCito) {
          const fitted = renderCito(cito, model, degraded, motion.matches || galleryDim, { tv, compact, full: expanded,
            collapsed, width: dockWidth, galleryDim, selectedPanelKey, onExpand: !tv && !expanded ? () => {
              changeView('cito');
              viewButton('cito').focus({ preventScroll: true });
            } : undefined });
          citoKey = collapsed || fitted ? key : undefined;
        } else {
          replace(cito, element('p', 'No Cito activity available', 'muted'));
          citoKey = key;
        }
      }
    } else citoKey = undefined;
  }

  function refresh(action, repaint = true) {
    const before = focus;
    const result = tv ? updateFocus(focus, { now: now(), snapshot, sseConnected: streamLive(), action }) : null;
    if (tv) {
      clearTimeout(focusTimer);
      if (!document.hidden) focusTimer = setTimeout(() => refresh(undefined, false), Math.max(0, Math.ceil(result.nextAt - now())));
    }
    if (tv) focus = result.state;
    const dim = tv && result.dim;
    const dimChanged = root.classList.contains('gallery-dim') !== dim;
    root.classList.toggle('gallery-dim', dim);
    if (tv) {
      const [x, y] = result.shift;
      const transform = `translate3d(${x}px, ${y}px, 0px)`;
      if (wall.style.transform !== transform) wall.style.transform = transform;
      wall.classList.toggle('pinned', isPinned());
      workbench.tabIndex = isPinned() ? 0 : -1;
      const pause = get('pause');
      pause.setAttribute('aria-pressed', String(focus.paused === true));
      setText(pause, focus.paused ? 'Resume' : 'Pause');
      const badge = get('focus-mode');
      setText(badge, isPinned() ? (focus.paused ? 'Paused' : 'Pinned') :
        focus.mode === 'auto_preempt' ? 'Needs attention' : 'Auto');
      const banner = get('urgent');
      banner.hidden = result.backgroundUrgent === 0;
      setText(banner, `${result.backgroundUrgent} other ${result.backgroundUrgent === 1 ? 'panel needs' : 'panels need'} attention`);
    }
    if (repaint || dimChanged || (tv && (focus.mode !== before.mode || focus.panelKey !== before.panelKey))) {
      const panels = snapshot?.panels ?? [];
      if (!tv && selected === null) selected = panels.find((panel) => panel.focused)?.panel_key ?? panels[0]?.panel_key ?? null;
      renderFleet(panels);
      renderHosts(snapshot?.hosts ?? [], panels);
      renderRoster(panels);
      renderViews(panels);
      drawCharts();
      drawActivity();
      const status = streamLive() ? (snapshot.bootstrapping ? 'Warming up…' : snapshot.stale ? 'Stale inventory' : 'Live') : connection;
      setText(connectionLabel, `${status}${snapshot?.frame_truncated ? ' · Update truncated' : ''}`);
    }
    return result?.handled;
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

  function changePage(delta) {
    page = Math.max(0, Math.min(page + delta, pageCount - 1));
    refresh({ type: 'pin' });
  }

  function navigate(key) {
    const axis = ['ArrowLeft', 'ArrowRight'].includes(key) ? 'x' : 'y';
    const cross = axis === 'x' ? 'y' : 'x';
    const direction = ['ArrowRight', 'ArrowDown'].includes(key) ? 1 : -1;
    const focused = document.activeElement;
    if (workbench.contains(focused) && axis === 'y' && (direction < 0 ? workbench.scrollTop > 0 :
      workbench.scrollTop + workbench.clientHeight < workbench.scrollHeight - 1)) {
      workbench.scrollBy(0, (window.innerWidth >= 2560 ? 144 : 72) * direction);
      return;
    }
    const items = [get('pause'), groupControl, filterControl, hostControl, ...roster.children,
      get('previous'), get('next'), workbench]
      .filter((node) => node.getClientRects().length && node.tabIndex >= 0 && node.getAttribute('aria-disabled') !== 'true');
    if (!items.includes(focused) && focused !== get('previous') && focused !== get('next')) {
      (cardNodes.get(focus.panelKey)?.button ?? roster.querySelector('button') ?? get('pause')).focus();
      return;
    }
    const center = (node) => {
      const { left, top, width, height } = node.getBoundingClientRect();
      return { x: left + width / 2, y: top + height / 2 };
    };
    const origin = center(focused);
    let best;
    let distance = Infinity;
    for (const node of items) {
      const point = center(node);
      const forward = (point[axis] - origin[axis]) * direction;
      if (forward < 1) continue;
      const score = forward + 3 * Math.abs(point[cross] - origin[cross]);
      if (score < distance) { best = node; distance = score; }
    }
    best?.focus();
  }

  groupControl.onchange = filterControl.onchange = hostControl.onchange = () => {
    page = 0;
    refresh(tv ? { type: 'pin' } : undefined);
    roster.scrollTop = 0;
  };
  locked.onclick = () => { showLocked = !showLocked; refresh(); };
  for (const button of views) button.onclick = () => changeView(button.dataset.view);
  const pause = get('pause');
  pause.hidden = false;
  if (tv) {
    get('focus-mode').hidden = false;
    pause.onclick = () => refresh({ type: 'pause' });
    get('previous').onclick = () => changePage(-1);
    get('next').onclick = () => changePage(1);
    document.addEventListener('keydown', (event) => {
      if (isBackKey(event)) {
        if (refresh({ type: 'back' })) {
          event.preventDefault();
          if (workbench.contains(document.activeElement)) pause.focus();
        }
      } else if (document.activeElement.tagName === 'SELECT') {
        refresh({ type: 'activity' }, false);
      } else if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
        event.preventDefault();
        refresh({ type: 'pin' });
        navigate(event.key);
      } else if (event.key === 'Enter' && document.activeElement.tagName !== 'BUTTON') {
        event.preventDefault();
        refresh({ type: 'pin' });
      } else refresh({ type: 'activity' }, false);
    });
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
  setInterval(() => { if (!document.hidden) drawActivity(); }, 1000);

  function disconnect() {
    clearTimeout(retry);
    if (!feed) return;
    clearTimeout(feed.watchdog);
    feed.source.close();
    feed.abort.abort();
    feed = undefined;
  }

  function connect() {
    disconnect();
    const paused = !tv && pause.getAttribute('aria-pressed') === 'true';
    connection = paused ? 'Paused' : snapshot ? 'Reconnecting…' : 'Connecting…';
    refresh();
    if (document.hidden || paused) return;
    const source = new EventSource('/api/stream' + query);
    const run = { source, abort: new AbortController(), streamLive: false };
    feed = run;
    function restart() {
      if (feed !== run) return;
      disconnect();
      connection = 'Offline · reconnecting…';
      refresh();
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
    // Native EventSource discards comment heartbeats. The collector publishes
    // snapshots during quiet periods too; only a valid frame verifies liveness.
    watchdog();
    source.addEventListener('snapshot', (event) => {
      if (feed !== run) return;
      let next;
      try { next = JSON.parse(event.data); } catch { return; }
      if (next?.v !== 1) return;
      run.streamLive = true;
      run.abort.abort();
      snapshot = next;
      watchdog();
      refresh();
    });
    source.onerror = () => {
      if (feed !== run) return;
      run.streamLive = false;
      connection = 'Offline · reconnecting…';
      refresh();
      // Let EventSource recover transient errors; a fatal close needs a new source.
      if (source.readyState === EventSource.CLOSED && run.abort.signal.aborted) restart();
    };
    fetch('/api/snapshot' + query, { signal: run.abort.signal }).then(async (response) => {
      if (feed !== run || run.streamLive) return;
      if (response.status === 401) {
        disconnect();
        connection = 'Access denied. Open the authorized dashboard URL.';
        refresh();
        return;
      }
      if (!response.ok) return;
      const next = await response.json();
      if (feed === run && !run.streamLive && next?.v === 1) { snapshot = next; refresh(); }
    }).catch(() => { /* The stream continues independently of the fallback. */ });
  }

  document.addEventListener('visibilitychange', connect);
  fetch('/api/sprites' + query).then((response) => response.ok ? response.json() : null).then((payload) => {
    if (payload?.v === 1) { spriteCache = bakeSprites(payload); refresh(); }
  }).catch(() => { /* A missing sprite never hides panel status. */ });
  connect();
}
