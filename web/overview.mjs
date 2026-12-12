// Keep projects and the roster independent. A selection changes context, never coverage.
export function createOverview({
  state,
  ui,
  board,
  network,
  planTools,
  recentFor,
  auxModel,
  auxTime,
  canDockCito,
  avatar,
  pick,
  goProject,
  forward,
  openCito,
  rerender,
  inspector,
  ticket,
  ageTag,
  role,
  roleName,
  prose,
  partition,
  matches,
  reset,
  emptyState,
  side,
  detail,
  hostSummary,
}) {
  const {
    el,
    div,
    sp,
    b,
    label,
    press,
    ico,
    iconBtn,
    steps,
    phaseTotals,
    countWord,
    runCount,
    memoryCount,
    shortStatus,
    urgent,
    status,
    readable,
    pct,
    time,
  } = ui;
  const join = (...values) => values.filter(Boolean).join(' · ');
  const recent = (p) => recentFor(p, state.windowMinutes);
  let recentCount = 0;
  let preview;
  let openSignal = '';
  function expired() {
    return (
      recentCount > 0 &&
      recentCount !==
        board.projects(state.panels, planTools, recent).reduce((total, r) => total + r.recent.length, 0)
    );
  }
  function scroll(key, ...content) {
    const box = div('ov-scroll ov-' + key, ...content);
    box.dataset.scroll = key;
    return box;
  }
  function heading(name, count, action) {
    return div(
      'line ov-heading',
      el('h2', 'flex', name, count != null ? sp('ov-count', count) : null),
      action,
    );
  }
  function link(name, fn) {
    return b('flex ov-link', fn, name, ico('ChevronRight', 14));
  }
  function stepPreview(row) {
    const { plan, panel, name, scope, future, other, extra, recent } = row;
    const active = plan.active;
    const todo = (active?.steps || []).filter((s) => !['done', 'completed', 'skipped'].includes(s.status));
    function upcoming(title, list) {
      if (!list.length) return null;
      return div(
        'ov-upcoming',
        sp('small muted', title),
        list.map((item) => div('flex', sp('mono', item.id), sp('', item.name || readable(item.status)))),
      );
    }
    const section = el(
      'section',
      'ov-step-preview',
      div(
        'line ov-heading',
        el('h2', 'truncate', join(name, scope)),
        div(
          'flex gap',
          link('Vectl', () => goProject(panel)),
          iconBtn('X', 'Close project preview', close),
        ),
      ),
      scroll(
        'steps-' + row.key,
        sp(
          'ov-phase',
          active
            ? join(active.id, active.name, phaseTotals(active))
            : plan.complete
              ? 'All phases complete'
              : 'No current phase',
        ),
        todo.map((s) => {
          const [text, icon, tone] = ui.stepStyle(s);
          return div('ov-step', sp('flex ' + tone, ico(icon, 14), text), sp('', s.name || s.id));
        }),
        active?.omitted_steps
          ? div('muted small', countWord(active.omitted_steps, 'step') + ' omitted')
          : null,
        upcoming('Up next', future),
        upcoming('Other open phases', other),
        extra ? div('muted small', countWord(extra, 'open phase') + ' outside the reported pipeline') : null,
        upcoming('Completed in the last ' + state.windowMinutes + 'm', recent),
      ),
    );
    section.id = 'project-preview';
    return section;
  }
  function togglePreview(row) {
    state.expanded = false;
    const key = preview === row ? null : row.key;
    if (state.narrow) {
      state.previewKey = key;
      rerender();
    } else {
      side.scrollTop = 0;
      pick(row.observers.find(urgent) || row.panel, false, key);
    }
  }
  function project(row) {
    const { panel, plan, observers, name, scope, future, other, extra } = row;
    const { active, complete } = plan;
    const stale = panel.stale || state.connection.lost;
    const busy = observers.filter(urgent).length;
    const owner = observers.map((p) => p.callsign).join(', ');
    const phase = complete
      ? 'Complete'
      : active
        ? [active.id, active.name].filter(Boolean).join('  ')
        : 'No current phase';
    const next = future[0];
    const count = other.length + extra + future.length;
    const upcoming = complete
      ? ''
      : next
        ? [next.id, next.name].filter(Boolean).join('  ')
        : count
          ? countWord(count, 'other open phase')
          : active && plan.total_phases - plan.done_phases === 1
            ? 'Final phase'
            : '—';
    const current =
      active?.steps?.filter((s) => ['claimed', 'in_progress', 'active'].includes(s.status)) || [];
    const task = current[0] || active?.steps?.find((s) => s.status === 'pending' && !s.locked);
    const progress = active && active.total > 0 && Number.isFinite(active.done);
    const subhead = stale
      ? 'Last known'
      : busy
        ? 'Needs input · ' +
          observers
            .filter(urgent)
            .map((p) => p.callsign)
            .join(', ')
        : owner;
    const item = press(
      b(
        'ov-project',
        () => togglePreview(row),
        sp(
          'ov-cell',
          sp('truncate ov-name', name),
          sp('truncate small ' + (busy || stale ? 'amber' : 'muted'), join(scope, subhead)),
        ),
        sp(
          'ov-cell',
          sp(
            'line ov-phase',
            sp('ov-phase-name ' + (complete ? 'good' : ''), complete ? ico('CircleCheck', 15) : null, phase),
            progress ? sp('ov-total', phaseTotals(active)) : null,
          ),
          progress
            ? steps(active)
            : sp(
                'muted small truncate',
                complete && plan.total_steps != null ? countWord(plan.total_steps, 'step') : 'No step counts',
              ),
          task
            ? sp(
                'ov-task truncate',
                current.length ? '' : 'Ready · ',
                task.name || task.id,
                current.length > 1 ? ' +' + (current.length - 1) : '',
              )
            : null,
        ),
        sp(
          'ov-cell ov-next',
          sp('ov-next-name', upcoming || (state.narrow ? '' : '—')),
          next
            ? sp(
                'truncate muted small',
                join(
                  next.total != null && countWord(next.total, 'step'),
                  count > 1 && '+' + (count - 1) + ' more',
                ),
              )
            : null,
        ),
      ),
      observers.includes(state.selected),
    );
    item.setAttribute('aria-expanded', String(row === preview));
    if (row === preview) item.setAttribute('aria-controls', 'project-preview');
    item.title = join(
      name,
      scope,
      owner,
      phase,
      progress && phaseTotals(active),
      task?.name,
      upcoming && 'Next · ' + upcoming,
    );
    item.dataset.auxKey = 'project' + row.key;
    const expand = iconBtn(
      'ArrowUpRight',
      'Open ' + name + (scope ? ' · ' + scope : '') + ' in Vectl',
      () => goProject(panel),
      'ov-open',
    );
    const line = div('ov-project-row' + (complete ? ' ov-complete' : ''), item, expand);
    return state.narrow && preview === row ? [line, stepPreview(row)] : line;
  }
  function projectBoard() {
    const rows = board.projects(state.panels, planTools, recent);
    preview = rows.find((row) => row.key === state.previewKey);
    if (!preview) state.previewKey = null;
    const done = rows.flatMap((row) => row.recent.map((r) => ({ row, r }))).sort((a, b) => b.r.ts - a.r.ts);
    recentCount = done.length;
    if (!rows.length) return null;
    const table = scroll('projects', rows.map(project));
    const history = done.length
      ? div(
          'ov-recent flex',
          sp('good flex', ico('CircleCheck', 15), 'Last ' + state.windowMinutes + 'm'),
          div(
            'ov-completions flex',
            done.map(({ row, r }) =>
              b(
                'flex',
                () => goProject(row.panel),
                join(row.name, r.id, r.name),
                ageTag((state.snapshot.generated_at_ms - r.ts) / 1000),
              ),
            ),
          ),
        )
      : null;
    const section = el(
      'section',
      'ov-board',
      heading(
        'Vectl plans',
        rows.length,
        link('Vectl', () => forward('plan')),
      ),
      div('ov-labels', sp('', 'Project'), sp('', 'Current phase'), sp('', 'Up next')),
      table,
      history,
    );
    section.setAttribute('aria-label', 'Project progress');
    section.classList.toggle('ov-dense', rows.length > 4);
    section.classList.toggle('ov-packed', rows.length > 6);
    section.classList.toggle(
      'ov-final',
      rows.every((r) => !r.future.length && !r.other.length && !r.extra),
    );
    return section;
  }
  function close() {
    if (state.expanded) state.expanded = false;
    else if (state.previewKey) state.previewKey = null;
    else {
      state.route = null;
      state.unreadOnly = false;
    }
    side.scrollTop = 0;
    rerender();
  }
  function filter(ids, key) {
    state.route = ids.length ? ids : null;
    state.previewKey = null;
    state.expanded = false;
    side.scrollTop = 0;
    rerender();
    const target = Array.from(detail.querySelectorAll('[data-aux-key]')).find(
      (n) => n.dataset.auxKey === key,
    );
    target?.focus({ preventScroll: true });
  }
  function topology(z) {
    const chart = network.createNetwork({
      cito: z,
      panels: state.panels,
      ui,
      avatar,
      compact: false,
      selected: z.selection,
      select: filter,
      controlsId: 'overview-ledger',
    });
    chart.dataset.scroll = 'network';
    const omissions = z.topology.omitted_active_routes;
    return el(
      'section',
      'ov-network',
      heading(
        'Cito network',
        null,
        link(join(countWord(z.actors.length, 'peer'), countWord(z.routes.length, 'route')), () =>
          openCito(state.route, state.unreadOnly),
        ),
      ),
      z.status || omissions
        ? div('small muted', join(z.status, omissions && countWord(omissions, 'route') + ' omitted'))
        : null,
      chart,
    );
  }
  function signals(z) {
    const signals = z.signals
      .filter((s) => (!state.unreadOnly || s.unread) && z.selection.every((id) => z.pair(s).includes(id)))
      .sort((a, b) => b.ts - a.ts);
    const clear = state.route
      ? label(
          b(
            'ov-clear flex',
            () => filter([]),
            sp('truncate', z.selection.map(z.name).join(' / ')),
            ico('X', 14),
          ),
          'Clear route filter',
        )
      : null;
    const unread = z.selection.length ? signals.filter((s) => s.unread).length : z.count;
    const toggle =
      unread || state.unreadOnly
        ? press(
            b(
              'ov-unread',
              () => {
                state.unreadOnly = !state.unreadOnly;
                rerender();
              },
              state.unreadOnly ? 'Show all' : unread + ' unread',
            ),
            state.unreadOnly,
          )
        : null;
    const rows = signals.map((s) => {
      const pair = z.pair(s);
      const key = JSON.stringify([s.sig || s.id, s.ts, ...pair]);
      const expanded = key === openSignal;
      const row = b(
        'ov-signal',
        () => {
          openSignal = expanded ? '' : key;
          rerender();
          if (!expanded)
            document.querySelector('.ov-signal[aria-expanded=true]')?.scrollIntoView({ block: 'nearest' });
        },
        sp(
          'line',
          sp(
            'flex ov-endpoints',
            s.unread ? sp('new') : null,
            sp('truncate', z.name(pair[0])),
            ico('ArrowRight', 13, 'muted'),
            sp('truncate', z.name(pair[1])),
          ),
          auxTime(s.ts),
        ),
        sp('ov-body' + (expanded ? '' : ' truncate'), prose(s.text || 'Preview unavailable')),
      );
      row.dataset.auxKey = 'signal' + key;
      row.setAttribute('aria-expanded', String(expanded));
      row.title = s.text || 'Preview unavailable';
      return row;
    });
    const section = el(
      'section',
      'ov-mail',
      heading(
        'Signals',
        signals.length,
        div(
          'flex gap',
          toggle,
          iconBtn('ArrowUpRight', 'Open signal ledger', () => openCito(state.route, state.unreadOnly)),
        ),
      ),
      clear,
      rows.length
        ? scroll('messages', rows)
        : div('muted small ov-empty', z.omitted ? z.status : 'No matching signals.'),
    );
    section.id = 'overview-ledger';
    return section;
  }
  function events() {
    const items = [...state.snapshot.events].sort((a, b) => b.ts - a.ts);
    const panels = new Map(state.panels.map((p) => [p.panel_key, p]));
    const rows = items.map((e) => {
      const p = panels.get(e.panel_key);
      const progress = e.kind === 'vectl_progress';
      const tone =
        progress || e.to === 'done'
          ? 'good'
          : ['blocked', 'error', 'unattended'].includes(e.to)
            ? 'amber'
            : 'muted';
      const summary = e.action && e.actor ? e.actor + ' ' + e.action : e.text || readable(e.to);
      const n = el(
        p ? 'button' : 'div',
        'ov-event flex',
        sp('mono muted', Number.isFinite(e.ts) ? time(e.ts) : '—'),
        ico(progress ? 'CircleCheck' : 'CircleDot', 13, tone),
        sp('truncate', summary),
      );
      n.title = join(summary, e.reason);
      if (p) n.onclick = () => (progress && p.plan ? goProject(p) : pick(p));
      return n;
    });
    return el(
      'section',
      'ov-pulse',
      heading(
        'Fleet Pulse',
        null,
        link('History', () => forward('pulse')),
      ),
      rows.length
        ? scroll('events', rows)
        : div(
            'ov-empty muted small',
            state.snapshot.omitted_sections?.includes('events') ? 'History omitted' : 'No recent changes.',
          ),
    );
  }
  function inspect(p) {
    if (!state.narrow) state.expanded = true;
    pick(p);
    side.scrollTop = 0;
    side.focus({ preventScroll: true });
  }
  function focusCard(p) {
    if (!p) return div('ov-empty muted', emptyState());
    const activity = p.detail.in_flight[0]?.summary || p.message || p.detail.intent || p.repo_name;
    return el(
      'section',
      'ov-focus',
      b(
        'ov-profile flex',
        () => inspect(p),
        avatar(p, 'large'),
        sp(
          'fill ov-cell',
          sp(
            'flex',
            el('strong', 'truncate', p.callsign),
            sp('rail-state flex ' + status[p.display_state][2], sp('signal-dot'), shortStatus(p)),
          ),
          sp('truncate small muted', join(role(p), p.repo_name, 'CTX ' + pct(p.meta.ctx))),
        ),
        ico('ChevronRight', 16, 'muted'),
      ),
      urgent(p) ? ticket(p) : div('ov-work', prose(activity)),
    );
  }
  function resources() {
    const panels = state.panels.filter(
      (p) => runCount(p) || p.meta.rem || memoryCount(p) || p.nunc?.slots?.length,
    );
    if (!panels.length) return null;
    const sum = (fn) => panels.reduce((n, p) => n + fn(p), 0);
    const list = panels.map((p) => {
      const runs = (p.detail.subagents || []).map((r) =>
        join(roleName(r.persona), r.active_tool || readable(r.status)),
      );
      const slots = (p.nunc?.slots || []).map((s) => s.head);
      const counts = join(
        runCount(p) && countWord(runCount(p), 'run'),
        p.meta.rem && countWord(p.meta.rem, 'reminder'),
        memoryCount(p) && countWord(memoryCount(p), 'slot'),
      );
      const content = join(runs.join(', '), slots.join(', '));
      const item = b(
        'ov-resource',
        () => inspect(p),
        sp('line', sp('truncate', p.callsign), sp('muted small truncate', counts)),
        runs.length ? sp('truncate small muted', ico('Workflow', 12), runs.join(', ')) : null,
        slots.length ? sp('truncate small muted', ico('NotebookText', 12), prose(slots.join(', '))) : null,
      );
      item.title = join(p.callsign, counts, content);
      return item;
    });
    return el(
      'section',
      'ov-resources',
      div(
        'ov-heading flex',
        el('h2', 'flex', ico('Workflow', 16), 'Larva', sp('ov-count', sum(runCount))),
        el('h2', 'flex', ico('NotebookText', 16), 'Nunc', sp('ov-count', sum(memoryCount))),
      ),
      scroll('sessions', list),
    );
  }
  function mobileRoster() {
    const [groups] = partition(matches());
    return el(
      'section',
      'ov-mobile',
      heading(
        'Agents',
        state.panels.length,
        link('Directory', () => forward('stage')),
      ),
      groups.length
        ? div(
            'ov-grid',
            groups.flatMap(([, panels]) =>
              panels.map((p) =>
                b(
                  'flex',
                  () => pick(p),
                  avatar(p, 'tiny'),
                  sp(
                    'ov-cell',
                    el('strong', 'truncate', p.callsign),
                    sp('truncate small ' + status[p.display_state][2], shortStatus(p)),
                  ),
                ),
              ),
            ),
          )
        : state.panels.length
          ? b('link', reset, 'Clear filters')
          : div('muted small', emptyState()),
    );
  }
  function activityList() {
    return el(
      'section',
      'ov-board',
      heading(
        'Sessions',
        state.panels.length,
        link('Directory', () => forward('stage')),
      ),
      scroll(
        'sessions-list',
        state.panels.map((p) =>
          b(
            'flex ov-session',
            () => pick(p),
            el('strong', 'truncate', p.callsign),
            sp('truncate fill', prose(p.detail.in_flight[0]?.summary || p.message || p.repo_name)),
            ageTag(p.age_sec),
          ),
        ),
      ),
    );
  }
  function main() {
    const z = auxModel();
    const hasNetwork = z.actors.length || z.routes.length;
    const plans = projectBoard();
    const onPhone = state.narrow;
    const attention = onPhone && state.panels.find(urgent);
    return div(
      'ov-main' + (hasNetwork ? '' : ' ov-no-graph'),
      attention
        ? b(
            'ov-attention flex',
            () => pick(attention),
            ico('MessageCircleQuestion', 16),
            sp('truncate', attention.callsign + ' · ', prose(attention.message || shortStatus(attention))),
            ico('ChevronRight', 16),
          )
        : null,
      plans,
      !plans && !onPhone && state.panels.length ? activityList() : null,
      onPhone ? mobileRoster() : null,
      hasNetwork ? topology(z) : null,
      onPhone && canDockCito() ? signals(z) : null,
      onPhone ? resources() : null,
      onPhone || !hasNetwork ? events() : null,
      onPhone && state.snapshot.hosts.length
        ? el(
            'section',
            'ov-hosts',
            heading(
              'Hosts',
              state.snapshot.hosts.length,
              link('Details', () => forward('hosts')),
            ),
            state.snapshot.hosts.map((h) => hostSummary(h, false)),
          )
        : null,
    );
  }
  function sidebar() {
    if (state.expanded && state.selected)
      return div(
        'ov-inspecting',
        b('go-back flex link', close, ico('ArrowLeft', 14), 'Back to overview'),
        inspector(state.selected),
      );
    const z = auxModel();
    return div(
      'ov-side',
      focusCard(state.selected),
      preview ? stepPreview(preview) : resources(),
      canDockCito() ? signals(z) : null,
      z.actors.length || z.routes.length ? events() : null,
    );
  }
  return { main, sidebar, close, expired };
}
