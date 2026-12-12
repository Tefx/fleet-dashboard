// Keep each row balanced, including when the roster is a prime size. Stop
// compressing once a tile only has room for identity, work and telemetry.
export function stageGrid(count, width, height) {
  const available = Math.max(1, count);
  const limit = Math.max(3, Math.floor((width + 6) / 202));
  const regular = Math.max(3, Math.floor((width + 10) / 277));
  const capacity = Math.min(
    available,
    available === 4
      ? 2
      : available <= 9
        ? 3
        : Math.min(limit, Math.max(regular, Math.ceil(available / Math.max(1, Math.floor(height / 130))))),
  );
  const rows = Math.ceil(available / capacity);
  const columns = Math.ceil(available / rows);
  const gap = Math.max(6, Math.min(16, Math.floor((height / rows) * 0.058)));
  const tile = Math.max(78, Math.floor((height - gap * (rows - 1)) / rows));
  const cell = (width - gap * (columns - 1)) / columns;
  const density =
    tile < 115
      ? 'mini'
      : tile < 180
        ? 'dense'
        : tile >= 385 && count <= 3
          ? 'solo'
          : tile >= 205
            ? 'roomy'
            : 'regular';
  // Use an integer grid for both the long and short rows.
  const short = Math.floor(available / rows);
  const tracks = columns === short ? columns : columns * short;
  const full = (available % rows) * columns;
  return {
    rows,
    columns,
    gap,
    tile,
    cell,
    density,
    tracks,
    span: (i) => tracks / (i < full ? columns : short),
  };
}

