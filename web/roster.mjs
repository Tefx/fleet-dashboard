// Stage owns grouping, filtering, pagination and keyed roster rows.
export function createRoster({ tv, phone, stage, roster, hostStrip, pagination, previousPage, nextPage, gallery, banner,
  hostControl, filterControl, groupControl, isUrgentState, normalizePanelBindings, persona,
  ui, panelLabels, progress, visible, focusAt, firstControl, onSelect, onChange }) {
  const { personaMonogram, personaArchetype, personaRoleClass } = persona;
  const { get, element, replace, setText, amount, numeric, cost, age, displayState, states, string,
    records, cleanStatus, blockers, wasOmitted, subagents, marked, prose, stripMarkdown } = ui;
  const { repo, session, titleLabel, roleLabel, repoCellFor } = panelLabels;
  const { planProgress, contextProgress, progressContent } = progress;
  let page = 0;
  let pageCount = 1;
  const shelfId = Symbol('standby');
  const hangar = element('div', undefined, 'standby-hangar');
  hangar.id = 'standby-hangar';
  const hangarToggle = element('button', undefined, 'hangar-toggle');
  hangarToggle.type = 'button';
  hangarToggle.setAttribute('aria-controls', hangar.id);
  let hangarOpen = false;
  hangarToggle.onclick = () => { hangarOpen = !hangarOpen; onChange(); };
  const cardNodes = new Map();
  const groupNodes = new Map();
  const pixels = (style, token) => parseFloat(style.getPropertyValue(token));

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

  function panelUnread(model, panel) {
    return normalizePanelBindings(model, panel.panel_key).reduce((sum, row) => sum + amount(row.unread_count), 0);
  }

  const idleAge = (panel) => panel.age_sec - (panel.state === 'done' ? 300 : 0);
  const idleException = (panel, unread) => unread > 0 ?
    [unread, 'unread', 'unread_count', 'Unread'] : panel.meta?.rem > 0 ?
      [panel.meta.rem, 'violet', 'rem_wait', 'Reminders'] : panel.stale ? ['', 'low-cache', 'stale', 'Stale'] : null;
  const canStandBy = (panel, snapshot, unread) => displayState(panel) === 'idle' && Number.isFinite(panel.age_sec) &&
    idleAge(panel) > 900 && !wasOmitted(snapshot, 'cito') && !idleException(panel, unread);

  function missionKey(panel) {
    // A repo basename alone is not enough to identify a mission.
    const scope = panel.cwd ? ['cwd', panel.cwd] : panel.plan?.project ? ['project', panel.plan.project] : null;
    return scope ? JSON.stringify([panel.host_id, panel.repo_name ?? null, ...scope]) : undefined;
  }

  function grouped(panels, snapshot) {
    const by = groupControl.value;
    const groups = new Map();
    const idleGroup = { id: null, title: 'Idle', rows: [] };
    const shelf = { id: shelfId, title: 'Standby Hangar', rows: [], shelf: true };
    for (const panel of panels) {
      const idle = displayState(panel) === 'idle';
      const unread = panelUnread(snapshot?.cito, panel);
      const standby = canStandBy(panel, snapshot, unread);
      const row = { panel, idle, standby, unread };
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
    const hosts = snapshot?.hosts ?? [];
    const hostRanks = new Map(by === 'host' ? hosts.map((h, i) => [h.host_id, i]) : []);
    const hostRank = (id) => hostRanks.get(id) ?? hosts.length;
    const ordered = [...groups.values()].sort((a, b) => {
      if (by === 'urgency') return a.id - b.id;
      const rank = by === 'host' ? hostRank(a.id) - hostRank(b.id) : 0;
      return rank || a.title.localeCompare(b.title);
    });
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

  const shownAge = (panel) => age(displayState(panel) === 'idle' && Number.isFinite(panel.age_sec) ? Math.max(0, idleAge(panel)) : panel.age_sec);
  const matchesFilter = (panel) => {
    if (hostControl.value !== 'all' && `host:${panel.host_id}` !== hostControl.value) return false;
    const filter = filterControl.value;
    const state = displayState(panel);
    return filter === 'all' || (filter === 'active' && state !== 'idle') ||
      (filter === 'urgent' && isUrgentState(state)) || filter === state;
  };
  function render(panels, { snapshot, panelKey, pinned, followSelection, spriteCache }) {
    const scoped = panels.filter(matchesFilter);
    const style = getComputedStyle(stage);
    const spriteSize = pixels(style, '--sprite');
    let rowsToRender = grouped(scoped, snapshot);
    pagination.hidden = !tv || !rowsToRender.length;
    if (pagination.hidden) { page = 0; pageCount = 1; }
    if (tv && rowsToRender.length) {
      let budget = stage.clientHeight - hostStrip.offsetHeight - pagination.offsetHeight - gallery.offsetHeight;
      // Reserve the alert track while pinned if selecting another row could
      // reveal it. Otherwise one key could change the page boundary it crossed.
      if (pinned && banner.hidden && panels.some((panel) => !panel.stale && isUrgentState(displayState(panel)))) {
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
      for (const row of rowsToRender) {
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
      if (followSelection) {
        const selectedPage = pages.findIndex((rows) => rows.some(({ panel }) => panel.panel_key === panelKey));
        if (selectedPage >= 0 || !pinned) page = Math.max(0, selectedPage);
      }
      page = Math.min(page, pageCount - 1);
      rowsToRender = pages[page];
      const remaining = pages.slice(page + 1).reduce((sum, rows) => sum + rows.length, 0);
      setText(get('page'), `Page ${page + 1}/${pageCount} · +${remaining} more`);
      previousPage.disabled = page === 0;
      nextPage.disabled = page === pageCount - 1;
    }
    const activeElement = document.activeElement;
    const hadFocus = roster.contains(activeElement);
    const formerStandby = activeElement === hangarToggle ? hangar.firstElementChild : null;
    const wantedRows = new Set();
    const wantedGroups = new Set();
    let index = 0;
    let previous;
    const place = (node) => {
      if (roster.children[index] !== node) roster.insertBefore(node, roster.children[index] ?? null);
      index++;
    };
    const shelfRows = [];
    for (const row of rowsToRender) {
      const { panel, group, standby } = row;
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
        button.onclick = () => onSelect(key);
        entry = { button };
        cardNodes.set(key, entry);
      }
      renderRow(entry, row, spriteSize, panelKey, spriteCache);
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
    if (hadFocus && (!roster.contains(activeElement) || !visible(activeElement) || document.activeElement !== activeElement)) {
      const target = [activeElement, formerStandby, hangarToggle].find((node) => roster.contains(node) && visible(node));
      focusAt(target ?? (tv ? destination(panelKey) : rows()[0] ?? filterControl));
    }
    const empty = get('empty-roster');
    empty.hidden = rowsToRender.length > 0;
    setText(empty, !snapshot || snapshot.bootstrapping ? 'Waiting for fleet data…' :
      wasOmitted(snapshot, 'inventory') ? 'Panel inventory omitted from this update' :
        snapshot.summary.complete_inventory ? 'No matching panels' : 'Panel inventory is unavailable or incomplete');
  }

  function curateHeadline(panel) {
    const state = displayState(panel);
    if (blockers[state]) return panel.message || (panel.meta?.blocked_kind ?? panel.kind) || blockers[state];
    if (state === 'sub_wait') {
      const child = subagents(panel)[0];
      return child ? `${child.persona} · ${child.active_tool || (child.thinking ? 'Thinking' : cleanStatus(child.status))}` : 'Waiting for subagents';
    }
    if (state === 'rem_wait') return 'Waiting for reminders';
    const tool = records(panel.detail?.in_flight)[0];
    return tool?.summary || tool?.name || panel.meta?.tool || panel.meta?.last || panel.message || panel.detail?.intent || '';
  }

  function renderRow(entry, { panel, idle, standby, group, unread }, spriteSize, panelKey, spriteCache) {
    const { button } = entry;
    const state = displayState(panel);
    const pressed = panel.panel_key === panelKey;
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
    const quietCast = tv && document.documentElement.classList.contains('quiet-gallery') && idle;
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

  const rows = () => [...roster.querySelectorAll('button')].filter(visible);
  const destination = (panelKey) => {
    const spotlight = cardNodes.get(panelKey)?.button;
    return (visible(spotlight) ? spotlight : null) ?? rows()[0] ?? firstControl();
  };

  function movePage(delta) {
    const next = page + delta;
    if (next < 0 || next >= pageCount) return false;
    page = next;
    return true;
  }

  function* spriteEntries() {
    for (const entry of cardNodes.values()) {
      if (entry.canvas && (!entry.standby || !hangar.hidden)) yield entry;
    }
  }

  return { render, matchesFilter, missionKey, rows, destination, movePage, spriteEntries,
    keyForRow: (row) => [...cardNodes.values()].find(({ button }) => button === row)?.panel.panel_key,
    onFirstPage: () => page === 0,
    resetPage: () => { page = 0; } };
}
