const query = new URL(import.meta.url).search;
export const ready = Promise.all([
  import('./focus-controller.mjs' + query),
  import('./canvas-widgets.mjs' + query),
  import('./cito-graph.mjs' + query),
  import('/api/persona.mjs' + query),
]).then((modules) => start(...modules));

const states = { idle: 'Idle', working: 'Working', done: 'Done', blocked: 'Blocked', error: 'Error', unattended: 'Unattended' };
const get = (id) => document.getElementById(id);
const now = () => performance.now();
const label = (panel) => panel.title || (panel.block_label && panel.block_label !== 'shell' ? panel.block_label : '') ||
  panel.window_label || panel.session_label || panel.block_label || 'Agent panel';
const records = (value) => Array.isArray(value) ? value.filter((row) => row && typeof row === 'object') : [];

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

function planContent(plan, limit) {
  const fragment = document.createDocumentFragment();
  const modernPhases = records(plan.phases);
  const phases = modernPhases.length ? modernPhases : records(plan.pipeline);
  fragment.append(element('p', plan.complete ? 'Plan complete' :
    `Plan · ${plan.rem_done_steps ?? 0}/${plan.rem_total_steps ?? 0} remaining-phase steps done`));
  if (phases.length) {
    const list = element('ul', undefined, 'plan-list');
    for (const phase of phases.slice(0, limit)) {
      list.append(element('li', `${phase.id} · ${phase.status} · ${phase.done_steps ?? phase.done ?? 0}/${phase.total_steps ?? phase.total ?? 0} steps`));
    }
    fragment.append(list);
  }
  const omitted = (plan.omitted ?? 0) + Math.max(0, phases.length - limit);
  if (omitted > 0) fragment.append(element('p', `+${omitted} omitted`, 'muted'));
  return fragment;
}