// Each session owns one position. Project progress belongs only to its orchestrator.
export function createOverview({
  state,
  ui,
  companions,
  projectOf,
  network,
  sessionKey,
  nUnread,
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
  emptyState,
  side,
  roster,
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

  let preview,
    openSignal = '',
    graph,
    history = [];
  let scoped = false,
    inboxKey = null;
  function geometry(n) {
    const css = getComputedStyle(roster);
    return stageGrid(
      n,
      roster.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight),
      roster.clientHeight - parseFloat(css.paddingBottom) - parseFloat(css.paddingTop),
    );
  }
  let alignStations = false;
  function draw() {
    // Match each row to its most detailed station before anchoring mail
    // and routes. Read every natural size before writing any constraints.
    if (alignStations) {
      const bands = new Map();
      for (const item of roster.querySelectorAll('.station')) {
        const top = item.offsetTop;
        const band = bands.get(top) || { height: Infinity, cells: [] };
        const identity = item.querySelector('.ov-ident');
        const height = identity.getBoundingClientRect().height;
        band.height = Math.min(band.height, height);
        band.cells.push({ identity, height });
        bands.set(top, band);
      }
      for (const { height, cells } of bands.values()) {
        for (const cell of cells) {
          if (height > 0 && cell.height > height) cell.identity.style.flex = '0 0 ' + height + 'px';
        }
      }
      alignStations = false;
    }
    network.drawWorkshop(roster, graph, state.selected);
  }
  function arrange(items) {
    alignStations = items.length > 1;
    const grid = geometry(items.length);
    roster.style.setProperty('--bands', String(grid.rows));
    roster.style.setProperty('--tracks', String(grid.tracks));
    roster.style.setProperty('--gutter', grid.gap + 'px');
    roster.style.setProperty(
      '--portrait',
      Math.round(Math.min(grid.tile * 0.44, grid.cell * 0.3, 136)) + 'px',
    );
    roster.dataset.density = grid.density;
    roster.dataset.motion = items.length > 12 ? 'crowd' : items.length > 4 ? 'team' : 'full';
    roster.dataset.slim = String(grid.cell < 256);
    roster.dataset.horizon = String(grid.tile >= 280 && grid.density === 'roomy');
    items.forEach((item, i) => {
      item.style.gridColumn = 'span ' + grid.span(i);
    });
  }
  function prepare() {
    graph = auxModel();
    if (inboxKey && sessionKey(state.selected) !== inboxKey) inboxKey = null;
    preview = null;
    history = [];
    for (const p of state.panels) {
      const row = projectOf(p);
      if (row?.owner !== p) continue;
      row.recent = recent(p);
      if (row.recent.length) history.push(row);
      if (row.key === state.previewKey) preview = row;
    }
    if (!preview) state.previewKey = null;
  }
  function expired() {
    return history.some((row) => row.recent.length !== recent(row.owner).length);
  }
  function planCount(panels) {
    const count = panels.filter((p) => projectOf(p)?.owner === p).length;
    return count
      ? b('ov-plan-count flex', () => forward('plan'), ico('ListTree', 15), count + ' Vectl')
      : null;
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
  function close() {
    const returnToAgent = state.expanded || state.previewKey;
    if (state.expanded) state.expanded = false;
    else if (state.previewKey) state.previewKey = null;
    else {
      state.route = null;
      inboxKey = null;
      state.unreadOnly = false;
    }
    side.scrollTop = 0;
    rerender();
    if (returnToAgent) roster.querySelector('[data-idx][aria-pressed=true]')?.focus({ preventScroll: true });
  }
  function inspect(p) {
    if (!state.narrow) state.expanded = true;
    pick(p);
    side.scrollTop = 0;
    side.focus({ preventScroll: true });
  }
  function togglePlan(row) {
    const key = preview === row ? null : row.key;
    state.expanded = false;
    pick(row.owner, false, key, true);
    if (key) roster.querySelector('#project-preview')?.scrollIntoView({ block: 'nearest' });
  }
  function progress(row) {
    const { plan, owner, name, scope, recent, future, other, extra } = row;
    const a = plan.active,
      next = future[0];
    const todo = a?.steps || [];
    const doing = todo.find((s) => ['in_progress', 'claimed', 'active'].includes(s.status));
    const ready = !doing && todo.find((s) => s.status === 'pending' && !s.locked);
    const complete = plan.complete;
    const shown = !complete && a && a.total > 0 && Number.isFinite(a.done);
    const phase = complete ? 'Complete' : a?.name || a?.id || 'No current phase';
    const phaseTitle = a?.name && !complete ? join(a.id, phase) : phase;
    const rest = other.length + extra + future.length;
    const after = complete ? '' : next ? join(next.id, next.name) : rest ? countWord(rest, 'open phase') : '';
    const last = recent[0];
    const now = doing || ready;
    const recentLabel = last && join(last.id, last.name);
    const recentTag = last
      ? sp(
          'ov-recent flex good',
          ico('CircleCheck', 13),
          sp('truncate', last.id, last.name ? sp('ov-recent-title', ' · ' + last.name) : null),
          ageTag((state.snapshot.generated_at_ms - last.ts) / 1000, 'small'),
          recent.length > 1 ? '+' + (recent.length - 1) : null,
        )
      : null;
    const trail = complete
      ? owner.detail.in_flight[0]?.summary || owner.message
      : now?.name || now?.id || (!after && owner.message);
    const btn = b(
      'ov-project',
      () => togglePlan(row),
      sp(
        'ov-phase flex',
        sp('ov-vectl flex', ico('ListTree', 14), 'Vectl'),
        sp('ov-name truncate', name),
        sp(
          'ov-title truncate ' + (complete ? 'good' : ''),
          complete ? ico('CircleCheck', 14) : null,
          phaseTitle,
        ),
        shown ? sp('ov-total', phaseTotals(a)) : null,
        ico(preview === row ? 'ChevronUp' : 'ChevronDown', 14, 'muted'),
      ),
      shown ? steps(a) : null,
      sp(
        'ov-project-next flex',
        recentTag,
        trail
          ? sp('truncate ov-task', ready ? 'Ready · ' : doing ? sp('ov-now', 'Now · ') : null, prose(trail))
          : null,
        after
          ? sp('flex ov-next', ico('ArrowRight', 12), sp('truncate', sp('ov-next-prefix', 'Next · '), after))
          : null,
      ),
    );
    btn.dataset.auxKey = 'preview' + row.key;
    btn.setAttribute('aria-expanded', String(preview === row));
    if (preview === row) btn.setAttribute('aria-controls', 'project-preview');
    btn.title = join(
      name,
      scope,
      owner.callsign,
      phaseTitle,
      shown && phaseTotals(a),
      trail,
      after && 'Next · ' + after,
      last && 'Finished · ' + recentLabel,
    );
    return div(
      'ov-assignment flex',
      btn,
      iconBtn('ArrowUpRight', 'Open ' + join(name, scope) + ' in Vectl', () => goProject(owner), 'ov-open'),
    );
  }

  function workload(p, row) {
    const primary = urgent(p) ? p.message : p.detail.in_flight[0]?.summary || p.message || p.detail.intent;
    const help = runCount(p);
    const slots = p.nunc?.slots || [];
    const note =
      slots[0]?.head || (p.detail.intent !== primary && p.detail.intent) || (!help && p.meta.branch);
    const summary = b(
      'ov-task-text',
      () => pick(p),
      sp('truncate ' + (urgent(p) ? 'amber' : ''), prose(primary || shortStatus(p))),
      note
        ? sp(
            'truncate ov-sub' + (slots[0]?.head || note === p.meta.branch ? ' ov-in-notes' : ''),
            ico(slots.length ? 'NotebookText' : note === p.meta.branch ? 'GitBranch' : 'ListChecks', 13),
            prose(note),
          )
        : null,
    );
    summary.title = join(primary, note);
    const lead = row?.owner;
    const related = lead
      ? label(
          b(
            'ov-lead flex',
            () => {
              if (state.narrow) togglePlan(row);
              else pick(lead);
              roster.querySelector('[data-idx][aria-pressed=true]')?.scrollIntoView({ block: 'nearest' });
            },
            ico('ArrowUpRight', 13),
            sp('truncate', lead.callsign),
          ),
          'Go to orchestrator ' + lead.callsign + ' · ' + row.name,
        )
      : null;
    return div('ov-workload flex', summary, related);
  }

  function crewTitle(team) {
    const names = team.roles.map(({ persona, count }) => roleName(persona) + (count > 1 ? ' ×' + count : ''));
    if (team.unknown) names.push(countWord(team.unknown, 'subagent'));
    return names.join(' · ');
  }

  function cast(team) {
    return team.roles.slice(0, 3).map((r) => avatar({ persona: r.persona }, 'child', 'portrait'));
  }
  function crew(p) {
    const team = companions(p);
    if (!team.count) return null;
    // One portrait per distinct specialty, with the exact headcount beside it.
    const faces = cast(team);
    return label(
      sp(
        'ov-crew flex',
        faces.length ? sp('ov-cast flex', faces) : ico('Workflow', 14),
        sp('ov-crew-count', sp('ov-larva', 'Larva '), team.count),
        sp('ov-crew-name truncate', crewTitle(team)),
      ),
      'Larva ' + team.count + ' · ' + crewTitle(team),
    );
  }

  function resources(p, stage) {
    const runs = runCount(p),
      slots = memoryCount(p),
      unread = nUnread(p);
    const count = (key, name, value, cls = '') =>
      value
        ? label(sp('ov-stat flex ' + cls, ico(key, 13), sp('ov-stat-name', name), value), name + ' ' + value)
        : null;
    const btn = b(
      'ov-resources',
      () => inspect(p),
      sp(
        'flex ov-metrics',
        !runs && !slots && !p.meta.rem && !unread ? sp('ov-repo truncate', p.repo_name) : null,
        stage ? crew(p) : count('Workflow', 'Larva', runs),
        count('NotebookText', 'Nunc', slots),
        p.meta.rem
          ? label(sp('ov-stat flex', ico('Bell', 12), p.meta.rem), countWord(p.meta.rem, 'reminder'))
          : null,
        !stage && unread
          ? label(sp('ov-stat flex accent', ico('Mail', 13), unread), unread + ' unread')
          : null,
      ),
      sp(
        'flex ov-device',
        sp('truncate ov-ctx', 'CTX ' + pct(p.meta.ctx)),
        ageTag(p.age_sec, 'ov-age'),
        ico('ChevronRight', 14),
      ),
    );
    btn.title = join(
      'Inspect ' + p.callsign,
      runs && 'Larva ' + runs,
      runs && crewTitle(companions(p)),
      slots && 'Nunc ' + slots,
      p.meta.rem && countWord(p.meta.rem, 'reminder'),
      unread && unread + ' unread',
      'Context ' + pct(p.meta.ctx),
    );
    btn.setAttribute('aria-label', btn.title);
    return btn;
  }

  function notes(p, owned) {
    const notes = [];
    function add(icon, title, body) {
      if (body) notes.push(sp('ov-note', ico(icon, 15), sp('muted', title), sp('truncate', prose(body))));
    }
    if (owned) {
      const active = owned.plan.active;
      const upcoming = (active?.steps || []).filter((s) => s.status === 'pending' && !s.locked);
      const hasClaim = (active?.steps || []).some((s) =>
        ['claimed', 'in_progress', 'active'].includes(s.status),
      );
      const step = upcoming[hasClaim ? 0 : 1];
      if (step) add('ListChecks', 'Ready', step.name || step.id);
    }
    const team = companions(p);
    if (team.count) add('Workflow', 'Larva', crewTitle(team));
    add('NotebookText', 'Nunc', p.nunc?.slots?.[0]?.head);
    if (p.meta.branch && (!owned || !notes.length)) add('GitBranch', 'Branch', p.meta.branch);
    return notes.length ? b('ov-notes', () => inspect(p), notes.slice(0, 3)) : null;
  }

  function agent(p, stage, groupName, small, groupSize, groupId) {
    const row = projectOf(p),
      isOwner = row?.owner === p;
    const badge = stage && state.group === 'urgency' && !p.stale && groupName === shortStatus(p);
    const location = stage
      ? join(
          !badge && !['persona', 'priority'].includes(state.group) && role(p),
          state.group !== 'mission' && p.repo_name,
          !['host', 'session'].includes(state.group) && p.host_id,
        )
      : join(state.group === 'persona' ? p.repo_name : role(p), p.host_id);
    const portrait = avatar(p, stage ? 'hero' : 'large');
    const ident = press(
      b(
        'ov-ident flex',
        () => pick(p),
        stage
          ? sp('station-pilot', portrait, runCount(p) ? sp('ov-companions', cast(companions(p))) : null)
          : portrait,
        sp(
          'ov-id-text',
          sp(
            'ov-agent-cap flex',
            el('strong', 'truncate', p.callsign),
            sp(
              'rail-state flex ' + (p.stale ? 'amber' : status[p.display_state][2]),
              sp('signal-dot'),
              p.stale
                ? 'Stale'
                : badge
                  ? ui.groupCaption(groupName, groupSize, groupId, 'group-state')
                  : shortStatus(p),
            ),
          ),
          stage
            ? groupName && !badge
              ? ui.groupCaption(groupName, groupSize, groupId, 'ov-persona')
              : sp('ov-persona truncate', role(p))
            : null,
          sp('ov-sub truncate', location),
        ),
      ),
      state.selected === p,
    );
    ident.dataset.idx = state.panels.indexOf(p);
    ident.dataset.session = sessionKey(p);
    ident.title = join(
      p.callsign,
      stage && groupName && groupName !== role(p) && groupName,
      role(p),
      p.host_id,
      p.repo_name,
      p.meta.branch,
      p.session_label,
      shortStatus(p),
    );
    const unread = nUnread(p);
    const ids = stage
      ? graph.actors.filter((a) => a.panel_key === p.panel_key && a.kind !== 'human').map((a) => a.id)
      : [];
    const latest =
      ids.length &&
      graph.signals.find((s) =>
        unread ? s.unread && ids.includes(graph.pair(s)[1]) : graph.pair(s).some((id) => ids.includes(id)),
      );
    const description = latest && graph.pair(latest).map(graph.name).join(' → ');
    const mail =
      stage && (unread || latest)
        ? label(
            b(
              'station-mail ov-mail' + (unread && !graph.stale ? ' incoming' : ''),
              () => {
                state.expanded = false;
                pick(p);
                // The envelope belongs to a recipient. A generic actor filter also
                // includes mail the agent sent that somebody else has not yet read.
                inboxKey = sessionKey(p);
                state.route = ids.length === 1 ? ids : null;
                state.unreadOnly = !!unread && !graph.stale;
                rerender();
                const ledger = side.querySelector('#overview-ledger');
                ledger?.querySelector('.ov-messages')?.scrollTo(0, 0);
                ledger?.querySelector('.ov-signal, .ov-clear')?.focus({ preventScroll: true });
              },
              ico('Mail', 15),
              unread || null,
            ),
            join(
              'Cito for ' + p.callsign,
              unread && unread + ' unread',
              description,
              graph.stale && 'Last known',
            ),
          )
        : null;
    const line = el(
      'article',
      'ov-agent-row' + (isOwner ? ' ov-owner' : '') + (state.selected === p ? ' ov-selected' : ''),
      ident,
      mail,
      isOwner ? progress(row) : workload(p, row),
      stage && small ? notes(p, isOwner && row) : null,
      resources(p, stage),
      !stage && isOwner && preview === row ? stepPreview(row) : null,
    );
    if (stage) {
      line.classList.add('station');
      line.dataset.panelKey = p.panel_key;
    }
    line.dataset.state = p.stale ? 'stale' : p.display_state;
    line.setAttribute('aria-label', join(p.callsign, role(p), p.host_id));
    return line;
  }

  function focusCard(p) {
    if (!p) return null;
    const team = companions(p),
      slots = p.nunc?.slots || [];
    const focus = p.detail.intent || p.detail.in_flight[0]?.summary || p.message;
    return el(
      'section',
      'ov-focus',
      b(
        'ov-profile flex',
        () => inspect(p),
        avatar(p, 'large'),
        sp(
          'fill ov-cell',
          el('strong', 'truncate', p.callsign),
          sp('ov-sub truncate', join(role(p), p.repo_name, p.meta.branch)),
        ),
        sp('ov-link flex', 'Inspect', ico('ChevronRight', 14)),
      ),
      urgent(p) ? ticket(p) : focus ? div('ov-intent', prose(focus)) : null,
      team.count
        ? b(
            'ov-info flex ov-team-label',
            () => inspect(p),
            ico('Workflow', 14),
            'Larva ' + team.count,
            sp('ov-roles', crewTitle(team)),
          )
        : null,
      !urgent(p) && slots.length
        ? b(
            'ov-info flex',
            () => inspect(p),
            ico('NotebookText', 14),
            'Nunc',
            sp('truncate', prose(slots.map((s) => s.head).join(', '))),
          )
        : null,
    );
  }

  function filter(ids, key) {
    inboxKey = null;
    if (!ids.length) scoped = false;
    const p =
      ids.length === 1 &&
      state.panels.find((x) => x.panel_key === graph.actors.find((a) => a.id === ids[0])?.panel_key);
    state.expanded = false;
    state.unreadOnly = false;
    if (p && !state.narrow && p !== state.selected) pick(p);
    state.route = ids.length ? ids : null;
    side.scrollTop = 0;
    rerender();
    const container = state.narrow ? roster : side;
    const target = Array.from(container.querySelectorAll('[data-aux-key]')).find(
      (n) => n.dataset.auxKey === key,
    );
    target?.focus({ preventScroll: true });
  }
  function topology(z) {
    const chart = network.createNetwork({
      cito: z,
      panels: state.panels,
      avatar,
      focusPanel: state.selected,
      selected: z.selection,
      select: filter,
      controlsId: 'overview-ledger',
    });
    chart.dataset.scroll = 'network';
    const omitted = z.topology.omitted_active_routes;
    return el(
      'section',
      'ov-network' + (z.actors.length > 10 ? ' ov-busy-network' : ''),
      heading(
        'Cito network',
        null,
        link(join(countWord(z.actors.length, 'peer'), countWord(z.routes.length, 'route')), () =>
          openCito(state.route, state.unreadOnly),
        ),
      ),
      z.status || omitted
        ? div('muted small', join(z.status, omitted && countWord(omitted, 'route') + ' omitted'))
        : null,
      chart,
    );
  }

  function signal(s, z) {
    const pair = z.pair(s),
      key = JSON.stringify([s.sig || s.id, s.ts, ...pair]);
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
          s.unread ? sp('new') : ico('MessagesSquare', 13, 'muted'),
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
  }
  function pulse(e, p) {
    const progress = e.kind === 'vectl_progress';
    const title = p?.callsign || e.actor;
    const message = e.action && title ? title + ' ' + e.action : e.text || readable(e.to);
    const row = el(
      p ? 'button' : 'div',
      'ov-event flex',
      ico(progress || e.to === 'done' ? 'CircleCheck' : 'Activity', 14, progress ? 'good' : 'muted'),
      sp('truncate fill', message),
      Number.isFinite(e.ts)
        ? ageTag(Math.max(0, (state.snapshot.generated_at_ms - e.ts) / 1000), 'small muted')
        : null,
    );
    row.title = join(message, e.reason, Number.isFinite(e.ts) && time(e.ts));
    if (p) row.onclick = () => (progress && projectOf(p)?.owner ? togglePlan(projectOf(p)) : pick(p));
    return row;
  }
  function activity(z) {
    const p = state.selected;
    const ids = new Set(z.actors.filter((a) => p && a.panel_key === p.panel_key).map((a) => a.id));
    const timeline = [];
    const inbox = inboxKey && p && sessionKey(p) === inboxKey;
    const signalView = inbox || state.route || state.unreadOnly;
    const messages = z.signals.filter((s) =>
      inbox
        ? state.unreadOnly
          ? ids.has(z.pair(s)[1])
          : z.pair(s).some((id) => ids.has(id))
        : z.matchesRoute(s),
    );
    const unread = inbox
      ? nUnread(p)
      : z.selection.length
        ? messages.filter((s) => s.unread).length
        : z.count;
    for (const s of messages) {
      if (state.unreadOnly && !s.unread) continue;
      timeline.push({ ts: s.ts, related: z.pair(s).some((id) => ids.has(id)), s });
    }
    if (!signalView) {
      const panels = new Map(state.panels.map((x) => [x.panel_key, x]));
      for (const e of state.snapshot.events) {
        const panel = panels.get(e.panel_key);
        if (e.kind === 'vectl_progress' && projectOf(panel)?.owner && projectOf(panel).owner !== panel)
          continue;
        timeline.push({ ts: e.ts, related: !!panel && panel === p, e, panel });
      }
    }
    const selectedOnly = scoped && !signalView && p;
    const filtered = timeline.filter((t) => !selectedOnly || t.related).sort((a, b) => b.ts - a.ts);
    const rows = [];
    for (let i = 0; i < filtered.length; i++) {
      const t = filtered[i];
      // A host reconnect can otherwise displace every message in the activity column.
      if (t.e && ['joined', 'left'].includes(t.e.kind)) {
        let j = i + 1;
        while (filtered[j]?.e?.kind === t.e.kind && t.ts - filtered[j].ts < 2000) j++;
        if (j - i > 2) {
          rows.push(
            b(
              'ov-event flex',
              () => forward('pulse'),
              ico('Activity', 14, 'muted'),
              sp('fill', countWord(j - i, 'agent') + ' ' + t.e.kind),
              ico('ChevronRight', 14, 'muted'),
            ),
          );
          i = j - 1;
          continue;
        }
      }
      rows.push(t.s ? signal(t.s, z) : pulse(t.e, t.panel));
    }
    const clear =
      state.route || inbox
        ? label(
            b(
              'ov-clear flex',
              () => filter([]),
              sp('truncate', inbox ? p.callsign : z.selection.map(z.name).join(' / ')),
              ico('X', 14),
            ),
            'Clear route filter',
          )
        : null;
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
    const scope =
      p && !signalView
        ? press(
            b(
              'ov-scope flex',
              () => {
                scoped = !scoped;
                rerender();
              },
              sp('truncate', scoped ? 'All agents' : p.callsign),
            ),
            scoped,
          )
        : null;
    const section = el(
      'section',
      'ov-activity',
      heading(
        inbox && state.unreadOnly
          ? 'Inbox'
          : signalView
            ? 'Signals'
            : selectedOnly
              ? p.callsign + ' · Activity'
              : 'Activity',
        null,
        div(
          'flex gap',
          scope,
          toggle,
          iconBtn('ArrowUpRight', signalView ? 'Open signal ledger' : 'Open Fleet Pulse', () =>
            signalView ? openCito(state.route, state.unreadOnly) : forward('pulse'),
          ),
        ),
      ),
      clear,
      rows.length
        ? scroll('messages', rows)
        : div(
            'muted small ov-empty',
            z.omitted
              ? z.status
              : inbox && unread
                ? 'No preview for this inbox in the current update.'
                : 'No matching activity.',
          ),
    );
    section.id = 'overview-ledger';
    return section;
  }
  function context() {
    if (state.expanded && state.selected && !state.narrow)
      return div(
        'ov-inspecting',
        b('go-back flex link', close, ico('ArrowLeft', 14), 'Back to overview'),
        inspector(state.selected),
      );
    const z = graph;
    return div(
      'ov-side',
      state.narrow ? null : preview && !state.compact ? stepPreview(preview) : focusCard(state.selected),
      canDockCito() && (z.actors.length || z.routes.length) ? topology(z) : null,
      activity(z),
      !state.panels.length ? div('muted small', emptyState()) : null,
    );
  }
  return {
    prepare,
    geometry,
    arrange,
    draw,
    agent,
    context,
    planCount,
    expired,
    close,
    scope: () => {
      scoped = true;
      inboxKey = null;
    },
    hasInbox: () => !!inboxKey,
  };
}
