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
    // Reserve space for identity and telemetry even when many plans run at once.
    parallelRows: tile < 140 ? 0 : tile < (density === 'solo' ? 475 : 260) ? 1 : 2,
    tracks,
    span: (i) => tracks / (i < full ? columns : short),
  };
}

export function syncChildren(parent, children) {
  const wanted = new Set(children);
  for (const child of Array.from(parent.childNodes)) {
    if (!wanted.has(child)) child.remove();
  }
  let cursor = parent.firstChild;
  for (const child of children) {
    if (child === cursor) cursor = cursor.nextSibling;
    else parent.insertBefore(child, cursor);
  }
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
  avatar,
  pick: pickPanel,
  goProject: openProject,
  forward,
  openCito,
  rerender,
  inspector,
  ticket,
  ageTag,
  elapsed = () => 0,
  presentation = (p) => ({ state: p.display_state, thinking: p.thinking }),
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
    ago,
  } = ui;
  const join = (...values) => values.filter(Boolean).join(' · ');
  const claimLabel = (count) => countWord(count, 'step') + ' claimed in other phases';
  const recent = (p) => recentFor(p, state.windowMinutes);
  const cards = new Map();
  let current = new Map();
  const pick = (p, ...args) => pickPanel(current.get(sessionKey(p)) || p, ...args);
  const goProject = (p) => openProject(current.get(sessionKey(p)) || p);
  const stageDirty = () => { routesDirty = true; };

  let preview,
    openSignal = '',
    graph,
    history = [];
  const listeners = new Map(), recentMail = new Map(), unreadTo = new Map();
  const visibleTeams = new Map();
  let crewTimer;
  function scheduleCrew() {
    clearTimeout(crewTimer);
    const deadline = Math.min(Infinity, ...Array.from(visibleTeams.values(), (entry) => entry.deadline));
    if (!Number.isFinite(deadline)) return;
    crewTimer = setTimeout(() => {
      const now = performance.now();
      for (const entry of visibleTeams.values()) {
        if (entry.deadline <= now) {
          entry.roles = entry.next;
          entry.key = entry.nextKey;
          entry.deadline = Infinity;
        }
      }
      if (state.view === 'overview' && !document.hidden) rerender();
      scheduleCrew();
    }, Math.ceil(Math.max(0, deadline - performance.now())));
  }
  function visibleCrew(id, roles) {
    const key = JSON.stringify(roles);
    let entry = visibleTeams.get(id);
    if (!entry) {
      entry = { key, roles, nextKey: key, next: roles, deadline: Infinity };
      visibleTeams.set(id, entry);
    } else if (key !== entry.nextKey) {
      entry.nextKey = key;
      entry.next = roles;
      if (key === entry.key) entry.deadline = Infinity;
      else if (!Number.isFinite(entry.deadline)) entry.deadline = performance.now() + 400;
      scheduleCrew();
    }
    return entry.roles;
  }
  let scoped = false,
    inboxKey = null;
  let measured, gridKey = '', gridSize = -1, routesDirty = true, routeKey = '', mailGeometry = '';
  function geometry(n) {
    if (!measured) {
      const css = getComputedStyle(roster);
      measured = [
        roster.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight),
        roster.clientHeight - parseFloat(css.paddingBottom) - parseFloat(css.paddingTop),
      ];
    }
    return stageGrid(n, ...measured);
  }
  let alignStations = false, pendingMove;
  const animations = new Map();
  function invalidateGeometry() {
    measured = null;
    alignStations = true;
    stageDirty();
  }
  function layoutChange() {
    alignStations = true;
    stageDirty();
  }
  function draw() {
    // Match each row to its most detailed station before anchoring mail
    // and routes. Read every natural size before writing any constraints.
    if (alignStations) {
      const bands = new Map();
      const stations = [...roster.querySelectorAll('.station')];
      for (const item of stations) item.querySelector('.ov-ident').style.flex = '';
      for (const item of stations) {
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
    if (routesDirty && (!animations.size || pendingMove)) {
      routesDirty = false;
      network.drawWorkshop(roster, graph, state.selected);
    }
    if (pendingMove) {
      const { before, entering } = pendingMove;
      pendingMove = null;
      for (const item of roster.querySelectorAll('.station')) {
        if (!item.animate) continue;
        const old = before.get(item);
        const next = item.getBoundingClientRect();
        const x = old ? old.left - next.left : 0;
        const y = old ? old.top - next.top : 8;
        if (!entering.has(item) && (!old || (Math.abs(x) < 1 && Math.abs(y) < 1))) continue;
        const start = { transform: `translate(${x}px, ${y}px)` };
        if (entering.has(item)) start.opacity = .68;
        const animation = item.animate([start, { transform: 'none', opacity: 1 }], {
          duration: old ? 310 : 230,
          easing: 'cubic-bezier(.22,.61,.36,1)',
        });
        animations.set(item, animation);
        animation.onfinish = () => {
          if (animations.get(item) === animation) animations.delete(item);
          if (!animations.size && routesDirty && roster.isConnected) draw();
        };
      }
    }
  }
  function arrange(items, grid = geometry(items.length)) {
    const key = JSON.stringify([grid.rows, grid.tracks, grid.gap, grid.tile, grid.cell]);
    if (gridKey !== key || gridSize !== items.length) {
      gridKey = key;
      gridSize = items.length;
      layoutChange();
      roster.style.setProperty('--bands', String(grid.rows));
      roster.style.setProperty('--tracks', String(grid.tracks));
      roster.style.setProperty('--gutter', grid.gap + 'px');
      roster.style.setProperty('--portrait', Math.round(Math.min(grid.tile * .44, grid.cell * .3, 136)) + 'px');
      roster.dataset.density = grid.density;
      roster.dataset.motion = items.length > 12 ? 'crowd' : items.length > 4 ? 'team' : 'full';
      roster.dataset.slim = String(grid.cell < 256);
      roster.dataset.horizon = String(grid.tile >= 280 && grid.density === 'roomy');
    }
    items.forEach((item, i) => {
      const span = 'span ' + grid.span(i);
      if (item.style.gridColumn !== span) item.style.gridColumn = span;
    });
  }
  let rosterOrder = [];
  function mount(items, grid, motion) {
    const changed = items.length !== rosterOrder.length || items.some((item, i) =>
      item !== rosterOrder[i] || item.parentNode !== roster,
    );
    if (changed) {
      layoutChange();
      const animate = motion && items.length <= 12 && rosterOrder.some((item) => item.classList.contains('station'));
      const before = new Map();
      if (animate) {
        for (const item of rosterOrder) if (item.isConnected) before.set(item, item.getBoundingClientRect());
      }
      for (const animation of animations.values()) animation.cancel();
      animations.clear();
      pendingMove = animate ? { before, entering: new Set(items.filter((item) => !before.has(item))) } : null;
      rosterOrder = items;
    }
    if (grid) arrange(items, grid);
    if (changed) {
      const lines = grid && roster.querySelector('.workshop-lines');
      syncChildren(roster, lines ? [...items, lines] : items);
    }
    const mail = items.filter((item) => item.classList.contains('station') && item.querySelector('.station-mail'));
    const nextMail = mail.map((item) => item.dataset.panelKey).join('\n');
    if (nextMail !== mailGeometry) {
      mailGeometry = nextMail;
      stageDirty();
    }
  }
  function prepare() {
    graph = auxModel();
    current = new Map(state.panels.map((p) => [sessionKey(p), p]));
    if (!state.snapshot.omitted_sections?.includes('inventory')) {
      for (const id of cards.keys()) {
        if (current.has(id)) continue;
        cards.delete(id);
        visibleTeams.delete(id);
      }
    }
    const actorPanels = new Map();
    listeners.clear();
    recentMail.clear();
    unreadTo.clear();
    for (const actor of graph.actors) {
      if (!actor.panel_key || actor.kind === 'human') continue;
      actorPanels.set(actor.id, actor.panel_key);
      if (!listeners.has(actor.panel_key)) listeners.set(actor.panel_key, []);
      listeners.get(actor.panel_key).push(actor.id);
    }
    for (const signal of graph.signals || []) {
      const [sender, recipient] = graph.pair(signal).map((id) => actorPanels.get(id));
      for (const target of [sender, recipient]) {
        if (target && !recentMail.has(target)) recentMail.set(target, signal);
      }
      if (signal.unread && recipient && !unreadTo.has(recipient)) unreadTo.set(recipient, signal);
    }
    const nextRouteKey = JSON.stringify([
      state.selected?.panel_key, graph.stale,
      graph.actors?.map((a) => [a.id, a.kind, a.panel_key]),
      graph.routes?.map((r) => [r.from, r.to, r.bidirectional, r.recent, r.unread]),
    ]);
    if (routeKey !== nextRouteKey) {
      routeKey = nextRouteKey;
      stageDirty();
    }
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
    const { plan, panel, name, scope, parallel = [], parallelExtra = 0, future, other, extra, recent } = row;
    const active = plan.active;
    const todo = (active?.steps || []).filter((s) => !['done', 'completed', 'skipped'].includes(s.status));
    function phaseList(title, list, withCounts = false) {
      const hidden = withCounts && parallelExtra;
      if (!list.length && !hidden) return null;
      return div(
        'ov-upcoming',
        sp('small muted', title),
        list.map((item) => div(
          'flex',
          sp('mono', item.id),
          sp('', item.name || readable(item.status)),
          withCounts ? sp('ov-total', phaseTotals(item)) : null,
        )),
        hidden ? div('muted small', '+' + hidden + ' in progress · Details omitted from this snapshot') : null,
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
              : parallel.length || parallelExtra ? 'Phase steps unavailable' : 'No current phase',
        ),
        todo.map((s) => {
          const [text, icon, tone] = ui.stepStyle(s);
          return div('ov-step', sp('flex ' + tone, ico(icon, 14), text), sp('', s.name || s.id));
        }),
        active?.omitted_steps
          ? div('muted small', countWord(active.omitted_steps, 'step') + ' omitted')
          : null,
        phaseList(active ? 'In parallel' : 'In progress', parallel, true),
        row.otherClaims
          ? div('ov-other-claims flex', ico('Workflow', 13, 'accent'), claimLabel(row.otherClaims))
          : null,
        phaseList('Up next', future),
        phaseList('Other open phases', other),
        extra ? div('muted small', countWord(extra, 'open phase') + ' outside the reported pipeline') : null,
        phaseList('Completed in the last ' + state.windowMinutes + 'm', recent),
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
    row = projectOf(current.get(sessionKey(row.owner))) || row;
    const key = preview === row ? null : row.key;
    state.expanded = false;
    pick(row.owner, false, key, true);
    if (key) roster.querySelector('#project-preview')?.scrollIntoView({ block: 'nearest' });
  }
  function progress(row, parallelRows) {
    const { plan, owner, name, scope, recent, parallel = [], parallelExtra = 0, future, other, extra } = row;
    const a = plan.active,
      next = future[0];
    const todo = a?.steps || [];
    const doing = todo.find((s) => ['in_progress', 'claimed', 'active'].includes(s.status));
    const ready = !doing && todo.find((s) => s.status === 'pending' && !s.locked);
    const complete = plan.complete;
    const shown = !complete && a && a.total > 0 && Number.isFinite(a.done);
    const running = parallel.length + parallelExtra;
    // Older bridges can report claims outside the lead phase without identifying those phases.
    const claims = row.otherClaims;
    const phase = complete ? 'Complete' : a?.name || a?.id ||
      (running ? running + ' in progress' : 'No current phase');
    const phaseTitle = a?.name && !complete ? join(a.id, phase) : phase;
    const parallelLabel = a ? 'In parallel' : 'In progress';
    const concurrent = parallel.slice(0, parallelRows);
    const more = running - concurrent.length;
    const overflow = more ? sp('ov-parallel-more', '+' + more) : null;
    const rest = other.length + extra + future.length;
    const after = complete ? '' : next ? join(next.id, next.name) : rest ? countWord(rest, 'open phase') : '';
    const last = recent[0];
    const now = doing || ready;
    const recentLabel = last && join(last.id, last.name);
    const recentAge = last && ageTag((state.snapshot.generated_at_ms - last.ts) / 1000, 'small');
    if (recentAge) recentAge.dataset.ts = String(last.ts);
    const recentTag = last
      ? sp(
          'ov-recent flex good',
          ico('CircleCheck', 13),
          sp('truncate', last.id, last.name ? sp('ov-recent-title', ' · ' + last.name) : null),
          recentAge,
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
        !concurrent.length && a && more ? sp('ov-parallel-summary flex', ico('Workflow', 13), overflow) : null,
        !parallelRows && claims ? sp('ov-claims-compact accent', '+' + countWord(claims, 'claim')) : null,
        ico(preview === row ? 'ChevronUp' : 'ChevronDown', 14, 'muted'),
      ),
      shown ? steps(a) : null,
      parallelRows && claims
        ? sp('ov-other-claims flex', ico('Workflow', 13, 'accent'), countWord(claims, 'claim') + ' elsewhere')
        : null,
      concurrent.map((t, i) => sp(
        'ov-parallel flex',
        ico('Workflow', 13, 'accent'),
        sp('ov-parallel-label', parallelLabel),
        sp('truncate', join(t.id, t.name)),
        sp('ov-total', phaseTotals(t)),
        i === concurrent.length - 1 ? overflow : null,
      )),
      sp(
        'ov-project-next flex',
        recentTag,
        trail
          ? sp('truncate ov-task', ready ? 'Ready · ' : doing ? sp('ov-now', 'Now · ') : null, prose(trail))
          : null,
        after
          ? sp('flex ov-next', ico(next ? 'ArrowRight' : 'ListTree', 12),
              sp('truncate', next ? sp('ov-next-prefix', 'Next · ') : null, after))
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
      running && join(parallelLabel, parallel.map((t) => join(t.id, t.name, phaseTotals(t))).join(', '),
        parallelExtra && '+' + parallelExtra + ' omitted from this snapshot'),
      claims && claimLabel(claims),
      trail,
      next ? 'Next · ' + after : after,
      last && 'Finished · ' + recentLabel,
    );
    if (running || claims) btn.setAttribute('aria-label', 'Vectl · ' + btn.title);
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
  function crew(team) {
    if (!team.count) return null;
    // One portrait per distinct specialty, with the exact headcount beside it.
    const faces = cast(team);
    return label(
      sp(
        'ov-crew flex',
        faces.length ? sp('ov-cast flex', faces) : ico('Workflow', 14),
        sp('ov-crew-count', sp('ov-larva', 'Larva '), sp('ov-crew-number', team.count)),
        sp('ov-crew-name truncate', crewTitle(team)),
      ),
      'Larva ' + team.count + ' · ' + crewTitle(team),
    );
  }

  function resources(p, stage, team = companions(p)) {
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
        stage ? crew(team) : count('Workflow', 'Larva', runs),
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
      runs && crewTitle(team),
      slots && 'Nunc ' + slots,
      p.meta.rem && countWord(p.meta.rem, 'reminder'),
      unread && unread + ' unread',
      'Context ' + pct(p.meta.ctx),
    );
    btn.setAttribute('aria-label', btn.title);
    return btn;
  }

  function notes(p, owned, team = companions(p)) {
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
    if (team.count) add('Workflow', 'Larva', crewTitle(team));
    add('NotebookText', 'Nunc', p.nunc?.slots?.[0]?.head);
    if (p.meta.branch && (!owned || !notes.length)) add('GitBranch', 'Branch', p.meta.branch);
    return notes.length ? b('ov-notes', () => inspect(p), notes.slice(0, 3)) : null;
  }

  function cached(parts, name, value, create) {
    const key = JSON.stringify(value);
    if (parts[name]?.key === key) return parts[name].node;
    const node = create();
    parts[name] = { key, node };
    return node;
  }

  function agent(p, stage, groupName, small, groupSize, groupId, parallelRows = 2) {
    const id = sessionKey(p);
    let card = cards.get(id);
    if (!card || card.stage !== stage) {
      const line = el('article', 'ov-agent-row' + (stage ? ' station' : ''));
      const head = el('strong', 'truncate');
      const identity = sp('ov-id-text');
      const railState = sp('rail-state flex');
      const cap = sp('ov-agent-cap flex', head, railState);
      const ident = b('ov-ident flex', () => pick(p));
      const pilot = stage ? sp('station-pilot') : null;
      const location = sp('ov-sub truncate');
      if (stage) ident.append(pilot);
      ident.append(identity);
      ident.dataset.session = id;
      if (stage) line.dataset.panelKey = p.panel_key;
      card = { stage, line, ident, pilot, head, identity, cap, railState, location, parts: {} };
      cards.set(id, card);
    }
    const { line, ident, pilot, head, identity, cap, railState, location, parts } = card;
    const row = projectOf(p);
    const owner = row?.owner === p ? row : null;
    const shown = presentation(p);
    const kind = shown.state === 'delegating' ? 'working' : shown.state;
    const shownPanel = { ...p, display_state: kind, thinking: shown.thinking };
    const caption = p.stale ? 'Stale' : shown.state === 'delegating'
      ? 'Delegating'
      : shown.thinking && kind === 'working' ? 'Thinking' : shortStatus(shownPanel);
    const badge = stage && state.group === 'urgency' && !p.stale && groupName === caption;
    const where = stage
      ? join(
          !badge && !['persona', 'priority'].includes(state.group) && role(p),
          state.group !== 'mission' && p.repo_name,
          !['host', 'session'].includes(state.group) && p.host_id,
        )
      : join(state.group === 'persona' ? p.repo_name : role(p), p.host_id);
    const roleName = role(p);
    const setText = (node, value) => {
      if (node.textContent !== value) node.textContent = value;
    };
    const setAttr = (node, name, value) => {
      if (node.getAttribute(name) !== value) node.setAttribute(name, value);
    };

    line.classList.toggle('ov-owner', Boolean(owner));
    line.classList.toggle('ov-selected', state.selected === p);
    line.dataset.state = p.stale ? 'stale' : kind;
    setAttr(line, 'aria-label', join(p.callsign, roleName, p.host_id));
    setAttr(ident, 'aria-pressed', String(state.selected === p));
    ident.dataset.idx = state.panels.indexOf(p);
    ident.title = join(
      p.callsign, stage && groupName && groupName !== roleName && groupName, roleName,
      p.host_id, p.repo_name, p.meta.branch, p.session_label, caption,
    );
    setText(head, p.callsign);
    setText(location, where);
    const color = 'rail-state flex ' + (p.stale ? 'amber' : status[kind][2]);
    if (railState.className !== color) railState.className = color;
    cached(parts, 'state', [caption, badge, groupId, badge && groupSize], () => {
      railState.textContent = '';
      railState.append(
        sp('signal-dot'),
        badge ? ui.groupCaption(groupName, groupSize, groupId, 'group-state') : caption,
      );
      return railState;
    });
    const persona = cached(parts, 'persona', [stage, badge, groupName, groupId, groupSize, roleName], () =>
      !stage ? null : groupName && !badge
        ? ui.groupCaption(groupName, groupSize, groupId, 'ov-persona')
        : sp('ov-persona truncate', roleName),
    );
    syncChildren(identity, [cap, persona, location].filter(Boolean));

    const portrait = cached(parts, 'portrait', [
      p.portraitId, p.portraitVariant, p.meta.persona, p.stale, kind, shown.thinking,
    ], () => avatar(shownPanel, stage ? 'hero' : 'large'));
    const team = companions(p);
    const detail = visibleCrew(id, team.roles);
    if (stage) {
      const followers = cached(parts, 'followers', detail, () =>
        detail.length ? sp('ov-companions', cast({ roles: detail })) : null,
      );
      syncChildren(pilot, [portrait, followers].filter(Boolean));
      const beat = portrait.style.getPropertyValue('--portrait-beat');
      if (pilot.style.getPropertyValue('--portrait-beat') !== beat) pilot.style.setProperty('--portrait-beat', beat);
    } else syncChildren(ident, [portrait, identity]);

    let mail = null;
    if (stage) {
      const unread = nUnread(p);
      const ids = listeners.get(p.panel_key) || [];
      const latest = (unread ? unreadTo : recentMail).get(p.panel_key);
      const description = latest && graph.pair(latest).map(graph.name).join(' → ');
      if (unread || latest) {
        if (!card.mail) card.mail = b('station-mail ov-mail', null, ico('Mail', 15), sp('mail-count'));
        mail = card.mail;
        mail.classList.toggle('incoming', Boolean(unread && !graph.stale));
        setText(mail.lastChild, unread ? String(unread) : '');
        label(mail, join('Cito for ' + p.callsign, unread && unread + ' unread', description, graph.stale && 'Last known'));
        mail.onclick = () => {
          state.expanded = false;
          pick(p);
          // A station envelope belongs to its recipient.
          inboxKey = id;
          state.route = ids.length === 1 ? ids : null;
          state.unreadOnly = !!unread && !graph.stale;
          rerender();
          const ledger = side.querySelector('#overview-ledger');
          ledger?.querySelector('.ov-messages')?.scrollTo(0, 0);
          ledger?.querySelector('.ov-signal, .ov-clear')?.focus({ preventScroll: true });
        };
      }
    }
    const progressKey = owner && [
      row.name, row.scope, row.plan.complete, row.plan.active, row.parallel,
      row.parallelExtra, row.future[0], row.future.length, row.other.length, row.extra,
      row.otherClaims, row.recent, parallelRows, preview === row, p.detail.in_flight[0]?.summary, p.message,
    ];
    const work = cached(parts, 'work', progressKey || [
      p.display_state, p.message, p.detail.in_flight[0]?.summary, p.detail.intent,
      runCount(p), p.nunc?.slots?.[0]?.head, p.meta.branch, sessionKey(row?.owner), row?.owner?.callsign, row?.name,
    ], () => owner ? progress(row, parallelRows) : workload(p, row));
    const notesNode = cached(parts, 'notes', [
      stage, small, owner?.plan.active, team.count, detail, team.unknown, p.nunc?.slots?.[0]?.head, p.meta.branch,
    ], () => stage && small ? notes(p, owner, { ...team, roles: detail }) : null);
    const resource = cached(parts, 'resources', [
      stage, p.callsign, stage ? Boolean(team.count) : runCount(p), memoryCount(p), p.meta.rem, nUnread(p), p.repo_name,
      detail, team.unknown, Number.isFinite(p.age_sec),
    ], () => resources(p, stage, { ...team, roles: detail }));
    setText(resource.querySelector('.ov-ctx'), 'CTX ' + pct(p.meta.ctx));
    const crewNumber = resource.querySelector('.ov-crew-number');
    if (crewNumber) {
      setText(crewNumber, String(team.count));
      label(crewNumber.closest('.ov-crew'), 'Larva ' + team.count + ' · ' + crewTitle({ ...team, roles: detail }));
    }
    const age = resource.querySelector('.ov-age');
    if (age && Number.isFinite(p.age_sec)) {
      age.dataset.sec = p.age_sec;
      setText(age, ago(p.age_sec + elapsed()));
    }
    setAttr(resource, 'aria-label', resource.title = join(
      'Inspect ' + p.callsign,
      runCount(p) && 'Larva ' + runCount(p),
      runCount(p) && crewTitle({ ...team, roles: detail }),
      memoryCount(p) && 'Nunc ' + memoryCount(p),
      p.meta.rem && countWord(p.meta.rem, 'reminder'),
      nUnread(p) && nUnread(p) + ' unread',
      'Context ' + pct(p.meta.ctx),
    ));
    const planWindow = cached(parts, 'preview', !stage && owner && preview === row && [
      row.key, row.name, row.scope, row.plan.active, row.parallel, row.parallelExtra,
      row.future, row.other, row.extra, row.recent, row.otherClaims, state.windowMinutes,
    ], () => !stage && owner && preview === row ? stepPreview(row) : null);
    const regions = [ident, mail, work, notesNode, resource, planWindow].filter(Boolean);
    if (regions.length !== line.children.length || regions.some((node, i) => node !== line.children[i])) {
      syncChildren(line, regions);
      if (stage && (card.work !== work || Boolean(card.notesNode) !== Boolean(notesNode))) layoutChange();
      if (stage && card.mailVisible !== Boolean(mail)) stageDirty();
      card.work = work;
      card.notesNode = notesNode;
      card.mailVisible = Boolean(mail);
    }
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
    const omitted = z.topology.omitted_active_routes;
    const panels = new Map(state.panels.map((panel) => [panel.panel_key, panel]));
    const humans = new Set(z.actors.filter((actor) => actor.kind === 'human').map((actor) => actor.id));
    const key = [
      z.status, z.stale, omitted, z.selection,
      z.actors.map((actor) => {
        const p = panels.get(actor.panel_key);
        return [actor.id, actor.kind, actor.panel_key, actor.label, actor.hub, z.name(actor.id),
          p?.repo_name, p?.host_id, p?.portraitId, p?.portraitVariant];
      }),
      z.routes.map((r) => [r.from, r.to, r.bidirectional, r.unread, r.pairUnread, r.laneUnread]),
      z.signals.filter((s) => humans.has(s.toActor) && s.toActor !== s.fromActor).map((s) => s.fromActor),
    ];
    const section = cached(contextParts, 'topology', key, () => {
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
      const drawChart = chart.draw;
      let width, height;
      chart.draw = () => {
        if (chart.clientWidth === width && chart.clientHeight === height) return;
        width = chart.clientWidth;
        height = chart.clientHeight;
        drawChart();
      };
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
    });
    section.querySelector('.fleet-network').focusPanel(state.selected);
    return section;
  }

  function signal(s, z) {
    const pair = z.pair(s),
      key = JSON.stringify([s.sig || s.id, s.ts, ...pair]);
    const expanded = key === openSignal;
    const age = auxTime(s.ts);
    if (age.dataset.sec !== undefined) age.dataset.ts = String(s.ts);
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
        age,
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
    const age = Number.isFinite(e.ts)
      ? ageTag(Math.max(0, (state.snapshot.generated_at_ms - e.ts) / 1000), 'small muted')
      : null;
    if (age) age.dataset.ts = String(e.ts);
    const row = el(
      p ? 'button' : 'div',
      'ov-event flex',
      ico(progress || e.to === 'done' ? 'CircleCheck' : 'Activity', 14, progress ? 'good' : 'muted'),
      sp('truncate fill', message),
      age,
    );
    row.title = join(message, e.reason, Number.isFinite(e.ts) && time(e.ts));
    if (p) row.onclick = () => {
      const panel = current.get(sessionKey(p)) || p;
      if (progress && projectOf(panel)?.owner) togglePlan(projectOf(panel));
      else pick(panel);
    };
    return row;
  }
  function activity(z) {
    const labels = z.actors.map((a) => [a.id, a.panel_key, z.name(a.id)]);
    const actors = state.panels.map((p) => [p.panel_key, sessionKey(p), p.callsign, projectOf(p)?.owner?.panel_key]);
    const key = [sessionKey(state.selected), inboxKey, state.route, state.unreadOnly, scoped, openSignal,
      labels, actors, z.selection, z.omitted, z.status, z.count, z.signals, state.snapshot.events];
    return cached(contextParts, 'activity', key, () => renderActivity(z));
  }
  function renderActivity(z) {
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
  const contextParts = {}, contextBox = div('ov-side');
  function context() {
    if (state.expanded && state.selected && !state.narrow)
      return div(
        'ov-inspecting',
        b('go-back flex link', close, ico('ArrowLeft', 14), 'Back to overview'),
        inspector(state.selected),
      );
    const z = graph;
    const p = state.selected;
    const previewKey = preview && [preview.key, preview.name, preview.scope, preview.plan.active, preview.parallel,
      preview.parallelExtra, preview.future, preview.other, preview.extra, preview.recent, preview.otherClaims, state.windowMinutes];
    const focusKey = p && [sessionKey(p), p.callsign, p.portraitId, p.portraitVariant, p.stale,
      p.display_state, p.thinking, p.repo_name, p.host_id, p.meta, p.nunc?.slots,
      companions(p), p.detail.intent, p.detail.in_flight[0]?.summary, p.message, state.connection.lost];
    const briefing = state.narrow ? null : preview && !state.compact
      ? cached(contextParts, 'preview', previewKey, () => stepPreview(preview))
      : urgent(p || {}) ? focusCard(p) : cached(contextParts, 'focus', focusKey, () => focusCard(p));
    const empty = !state.panels.length
      ? cached(contextParts, 'empty', emptyState(), () => div('muted small', emptyState()))
      : null;
    syncChildren(contextBox, [
      briefing,
      (z.actors.length || z.routes.length) ? topology(z) : null,
      activity(z),
      empty,
    ].filter(Boolean));
    return contextBox;
  }
  return {
    prepare,
    geometry,
    arrange,
    mount,
    invalidateGeometry,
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