function start({ createFocusState, updateFocus, isBackKey, isUrgentState }, { bakeSprites, paintSprite, paintHistory },
  { hasCito, renderCito }, { personaArchetype }) {
  const root = document.documentElement;
  const tv = root.classList.contains('tv');
  if (!tv) get('sprite').width = get('sprite').height = 80;
  const wall = get('wall');
  const hero = get('hero');
  const cards = get('cards');
  const sprite = get('sprite');
  const views = [...get('views').querySelectorAll('button')];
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
  let view = 'inspect';
  let idle = false;
  let page = 0;
  let pageCount = 1;
  let citoKey;
  let detailKey;
  const cardNodes = new Map();
  const charts = [];

  const isPinned = () => focus.mode === 'user_pinned';
  const streamLive = () => feed?.streamLive === true;

  function renderRoster(panels) {
    const idleCount = panels.filter((panel) => panel.effective_state === 'idle').length;
    const filter = get('filter').value;
    const filtered = panels.filter(({ effective_state: state }) => tv ? (state === 'idle') === idle :
      filter === 'all' || (filter === 'active' && state !== 'idle') ||
      (filter === 'urgent' && isUrgentState(state)) || filter === state);
    pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
    if (tv && !isPinned()) {
      const index = filtered.findIndex((panel) => panel.panel_key === focus.panelKey);
      page = index < 0 ? 0 : Math.floor(index / PAGE_SIZE);
    }
    page = Math.min(page, pageCount - 1);
    const visible = tv ? filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE) : filtered;
    const keys = new Set(visible.map((panel) => panel.panel_key));
    const activeElement = document.activeElement;
    const hadCardFocus = cards.contains(activeElement);
    for (const [key, card] of cardNodes) {
      if (!keys.has(key)) { card.remove(); cardNodes.delete(key); }
    }
    let index = 0;
    for (const panel of visible) {
      const key = panel.panel_key;
      let card = cardNodes.get(key);
      if (!card) {
        card = element('button', undefined, 'card');
        card.type = 'button';
        card.append(element('span', undefined, 'card-name'), element('span', undefined, 'card-host'),
          element('span', undefined, 'badge'));
        card.onclick = () => {
          if (tv) refresh({ type: 'select', panelKey: key });
          else {
            selected = key;
            changeView('inspect');
          }
        };
        cardNodes.set(key, card);
      }
      const heading = label(panel);
      card.title = heading;
      setText(card.children[0], heading);
      const persona = panel.meta?.persona;
      const showPersona = panel.meta?.larva === true || (typeof persona === 'string' &&
        !['', 'engineer', 'agent', 'general', 'pi-agent'].includes(persona));
      setText(card.children[1], [panel.host_id, panel.session_label !== heading && panel.session_label,
        showPersona && persona].filter(Boolean).join(' · '));
      setText(card.children[2], [states[panel.effective_state], panel.stale && 'Stale',
        !tv && panel.plan && 'Plan', !tv && panel.nunc && 'Nunc', !tv && panel.meta?.mesh && 'Cito',
        panel.detail_omitted && 'Detail omitted'].filter(Boolean).join(' · '));
      card.dataset.state = panel.effective_state;
      card.setAttribute('aria-pressed', String(key === (tv ? focus.panelKey : selected)));
      if (cards.children[index] !== card) cards.insertBefore(card, cards.children[index] ?? null);
      index++;
    }
    if (hadCardFocus && !cards.contains(document.activeElement)) {
      (cards.contains(activeElement) ? activeElement : cards.firstElementChild ?? (tv ? get('pause') : get('filter')))
        .focus({ preventScroll: true });
    }
    const empty = get('empty-roster');
    empty.hidden = visible.length > 0;
    setText(empty, !snapshot || snapshot.bootstrapping ? 'Waiting for fleet data…' :
      snapshot.summary.complete_inventory ? (tv && !idle ? 'No active panels' : 'No matching panels') :
        'Panel inventory is unavailable or incomplete');
    const pill = get('idle');
    pill.hidden = !tv || (!idle && idleCount === 0);
    pill.setAttribute('aria-pressed', String(idle));
    setText(pill, `Idle ${idleCount}`);
    get('pagination').hidden = !tv;
    get('previous').setAttribute('aria-disabled', String(page === 0));
    get('next').setAttribute('aria-disabled', String(page + 1 >= pageCount));
    setText(get('page'), `Page ${page + 1}/${pageCount} · +${Math.max(0, filtered.length - (page + 1) * PAGE_SIZE)} more`);
  }

  function renderInspect(panel) {
    const detail = get('detail');
    const clipped = tv && !isPinned();
    const key = JSON.stringify([tv ? focus.panelKey : selected, clipped, panel?.title, panel?.block_label,
      panel?.window_label, panel?.session_label, panel?.effective_state, panel?.host_id, panel?.stale, panel?.message,
      panel?.meta?.model, panel?.meta?.persona, panel?.detail, panel?.plan, panel?.nunc, panel?.detail_omitted,
      snapshot?.bootstrapping]);
    if (detailKey === key) return;
    const samePanel = currentPanel?.panel_key === panel?.panel_key;
    detailKey = key;
    const scroll = samePanel ? hero.scrollTop : 0;
    if (!panel) {
      replace(detail, element('p', !snapshot || snapshot.bootstrapping ? 'Waiting for fleet data…' :
        (tv ? (isPinned() && focus.panelKey !== null ? 'Pinned panel unavailable' : 'No active panels in the spotlight') :
          (selected !== null ? 'Selected panel unavailable' : 'Select a panel to inspect')), 'muted'));
      return;
    }
    const heading = element('h3', preview(label(panel), clipped ? 96 : 200));
    heading.title = label(panel);
    const meta = [panel.host_id, states[panel.effective_state], panel.stale && 'Stale',
      panel.meta?.persona, panel.meta?.model].filter(Boolean).join(' · ');
    const content = [heading, element('p', meta, 'muted')];
    const callouts = { blocked: 'Waiting for input', error: 'Agent run failed', unattended: 'Claimed plan steps need attention' };
    const callout = callouts[panel.effective_state];
    if (callout) content.push(element('p', panel.message && panel.message !== callout ?
      `${callout} · ${preview(panel.message, clipped ? 104 : 300)}` : callout, 'callout'));
    const intent = panel.detail?.intent;
    if (typeof intent === 'string' && intent) {
      const shown = preview(intent, clipped ? 128 : 384);
      content.push(element('p', `Intent · ${shown}`));
      if (shown !== intent) content.push(element('p', '+1 omitted (intent continuation)', 'muted'));
    }
    if (panel.plan && tv) content.push(planContent(panel.plan, clipped ? 1 : Infinity));
    const tools = [...records(panel.detail?.in_flight).map(({ name }) => `${name} (running)`),
      ...records(panel.detail?.tools).map(({ name, is_error, err }) => `${name}${is_error || err ? ' (error)' : ''}`)];
    if (tools.length) {
      const limit = clipped ? 2 : tools.length;
      const list = element('ul');
      tools.slice(0, limit).forEach((name) => list.append(element('li', preview(name, clipped ? 48 : 72))));
      content.push(element('h4', 'Recent tools'), list);
      if (tools.length > limit) content.push(element('p', `+${tools.length - limit} omitted`, 'muted'));
    }
    if (!tv && panel.nunc) {
      const list = element('ul');
      records(panel.nunc.slots).forEach(({ id, head }) => list.append(element('li', `${id} · ${head}`)));
      content.push(element('h4', 'Nunc memory'), list);
      if (panel.nunc.omitted > 0) content.push(element('p', `+${panel.nunc.omitted} omitted`, 'muted'));
    }
    if (panel.detail_omitted) content.push(element('p', 'Detail omitted from this update', 'muted'));
    replace(detail, ...content);
    hero.scrollTop = scroll;
  }

  function renderHosts(hosts) {
    const container = get('hosts');
    charts.length = 0;
    if (!hosts.length) {
      replace(container, element('p', 'Host telemetry unavailable', 'muted'));
      return;
    }
    const ranked = tv ? hosts.slice().sort((a, b) => Number(b.reachable) - Number(a.reachable) ||
      (b.sys?.cpu_pct ?? -1) - (a.sys?.cpu_pct ?? -1) || a.host_id.localeCompare(b.host_id)).slice(0, 3) : hosts;
    const legend = element('span', undefined, 'badge');
    legend.append(element('span', 'CPU', 'cpu'), document.createTextNode(' / '), element('span', 'RAM', 'ram'));
    const heading = element('div', undefined, 'section-head');
    heading.append(element('h2', 'Hosts · 15m'), legend);
    const list = element('div', undefined, 'host-list');
    for (const host of ranked) {
      const series = host.history ?? [];
      const eco = host.eco === true;
      const liveData = Number.isFinite(host.sys?.cpu_pct) || Number.isFinite(host.sys?.mem_pct);
      const state = snapshot.bootstrapping ? 'Warming up' : !streamLive() || !host.reachable ? 'Offline' :
        host.complete_inventory !== true ? 'Stale' : eco ? 'eco' :
          !liveData ? (series.some(Boolean) ? 'Stale' : 'Warming up') : 'Live';
      const hostCard = element('article', undefined, 'host');
      const heading = element('h3', host.host_id, 'host-name');
      heading.title = host.host_id;
      const canvas = element('canvas', `${host.host_id} CPU and RAM history`);
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', `${host.host_id}: CPU and RAM over 15 minutes. ${state}`);
      hostCard.append(heading, element('p', state, 'badge'), canvas);
      list.append(hostCard);
      charts.push({ canvas, series });
    }
    replace(container, heading, list);
    drawCharts();
  }

  function drawCharts() {
    charts.forEach(({ canvas, series }) => paintHistory(canvas, series));
  }

  function drawSprite() {
    if (sprite.hidden) return;
    const frame = motion.matches || root.classList.contains('gallery-dim') || !streamLive() ? 0 : Math.floor(now() / 1000) % 2;
    paintSprite(sprite, spriteCache, currentPanel, frame, personaArchetype, isUrgentState);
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
      drawSprite();
    }
    if (!plan.hidden) replace(plan, panel?.plan ? planContent(panel.plan, Infinity) :
      element('p', 'No plan available for the selected panel', 'muted'));
    if (tv && !showCito && citoKey !== undefined) {
      replace(cito);
      citoKey = undefined;
    } else if (!cito.hidden) {
      const degraded = !streamLive() || snapshot?.stale === true;
      const nextKey = showCito ? JSON.stringify([model, degraded, motion.matches]) : null;
      if (citoKey !== nextKey) {
        if (showCito) renderCito(cito, model, degraded, motion.matches);
        else replace(cito, element('p', 'No Cito activity available', 'muted'));
        citoKey = nextKey;
      }
    }
    if (!hosts.hidden && (repaint || !charts.length)) renderHosts(snapshot?.hosts ?? []);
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
    if (repaint || (tv && (focus.mode !== before.mode || focus.panelKey !== before.panelKey))) {
      const panels = snapshot?.panels ?? [];
      if (!tv && selected === null) selected = panels.find((panel) => panel.focused)?.panel_key ?? panels[0]?.panel_key ?? null;
      renderRoster(panels);
      renderViews(panels, repaint);
      const status = streamLive() ? (snapshot.bootstrapping ? 'Warming up…' : snapshot.stale ? 'Stale inventory' : 'Live') : connection;
      setText(get('connection'), `${status}${snapshot?.frame_truncated ? ' · Update truncated' : ''}`);
    }
    if (dimChanged) { drawCharts(); drawSprite(); }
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
    const items = [get('pause'), get('idle'), ...cards.children, get('previous'), get('next'), hero]
      .filter((node) => node.getClientRects().length && node.tabIndex >= 0 && node.getAttribute('aria-disabled') !== 'true');
    if (!items.includes(focused) && focused !== get('previous') && focused !== get('next')) {
      (cardNodes.get(focus.panelKey) ?? cards.firstElementChild ?? get('pause')).focus();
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

  get('filter').onchange = () => refresh();
  for (const button of views) button.onclick = () => changeView(button.dataset.view);
  if (tv) {
    get('filter-control').hidden = true;
    get('focus-mode').hidden = get('pause').hidden = false;
    get('pause').onclick = () => refresh({ type: 'pause' });
    get('idle').onclick = () => { idle = !idle; page = 0; refresh({ type: 'pin' }); };
    get('previous').onclick = () => changePage(-1);
    get('next').onclick = () => changePage(1);
    document.addEventListener('keydown', (event) => {
      if (isBackKey(event)) {
        if (refresh({ type: 'back' })) {
          event.preventDefault();
          if (document.activeElement === hero) get('pause').focus();
        }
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
      if (!event.target.closest('button')) refresh({ type: 'pin' });
    });
    document.addEventListener('pointerdown', () => refresh({ type: 'activity' }, false), { passive: true });
    hero.addEventListener('wheel', () => refresh({ type: 'activity' }, false), { passive: true });
  }
  window.addEventListener('resize', drawCharts);
  motion.addEventListener('change', () => refresh());
  setInterval(() => { if (!document.hidden && !get('inspect').hidden) drawSprite(); }, 1000);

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
