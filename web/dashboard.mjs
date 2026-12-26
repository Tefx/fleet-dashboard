// One selection shared by the desktop inspector and the phone's Inspect view.
// Navigation retains stable session keys, never stale telemetry objects.
export function createDashboard({
  root,
  params,
  ui,
  focus,
  widgets,
  graph,
  markdown,
  planTools,
  model,
  theme,
  avatar,
  roleName,
  recentFor,
  elapsed,
  feed,
  navigate,
  setGroup,
  insights,
  overview,
  board,
  network,
  plans,
  workbench,
  stability,
  artwork,
  desktop,
}) {
  const {
    el,
    div,
    sp,
    ico,
    b,
    label,
    iconBtn,
    press,
    fill,
    bar,
    time,
    ago,
    dur,
    k,
    money,
    pct,
    urgent,
    status,
    groupNames,
    filters,
    shortStatus,
    branch,
    indicator,
    runCount,
    memoryCount,
    readable,
    countWord,
    phaseTotals,
    auxFocus,
    restoreFocusIn,
  } = ui;
  const { phaseHorizon, phaseInProgress } = planTools;
  const { sessionKey } = model;
  const stage = stability.createStageStability({ key: sessionKey });
  const layout = desktop.createDesktopLayout();
  const desktopCapacity = () => desktop.desktopCapacity(innerWidth, innerHeight);
  let layoutChoice = params.get('layout');
  try {
    if (layoutChoice == null) layoutChoice = localStorage.getItem('fleet.web.layout');
  } catch {}
  if (!Object.prototype.hasOwnProperty.call(desktop.layouts, layoutChoice)) layoutChoice = 'auto';
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const prose = (t) => markdown.renderMarkdownInline(String(t || ''));
  const role = (p) => roleName(p.meta.persona);
  const overlays = Object.create(null),
    backStack = [];
  const state = {
    snapshot: { panels: [], hosts: [], events: [], summary: {}, cito: {} },
    panels: [],
    cito: {},
    connection: {},
    selected: null,
    narrow: innerWidth < 1024,
    view: params.get('view') || 'overview',
    expanded: false,
    previewKey: null,
    layout: 'workshop',
    sorting: null,
    route: null,
    unreadOnly: false,
    onlyPlan: false,
    totals: false,
    lockedProject: false,
    focusedStep: '',
    openedSteps: true,
    windowMinutes: params.get('minutes') === '5' ? 5 : 15,
    group: Object.prototype.hasOwnProperty.call(groupNames, params.get('group'))
      ? params.get('group')
      : 'persona',
    mobileFilters: false,
    searching: false,
    host: '',
    q: '',
    filter: 'all',
    shelf: false,
    collapsed: true,
  };
  const html = document.documentElement;
  let themeChoice = html.dataset.webTheme || theme,
    dark = theme === 'dark',
    pinKey = '',
    hasUserSelection = false,
    initialView = true,
    notice = '';
  const bind = (p) => graph.normalizePanelBindings(state.cito, p.panel_key);
  let unread = new Map();
  function nUnread(p) {
    if (!unread.has(p.panel_key)) unread.set(p.panel_key, bind(p).reduce((sum, row) => sum + (row.unread_count || 0), 0));
    return unread.get(p.panel_key);
  }
  // One index for the roster, project picker, inspector and keyboard navigation.
  // Keep raw panel keys intact for the producer's history and receipt traces.
  let projects = [];
  const associations = new Map();
  const projectOf = (p) => associations.get(p);
  const planKey = (p) => projectOf(p)?.key || '';
  const samePlan = (a, b) => !!projectOf(a) && projectOf(a) === projectOf(b);
  const observers = (p) => projectOf(p)?.observers || [];
  const reportedPlans = () => projects.map((row) => row.panel);
  function firstPlan() {
    const active = projects.filter((row) => row.owner && !row.panel.stale && !row.plan.complete);
    return (
      active.find((row) => row.owner === state.selected) ||
      active.find((row) => urgent(row.owner)) ||
      active.find((row) => row.owner.focused) ||
      active[0] ||
      projects.find((row) => row.owner) ||
      projects[0]
    )?.panel;
  }
  const byKey = (key) => projects.find((row) => row.key === key)?.panel;
  const tracked = () => byKey(pinKey) || firstPlan();
  const planActivity = (p) =>
    planTools.planActivity(
      state.snapshot,
      p,
      state.snapshot.generated_at_ms + elapsed() * 1000,
      state.windowMinutes,
    );
  const increment = (p) => planTools.progressCount(planActivity(p));
  const freeze = () => feed.pause(!state.connection.paused);
  function isNight() {
    const hour = new Date().getHours();
    return themeChoice === 'dark' || themeChoice === 'auto' && (hour < 7 || hour >= 19);
  }
  function useTheme(choice) {
    themeChoice = choice;
    html.dataset.webTheme = choice;
    dark = isNight();
    try {
      localStorage.setItem('fleet.theme', choice);
    } catch {}
    if (params.has('theme')) {
      const url = new URL(location.href);
      url.searchParams.delete('theme');
      params.delete('theme');
      window.history.replaceState(window.history.state, '', url.href);
    }
    rerender();
  }
  const toggleTheme = () => useTheme(dark ? 'light' : 'dark');
  function emptyState() {
    if (state.connection.authRequired) return 'Access denied. Open the authorized dashboard URL.';
    if (state.snapshot.omitted_sections?.includes('inventory')) return 'Inventory omitted from this update.';
    if (!state.snapshot.v || state.snapshot.bootstrapping)
      return state.connection.lost ? 'Waiting for the hub to reconnect…' : 'Waiting for fleet data…';
    if (!state.snapshot.summary.complete_inventory) return 'Inventory is incomplete. Waiting for hosts.';
    return 'No sessions reported.';
  }
  function ageTag(seconds, cls = 'mono small muted', full = false) {
    if (!Number.isFinite(seconds)) return sp(cls, '—');
    const t = sp(cls, full ? dur(seconds + elapsed()) : ago(seconds + elapsed()));
    t.dataset.sec = seconds;
    t.dataset.duration = full ? '1' : '0';
    return t;
  }
  function locationOf(p) {
    return [
      p.host_id,
      p.session_label,
      p.window_index != null ? '#' + p.window_index : p.window_label || p.block_id,
    ]
      .filter(Boolean)
      .join(' / ');
  }

  function ticket(p) {
    const location = locationOf(p);
    const copy = iconBtn(
      'Copy',
      'Copy Rex location',
      async () => {
        try {
          await navigator.clipboard.writeText(location);
          if (!copy.isConnected) return;
          fill(copy, ico('Check', 15));
          copy.title = 'Copied';
          copy.parentElement.querySelector('.rex-label').textContent = 'Copied';
          setTimeout(() => {
            fill(copy, ico('Copy', 16));
            copy.title = 'Copy Rex location';
            if (copy.parentElement)
              copy.parentElement.querySelector('.rex-label').textContent = 'Reply in Rex';
          }, 1800);
        } catch {
          if (!copy.isConnected) return;
          const text = copy.parentElement.querySelector('.location'),
            sel = window.getSelection();
          sel.removeAllRanges();
          const r = document.createRange();
          r.selectNodeContents(text);
          sel.addRange(r);
          copy.parentElement.querySelector('.rex-label').textContent = 'Copy selection';
        }
      },
      'copy',
    );
    return div(
      'question decision',
      div(
        'flex question-cap',
        ico('MessageCircleQuestion', 17),
        state.connection.lost || p.stale ? 'Last reported question' : 'Waiting for your input',
        ageTag(p.age_sec, 'mono small', true),
      ),
      sp('ask', prose(p.message || p.meta.blocked_kind || 'Input requested')),
      div(
        'rex flex',
        ico('SquareTerminal', 15),
        sp('rex-label', state.connection.lost || p.stale ? 'Last location' : 'Reply in Rex'),
        sp('location mono', location),
        state.connection.lost || p.stale ? null : copy,
      ),
    );
  }
  function chooser(name, icon, items, value, onChange) {
    const sel = el('select', '');
    sel.setAttribute('aria-label', name);
    const options = Array.isArray(items) ? items : Object.entries(items);
    options.forEach(([v, txt]) => {
      const o = el('option', '', txt);
      o.value = v;
      o.selected = v === value;
      sel.append(o);
    });
    sel.onchange = () => {
      if (onChange(sel.value) === true) return;
      roster.scrollTop = 0;
      rerender();
      const target = toolbar.querySelector('[aria-label="' + name + '"]');
      if (target) target.focus({ preventScroll: true });
    };
    const n = el(
      'label',
      'chooser' + (value !== options[0]?.[0] ? ' filtered' : ''),
      ico(icon, 15),
      sp('limit', options.find(([key]) => key === value)?.[1]),
      ico('ChevronDown', 14),
      sel,
    );
    n.title = name;
    return n;
  }
  function matches() {
    const query = state.q.toLowerCase().trim();
    return state.panels.filter((p) => {
      const s = p.display_state;
      const f =
        state.filter === 'all' ||
        state.filter === s ||
        (state.filter === 'wait' && s.includes('wait')) ||
        (state.filter === 'urgent' && urgent(p)) ||
        (state.filter === 'active' && s !== 'idle') ||
        (state.filter === 'children' && runCount(p)) ||
        (state.filter === 'reminders' && p.meta.rem) ||
        (state.filter === 'memory' && memoryCount(p)) ||
        (state.filter === 'plans' && (state.view === 'overview' ? projectOf(p)?.owner === p : p.plan));
      if (!f || (state.host && p.host_id !== state.host)) return false;
      if (!query) return true;
      const project = projectOf(p);
      return [
        p.callsign,
        role(p),
        p.meta.persona,
        p.host_id,
        p.repo_name,
        project?.name,
        project?.owner?.callsign,
        project?.plan.active?.id,
        project?.plan.active?.name,
        ...(project?.parallel || []).flatMap((t) => [t.id, t.name]),
        p.meta.branch,
        p.message,
        p.session_label,
      ]
        .join(' ')
        .toLowerCase()
        .includes(query);
    });
  }
  const reserve = (p) =>
    Number.isFinite(p.age_sec) &&
    p.display_state === 'idle' &&
    p.age_sec - (p.state === 'done' ? 300 : 0) > 900 &&
    !p.stale &&
    !p.meta.rem &&
    !nUnread(p) &&
    !state.snapshot.omitted_sections?.includes('cito') &&
    !focus.isCitoUncertain(state.cito) &&
    !state.connection.lost;
  function disclosure(name, ic, cap, extra, kids, open = false) {
    const d = el(
      'details',
      'disclosure',
      el('summary', 'flex', ico(ic, 16, 'muted'), sp('sub', cap), extra, ico('ChevronDown', 15, 'dim caret')),
      kids,
    );
    const key = JSON.stringify([sessionKey(state.selected), name]);
    d.open = overlays[key] ?? open;
    d.ontoggle = () => {
      if (d.isConnected) overlays[key] = d.open;
    };
    return d;
  }
  function runtimeInfo(p) {
    const m = p.meta,
      d = p.detail,
      u = d.usage,
      git = d.git,
      info = div('resources');
    const spec = (name, value, meter) =>
      sp('metric stack', sp('muted small', name), sp('flex', el('strong', 'value', value), meter));
    const numbers = div(
      'vital-section',
      div(
        'vitals',
        spec('Context', pct(m.ctx), bar(m.ctx, m.ctx >= 65 ? 'warm' : '')),
        spec('Cache', pct(m.cache), bar(m.cache, 'green')),
        spec('Turns', u.turns ?? '—'),
        spec('Cost', money(m.cost)),
      ),
    );
    const usage = [
      ['Context', k(u.ctx_tok) + ' / ' + k(u.win_tok)],
      ['Input', k(u.in_tok)],
      ['Output', k(u.out_tok)],
      ['Cached', k(u.cache_tok)],
    ];
    const diff =
      git.dirty || git.ins || git.del
        ? sp(
            'flex diff',
            sp('muted', (git.dirty ?? '—') + ' files'),
            sp('good', '+' + (git.ins ?? '—')),
            sp('red', '−' + (git.del ?? '—')),
            git.ins + git.del > 0 ? bar((git.ins / (git.ins + git.del)) * 100, 'diffmeter') : null,
          )
        : git.dirty === 0 && git.ins === 0 && git.del === 0
          ? sp('flex good gap', ico('Check', 15), 'Clean')
          : sp('muted', 'Unknown');
    const meta = sp(
      'flex gap',
      sp('muted small token-cap', k(u.ctx_tok) + ' / ' + (m.win || k(u.win_tok))),
      diff,
    );
    const trail = d.in_flight.concat(d.tools);
    const tools = trail.length
      ? disclosure(
          'tools',
          'SquareTerminal',
          'Tool history',
          sp('muted small', trail.length),
          div(
            'inner',
            trail.map((x) =>
              div(
                'line tool gap',
                sp('mono', x.name || 'Tool'),
                sp('fill truncate muted', prose(x.summary)),
                sp(
                  'small mono ' + (x.err || x.is_error ? 'red' : 'muted'),
                  x.ms != null
                    ? x.ms >= 1000
                      ? (x.ms / 1000).toFixed(1) + ' s'
                      : x.ms + ' ms'
                    : Number.isFinite(x.elapsed_ms)
                      ? ageTag(Math.floor(x.elapsed_ms / 1000), 'good')
                      : '—',
                ),
              ),
            ),
          ),
        )
      : null;
    const usageEl = disclosure(
      'usage',
      'ChartNoAxesColumn',
      'Tokens & Git',
      meta,
      div(
        'inner stack',
        div(
          'specs',
          usage.map(([lbl, x]) => div('stack', sp('small muted', lbl), sp('mono', x))),
        ),
        sp('muted mono small', (git.wt ? 'Worktree · ' : '') + (p.cwd || 'Directory unavailable')),
      ),
    );
    const links = bind(p);
    const bindings = links.length
      ? disclosure(
          'peers',
          'Network',
          'Cito bindings',
          sp('muted small', links.length),
          div(
            'inner',
            links.map((l) =>
              div(
                'line gap',
                sp('mono', [l.hub, l.public_id || l.listener_id].filter(Boolean).join(' / ')),
                b(
                  'link',
                  () => {
                    openCito(
                      state.cito.actors.find(
                        (a) => a.panel_key === p.panel_key && (!l.hub || a.hub === l.hub),
                      )?.id || null,
                    );
                  },
                  (l.unread_count ?? '—') + ' unread',
                ),
              ),
            ),
          ),
        )
      : null;
    [numbers, usageEl, tools, bindings].forEach((item) => {
      if (item) info.append(item);
    });
    return info;
  }
  let painting = false;
  function paint() {
    if (painting) return;
    painting = true;
    requestAnimationFrame(() => {
      painting = false;
      if (onStage()) desktopStage.draw();
      root.querySelectorAll('canvas.spark').forEach(spark);
      root.querySelectorAll('.fleet-network').forEach((n) => n.draw());
    });
  }

  function runRow(x, p, index) {
    const id = JSON.stringify([sessionKey(p), 'run', x.id || [x.persona, index]]);
    const act = x.active_tool || (x.thinking ? 'Thinking' : readable(x.status));
    const props = [
      ['Run', x.id],
      ['Persona', x.persona],
      ['Status', readable(x.status)],
      ['Phase', x.phase],
      ['Tool', x.active_tool],
      ['Thinking', x.thinking == null ? null : x.thinking ? 'Yes' : 'No'],
      ['Tool calls', x.tool_call_count],
      ['Model', x.model],
      ['Reasoning', x.thinking_level],
      ['Started', x.started_at && time(x.started_at)],
      ['Updated', x.updated_at && time(x.updated_at)],
    ];
    const row = el(
      'details',
      'run',
      el(
        'summary',
        'run-line flex',
        avatar(x, 'child'),
        sp('run-name', roleName(x.persona)),
        sp('muted mono run-phase', x.phase || x.id),
        sp('run-tool flex', ico(x.thinking ? 'Brain' : 'Terminal', 14), act),
        x.age_s != null ? ageTag(x.age_s, 'mono muted', true) : null,
        ico('ChevronDown', 14, 'muted caret'),
      ),
      div(
        'run-info',
        props
          .filter(([, v]) => v != null && v !== '')
          .map(([k, v]) => div('spec-pair', sp('muted small', k), sp('mono', v))),
      ),
    );
    row.open = Boolean(overlays[id]);
    row.ontoggle = () => {
      if (row.isConnected) overlays[id] = row.open;
    };
    return row;
  }
  function appendSessions(node, p) {
    const runs = p.detail.subagents || p.subagents || [],
      n = runCount(p),
      r = p.meta.rem;
    const head = memoryCount(p),
      slots = p.nunc?.slots || [],
      unseen = Math.max(p.nunc?.omitted || 0, head - slots.length);
    const box = div('session-data');
    if (
      n ||
      r ||
      p.display_state === 'sub_wait' ||
      p.display_state === 'rem_wait' ||
      p.display_state === 'unattended'
    ) {
      const summary = sp(
        'runtime-counts flex',
        sp('muted small', n + ' active'),
        r != null ? sp('muted flex small', ico('Bell', 13), countWord(r, 'reminder')) : null,
      );
      const contents = div(
        'session-items',
        runs.map((x, i) => runRow(x, p, i)),
        n > runs.length
          ? div('cut-info small muted', countWord(n - runs.length, 'run') + ' without details')
          : null,
        p.display_state === 'unattended'
          ? div('cut-info amber small', 'No active subagents or reminders on this orchestrator.')
          : !n && r
            ? div('cut-info small muted', 'Only the reminder count was reported.')
            : null,
      );
      const sub = disclosure('larva', 'Workflow', 'Larva', summary, contents, true);
      sub.classList.add('larva-section');
      box.append(sub);
    }
    if (head || slots.length || p.nunc) {
      const badge = p.meta.nunc && /^[↻!]/.test(p.meta.nunc) ? p.meta.nunc + ' · ' : '';
      const items = div(
        'session-items',
        slots.map((x) => div('slot-row', sp('mono', x.id), sp('', prose(x.head)))),
        !slots.length
          ? div(
              'cut-info muted small',
              state.snapshot.omitted_sections?.includes('nunc')
                ? 'Memory omitted from snapshot'
                : 'Slot headers unavailable',
            )
          : unseen
            ? div('cut-info muted small', countWord(unseen, 'header') + ' omitted')
            : null,
      );
      const notes = disclosure(
        'nunc',
        'NotebookText',
        'Nunc',
        sp('muted small', badge + (head ? countWord(head, 'memory slot') : 'Memory')),
        items,
        true,
      );
      notes.classList.add('nunc-section');
      box.append(notes);
    }
    if (!p.nunc && state.snapshot.omitted_sections?.includes('nunc') && !head)
      box.append(div('note muted', 'Nunc memory omitted from this update.'));
    if (box.children.length) node.append(box);
  }

  const views = {
    overview: ['Overview', 'Home'],
    plan: ['Vectl', 'ListTree'],
    stage: ['Agents', 'UsersRound'],
    inspect: ['Inspect', 'ScanEye'],
    cito: ['Cito', 'MessagesSquare'],
    hosts: ['Hosts', 'Server'],
    pulse: ['Pulse', 'Activity'],
  };
  if (!Object.prototype.hasOwnProperty.call(views, state.view)) state.view = 'overview';
  const appbar = el('header', 'appbar'),
    main = el('main', 'workspace'),
    nav = el('nav', 'topnav'),
    rail = el('aside', 'rail'),
    toolbar = div('toolbar'),
    roster = div('roster'),
    idle = div('ov-idle flex'),
    dock = div('dock'),
    center = el('section', 'center'),
    detail = div('detail'),
    mesh = div('mesh'),
    side = el('aside', 'side'),
    loads = el('section', 'ov-hosts'),
    foot = el('footer', 'foot'),
    bottom = el('nav', 'bottom');
  root.append(appbar, main, foot, bottom);
  main.append(rail, center, side, loads);
  loads.setAttribute('aria-label', 'Host load');
  idle.setAttribute('role', 'group');
  idle.setAttribute('aria-label', 'Idle agents');
  rail.append(toolbar, roster, idle, dock);
  center.append(detail, mesh);
  for (const [n, name] of [
    [nav, 'Views'],
    [rail, 'Agents'],
    [center, 'Workspace'],
    [side, 'Inspector'],
    [bottom, 'Views'],
    [roster, 'Agent roster'],
  ])
    n.setAttribute('aria-label', name);
  roster.tabIndex = side.tabIndex = detail.tabIndex = 0;
  const desktopStage = desktop.createDesktopStage({
    roster, ui, network, artwork, syncChildren: overview.syncChildren,
    sort(key) {
      const previous = state.sorting;
      state.sorting = previous?.key === key
        ? previous.direction === 1 ? { key, direction: -1 } : null
        : { key, direction: 1 };
      renderRoster();
    },
  });
  const pos = new Map(),
    detailKey = () => state.view + (state.view === 'plan' ? pinKey : '');
  function show(next) {
    pos.set(detailKey(), detail.scrollTop);
    if (next !== 'pulse') state.onlyPlan = false;
    if (next !== 'cito') {
      state.route = null;
      state.unreadOnly = false;
    }
    if (next === 'inspect' && !state.narrow) next = 'plan';
    state.expanded = false;
    state.previewKey = null;
    state.view = next;
    rerender();
    detail.scrollTop = pos.get(detailKey()) || 0;
  }

  function closeExtra() {
    const extra = appbar.querySelector('.phone-extra');
    if (!extra) return;
    extra.hidden = true;
    appbar.querySelector('[aria-label="More options"]')?.setAttribute('aria-expanded', 'false');
  }
  document.addEventListener('pointerdown', (e) => {
    if (!e.target.closest('.phone-extra,[aria-label="More options"]')) closeExtra();
  });
  document.addEventListener('focusin', (e) => {
    if (!e.target.closest('.phone-extra,[aria-label="More options"]')) closeExtra();
  });

  const groupingInfo = {
    persona: ['UsersRound', 'Agents with the same role'],
    urgency: ['CircleAlert', 'Attention, work and wait states'],
    session: ['PanelsTopLeft', 'Sessions on each host'],
    host: ['Server', 'Agents on each machine'],
    mission: ['FolderGit2', 'Same checkout on the same host'],
    priority: ['List', 'All agents in priority order'],
  };
  const folds = new Set();
  const foldKey = (p) => board.groupId(p, state.group);
  const folded = (id) => !state.q.trim() && folds.has(id);
  const directoryVisible = () => state.view === 'stage' && !state.narrow;
  function restingPanel(p) {
    const project = projectOf(p);
    const owner = project?.owner === p;
    return stage.shouldRest(p, !(owner && project.recent.length) && board.isResting(p, nUnread(p), owner));
  }
  function canRest() {
    return !state.connection.lost && !state.snapshot.omitted_sections?.includes('cito') &&
      !focus.isCitoUncertain(state.cito);
  }
  function stageRest(rows) {
    if (
      (!onStage() && !(state.narrow && state.view === 'overview')) ||
      state.q.trim() ||
      state.filter !== 'all' ||
      !canRest()
    )
      return [];
    const resting = rows.filter(restingPanel);
    return resting.length < rows.length ? resting : [];
  }
  function partition(rows, arrange = true) {
    const rest = state.view === 'overview' ? stageRest(rows) : rows.filter(reserve);
    const offstage = new Set(rest);
    let out = board.groupPanels(
      rows.filter((p) => !offstage.has(p)),
      state.group,
      roleName,
      state.snapshot.hosts,
    );
    if (arrange) out = stage.order(out, {
      scope: JSON.stringify([state.group, state.q, state.host, state.filter]),
      arrange: state.group === 'persona' && onStage()
        ? (panels) => board.workshopOrder(panels, state.cito, projects, desktopCapacity().seats)
        : undefined,
    });
    if (!rest.length || state.view !== 'overview') return [out, rest];
    const resting = board.groupPanels(rest, state.group, roleName, state.snapshot.hosts).flatMap(([, members]) => members);
    if (onStage()) return [out, resting];
    // A phone has no separate floor. Keep all actions on the rows, below
    // the busy groups and above the network, with a single fold control.
    out.push(['At rest', resting, 'resting']);
    return [out, []];
  }
  function foldHeading(name, ls, id, inList = false) {
    const closed = folded(id),
      flag = ls.filter(urgent).length;
    const lead = state.group === 'mission' && state.view !== 'overview' &&
      ls.find((p) => projectOf(p)?.owner === p && projectCue(projectOf(p)));
    const meta = lead
      ? projectCue(projectOf(lead), ' · ')
      : closed && flag
        ? flag + ' urgent'
        : closed && ls.includes(state.selected)
          ? state.selected.callsign
          : '';
    const head = b(
      'group-line line',
      () => {
        if (state.q.trim()) return;
        if (closed) folds.delete(id);
        else folds.add(id);
        renderRoster();
        if (state.view === 'stage' && !state.narrow) renderMain();
        const region = inList ? detail : roster;
        [...region.querySelectorAll('.group-line,.ov-fold')]
          .find((h) => h.dataset.groupId === id)
          ?.focus({ preventScroll: true });
      },
      sp(
        'flex group-name',
        ico(closed ? 'ChevronRight' : 'ChevronDown', 13),
        sp('truncate', name),
        sp('group-count', ls.length),
      ),
      sp('rule'),
      meta ? sp('group-meta ' + (closed && flag ? 'amber' : 'accent'), meta) : null,
    );
    head.dataset.groupId = id;
    head.setAttribute('aria-expanded', String(!closed));
    head.disabled = !!state.q.trim();
    head.title = [name, countWord(ls.length, 'agent'), lead && (projectOf(lead).plan.active?.name || meta)]
      .filter(Boolean).join(' · ');
    return head;
  }
  function groupPicker() {
    const opener = label(
      b(
        'group-button flex',
        () => toggleGroupMenu(),
        ico('Layers', 14),
        sp(
          'truncate',
          state.group === 'mission'
            ? 'Mission'
            : state.group === 'priority'
              ? 'Flat list'
              : groupNames[state.group],
        ),
        ico('ChevronDown', 13),
      ),
      'Group by ' + groupNames[state.group] + ' (G)',
    );
    opener.setAttribute('aria-expanded', 'false');
    opener.setAttribute('aria-haspopup', 'menu');
    opener.setAttribute('aria-controls', 'group-picker');
    const menu = div('group-menu');
    menu.id = 'group-picker';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', 'Group agents by');
    menu.hidden = true;
    menu.append(div('line group-caption', 'Group by', el('kbd', '', 'G')));
    for (const [id, [icon, desc]] of Object.entries(groupingInfo)) {
      const current = state.group === id;
      const option = b(
        'group-choice flex',
        () => useGroup(id),
        ico(icon, 17),
        sp('group-copy', sp('option-title', groupNames[id]), sp('option-sub', desc)),
        current ? ico('Check', 16) : null,
      );
      option.setAttribute('role', 'menuitemradio');
      option.setAttribute('aria-checked', String(current));
      option.setAttribute('aria-label', groupNames[id]);
      option.tabIndex = -1;
      option.dataset.mode = id;
      menu.append(option);
    }
    const holder = div('group-holder', opener, menu);
    holder.onfocusout = (e) => {
      if (e.relatedTarget && !holder.contains(e.relatedTarget)) toggleGroupMenu(false, false);
    };
    return holder;
  }
  function toggleGroupMenu(state, focus = true) {
    const menu = toolbar.querySelector('.group-menu'),
      button = toolbar.querySelector('.group-button');
    if (!menu) return;
    const open = state ?? menu.hidden;
    menu.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    if (focus) (open ? menu.querySelector('[aria-checked=true]') : button)?.focus({ preventScroll: true });
  }
  function useGroup(next) {
    state.group = next;
    setGroup(next);
    if (state.selected) {
      folds.delete(foldKey(state.selected));
      if (state.narrow && stageRest(matches()).includes(state.selected)) folds.delete('resting');
    }
    roster.scrollTop = 0;
    rerender();
    if (directoryVisible()) detail.scrollTop = 0;
    toolbar.querySelector('.group-button')?.focus({ preventScroll: true });
    roster.querySelector('[data-idx][aria-pressed=true]')?.scrollIntoView({ block: 'nearest' });
    if (state.view === 'stage' && !state.narrow)
      detail.querySelector('.dir-row[aria-pressed=true]')?.scrollIntoView({ block: 'nearest' });
  }
  document.addEventListener('pointerdown', (e) => {
    if (!e.target.closest('.group-holder')) toggleGroupMenu(false, false);
  });
  function groupKeys(e) {
    const menu = toolbar.querySelector('.group-menu'),
      key = e.key;
    if (!menu || rail.hidden || e.ctrlKey || e.altKey || e.metaKey || /INPUT|SELECT/.test(e.target.tagName))
      return false;
    if (key.toLowerCase() === 'g') {
      e.preventDefault();
      toggleGroupMenu();
      return true;
    }
    if (menu.hidden) return false;
    if (key === 'Tab') {
      toggleGroupMenu(false);
      return true;
    }
    if (key === 'Escape') {
      e.preventDefault();
      toggleGroupMenu(false);
      return true;
    }
    if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key)) {
      e.preventDefault();
      const choices = [...menu.querySelectorAll('button')],
        at = choices.indexOf(document.activeElement);
      choices[
        key === 'Home'
          ? 0
          : key === 'End'
            ? choices.length - 1
            : (at + (key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length
      ].focus();
    }
    return true;
  }

  const navigationKeys = [
    'view',
    'expanded',
    'previewKey',
    'focusedStep',
    'lockedProject',
    'filter',
    'host',
    'q',
    'searching',
    'onlyPlan',
    'openedSteps',
    'route',
    'unreadOnly',
    'shelf',
  ];
  function remember() {
    const values = Object.fromEntries(navigationKeys.map((k) => [k, state[k]]));
    backStack.push({
      ...values,
      key: sessionKey(state.selected),
      pinKey,
      top: detail.scrollTop,
      r: roster.scrollTop,
      s: side.scrollTop,
    });
    if (backStack.length > 14) backStack.shift();
  }
  function back() {
    const old = backStack.pop();
    if (!old) {
      if (state.view !== 'plan') show('overview');
      else if (state.focusedStep) {
        state.focusedStep = '';
        rerender();
      }
      return;
    }
    for (const key of navigationKeys) state[key] = old[key];
    state.selected = state.panels.find((p) => sessionKey(p) === old.key) || state.selected;
    pinKey = old.pinKey;
    if (!state.narrow && state.view === 'inspect') state.view = 'plan';
    rerender();
    side.scrollTop = old.s;
    roster.scrollTop = old.r;
    detail.scrollTop = old.top;
    if (state.view === 'stage')
      restoreFocusIn(state.narrow ? roster : detail, '[aria-pressed=true][data-idx]');
    else if (state.view === 'inspect') side.focus({ preventScroll: true });
    else if (state.view === 'overview') restoreFocusIn(roster, '[data-idx][aria-pressed=true]');
    else detail.focus({ preventScroll: true });
  }

  function forward(to, p) {
    remember();
    if (p) {
      state.selected = p;
      if (p.plan && to === 'plan') pinKey = planKey(p);
    }
    show(to);
    detail.scrollTop = 0;
  }
  function progressPulse() {
    remember();
    state.onlyPlan = true;
    show('pulse');
    detail.scrollTop = 0;
  }
  function openCito(next = null, only = false) {
    remember();
    state.route = next;
    state.unreadOnly = only;
    show('cito');
    detail.scrollTop = 0;
  }
  function goProject(p) {
    if (!p) return;
    p = projectOf(p)?.panel || p;
    hasUserSelection = true;
    notice = '';
    if (state.view !== 'plan') remember();
    pinKey = planKey(p);
    state.selected = p;
    state.focusedStep = '';
    state.openedSteps = true;
    show('plan');
    side.scrollTop = detail.scrollTop = 0;
  }
  function pick(p, auto = false, previewKey = null, stay = false) {
    if (!p) return;
    state.previewKey = previewKey;
    const old = state.selected;
    if (state.view === 'overview') {
      if (!auto && !state.narrow) overviewPage.scope();
      state.route = null;
      state.unreadOnly = false;
    }
    if (state.narrow && !auto && !stay && state.view !== 'inspect') remember();
    if (!auto) {
      hasUserSelection = true;
      notice = '';
    }
    if (!matches().includes(p) && !auto) {
      state.q = '';
      state.host = '';
      state.filter = 'all';
      state.searching = false;
    }
    state.selected = p;
    folds.delete(foldKey(p));
    if (state.narrow && stay) folds.delete('resting');
    if (reserve(p)) state.shelf = true;
    if (!state.lockedProject && p.plan && pinKey !== planKey(p) && !auto) {
      pinKey = planKey(p);
      state.focusedStep = '';
      state.openedSteps = true;
      detail.scrollTop = 0;
    }
    if (state.narrow && !stay) state.view = 'inspect';
    if (state.view === 'inspect' && !state.narrow) state.view = 'plan';
    if (old !== p) side.scrollTop = 0;
    rerender();
    if (!state.narrow) {
      const sel = (directoryVisible() ? detail : rail).querySelector('[aria-pressed=true][data-idx]');
      sel?.scrollIntoView({ block: 'nearest' });
    }
  }
  function move(d, auto = false) {
    const [groups, rest] = partition(matches());
    let rows = onStage()
      ? [...rail.querySelectorAll('[data-idx]')].map((node) => state.panels[Number(node.dataset.idx)]).filter(Boolean)
      : groups.filter((g) => !folded(g[2])).flatMap((g) => g[1])
          .concat(directoryVisible() || state.shelf ? rest : []);
    if (auto && rows.some((p) => p.display_state !== 'idle'))
      rows = rows.filter((p) => p.display_state !== 'idle');
    const i = rows.indexOf(state.selected);
    if (!rows.length) return;
    const p =
      rows[i < 0 ? (d < 0 ? rows.length - 1 : 0) : (((i + d) % rows.length) + rows.length) % rows.length];
    if (state.narrow && state.view === 'stage') {
      state.selected = p;
      if (!state.lockedProject && p.plan && pinKey !== planKey(p)) {
        pinKey = planKey(p);
        state.focusedStep = '';
      }
      renderRoster();
      auxFocus(roster.querySelector('[aria-pressed=true][data-idx]'));
      return;
    }
    const inside = side.contains(document.activeElement);
    pick(p, auto);
    if (!state.narrow && !inside)
      auxFocus((directoryVisible() ? detail : rail).querySelector('[aria-pressed=true][data-idx]'));
  }
  function attend() {
    const items = state.panels.filter(urgent);
    if (!items.length || state.connection.lost) return;
    if (!state.narrow && !['overview', 'plan'].includes(state.view) && tracked()) remember();
    const target = items[(items.indexOf(state.selected) + 1) % items.length];
    if (!state.narrow && state.view !== 'overview' && tracked()) state.view = 'plan';
    pick(target);
    side.scrollTop = 0;
  }
  function reset() {
    state.q = '';
    state.host = '';
    state.filter = 'all';
    state.searching = state.mobileFilters = false;
    rerender();
  }
  function changeFilter(f) {
    state.filter = f === state.filter ? 'all' : f;
    if (state.narrow) state.view = 'stage';
    roster.scrollTop = 0;
    rerender();
  }
  function search(open) {
    if (state.narrow && !['stage', 'overview'].includes(state.view) && open) {
      remember();
      state.view = 'stage';
    }
    state.searching = open;
    state.mobileFilters = false;
    if (!open) state.q = '';
    rerender();
    toolbar.querySelector('input')?.focus();
  }
  function brandMark() {
    return ico('Send', 30);
  }
  function renderNav(target, small) {
    const routes = small
      ? ['overview', 'plan', 'stage', 'inspect', 'cito', 'hosts']
      : ['overview', 'plan', 'stage', 'cito', 'hosts', 'pulse'];
    fill(
      target,
      ...routes.map((id) => {
        const [title, icon] = views[id];
        const item = b(
          'navitem flex',
          () => {
            backStack.length = 0;
            state.route = null;
            state.onlyPlan = state.unreadOnly = false;
            if (state.view === id) {
              pos.delete(detailKey());
              detail.scrollTop = 0;
              if (state.view === 'inspect') side.scrollTop = 0;
              if (state.view === 'stage') roster.scrollTop = 0;
            }
            show(id);
          },
          ico(icon, small ? 19 : 17),
          sp('', small && id === 'overview' ? 'Home' : title),
          id === 'cito' && state.cito.unread_count ? sp('badge', state.cito.unread_count) : null,
        );
        if (state.view === id) item.setAttribute('aria-current', 'page');
        return item;
      }),
    );
  }

  let headerStamp;
  function renderHeader() {
    const stat = state.panels.filter(urgent),
      { paused, connected, lost, authRequired } = state.connection;
    const name = authRequired
      ? 'Access denied'
      : paused
        ? 'Paused'
        : lost
          ? 'Offline'
          : !connected
            ? 'Connecting…'
            : state.snapshot.bootstrapping
              ? 'Warming up…'
              : state.snapshot.frame_truncated
                ? 'Partial update'
                : state.snapshot.stale
                  ? 'Stale inventory'
                  : 'Live';
    const title =
      stat.length === 1 && stat[0].display_state === 'blocked'
        ? '1 needs input'
        : countWord(stat.length, 'alert');
    const stamp = JSON.stringify([state.view, state.narrow, dark, themeChoice, state.cito.unread_count,
      name, paused, lost, title, lost && state.snapshot.generated_at_ms]);
    if (stamp === headerStamp) return;
    headerStamp = stamp;
    renderNav(nav, false);
    renderNav(bottom, true);
    const home = b('brand', () => {
      backStack.length = 0;
      show('overview');
    }, brandMark(), 'Fleet');
    const alert =
      stat.length && !lost ? b('attention flex', attend, ico('CircleAlert', 15), sp('', title)) : null;
    const list = sp('connection flex' + (name !== 'Live' ? ' uncertain' : ''), sp('dot'), name);
    list.id = 'connection';
    list.setAttribute('role', 'status');
    const pause = iconBtn(
      paused ? 'Play' : 'Pause',
      paused ? 'Resume live updates' : 'Pause live updates',
      freeze,
      'freeze',
    );
    pause.disabled = lost;
    const controls = div('controls flex', alert, sp('divide'), list);
    const guide = () => navigate('crew', state.group);
    if (!state.narrow) {
      const themePicker = chooser('Color theme', dark ? 'Moon' : 'Sun',
        { auto: 'Auto', light: 'Day', dark: 'Night' }, themeChoice, (choice) => {
          useTheme(choice);
          appbar.querySelector('[aria-label="Color theme"]')?.focus({ preventScroll: true });
          return true;
        });
      themePicker.classList.add('web-theme');
      controls.append(
        pause,
        iconBtn('UsersRound', 'Persona guide', guide),
        themePicker,
        iconBtn('Monitor', 'Wallboard mode', () => navigate('tv', state.group)),
      );
    } else {
      const more = iconBtn('Ellipsis', 'More options', () => {
        extra.hidden = !extra.hidden;
        more.setAttribute('aria-expanded', String(!extra.hidden));
      });
      more.setAttribute('aria-expanded', 'false');
      const extra = div(
        'phone-extra',
        b('flex', guide, ico('UsersRound'), 'Persona guide'),
        b('flex', freeze, ico(paused ? 'Play' : 'Pause'), paused ? 'Resume updates' : 'Pause updates'),
        b('flex', toggleTheme, ico(dark ? 'Sun' : 'Moon'), dark ? 'Light theme' : 'Dark theme'),
        b('flex', () => navigate('tv', state.group), ico('Monitor'), 'Wallboard mode'),
      );
      extra.hidden = true;
      extra.children[1].disabled = lost;
      controls.append(
        iconBtn('Activity', 'Fleet Pulse', () => forward('pulse')),
        more,
        extra,
      );
    }
    fill(appbar, home, nav, controls);
    if (lost)
      appbar.append(
        div(
          'disconnect flex',
          ico('WifiOff', 15),
          authRequired
            ? 'Open the authorized dashboard URL.'
            : state.snapshot.v
              ? 'Connection lost · Last snapshot ' + time(state.snapshot.generated_at_ms)
              : 'Connection lost',
          b('link', feed.retry, 'Reconnect'),
        ),
      );
  }

  let footerStamp;
  function renderFooter() {
    const actions = [
      ['working', 'Working'],
      ['wait', 'Waiting'],
      ['done', 'Done'],
      ['idle', 'Idle'],
    ];
    const counts = Object.create(null);
    let observedCrew = 0, observedReminders = 0;
    for (const p of state.panels) {
      const key = p.display_state.includes('wait') ? 'wait' : p.display_state;
      counts[key] = (counts[key] || 0) + 1;
      observedCrew += runCount(p);
      observedReminders += p.meta.rem || 0;
    }
    const crew = state.snapshot.summary.subagents ?? observedCrew;
    const reminders = state.snapshot.summary.reminders ?? observedReminders;
    const unreadCount = state.cito.unread_count;
    const stamp = JSON.stringify([state.filter, ...actions.map(([key]) => counts[key]),
      crew, reminders, unreadCount]);
    const clockText = state.snapshot.v ? time(state.snapshot.generated_at_ms + elapsed() * 1000) : '';
    if (stamp === footerStamp) {
      const clock = foot.querySelector('.clock');
      if (clock.textContent !== clockText) clock.textContent = clockText;
      return;
    }
    footerStamp = stamp;
    const stats = div(
      'flex summary',
      actions.map(([key, txt]) =>
        press(
          b(
            'flex stat ' + status[key === 'wait' ? 'sub_wait' : key][2],
            () => changeFilter(key),
            ico(status[key === 'wait' ? 'sub_wait' : key][1], 13),
            sp(
              '',
              (counts[key] || 0) + ' ' + txt,
            ),
          ),
          state.filter === key,
        ),
      ),
    );
    const extras =
      !crew && !reminders && !unreadCount
        ? null
        : div(
            'flex extras',
            crew ? b(
              'flex',
              () => changeFilter('children'),
              ico('Workflow', 14),
              countWord(crew, 'subagent'),
            ) : null,
            reminders ? b(
              'flex',
              () => changeFilter('reminders'),
              ico('Bell', 14),
              countWord(reminders, 'reminder'),
            ) : null,
            unreadCount ? b(
              'flex',
              () => openCito(null, true),
              ico('Mail', 14),
              unreadCount + ' unread',
            ) : null,
          );
    const hints = div(
      'flex shortcuts',
      sp(
        'flex',
        el('kbd', '', '↑'),
        el('kbd', '', '↓'),
        'Select',
        el('kbd', '', 'G'),
        'Group',
        el('kbd', '', '/'),
        'Search',
        el('kbd', '', 'L'),
        'Locked',
      ),
    );
    const clock = sp(
      'flex fine',
      ico('Eye', 14),
      'Read-only',
      sp('mono clock', clockText),
    );
    fill(foot, stats, extras, hints, clock);
  }
  function onStage() {
    return state.view === 'overview' && !state.narrow;
  }
  function resolveLayout() {
    if (!onStage()) return;
    // Search and filters keep the current workspace steady. Full inventory
    // determines density, including the idle grace period used by the tray.
    const all = state.panels.length;
    const active = canRest() ? state.panels.filter((p) => !restingPanel(p)).length : all;
    const reliable = Boolean(state.snapshot.v && !state.snapshot.bootstrapping &&
      state.snapshot.summary.complete_inventory !== false && !state.connection.lost && !state.connection.paused &&
      !state.snapshot.omitted_sections?.includes('inventory') && !state.snapshot.omitted_sections?.includes('cito'));
    state.layout = layout.choose(active || all, desktopCapacity(), layoutChoice, reliable);
    root.dataset.layout = state.layout;
  }
  function useLayout(choice) {
    layoutChoice = choice;
    try {
      localStorage.setItem('fleet.web.layout', choice);
    } catch {}
    if (params.has('layout')) {
      const url = new URL(location.href);
      url.searchParams.delete('layout');
      params.delete('layout');
      window.history.replaceState(window.history.state, '', url.href);
    }
    rerender();
  }
  function glance(panels) {
    const totals = { working: 0, wait: 0, urgent: 0, done: 0, idle: 0 };
    for (const panel of panels) {
      const { state: status } = stage.display(panel);
      const key = urgent(panel) ? 'urgent' : status.includes('wait') ? 'wait' : status === 'delegating' ? 'working' : status;
      if (Object.prototype.hasOwnProperty.call(totals, key)) totals[key]++;
    }
    return totals;
  }
  let toolbarStamp;
  function renderToolbar() {
    const visible = matches();
    const desktopOverview = onStage();
    const groups = desktopOverview && state.group !== 'priority' && !state.searching ? partition(visible, false)[0] : [];
    const planCount = state.view === 'overview' && visible.filter((p) => projectOf(p)?.owner === p).length;
    const scope = (item) => !state.host || item.host_id === state.host;
    const overviewStats = desktopOverview ? glance(state.panels.filter(scope)) : null;
    const hosts = state.snapshot.hosts.filter(scope);
    const showActivity = desktopOverview && state.filter === 'all' && !state.q.trim() && !state.connection.lost &&
      hosts.length && hosts.every((h) => Number.isSafeInteger(h.active_agents));
    const headingText = !desktopOverview ? 'Agents' : showActivity
      ? hosts.reduce((sum, h) => sum + h.active_agents, 0) + ' of ' + visible.length + ' active'
      : countWord(visible.length, 'agent');
    const stamp = JSON.stringify([state.view, state.group, state.layout, layoutChoice, state.narrow, state.searching, state.q,
      state.host, state.filter, state.mobileFilters, backStack[backStack.length - 1]?.view,
      visible.length, headingText, planCount, overviewStats, groups.map(([name, members, id]) => [name, members.length, id]),
      (onStage() || state.mobileFilters) && state.snapshot.hosts.map((h) => h.host_id)]);
    if (stamp === toolbarStamp) return;
    toolbarStamp = stamp;
    const switchLayout = onStage()
      ? chooser('Overview layout', state.layout === 'compact' ? 'List' : 'PanelsTopLeft', desktop.layouts, layoutChoice,
          (choice) => {
            useLayout(choice);
            toolbar.querySelector('[aria-label="Overview layout"]')?.focus({ preventScroll: true });
            return true;
          })
      : null;
    if (switchLayout) {
      switchLayout.classList.add('ov-layout');
      if (layoutChoice === 'auto') switchLayout.querySelector('.limit').textContent = 'Auto · ' + desktop.layouts[state.layout];
      switchLayout.title = 'Overview layout · ' + desktop.layouts[state.layout];
    }
    const searchBtn = onStage()
      ? label(b('ov-search flex', () => search(true), ico('Search', 15), sp('', 'Search'), el('kbd', '', '/')), 'Search agents  /')
      : iconBtn('Search', 'Search agents  /', () => search(true));
    const flt = iconBtn(
      'ListFilter',
      'Filter agents',
      () => {
        state.mobileFilters = !state.mobileFilters;
        renderToolbar();
        restoreFocusIn(toolbar, '[aria-label="Filter agents"]');
      },
      state.filter !== 'all' || state.host !== '' || state.mobileFilters ? 'current' : '',
    );
    flt.setAttribute('aria-expanded', String(state.mobileFilters));
    const hostOptions = () => [
      ['', 'All hosts'],
      ...state.snapshot.hosts.map((h) => [h.host_id, h.host_id]),
    ];
    const hostPicker = () => chooser('Filter by host', 'Server', hostOptions(), state.host, (id) => {
      state.host = id;
    });
    const hostControl = onStage() && !state.searching && (state.snapshot.hosts.length > 1 || state.host)
      ? hostPicker() : null;
    if (hostControl) hostControl.classList.add('ov-host-filter');
    let jump = null;
    if (groups.length > 1) {
      const options = { 0: countWord(groups.length, 'group') };
      groups.forEach(([name, members], i) => {
        options[i + 1] = name + ' · ' + members.length;
      });
      jump = chooser('Jump to group', 'Layers', options, '0', (value) => {
        const id = groups[Number(value) - 1]?.[2];
        const first = partition(matches())[0].find((group) => group[2] === id)?.[1][0];
        if (!first) return;
        // A memoized toolbar can keep its native select after navigation.
        jump.querySelector('select').value = '0';
        pick(first);
        auxFocus(roster.querySelector('[aria-pressed=true][data-idx]'));
        return true;
      });
      jump.classList.add('group-jump');
    }
    const counts = overviewStats && div('ov-glance flex',
      Object.entries(overviewStats).filter(([key, value]) => value > 0 || state.filter === key).map(([key, value]) =>
        press(b('flex ov-glance-stat ' + ({ working: 'good', wait: 'amber', urgent: 'red', done: 'blue' }[key] || 'muted'),
          () => changeFilter(key), sp('signal-dot'),
          value + ' ' + (key === 'wait' ? 'waiting' : key === 'urgent' ? value === 1 ? 'alert' : 'alerts' : key)),
        state.filter === key)));
    let heading = div(
      'line toolbar-line',
      div(
        'flex',
        el('h2', '', headingText),
        desktopOverview ? counts : sp('total', visible.length),
        state.view === 'overview' ? overviewPage.planCount(visible) : null,
        jump,
      ),
      div('flex roster-tools', groupPicker(), hostControl, flt, switchLayout, searchBtn),
    );
    if (state.searching) {
      const input = el('input', '');
      input.type = 'search';
      input.placeholder = 'Search agents or projects';
      input.setAttribute('aria-label', 'Search agents');
      input.value = state.q;
      input.oninput = () => {
        state.q = input.value;
        roster.scrollTop = 0;
        if (directoryVisible()) detail.scrollTop = 0;
        renderLeftResults();
      };
      heading = div(
        'query flex gap',
        ico('Search', 16),
        input,
        groupPicker(),
        iconBtn('X', 'Close search', () => search(false)),
      );
    }
    const selectors = state.mobileFilters
      ? div(
          'filters',
          hostControl ? null : hostPicker(),
          chooser('Filter by state', 'CircleDashed', filters, state.filter, (v) => (state.filter = v)),
          b('link small', reset, 'Reset'),
        )
      : null;
    fill(
      toolbar,
      state.narrow && state.view === 'stage' && backStack.length
        ? b(
            'go-back flex link',
            back,
            ico('ArrowLeft', 14),
            'Back to ' + views[backStack[backStack.length - 1].view][0],
          )
        : null,
      heading,
      selectors,
      !state.mobileFilters && (state.filter !== 'all' || state.host !== '')
        ? b(
            'scope-tag flex',
            reset,
            [state.host === '' ? '' : state.host, state.filter === 'all' ? '' : filters[state.filter]]
              .filter(Boolean)
              .join(' · '),
            ico('X', 13),
          )
        : null,
    );
  }
  function projectCue(project, gap = ' ') {
    const count = project.parallel.length + project.parallelExtra;
    const active = project.plan.active;
    if (!active) return count ? count + ' in progress' : '';
    const others = count ? ' +' + count : project.otherClaims ? ' · ' + countWord(project.otherClaims, 'other claim') : '';
    return active.id + gap + phaseTotals(active) + others;
  }
  function parallelPhases(project) {
    if (!project.parallel.length && !project.parallelExtra)
      return project.otherClaims
        ? sp('phase-peers flex accent', countWord(project.otherClaims, 'step') + ' claimed in other phases')
        : null;
    return sp(
      'phase-peers flex',
      sp('muted', project.plan.active ? 'In parallel' : 'In progress'),
      project.parallel.map((t) => {
        const item = sp('accent', t.id + ' ' + phaseTotals(t));
        if (t.name) item.title = t.name;
        return item;
      }),
      project.parallelExtra
        ? label(sp('accent', '+' + project.parallelExtra), project.parallelExtra + ' in progress · Details omitted from this snapshot')
        : null,
    );
  }
  function person(p, mini = false) {
    const s = p.display_state,
      m = p.meta,
      activity = urgent(p) ? p.message : p.detail.in_flight[0]?.summary || p.message;
    const sub = runCount(p),
      project = projectOf(p),
      owner = project?.owner === p,
      plan = owner && p.plan?.active;
    const flag = p.stale
      ? 'Stale'
      : nUnread(p)
        ? nUnread(p) + ' unread'
        : m.rem && s === 'idle'
          ? m.rem + ' rem'
          : null;
    const who = sp(
      'flex who',
      sp('truncate', p.callsign),
      nUnread(p) ? sp('mail-count flex', ico('Mail', 11), nUnread(p)) : null,
      sub && !nUnread(p) ? sp('agent-trail flex', ico('Workflow', 12), sub) : null,
    );
    const progress = owner && projectCue(project);
    const cue = progress || 'CTX ' + pct(m.ctx);
    const hint = p.stale || (m.rem && s === 'idle' && !nUnread(p)) ? flag : cue;
    const text = sp(
      'person-text',
      sp('line', who, sp('rail-state flex ' + status[s][2], sp('signal-dot'), shortStatus(p))),
      sp(
        'line person-sub',
        sp(
          'truncate',
          state.group === 'mission' && !mini ? role(p) : p.repo_name,
          sp('staff-role' + (p.stale ? ' amber' : progress ? ' accent' : ''), '  ·  ' + hint),
        ),
        ageTag(p.age_sec),
      ),
    );
    const item = press(
      b(
        'person' + (mini ? ' compact' : ''),
        () => pick(p),
        sub
          ? sp(
              'avatar-stack',
              avatar(p, mini ? 'tiny' : 'large'),
              sp(
                'subagent-stack',
                p.detail.subagents.slice(0, 2).map((x) => avatar(x, 'child')),
              ),
            )
          : avatar(p, mini ? 'tiny' : 'large'),
        text,
        sp('phone-task truncate', activity),
      ),
      state.selected === p,
    );
    const desc = [
      p.callsign,
      role(p),
      [p.repo_name, m.branch].filter(Boolean).join('/'),
      locationOf(p),
      shortStatus(p),
      activity,
      'CTX ' + pct(m.ctx),
      money(m.cost),
      runCount(p) + ' runs',
      m.rem + ' reminders',
      nUnread(p) + ' unread',
      plan && 'Vectl ' + plan.id + ' ' + phaseTotals(plan),
      owner && project.parallel.length && (plan ? 'In parallel ' : 'In progress ') +
        project.parallel.map((t) => t.id + ' ' + phaseTotals(t)).join(', '),
      owner && project.parallelExtra && '+' + project.parallelExtra + ' in progress · Details omitted from this snapshot',
      owner && project.otherClaims && countWord(project.otherClaims, 'step') + ' claimed in other phases',
    ].filter(Boolean).join(' · ');
    item.title = desc;
    item.setAttribute('aria-label', desc);
    item.dataset.idx = state.panels.indexOf(p);
    item.dataset.session = sessionKey(p);
    return item;
  }
  const idleChips = new Map();
  const idleTitle = sp('idle-title flex', ico('Moon', 15), sp('idle-count'));
  function renderIdle(others) {
    idleTitle.lastChild.textContent = 'Idle ' + others.length;
    const chips = [];
    for (const p of others) {
      const key = sessionKey(p);
      const look = JSON.stringify([p.portraitId, p.portraitVariant, p.callsign, p.repo_name, p.host_id, role(p)]);
      let record = idleChips.get(key);
      if (record?.look !== look) {
        const button = b('idle-agent flex', null, avatar(p, 'tiny', 'sleep'),
          sp('truncate', p.callsign), sp('idle-repo truncate', p.repo_name));
        button.dataset.session = key;
        label(button, [p.callsign, role(p), p.repo_name, p.host_id, 'Idle'].join(' · '));
        record = { button, look };
        idleChips.set(key, record);
      }
      const chip = record.button;
      chip.onclick = () => pick(p);
      chip.dataset.idx = state.panels.indexOf(p);
      press(chip, p === state.selected);
      chips.push(chip);
    }
    const current = new Set(state.panels.map(sessionKey));
    for (const key of idleChips.keys()) if (!current.has(key)) idleChips.delete(key);
    overview.syncChildren(idle, [idleTitle, ...chips]);
  }
  const byText = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
  function sortGroup(panels) {
    const sorting = state.sorting;
    if (!sorting || state.layout === 'workshop') return panels;
    const compareValue = (panel) => sorting.key === 'project' ? projectOf(panel)?.name || panel.repo_name || '' :
      sorting.key === 'host' ? panel.host_id : panel.callsign;
    return [...panels].sort((a, b) => sorting.direction * byText.compare(compareValue(a), compareValue(b)));
  }
  const compactFolds = new Map();
  function compactFold(name, id) {
    let control = compactFolds.get(id);
    if (!control) {
      control = iconBtn('ChevronDown', 'Collapse ' + name, () => {
        folds.add(id);
        renderRoster();
        [...roster.querySelectorAll('.group-line')].find((row) => row.dataset.groupId === id)?.focus({ preventScroll: true });
      }, 'ov-fold');
      control.dataset.groupId = id;
      control.setAttribute('aria-expanded', 'true');
      compactFolds.set(id, control);
    }
    return control;
  }
  function renderRoster() {
    const stage = onStage();
    roster.classList.toggle('ov-stage', stage);
    roster.classList.toggle('workshop', stage);
    const visible = matches(),
      [groups, others] = partition(visible),
      items = [];
    roster.dataset.group = state.group;
    idle.hidden = !stage || !others.length;
    if (!idle.hidden) renderIdle(others);
    else if (idle.firstChild) idle.textContent = '';
    const count = visible.length - others.length;
    const noMatches = () => state.panels.length
      ? div('empty', 'No matching agents', b('link', reset, 'Clear filters'))
      : div('empty', emptyState());
    if (stage) {
      const entries = [];
      const useFolds = state.layout === 'compact' && state.group !== 'priority';
      if (compactFolds.size > 2 * state.panels.length + 12) compactFolds.clear();
      for (const [name, ls, id] of groups) {
        if (useFolds && folded(id)) {
          entries.push({ node: foldHeading(name, ls, id), collapsed: true });
          continue;
        }
        for (const [i, p] of sortGroup(ls).entries()) {
          const control = useFolds && name && ls.length > 1 && !i && !state.q.trim() ? compactFold(name, id) : null;
          entries.push({ panel: p, node: overviewPage.agent(p, true, name, true, ls.length, id, 2, control) });
        }
      }
      desktopStage.mount(entries, {
        mode: state.layout, seats: desktopCapacity().seats, automatic: layoutChoice === 'auto', grouping: state.group,
        selected: state.selected, graph: overviewPage.graph(),
        reduced: reducedMotion.matches || state.connection.paused || state.connection.lost || document.hidden,
        sorting: state.sorting, empty: entries.length ? null : noMatches(),
      });
      paint();
      return;
    }
    for (const [name, ls, id] of groups) {
      if (name) items.push(foldHeading(name, ls, id));
      if (folded(id)) continue;
      items.push(
        ...ls.map((p) =>
          state.view === 'overview'
            ? overviewPage.agent(p, false, name, count <= 3, ls.length, id)
            : person(p),
        ),
      );
    }
    if (others.length) {
      const head = b(
        'shelf flex',
        () => {
          state.shelf = !state.shelf;
          renderRoster();
          roster.querySelector('.shelf')?.focus({ preventScroll: true });
          if (state.shelf) roster.lastChild.scrollIntoView({ block: 'nearest' });
        },
        ico(state.shelf ? 'ChevronDown' : 'ChevronRight', 14),
        'Standby',
        sp('small', others.length),
        !state.shelf
          ? sp(
              'flex docked',
              others.map((p) => avatar(p, 'tiny', 'sleep')),
            )
          : null,
      );
      head.setAttribute('aria-expanded', String(state.shelf));
      items.push(head);
      if (state.shelf) items.push(...others.map((p) => person(p, true)));
    }
    if (!items.length) items.push(noMatches());
    if (state.narrow && state.view === 'overview' && visible.length) items.push(overviewPage.context());
    const prev = roster.scrollTop;
    if (state.view === 'overview') {
      overview.syncChildren(roster, items);
      paint();
    } else fill(roster, ...items);
    if (roster.scrollTop !== prev) roster.scrollTop = prev;
  }
  function renderLeftResults() {
    if (directoryVisible()) renderMain();
    else renderRoster();
    renderContext();
  }
  function renderLeft() {
    renderToolbar();
    if (!onStage()) idle.hidden = true;
    if (rail.hidden || (!state.narrow && state.view === 'stage')) {
      roster.textContent = '';
      return;
    }
    renderRoster();
    if (state.narrow || state.view === 'overview') return;
    fill(
      dock,
      div(
        'line host-head',
        b('flex', () => show('hosts'), 'Hosts', ico('ChevronRight', 14)),
        sp('flex key', sp('cpu', 'CPU'), sp('ram', 'RAM')),
      ),
      ...state.snapshot.hosts.map((h) => hostSummary(h, false)),
    );
  }

  function inspector(p) {
    const m = p.meta,
      d = p.detail;
    const choose = div(
      'flex arrows',
      iconBtn('ChevronUp', 'Previous agent', () => move(-1)),
      iconBtn('ChevronDown', 'Next agent', () => move(1)),
    );
    const header = div(
      'flex profile',
      avatar(p, 'hero'),
      div(
        'fill',
        div('line', el('h2', '', p.callsign), choose),
        div('flex subline', sp('', role(p)), sp('faint-dot'), sp('', p.repo_name), branch(p)),
      ),
    );
    const meta = div(
      'line agent-meta',
      sp(
        'flex',
        ico('Cpu', 14),
        [m.provider, m.model, m.think].filter(Boolean).join(' · ') || 'Model unavailable',
      ),
      sp(
        'flex',
        ico('SquareTerminal', 14),
        p.host_id + (p.window_index == null ? '' : ' #' + p.window_index),
      ),
    );
    const ask =
      p.display_state === 'blocked'
        ? ticket(p)
        : div(
            'session-task',
            div('line', indicator(p), ageTag(p.age_sec)),
            div('headline', prose(p.message)),
            sp('mono muted', locationOf(p)),
          );
    const pane = div('inspector', header, meta, ask);
    if (p.companions?.length)
      pane.append(
        sp(
          'small companion flex',
          ico('Columns2', 13),
          p.companions.map((c) => c.label || c.kind).join(' · '),
        ),
      );
    const assigned = projectOf(p);
    if (assigned && (state.narrow || !samePlan(p, tracked()) || state.view !== 'plan'))
      pane.append(
        b(
          'phase line' + (assigned.parallel.length || assigned.parallelExtra || assigned.otherClaims ? ' with-peers' : ''),
          () => goProject(p),
          sp(
            'flex gap',
            ico('ListTree', 16),
            'Vectl · ' +
              (assigned.owner && assigned.owner !== p ? assigned.owner.callsign + ' · ' : '') +
              (assigned.plan.active?.name || assigned.name),
          ),
          sp(
            'flex gap',
            assigned.plan.active
              ? phaseTotals(assigned.plan.active)
              : assigned.plan.complete
                ? 'Complete'
                : '',
            ico('ChevronRight', 15),
          ),
          parallelPhases(assigned),
        ),
      );
    if (p.stale) pane.insertBefore(div('note stale-note', 'Stale session · Last known activity'), meta);
    if (d.intent) {
      const { tag, text } = workbench.curateIntent(d.intent);
      pane.append(
        disclosure(
          'intent',
          'Scroll',
          tag ? 'Task intent · ' + tag : 'Task intent',
          null,
          div('intent', prose(text)),
          true,
        ),
      );
    }
    if (p.detail_omitted) pane.append(div('note muted', 'Detail omitted from this update.'));
    appendSessions(pane, p);
    const incoming = messagesFor(p);
    if (incoming) pane.append(incoming);
    pane.append(runtimeInfo(p));
    return pane;
  }
  function directory() {
    const rows = matches(),
      [groups, rest] = partition(rows);
    const list = div('directory');
    const row = (p) => {
      const m = p.meta,
        d = p.detail,
        project = projectOf(p),
        owner = project?.owner === p,
        a = owner && p.plan?.active;
      const name = div(
        'person-name flex',
        avatar(p, 'large'),
        div(
          '',
          el('strong', '', p.callsign),
          div(
            'small muted',
            state.group === 'persona'
              ? p.host_id + (p.window_index == null ? '' : ' #' + p.window_index)
              : role(p),
          ),
        ),
      );
      const activity = div(
        'work-item',
        div('line', sp('flex gap', el('strong', '', p.repo_name), branch(p)), indicator(p)),
        div('mini-task', prose(urgent(p) ? p.message : d.in_flight[0]?.summary || p.message)),
        owner ? parallelPhases(project) : null,
      );
      const nums = div(
        'line dir-nums',
        sp('mono', p.host_id + (p.window_index == null ? '' : ' #' + p.window_index)),
        sp(
          'flex gap',
          a ? sp('accent', a.id + ' · ' + phaseTotals(a)) : null,
          'CTX ' + pct(m.ctx),
          sp('', 'Cache ' + pct(m.cache)),
          money(m.cost),
        ),
      );
      const summary = div(
        'line dir-nums',
        sp(
          'flex gap',
          runCount(p) ? sp('', countWord(runCount(p), 'run')) : null,
          m.rem ? sp('', countWord(m.rem, 'reminder')) : null,
          nUnread(p) ? sp('', nUnread(p) + ' unread') : null,
          !runCount(p) && !m.rem && !nUnread(p)
            ? sp('', p.stale ? 'Stale' : p.session_label + ' · ' + ago(p.age_sec))
            : null,
        ),
        ageTag(p.age_sec),
      );
      const entry = press(
        b('dir-row', () => pick(p), name, activity, nums, summary),
        state.selected === p,
      );
      entry.dataset.idx = state.panels.indexOf(p);
      entry.dataset.session = sessionKey(p);
      return entry;
    };
    for (const [name, ls, id] of groups) {
      if (name) list.append(foldHeading(name, ls, id, true));
      if (!folded(id)) list.append(...ls.map(row));
    }
    if (rest.length) list.append(el('h3', 'group', 'Standby'), ...rest.map(row));
    return div(
      'dir',
      rows.length
        ? list
        : state.panels.length
          ? div('empty', 'No matching agents', b('link', reset, 'Clear filters'))
          : div('empty', emptyState()),
    );
  }
  function renderMain() {
    if (state.view === 'overview') {
      if (detail.firstChild) detail.textContent = '';
      if (mesh.firstChild) mesh.textContent = '';
      mesh.hidden = true;
      return;
    }
    const t = detail.scrollTop;
    const goBack = backStack.length
      ? b(
          'go-back flex link',
          back,
          ico('ArrowLeft', 14),
          'Back to ' + views[backStack[backStack.length - 1].view][0],
        )
      : null;
    const content =
      state.view === 'cito'
        ? citoView()
        : state.view === 'pulse'
          ? pulseView()
          : state.view === 'hosts'
            ? hostsView()
            : state.view === 'stage' && !state.narrow
              ? directory()
              : state.view === 'plan'
                ? home()
                : null;
    if (state.view === 'hosts') overview.syncChildren(detail, [goBack, content].filter(Boolean));
    else fill(detail, goBack, content);
    detail.scrollTop = t;
    mesh.hidden = state.narrow || state.view !== 'plan' || !canDockCito();
    mesh.classList.toggle('collapsed', state.collapsed);
    fill(mesh, ...(mesh.hidden ? [] : meshDock()));
    paint();
  }

  function renderContext() {
    const hint =
      state.selected && !matches().includes(state.selected)
        ? div('note line', 'Outside current filters', b('link', reset, 'Clear filters'))
        : null;
    if (side.hidden) side.textContent = '';
    else {
      const contents = [
        state.narrow && backStack.length ? b('go-back flex link', back, ico('ArrowLeft', 14), 'Back') : null,
        notice ? div('note muted', notice) : null,
        hint,
        state.view === 'overview'
          ? overviewPage.context()
          : state.selected
            ? inspector(state.selected)
            : div('empty', emptyState()),
      ].filter(Boolean);
      if (state.view === 'overview') overview.syncChildren(side, contents);
      else fill(side, ...contents);
    }
    paint();
  }

  const hostCards = new Map();
  function renderLoads() {
    loads.hidden = state.view !== 'overview' || !state.snapshot.hosts.length;
    if (loads.hidden) return;
    const next = new Map();
    for (const h of state.snapshot.hosts) {
      const stamp = JSON.stringify([h, state.connection.lost, state.snapshot.bootstrapping]);
      const previous = hostCards.get(h.host_id);
      const card = previous?.stamp === stamp ? previous : { stamp, node: hostSummary(h, false) };
      next.set(h.host_id, card);
    }
    hostCards.clear();
    for (const [id, card] of next) hostCards.set(id, card);
    overview.syncChildren(loads, [...next.values()].map(({ node }) => node));
  }

  function rerender() {
    if (!state.narrow && state.view === 'inspect') state.view = 'plan';
    const offsets = new Map(
      Array.from(root.querySelectorAll('[data-scroll]'), (n) => [n.dataset.scroll, n.scrollTop]),
    );
    const prev = side.scrollTop,
      scroll = roster.scrollTop,
      focused = document.activeElement;
    const region = [toolbar, roster, idle, loads, dock, detail, side, appbar, foot, bottom, mesh].find((r) =>
      r.contains(focused),
    );
    const query = 'button,summary,input,select';
    const ref = region && [...region.querySelectorAll(query)].indexOf(focused);
    const selectedId = focused?.dataset?.session;
    const name = focused?.getAttribute('aria-label');
    const start = focused?.type === 'search' ? focused.selectionStart : null,
      end = focused?.type === 'search' ? focused.selectionEnd : null;
    for (const [token, enabled] of Object.entries({
      dark,
      'theme-dark': dark,
      paused: state.connection.paused,
      narrow: state.narrow,
      lost: state.connection.lost,
    }))
      html.classList.toggle(token, Boolean(enabled));
    document.querySelector('meta[name="theme-color"]').content = dark ? '#0e2536' : '#f9f2e4';
    root.dataset.view = state.view;
    resolveLayout();
    const homeView = state.view === 'overview';
    rail.hidden = state.narrow && state.view !== 'stage' && !homeView;
    dock.hidden = homeView;
    renderLoads();
    if (homeView) overviewPage.prepare();
    side.setAttribute('aria-label', homeView && !state.expanded ? 'Agent context' : 'Inspector');
    side.hidden = state.narrow && state.view !== 'inspect';
    center.hidden = homeView || (state.narrow && ['stage', 'inspect'].includes(state.view));
    bottom.hidden = !state.narrow;
    nav.hidden = state.narrow;
    renderHeader();
    const toolbarParent = onStage() ? main : !state.narrow && state.view === 'stage' ? center : rail;
    if (toolbar.parentElement !== toolbarParent)
      toolbarParent.insertBefore(toolbar, toolbarParent === main ? rail : toolbarParent === center ? detail : roster);
    renderLeft();
    renderMain();
    renderContext();
    root.querySelectorAll('[data-scroll]').forEach((n) => {
      const offset = offsets.get(n.dataset.scroll);
      if (!offset) return;
      if (n.classList.contains('fleet-network')) n.draw();
      n.scrollTop = offset;
    });
    side.scrollTop = prev;
    if (!onStage()) roster.scrollTop = scroll;
    renderFooter();
    paint();
    schedulePresentation();
    if (region && ref >= 0 && focused !== document.activeElement) {
      const candidates = [...region.querySelectorAll(query)];
      const next =
        (focused.isConnected && focused) || (selectedId &&
          [...(region === roster || region === idle ? rail : region).querySelectorAll('[data-session]')].find(
            (x) => x.dataset.session === selectedId,
          )) ||
        (focused.dataset.groupId && candidates.find((x) => x.dataset.groupId === focused.dataset.groupId)) ||
        (name && candidates.find((x) => x.getAttribute('aria-label') === name)) ||
        candidates.find((x) => x.dataset.id && x.dataset.id === focused.dataset.id) ||
        candidates.find((x) => x.dataset.auxKey && x.dataset.auxKey === focused.dataset.auxKey) ||
        (candidates[ref]?.tagName === focused.tagName ? candidates[ref] : null);
      next?.focus({ preventScroll: true });
      if (start != null && next?.type === 'search') next.setSelectionRange(start, end);
    }
  }

  const {
    auxModel,
    auxTime,
    canDockCito,
    messagesFor,
    meshDock,
    citoView,
    hostSummary,
    hostsView,
    pulseView,
    spark,
  } = insights.createInsights({
    network,
    ui,
    state,
    widgets,
    avatar,
    hasCito: graph.hasCito,
    uncertain: focus.isCitoUncertain,
    ageTag,
    prose,
    elapsed,
    side,
    pick,
    detail,
    renderMain,
    openCito,
    nUnread,
    mesh,
    rerender,
    remember,
    reserve,
    folds,
    foldKey,
    roster,
    show,
    tracked,
    planActivity,
    backStack,
    back,
    samePlan,
    goProject,
    disclosure,
    forward,
  });
  const overviewPage = overview.createOverview({
    state,
    companions: board.companions,
    ui,
    projectOf,
    network,
    sessionKey,
    nUnread,
    recentFor,
    auxModel,
    auxTime,
    avatar,
    pick,
    goProject,
    forward,
    openCito,
    rerender,
    inspector,
    ticket,
    ageTag,
    elapsed,
    presentation: stage.display,
    role,
    roleName,
    prose,
    emptyState,
    side,
    roster,
    artwork,
  });
  const { home, toggleLocked } = plans.createPlanView({
    ui,
    state,
    planKey,
    phaseHorizon,
    phaseInProgress,
    tracked,
    reportedPlans,
    projectOf,
    samePlan,
    observers,
    goProject,
    progressPulse,
    increment,
    recentFor,
    renderMain,
    detail,
    side,
    ageTag,
    roleName,
    avatar,
    pick,
    forward,
  });

  document.addEventListener('keydown', (e) => {
    if (groupKeys(e)) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const key = e.key,
      f = document.activeElement;
    const extra = appbar.querySelector('.phone-extra');
    if (extra && !extra.hidden && key === 'Escape') {
      closeExtra();
      restoreFocusIn(appbar, '[aria-label="More options"]');
      e.preventDefault();
      return;
    }
    if (f.tagName === 'INPUT' && f.type === 'range') return;
    if (f.tagName === 'SELECT' && key === 'Escape') {
      f.blur();
      if (!f.closest('.project-switch')) return;
    }
    if (key === 'Escape') {
      if (state.searching && (!state.narrow || ['overview', 'stage'].includes(state.view))) search(false);
      else if (state.mobileFilters && (!state.narrow || ['overview', 'stage'].includes(state.view))) {
        state.mobileFilters = false;
        renderToolbar();
      } else if (state.view === 'plan' && state.totals) {
        state.totals = false;
        renderMain();
        restoreFocusIn(detail, '.info-btn');
      } else if (state.view === 'plan' && state.focusedStep) {
        const id = state.focusedStep;
        state.focusedStep = '';
        renderMain();
        Array.from(detail.querySelectorAll('[data-id]'))
          .find((n) => n.dataset.id === id)
          ?.focus();
      } else if (
        state.view === 'overview' &&
        (state.expanded || state.previewKey || state.route || state.unreadOnly || overviewPage.hasInbox())
      )
        overviewPage.close();
      else if (backStack.length) back();
      else if (state.filter !== 'all' || state.host !== '') reset();
      else show('overview');
      e.preventDefault();
      return;
    }
    if (/SELECT|INPUT/.test(f.tagName)) return;
    if (key === '/') {
      e.preventDefault();
      search(true);
      return;
    }
    if (key === 'l' && state.view === 'plan') {
      toggleLocked();
      return;
    }
    if (
      key === 'MediaPlayPause' ||
      (key === ' ' && (!/BUTTON|SUMMARY/.test(f.tagName) || f.dataset.idx != null))
    ) {
      e.preventDefault();
      freeze();
      return;
    }
    if (
      onStage() &&
      f.dataset.idx != null &&
      ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(key)
    ) {
      e.preventDefault();
      const list = [...rail.querySelectorAll('[data-idx]')];
      const box = f.getBoundingClientRect();
      const vertical = key === 'ArrowUp' || key === 'ArrowDown',
        sign = key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : 1;
      let best,
        distance = Infinity;
      for (const node of list) {
        const r = node.getBoundingClientRect();
        const dx = r.x + r.width / 2 - box.x - box.width / 2;
        const dy = r.y + r.height / 2 - box.y - box.height / 2;
        const advance = sign * (vertical ? dy : dx),
          cross = Math.abs(vertical ? dx : dy);
        if (advance > 1 && (vertical || cross < box.height / 2) && advance + cross < distance) {
          best = node;
          distance = advance + cross;
        }
      }
      if (best) {
        pick(state.panels[Number(best.dataset.idx)]);
        auxFocus(rail.querySelector('[data-idx][aria-pressed=true]'));
      } else if (key === 'ArrowRight') side.focus();
      return;
    }
    if (key === 'ArrowRight' && (rail.contains(f) || f.dataset.idx != null)) {
      if (state.narrow) pick(state.selected);
      else (['overview', 'stage'].includes(state.view) ? side : detail).focus();
      return;
    }
    if (key === 'ArrowLeft' && (center.contains(f) || side.contains(f))) {
      if (state.narrow && backStack.length) back();
      else (state.view === 'stage' ? detail : roster).querySelector('[data-idx][aria-pressed=true]')?.focus();
      return;
    }
    if (
      key === 'j' ||
      key === 'k' ||
      (['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp'].includes(key) &&
        !side.contains(f) &&
        (!center.contains(f) || state.view === 'stage'))
    ) {
      e.preventDefault();
      const n = key.startsWith('Page')
        ? Math.max(1, Math.floor((directoryVisible() ? detail : roster).clientHeight / 66))
        : 1;
      move((key === 'j' || key.endsWith('Down') ? 1 : -1) * n);
    }
  });

  let lastWidth = innerWidth,
    lastHeight = innerHeight,
    resizeId = null,
    recordBefore = '';
  window.addEventListener('resize', () => {
    cancelAnimationFrame(resizeId);
    resizeId = requestAnimationFrame(() => {
      if (lastWidth === innerWidth && lastHeight === innerHeight) {
        paint();
        return;
      }
      lastWidth = innerWidth;
      lastHeight = innerHeight;
      state.narrow = innerWidth < 1024;
      rerender();
    });
  });
  if (typeof ResizeObserver === 'function') new ResizeObserver(paint).observe(roster);

  function tick() {
    if (!document.hidden && dark !== isNight()) {
      dark = isNight();
      rerender();
    }
    if (document.hidden || !state.connection.connected) return;
    const sec = elapsed();
    root.querySelectorAll('[data-sec]').forEach((t) => {
      const age = t.dataset.ts === undefined
        ? Number(t.dataset.sec) + sec
        : Math.max(0, (state.snapshot.generated_at_ms - Number(t.dataset.ts)) / 1000 + sec);
      const val = (t.dataset.duration === '1' ? dur : ago)(age);
      if (t.textContent !== val) t.textContent = val;
    });
    const clock = foot.querySelector('.clock');
    if (clock) clock.textContent = time(state.snapshot.generated_at_ms + sec * 1000);
    if (state.view === 'overview' && !interacting() && overviewPage.expired()) rerender();
    if (state.view === 'plan' && tracked() && !interacting()) {
      const now = [recentFor(tracked(), state.windowMinutes).length, increment(tracked())].join('-');
      if (recordBefore && now !== recordBefore) renderMain();
      recordBefore = now;
    }
  }
  setInterval(tick, 1000);

  // Postpone live frame replacement through pointer gestures, native menu
  // selection and text selection. Apply only the latest frame when released.
  let pending = null,
    pendingFrame = null,
    pointer = false,
    deferred,
    selecting = null,
    composing = false,
    omittedSelection;
  let observed, presentationTimer;
  const feedback = network.createStationFeedback({ root, sessionKey, isCitoUncertain: focus.isCitoUncertain });
  function schedulePresentation() {
    clearTimeout(presentationTimer);
    if (state.connection.paused || state.connection.lost || document.hidden) return;
    const deadline = Math.min(stage.deadline(), onStage() ? layout.deadline() : Infinity);
    if (!Number.isFinite(deadline)) return;
    presentationTimer = setTimeout(advancePresentation, Math.ceil(Math.max(0, deadline - performance.now())));
  }
  function advancePresentation() {
    if (document.hidden || state.connection.paused || state.connection.lost) return;
    if (interacting()) {
      presentationTimer = setTimeout(advancePresentation, 250);
      return;
    }
    const changed = stage.advance();
    if (state.view === 'overview' && (changed || onStage() && layout.deadline() <= performance.now())) rerender();
    else schedulePresentation();
  }
  function requestFlush() {
    if (pendingFrame !== null) return;
    pendingFrame = requestAnimationFrame(() => {
      pendingFrame = null;
      flush();
    });
  }
  document.addEventListener('compositionstart', () => {
    composing = true;
  });
  document.addEventListener('compositionend', () => {
    composing = false;
  });
  document.addEventListener(
    'pointerdown',
    (e) => {
      pointer = true;
      selecting = e.target.closest('select');
    },
    true,
  );
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.target.tagName === 'SELECT' && ['Enter', ' ', 'F4', 'ArrowDown', 'ArrowUp'].includes(e.key))
        selecting = e.target;
      if (e.key === 'Escape') selecting = null;
    },
    true,
  );
  for (const name of ['focusout', 'change', 'click'])
    document.addEventListener(
      name,
      (e) => {
        if (e.target === selecting) {
          selecting = null;
          pointer = false;
        }
      },
      true,
    );
  for (const name of ['pointerup', 'pointercancel', 'blur'])
    window.addEventListener(
      name,
      () => {
        pointer = false;
      },
      true,
    );
  function interacting() {
    return (
      pointer ||
      composing ||
      selecting?.isConnected ||
      window.getSelection()?.isCollapsed === false ||
      toolbar.querySelector('.group-menu:not([hidden])') ||
      appbar.querySelector('.phone-extra:not([hidden])')
    );
  }
  function flush() {
    clearTimeout(deferred);
    if (!pending) return;
    if (!pending.connection.lost && !pending.connection.paused && interacting()) {
      deferred = setTimeout(flush, 250);
      return;
    }
    const { snapshot, connection } = pending;
    pending = null;
    const previous = state.selected,
      key = omittedSelection || sessionKey(previous);
    state.connection = connection;
    if (snapshot && snapshot !== state.snapshot) {
      state.snapshot = snapshot;
      state.panels = snapshot.panels;
      if (
        state.host !== '' &&
        snapshot.summary.complete_inventory &&
        !snapshot.omitted_sections?.includes('inventory') &&
        !snapshot.hosts.some((h) => h.host_id === state.host)
      )
        state.host = '';
      projects = board.projects(state.panels, planTools, (p) => recentFor(p, state.windowMinutes));
      associations.clear();
      for (const row of projects) for (const p of row.observers) associations.set(p, row);
      state.cito = snapshot.cito;
      unread = new Map();
      // A size-capped SSE frame may be followed immediately by the full
      // observation. Keep selection identity and pinning across that gap.
      if (snapshot.omitted_sections?.includes('inventory')) {
        omittedSelection = key;
        state.selected = null;
        rerender();
        feedback(snapshot, connection);
        return;
      }
      omittedSelection = undefined;
      const reported = byKey(pinKey);
      const selected = state.panels.find((p) => sessionKey(p) === key);
      if (!selected && previous && hasUserSelection)
        notice = snapshot.summary.complete_inventory
          ? 'Selected session departed.'
          : 'Selected session unavailable.';
      const first = firstPlan();
      const attention = state.panels.find(urgent);
      const retire = selected && stageRest(state.panels).includes(selected);
      const follow =
        !hasUserSelection &&
        state.view === 'overview' &&
        (attention || (retire && state.panels.find((p) => p.display_state !== 'idle')));
      state.selected = follow || selected || attention || first || state.panels[0] || null;
      if (!reported || !pinKey) {
        if (!reported && pinKey && state.lockedProject) notice = 'Pinned project unavailable.';
        state.lockedProject = false;
        pinKey = planKey(first);
        state.focusedStep = '';
      }
      if (state.focusedStep && !tracked()?.plan.active?.steps.some((step) => step.id === state.focusedStep))
        state.focusedStep = '';
      if (initialView && !snapshot.bootstrapping && state.panels.length) {
        if (!hasUserSelection && first && state.view === 'plan') state.selected = first;
        initialView = false;
      }
      if (state.selected && reserve(state.selected) && !onStage()) state.shelf = true;
    }
    rerender();
    feedback(snapshot, connection);
  }
  return {
    update(snapshot, connection) {
      const current = pending || state;
      if (
        current.snapshot === snapshot &&
        Object.keys(connection).every((k) => connection[k] === current.connection[k])
      )
        return;
      if (snapshot && snapshot !== observed) {
        observed = snapshot;
        stage.observe(snapshot.panels, {
          retainMissing: connection.lost || snapshot.omitted_sections?.includes('inventory') ||
            snapshot.summary.complete_inventory === false,
        });
      }
      pending = { snapshot, connection };
      requestFlush();
    },
  };
}
