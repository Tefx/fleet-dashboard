const query = new URL(import.meta.url).search;
export const ready = Promise.all([
  import('./focus-controller.mjs' + query),
  import('./canvas-widgets.mjs' + query),
  import('./cito-graph.mjs' + query),
  import('/api/persona.mjs' + query),
]).then((modules) => start(...modules));

const states = { idle: 'Idle', working: 'Work', sub_wait: 'Sub', rem_wait: 'Rem', done: 'Done',
  blocked: 'Blocked', error: 'Error', unattended: 'Unattended' };
const counters = [['blocked', 'Blocked'], ['working', 'Working'], ['sub_wait', 'Sub-Wait'], ['done', 'Done'],
  ['idle', 'Idle'], ['subagents', 'Subagents'], ['reminders', 'Reminders'], ['unread_count', 'Cito Unread']];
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

function preview(text, max) {
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : text;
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
    if (Number.isFinite(total)) return [done, plan.rem_claimed_steps, total, plan.complete ? 'Plan ✓' : `Plan ${amount(done)}/${total}`, false];
    if (plan.complete) return [1, 0, 1, 'Plan ✓', false];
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
    const name = element('h4', plan.complete ? 'Plan ✓' :
      `Plan${phase ? ` · ${phase.id}` : ''}${Number.isFinite(total) ? ` · ${amount(done)}/${total}` : ''}`);
    name.title = heading;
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

function planSteps(active, rows, showLocked, personaBadge) {
  const fragment = document.createDocumentFragment();
  const list = element('ol', undefined, 'dag');
  for (const step of rows) {
    if (step.locked && !showLocked) continue;
    const row = element('li');
    const status = step.locked ? 'Locked' : cleanStatus(step.status);
    const icon = step.locked ? '🔒' : ['done', 'completed', 'skipped'].includes(step.status) ? '✓' :
      ['claimed', 'in_progress'].includes(step.status) ? '▶' : '○';
    const id = element('strong', typeof step.id === 'string' ? preview(step.id, 18) : '—');
    id.title = step.id;
    row.append(element('span', `${icon} ${status}`, 'pill'), id,
      element('span', step.agent ? personaBadge(step.agent).short : '—', 'pill'), element('span', step.name || 'Unnamed step'));
    if (step.depends_on?.length) row.append(element('span', `Depends on ${step.depends_on.join(', ')}`, 'muted dependencies'));
    list.append(row);
  }
  fragment.append(element('h4', `Steps · ${active.id}${active.name ? ` · ${active.name}` : ''}`),
    list.children.length ? list : element('p', rows.length ? 'All reported steps are locked' : 'No active steps reported', 'muted'));
  if (active.omitted_steps > 0) fragment.append(omitted(active.omitted_steps));
  return fragment;
}

function memoryContent(nunc) {
  const section = element('section');
  const list = element('ul');
  const slots = records(nunc.slots);
  section.append(element('h4', `Nunc memory${nunc.count != null ? ` · ${nunc.count}` : ''}`));
  for (const { id, head } of slots) list.append(element('li', `${id} · ${head}`));
  if (slots.length) section.append(list);
  const hidden = nunc.omitted ?? Math.max(0, amount(nunc.count) - slots.length);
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
  if (!tv) get('sprite').width = get('sprite').height = 80;
  const wall = get('wall');
  const hero = get('hero');
  const cards = get('cards');
  const sprite = get('sprite');
  const views = [...get('views').querySelectorAll('button')];
  const hostFilters = get('host-filters');
  const filterControl = get('filter');
  const groupControl = get('group');
  const locked = element('button', 'Show locked');
  locked.type = 'button';
  locked.setAttribute('aria-controls', 'plan-steps');
  if (tv) setText(get('spotlight-title'), 'Spotlight');
  const countPills = counters.map(([field, title]) => {
    const pill = element('li', `${title} —`, 'pill');
    pill.dataset.counter = field;
    get('fleet-counts').append(pill);
    return pill;
  });
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const WATCHDOG_MS = 35000;
  const PAGE_SIZE = 10;
  let snapshot;
  let feed;
  let retry;
  let focusTimer;
  let connection = 'Connecting…';
  let spriteCache;
  let focus = createFocusState(now());
  let selected = null;
  let currentPanel;
  let hostFilter = null;
  let view = 'inspect';
  let showLocked = false;
  let planKey;
  let pulseKey;
  let timedTools = [];
  let idle = false;
  let page = 0;
  let pageCount = 1;
  let citoKey;
  let detailKey;
  const cardNodes = new Map();
  const groupNodes = new Map();
  const hostChips = new Map();
  const charts = [];

  function renderFleet(panels) {
    const summary = snapshot?.summary;
    for (const [i, [field, title]] of counters.entries()) {
      const count = field === 'unread_count' ? snapshot?.cito?.unread_count : summary?.[field];
      setText(countPills[i], `${title} ${numeric(count)}`);
    }
    const ids = [...new Set([...(snapshot?.hosts ?? []).map(({ host_id }) => host_id), ...panels.map(({ host_id }) => host_id),
      ...(hostFilter === null ? [] : [hostFilter])])].sort((a, b) => a.localeCompare(b));
    const wanted = new Set(ids);
    wanted.add(null);
    const focused = document.activeElement;
    const hadChipFocus = hostFilters.contains(focused);
    for (const [id, chip] of hostChips) {
      if (!wanted.has(id)) { chip.remove(); hostChips.delete(id); }
    }
    for (const [i, id] of [null, ...ids].entries()) {
      let chip = hostChips.get(id);
      if (!chip) {
        chip = element('button', id ?? 'All hosts', 'host-chip');
        chip.type = 'button';
        chip.onclick = () => {
          hostFilter = id === hostFilter ? null : id;
          page = 0;
          refresh(tv ? { type: 'pin' } : undefined);
        };
        hostChips.set(id, chip);
      }
      chip.hidden = id === null && !ids.length;
      chip.setAttribute('aria-pressed', String(id === hostFilter));
      if (hostFilters.children[i] !== chip) hostFilters.insertBefore(chip, hostFilters.children[i] ?? null);
    }
    if (hadChipFocus && (!hostFilters.contains(focused) || focused.hidden)) {
      (ids.length ? hostChips.get(null) : groupControl).focus({ preventScroll: true });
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

  function renderRoster(panels) {
    const scoped = panels.filter((panel) => hostFilter === null || panel.host_id === hostFilter);
    const idlePanels = scoped.filter((panel) => displayState(panel) === 'idle');
    const filter = filterControl.value || 'all';
    const isIdleRoster = tv && (idle || filter === 'idle');
    const filtered = grouped(scoped.filter((panel) => {
      const state = displayState(panel);
      if (tv && (state === 'idle') !== isIdleRoster) return false;
      return (isIdleRoster && idle) || filter === 'all' || (filter === 'active' && state !== 'idle') ||
        (filter === 'urgent' && isUrgentState(state)) || filter === state;
    }));
    pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
    if (tv && !isPinned()) {
      const index = filtered.findIndex(({ panel }) => panel.panel_key === focus.panelKey);
      page = index < 0 ? 0 : Math.floor(index / PAGE_SIZE);
    }
    page = Math.min(page, pageCount - 1);
    const visible = tv ? filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE) : filtered;
    if (tv && page === 0 && filter === 'all' && !isIdleRoster && visible.length < PAGE_SIZE) {
      const group = { id: 'lounge', title: 'Idle Lounge', panels: idlePanels };
      visible.push(...idlePanels.slice(0, PAGE_SIZE - visible.length).map((panel) => ({ panel, group, lounge: true })));
    }
    const keys = new Set(visible.map(({ panel }) => panel.panel_key));
    const activeElement = document.activeElement;
    const hadCardFocus = cards.contains(activeElement);
    for (const [key, card] of cardNodes) {
      if (!keys.has(key)) { card.card.remove(); cardNodes.delete(key); }
    }
    const useGroupHeadings = !tv && (Boolean(groupControl.value) || visible[0]?.group !== visible[visible.length - 1]?.group);
    const groupIds = new Set(useGroupHeadings ? visible.map(({ group }) => group.id) : []);
    for (const [id, heading] of groupNodes) {
      if (!groupIds.has(id)) { heading.remove(); groupNodes.delete(id); }
    }
    let index = 0;
    let previousGroup;
    const place = (node) => {
      if (cards.children[index] !== node) cards.insertBefore(node, cards.children[index] ?? null);
      index++;
    };
    for (const { panel, group, lounge } of visible) {
      const key = panel.panel_key;
      const first = group !== previousGroup;
      if (first && useGroupHeadings) {
        if (!groupNodes.has(group.id)) groupNodes.set(group.id, element('h3', undefined, 'group-title'));
        const heading = groupNodes.get(group.id);
        setText(heading, `${group.title} · ${group.panels.length}`);
        place(heading);
      }
      previousGroup = group;
      let entry = cardNodes.get(key);
      if (!entry) {
        const card = element('button', undefined, 'card');
        card.type = 'button';
        const canvas = element('canvas', undefined, 'card-sprite');
        canvas.width = canvas.height = tv ? 60 : 40;
        canvas.setAttribute('aria-hidden', 'true');
        const name = element('span', undefined, 'card-name');
        const location = element('span', undefined, 'card-host pill');
        const role = element('span', undefined, 'card-role');
        const metrics = element('span', undefined, 'card-metrics');
        const headline = element('span', undefined, 'card-headline');
        const groupLabel = element('span', undefined, 'group-title');
        card.append(name, location, canvas, role, metrics, headline, groupLabel);
        card.onclick = () => {
          if (tv) refresh({ type: 'select', panelKey: key });
          else {
            selected = key;
            changeView('inspect');
          }
        };
        entry = { card, canvas, name, location, role, metrics, headline, groupLabel };
        cardNodes.set(key, entry);
      }
      renderCard(entry, panel, lounge === true, tv && first ? group.title : '');
      place(entry.card);
    }
    if (hadCardFocus && !cards.contains(document.activeElement)) {
      (cards.contains(activeElement) ? activeElement : cardNodes.get(visible[0]?.panel.panel_key)?.card ??
        (tv ? get('pause') : filterControl)).focus({ preventScroll: true });
    }
    const empty = get('empty-roster');
    empty.hidden = visible.length > 0;
    setText(empty, !snapshot || snapshot.bootstrapping ? 'Waiting for fleet data…' :
      snapshot.summary.complete_inventory ? (tv && !isIdleRoster && filter === 'all' && hostFilter === null ?
        'No active panels' : 'No matching panels') :
        'Panel inventory is unavailable or incomplete');
    const pill = get('idle');
    pill.hidden = !tv || (!isIdleRoster && idlePanels.length === 0);
    pill.setAttribute('aria-pressed', String(isIdleRoster));
    setText(pill, `Idle ${idlePanels.length}`);
    get('pagination').hidden = !tv;
    get('previous').setAttribute('aria-disabled', String(page === 0));
    get('next').setAttribute('aria-disabled', String(page + 1 >= pageCount));
    setText(get('page'), `Page ${page + 1}/${pageCount} · +${Math.max(0, filtered.length - (page + 1) * PAGE_SIZE)} more`);
  }

  function renderCard(entry, panel, lounge, groupTitle) {
    const { card, canvas, name, location, role, metrics, headline, groupLabel } = entry;
    const state = displayState(panel);
    const persona = panel.meta?.persona;
    const badge = personaBadge(persona, repo(panel));
    const heading = `${panel.window_index != null ? `[#${panel.window_index}] ` : ''}${repoBranch(panel)}`;
    const showLegacyRole = panel.meta?.larva === true || (persona && !['engineer', 'agent', 'general', 'pi-agent'].includes(persona));
    const host = (panel.callsign || lounge ? [panel.host_id, !lounge && session(panel)] :
      [panel.host_id, session(panel) !== heading && session(panel), showLegacyRole && persona]).filter(Boolean).join(' · ');
    const activity = curateHeadline(panel);
    card.title = [heading, host, activity].filter(Boolean).join(' · ');
    card.dataset.state = state;
    card.dataset.urgent = String(isUrgentState(state));
    card.dataset.lounge = String(lounge);
    card.setAttribute('aria-pressed', String(panel.panel_key === (tv ? focus.panelKey : selected)));
    setText(name, heading);
    setText(location, host);
    setText(role, lounge ? (panel.callsign ?? badge.callsign) : `${badge.icon} ${badge.short.slice(badge.icon.length)} · ${panel.callsign ?? badge.callsign}`);
    setText(headline, activity);
    headline.hidden = lounge || !activity;
    setText(groupLabel, groupTitle);
    groupLabel.hidden = !groupTitle;
    entry.panel = panel;
    canvas.hidden = lounge || !spriteCache;
    const progress = panelProgress(panel);
    const sub = Math.max(amount(panel.meta?.sub), subagents(panel).length);
    const rem = amount(panel.meta?.rem);
    const unread = bindings(snapshot?.cito, panel.panel_key).reduce((sum, row) => sum + amount(row.unread_count), 0);
    const badges = [sub > 0 && [`sub ${sub}`, ''], rem > 0 && [`rem ${rem}`, ''], unread > 0 && [`unread ${unread}`, 'unread'],
      Number.isFinite(panel.meta?.cost) && [cost(panel.meta.cost), ''],
      Number.isFinite(panel.meta?.cache) && panel.meta.cache < 25 &&
        [`Cache ${panel.meta.cache}%`, 'low-cache'],
      panel.stale && ['Stale', 'low-cache'], panel.detail_omitted && ['Detail omitted', ''],
      panel.nunc && ['Nunc', ''], panel.meta?.mesh && !unread && ['Cito', '']].filter(Boolean);
    const stateAge = [states[state], age(panel.age_sec)].filter(Boolean).join(' ');
    const stamp = JSON.stringify([lounge, progress, lounge ? null : stateAge, lounge ? null : badges]);
    if (entry.stamp === stamp) return;
    entry.stamp = stamp;
    const [done, claimed, total, text, context] = progress;
    if (lounge) {
      replace(metrics, element('span', text, 'pill'));
    } else {
      const progressLabel = element('span', undefined, 'card-progress');
      progressLabel.append(meter(done, claimed, total, context), element('span', text));
      if (!context) progressLabel.title = `${amount(done)} done · ${amount(claimed)} claimed · ${total} total`;
      replace(metrics, element('span', stateAge, 'pill state-pill'), progressLabel,
        ...badges.map(([text, tone]) => element('span', text, `pill ${tone}`)));
    }
  }

  function renderInspect(panel) {
    const detail = get('detail');
    const clipped = tv && !isPinned();
    const meta = panel?.meta ?? {};
    const { persona, model, think, branch, ctx, win, cache, cost: panelCost, blocked_kind, mesh, sub } = meta;
    const links = bindings(snapshot?.cito, panel?.panel_key);
    const key = JSON.stringify([tv ? focus.panelKey : selected, clipped, panel?.title, panel?.block_label,
      panel?.window_label, panel?.repo_name, session(panel ?? {}), panel?.callsign, panel?.window_index, panel?.companions,
      panel?.cwd, panel?.host_id, panel?.stale, panel?.message, panel && displayState(panel), panel?.detail, panel?.subagents,
      tv ? panel?.plan : panel?.nunc, panel?.detail_omitted, persona, model, think, branch, ctx, win, cache, panelCost,
      blocked_kind, mesh, sub, links, snapshot?.bootstrapping]);
    if (detailKey === key) return;
    const samePanel = currentPanel?.panel_key === panel?.panel_key;
    detailKey = key;
    timedTools = [];
    const scroll = samePanel ? hero.scrollTop : 0;
    if (!panel) {
      replace(detail, element('p', !snapshot || snapshot.bootstrapping ? 'Waiting for fleet data…' :
        (tv ? (isPinned() && focus.panelKey !== null ? 'Pinned panel unavailable' : 'No active panels in the spotlight') :
          (selected !== null ? 'Selected panel unavailable' : 'Select a panel to inspect')), 'muted'));
      return;
    }
    const name = repoBranch(panel);
    const heading = element('h3', preview(name, clipped ? 96 : 200));
    heading.title = name;
    const badge = personaBadge(persona, repo(panel));
    const state = displayState(panel);
    const location = [panel.host_id, `${session(panel) || ''}${panel.window_index != null ? `#${panel.window_index}` : ''}`].filter(Boolean).join(' · ');
    const companions = records(panel.companions).map(({ kind, label }) => element('span', label || kind, 'pill'));
    const tags = element('div', undefined, 'hero-tags');
    tags.append(element('span', `${badge.icon} ${panel.callsign ?? badge.callsign} · ${persona || 'agent'}`),
      ...[model && [model, think].filter(Boolean).join(' • '), location, states[state], panel.stale && 'Stale']
        .filter(Boolean).map((text) => element('span', text, 'pill')), ...companions);
    const { usage, git } = panel.detail ?? {};
    const vitals = element('dl', undefined, 'vitals');
    const gitStatus = git ? `${numeric(git.dirty)} files · +${numeric(git.ins)}/−${numeric(git.del)}${git.wt ? ' · wt' : ''}` : '';
    for (const [title, value] of [
      ['CTX', `${tokens(usage?.ctx_tok)} / ${Number.isFinite(usage?.win_tok) ? tokens(usage.win_tok) : win || '—'} · ${numeric(ctx, 0, '%')}`],
      ['Turns · In / Cache / Out', `${numeric(usage?.turns)} · ${tokens(usage?.in_tok)} / ${numeric(cache, 0, '%')} / ${tokens(usage?.out_tok)}`],
      ['Cost', cost(panelCost)], ['Git / cwd', [gitStatus, panel.cwd].filter(Boolean).join(' · ') || '—'],
    ]) {
      const cell = element('div');
      const reading = element('dd', value);
      reading.title = value;
      if (title.startsWith('Turns') && Number.isFinite(usage?.cache_tok)) reading.title += ` · ${tokens(usage.cache_tok)} cached tokens`;
      cell.append(element('dt', title), reading);
      vitals.append(cell);
    }
    const content = [heading, tags, vitals];
    if (blockers[state]) {
      const reason = [...new Set([blockers[state], blocked_kind, panel.message].filter(Boolean))].join(' · ');
      const callout = element('p', tv ? reason : preview(reason, 360), 'callout');
      callout.title = reason;
      content.push(callout);
    }
    const primary = element('div', undefined, 'detail-stack');
    const secondary = clipped ? element('div', undefined, 'detail-stack') : primary;
    const intent = panel.detail?.intent;
    if (typeof intent === 'string' && intent) {
      const shown = clipped ? preview(intent, 80) : tv ? intent : preview(intent, 384);
      const section = element('section');
      const text = element('p', shown, 'intent-text');
      text.title = intent;
      const heading = element('h4', 'Task intent');
      section.append(clipped ? previewHeading(heading, Number(shown !== intent)) : heading, text);
      if (!clipped && shown !== intent) section.append(element('p', '+1 omitted (intent continuation)', 'muted'));
      primary.append(section);
    }
    const children = subagents(panel);
    const childCount = Math.max(amount(sub), children.length);
    if (childCount) {
      const shown = clipped ? children.slice(0, 2) : children;
      const table = element('table', undefined, 'subagents');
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
        const id = element('td', shortId(child.id));
        id.title = child.id || '';
        row.append(element('td', personaBadge(child.persona).label), id,
          element('td', [child.active_tool, child.thinking && 'Thinking'].filter(Boolean).join(' · ') || cleanStatus(child.status)),
          element('td', age(child.age_s) || '—'));
        body.append(row);
      }
      table.append(thead, body);
      const section = element('section');
      const heading = element('h4', `Live subagents · ${childCount}`);
      const hidden = childCount - shown.length;
      section.append(clipped ? previewHeading(heading, hidden) : heading);
      if (shown.length) section.append(table);
      if (!clipped && hidden) section.append(omitted(hidden));
      secondary.append(section);
    }
    if (links.length || mesh) {
      const list = element('ul');
      const lines = links.map(({ hub, public_id, listener_id, unread_count }) => [hub,
        public_id || shortId(listener_id), unread_count > 0 && `${unread_count} unread`].filter(Boolean).join(' · '));
      for (const text of (links.length ? lines : [mesh]).slice(0, clipped ? 1 : Infinity)) list.append(element('li', text));
      const section = element('section');
      const heading = element('h4', 'Cito bindings');
      section.append(clipped ? previewHeading(heading, links.length - 1) : heading, list);
      secondary.append(section);
    }
    const active = records(panel.detail?.in_flight);
    const completed = records(panel.detail?.tools);
    const tools = [...active.map((tool) => ({ ...tool, running: true })), ...completed];
    if (tools.length) {
      const list = element('ul', undefined, 'tool-trail');
      const shown = clipped ? tools.slice(0, 2) : tools;
      for (const tool of shown) {
        const { name, summary, ms, err, is_error, started_at, running } = tool;
        const row = element('li');
        const elapsed = element('span', Number.isFinite(ms) ? duration(ms) : '', 'tool-time');
        const time = typeof started_at === 'string' ? Date.parse(started_at) : started_at;
        if (running && Number.isFinite(time)) timedTools.push({ elapsed, time });
        row.append(element('span', `${name || 'Tool'}${running ? ' (running)' : err || is_error ? ' (error)' : ''}`), elapsed);
        if (summary && summary !== name) row.append(element('span', tv ? summary : preview(summary, 200), 'muted'));
        if (clipped) row.title = [name, summary !== name && summary].filter(Boolean).join(' · ');
        list.append(row);
      }
      const trail = element('section', undefined, 'trail');
      trail.append(previewHeading(element('h4', 'Recent tool trail'), tools.length - shown.length), list);
      primary.append(trail);
    }
    if (panel.plan && tv) {
      const section = element('section');
      section.append(planContent(panel.plan, clipped));
      if (clipped) primary.prepend(section);
      else {
        const active = panel.plan.active;
        if (active) section.append(planSteps(active, records(active.steps), true, personaBadge));
        primary.append(section);
      }
    }
    if (!tv && panel.nunc) primary.append(memoryContent(panel.nunc));
    if (clipped) {
      const columns = element('div', undefined, 'spotlight-columns');
      columns.append(primary, secondary);
      content.push(columns);
    } else if (primary.children.length) content.push(primary);
    if (panel.detail_omitted) content.push(element('p', 'Detail omitted from this update', 'muted'));
    replace(detail, ...content);
    hero.scrollTop = scroll;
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
  pulse.append(element('h4', 'Fleet Pulse'), timeline, emptyPulse);
  get('plan').append(project, locked, steps, memory, pulse);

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
    const key = JSON.stringify([panelKey, events]);
    if (pulseKey === key) return;
    pulseKey = key;
    const scroll = timeline.scrollTop;
    const rows = events.reverse().map(({ ts, text, panel_key, from, to }) => {
      const row = element('li');
      const date = new Date(ts);
      if (Number.isFinite(date.getTime())) {
        const time = element('time', date.toLocaleTimeString(), 'muted');
        time.dateTime = date.toISOString();
        row.append(time);
      }
      row.append(element('span', text || (from === null ? 'Agent joined' : to === null ? 'Agent left' : `Agent → ${states[to] || to}`)));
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
    const container = get('hosts');
    charts.length = 0;
    if (!hosts.length) {
      replace(container, element('p', 'Host telemetry unavailable', 'muted'));
      return;
    }
    const byHost = new Map();
    for (const panel of panels) {
      if (!byHost.has(panel.host_id)) byHost.set(panel.host_id, { blocked: 0, working: 0, idle: 0 });
      const counts = byHost.get(panel.host_id);
      const state = panel.effective_state;
      if (state === 'blocked' || state === 'working' || state === 'idle') counts[state]++;
    }
    const priority = ['overloaded', 'elevated', 'nominal', 'eco', 'stale', 'unavailable', 'offline'];
    const rank = (host) => priority.indexOf(host.load_level ?? 'unavailable');
    const ranked = tv ? hosts.slice().sort((a, b) => Number(b.reachable) - Number(a.reachable) || rank(a) - rank(b) ||
      (b.sys?.cpu_pct ?? -1) - (a.sys?.cpu_pct ?? -1) || a.host_id.localeCompare(b.host_id)).slice(0, 3) : hosts;
    const legend = element('span', undefined, 'badge');
    legend.append(element('span', 'CPU', 'cpu'), document.createTextNode(' / '), element('span', 'RAM', 'ram'));
    const heading = element('div', undefined, 'section-head');
    heading.append(element('h2', 'Hosts · 15m'), legend);
    const list = element('div', undefined, 'host-list');
    for (const host of ranked) {
      const series = host.history ?? [];
      const sys = host.sys ?? {};
      const liveData = Number.isFinite(sys.cpu_pct) || Number.isFinite(sys.mem_pct);
      const level = snapshot.bootstrapping && !host.reachable ? 'unavailable' : !streamLive() || !host.reachable ? 'offline' :
        host.complete_inventory !== true ? 'stale' : host.load_level ?? (host.eco ? 'eco' : liveData ? 'nominal' : 'unavailable');
      const state = hostLevels.get(level === 'unavailable' && series.some(Boolean) ? 'stale' : level) ?? 'Warming up';
      const hostCard = element('article', undefined, 'host');
      const head = element('header', undefined, 'host-head');
      const heading = element('h3', host.host_id, 'host-name');
      heading.title = host.host_id;
      const badge = element('span', state, 'pill load-level');
      badge.dataset.level = level;
      head.append(heading, badge);
      const counts = byHost.get(host.host_id);
      const inventoryKnown = streamLive() && host.reachable && host.complete_inventory === true;
      const stat = (field) => inventoryKnown ? counts?.[field] ?? 0 : '—';
      const mem = Number.isFinite(sys.mem_used_bytes) && Number.isFinite(sys.mem_total_bytes) ?
        ` (${numeric(sys.mem_used_bytes / 1024 ** 3, 1)}/${numeric(sys.mem_total_bytes / 1024 ** 3, 1)} GB)` : '';
      const readings = element('p', undefined, 'host-readings');
      ['CPU ' + numeric(sys.cpu_pct, 0, '%'), 'RAM ' + numeric(sys.mem_pct, 0, '%') + mem,
        'Load1 ' + numeric(sys.load1 ?? sys.load_avg?.[0], 2), 'Swap ' + numeric(sys.swap_gb, 1, ' GB'),
        'Pressure ' + (sys.pressure ?? '—')].forEach((text) => readings.append(element('span', text)));
      const agentCounts = element('p', `Blocked ${stat('blocked')} · Working ${stat('working')} · Idle ${stat('idle')}`, 'muted');
      const canvas = element('canvas', `${host.host_id} CPU and RAM history`);
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', `${host.host_id}: CPU and RAM over 15 minutes. ${state}`);
      hostCard.append(head, agentCounts, readings, canvas);
      list.append(hostCard);
      charts.push({ canvas, series });
    }
    replace(container, heading, list);
    drawCharts();
  }

  function drawCharts() {
    charts.forEach(({ canvas, series }) => paintHistory(canvas, series));
  }

  function drawActivity() {
    const frame = motion.matches || root.classList.contains('gallery-dim') || !streamLive() ? 0 : Math.floor(now() / 1000) % 2;
    for (const { canvas, panel } of cardNodes.values()) {
      if (!canvas.hidden) paintSprite(canvas, spriteCache, panel, frame, personaArchetype, isUrgentState);
    }
    if (!get('inspect').hidden) {
      if (!sprite.hidden) paintSprite(sprite, spriteCache, currentPanel, frame, personaArchetype, isUrgentState);
      const wallMs = Date.now();
      for (const { elapsed, time } of timedTools) setText(elapsed, duration(Math.max(0, wallMs - time)));
    }
  }

  function renderViews(panels, repaint) {
    const panel = panels.find((row) => row.panel_key === (tv ? focus.panelKey : selected));
    const inspect = get('inspect');
    const plan = get('plan');
    const cito = get('cito');
    const hosts = get('hosts');
    const model = snapshot?.cito;
    const showCito = hasCito(model);
    inspect.hidden = !tv && view !== 'inspect';
    plan.hidden = tv || view !== 'plan';
    cito.hidden = tv ? !showCito : view !== 'cito';
    hosts.hidden = !tv && view !== 'hosts';
    if (!inspect.hidden) {
      renderInspect(panel);
      currentPanel = panel;
      sprite.hidden = !panel || !spriteCache;
    }
    drawActivity();
    if (!plan.hidden) {
      renderPlan(panel);
      renderPulse(panel?.panel_key);
    }
    if (tv && !showCito && citoKey !== undefined) {
      replace(cito);
      citoKey = undefined;
    } else if (!cito.hidden) {
      const degraded = !streamLive() || snapshot?.stale === true;
      const selectedPanelKey = tv ? focus.panelKey : selected;
      const reducedMotion = motion.matches || root.classList.contains('gallery-dim');
      const nextKey = showCito ? JSON.stringify([model, degraded, reducedMotion, selectedPanelKey]) : null;
      if (citoKey !== nextKey) {
        if (showCito) renderCito(cito, model, degraded, reducedMotion, { tv, selectedPanelKey });
        else replace(cito, element('p', 'No Cito activity available', 'muted'));
        citoKey = nextKey;
      }
    }
    if (!hosts.hidden && (repaint || !charts.length)) renderHosts(snapshot?.hosts ?? [], panels);
  }

  function refresh(action, repaint = true) {
    const before = focus;
    const result = updateFocus(focus, { now: now(), snapshot, sseConnected: streamLive(), action });
    if (tv) {
      clearTimeout(focusTimer);
      if (!document.hidden) focusTimer = setTimeout(() => refresh(undefined, false), Math.max(0, Math.ceil(result.nextAt - now())));
    }
    focus = result.state;
    const dimChanged = root.classList.contains('gallery-dim') !== (tv && result.dim);
    root.classList.toggle('gallery-dim', tv && result.dim);
    if (tv) {
      const [x, y] = result.shift;
      const transform = `translate3d(${x}px, ${y}px, 0px)`;
      if (wall.style.transform !== transform) wall.style.transform = transform;
      wall.classList.toggle('pinned', isPinned());
      hero.tabIndex = isPinned() ? 0 : -1;
      const pause = get('pause');
      pause.setAttribute('aria-pressed', String(focus.paused === true));
      setText(pause, focus.paused ? 'Resume' : 'Pause');
      const badge = get('focus-mode');
      setText(badge, isPinned() ? (focus.paused ? 'Paused' : 'Pinned') :
        focus.mode === 'auto_preempt' ? 'Needs attention' : 'Auto');
      const banner = get('urgent');
      banner.hidden = result.backgroundUrgent === 0;
      setText(banner, `${result.backgroundUrgent} other ${result.backgroundUrgent === 1 ? 'panel needs' : 'panels need'} attention`);
      if (!isPinned()) idle = false;
    }
    if (repaint || dimChanged || (tv && (focus.mode !== before.mode || focus.panelKey !== before.panelKey))) {
      const panels = snapshot?.panels ?? [];
      if (!tv && selected === null) selected = panels.find((panel) => panel.focused)?.panel_key ?? panels[0]?.panel_key ?? null;
      renderFleet(panels);
      renderRoster(panels);
      renderViews(panels, repaint);
      const status = streamLive() ? (snapshot.bootstrapping ? 'Warming up…' : snapshot.stale ? 'Stale inventory' : 'Live') : connection;
      setText(get('connection'), `${status}${snapshot?.frame_truncated ? ' · Update truncated' : ''}`);
    }
    if (dimChanged && !repaint) drawCharts();
    return result.handled;
  }

  function changeView(next) {
    view = next;
    views.forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.view === view)));
    refresh();
    if (!window.matchMedia('(min-width: 1024px)').matches) get(view).scrollIntoView({ block: 'start' });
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
    if (focused === hero && axis === 'y' && (direction < 0 ? hero.scrollTop > 0 :
      hero.scrollTop + hero.clientHeight < hero.scrollHeight - 1)) {
      hero.scrollBy(0, 72 * direction);
      return;
    }
    const items = [get('pause'), groupControl, filterControl, ...hostFilters.children, get('idle'), ...cards.children,
      get('previous'), get('next'), hero]
      .filter((node) => node.getClientRects().length && node.tabIndex >= 0 && node.getAttribute('aria-disabled') !== 'true');
    if (!items.includes(focused) && focused !== get('previous') && focused !== get('next')) {
      (cardNodes.get(focus.panelKey)?.card ?? cards.firstElementChild ?? get('pause')).focus();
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

  groupControl.onchange = filterControl.onchange = () => {
    page = 0;
    idle = false;
    refresh(tv ? { type: 'pin' } : undefined);
  };
  locked.onclick = () => { showLocked = !showLocked; refresh(); };
  for (const button of views) button.onclick = () => changeView(button.dataset.view);
  if (tv) {
    get('focus-mode').hidden = get('pause').hidden = false;
    get('pause').onclick = () => refresh({ type: 'pause' });
    get('idle').onclick = () => {
      if (filterControl.value === 'idle') { filterControl.value = 'all'; idle = false; }
      else idle = !idle;
      page = 0;
      refresh({ type: 'pin' });
    };
    get('previous').onclick = () => changePage(-1);
    get('next').onclick = () => changePage(1);
    document.addEventListener('keydown', (event) => {
      if (isBackKey(event)) {
        if (refresh({ type: 'back' })) {
          event.preventDefault();
          if (document.activeElement === hero) get('pause').focus();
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
    hero.addEventListener('wheel', () => refresh({ type: 'activity' }, false), { passive: true });
  }
  window.addEventListener('resize', drawCharts);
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
    connection = snapshot ? 'Reconnecting…' : 'Connecting…';
    refresh();
    if (document.hidden) return;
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
