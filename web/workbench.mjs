export function curateIntent(prompt) {
  const wrapper = /^(?:Load and execute the\s+`?([\w-]+)`?\s+skill(?:\s*\([^\r\n]*?\))?|Execute bounded\s+[\s\S]*?\bfollowing the\s+`?([\w-]+)`?\s+contract)\s+for:\s*([\s\S]+)$/i.exec(prompt.trim());
  const goal = wrapper ? wrapper[3].split(/(?:(?<=[.!?])\s+|(?<=[。！？])\s*|\r?\n\s*)1[.)]\s+/, 1)[0].trim() : '';
  const text = (goal || prompt).replace(/(^|[\s`('"\[])(?:[A-Za-z]:[\\/]|\/)(?!\/)([^\s`'"<>()[\]]+)/g,
    (path, lead, rest) => `${lead}${rest.split(/[\\/]/).filter(Boolean).pop() || '…'}`);
  return { tag: goal ? wrapper[1] || wrapper[2] : '', text };
}

// Inspect, Plan and Pulse share one Workbench and retain their own render state.
export function createWorkbench({ tv, workbench, ui, panelLabels, persona, canvasWidgets, phaseHorizon,
  createStatusIcon, normalizePanelBindings, focusAt, viewButton, onChange }) {
  const { personaArchetype, personaRoleClass, formatRoleLabel } = persona;
  const { spriteDataUrl, paintSeismograph } = canvasWidgets;
  const { get, element, replace, setText, amount, numeric, cost, age, duration, displayState, string, states,
    records, record, cleanStatus, wasOmitted, unavailable, subagents, blockers, prose, renderMarkdownInline, stripMarkdown } = ui;
  const { titleLabel, roleLabel, repoCellFor, session } = panelLabels;
  const svgNS = 'http://www.w3.org/2000/svg';
  const blockerTags = new Map([['auth', 'Auth'], ['question', 'Question'], ['permission', 'Permission']]);
  const tokens = (value) => value >= 1000000 ? numeric(value / 1000000, 1, 'M') :
    value >= 1000 ? numeric(value / 1000, 1, 'k') : numeric(value);
  const shortId = (id) => typeof id === 'string' ? preview(id.split('/').pop().replace(/\.jsonl$/, ''), 18) : '—';
  const omitted = (count) => element('p', `+${count} omitted`, 'muted');
  const phaseLabel = (phase) => phase.name ? `${phase.id}: ${phase.name}` : String(phase.id ?? '—');
  const toolFailed = (tool) => tool.err === true || tool.is_error === true;
  const compactTV = () => tv && window.innerHeight <= 920;
  let detailKey, planKey, pulseKey, currentPanel;
  let showLocked = false;
  let timedTools = [];
  let intentBlock, ticketBlock;
  const intentSize = tv ? null : new ResizeObserver(() => intentBlock?.update());
  const ticketSize = tv ? null : new ResizeObserver(() => ticketBlock?.update());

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

  function meter(done, claimed, total, context = false, steps = false) {
    const bar = element('span', undefined, 'meter');
    bar.setAttribute('aria-hidden', 'true');
    if (steps && Number.isInteger(total) && total >= 1 && total <= 12) {
      bar.classList.add('step-blocks');
      for (let i = 0; i < total; i++) bar.append(element('span', undefined,
        i < done ? 'step-done' : i < amount(done) + amount(claimed) ? 'step-claimed' : undefined));
      return bar;
    }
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

  function forwardHorizon(plan) {
    const active = plan.active;
    const { parallel = [], parallelExtra = 0, future, other, extra } = phaseHorizon(plan);
    const open = future.length + other.length + extra;
    const running = parallel.length + parallelExtra;
    const parallelLabel = running && active ? ` · +${running} parallel` : parallelExtra ? ` · ${running} in progress` : '';
    const summary = { open, parallel, parallelExtra, parallelLabel };
    // The producer limits its pipeline to the first unfinished phases. When the
    // active phase falls outside that slice, those omitted phases are not all ahead.
    if (active && extra && !records(plan.pipeline).some(({ id }) => id === active.id)) {
      const trail = records(plan.phases);
      const at = trail.findIndex(({ id }) => id === active.id);
      const prior = trail.slice(0, at).filter(({ id, status }) =>
        status !== 'done' && status !== 'completed' && !parallel.some((p) => p.id === id)).length;
      return { ...summary, upcoming: [], ahead: at < 0 ? 0 : Math.min(extra, Math.max(0, open - prior)) };
    }
    return { ...summary, upcoming: active ? future : other, ahead: extra };
  }

  function planProgress(plan, state) {
    if (!plan || state === 'idle') return;
    if (plan.complete) {
      if (state !== 'done') return;
      const trail = records(plan.phases);
      return [0, 0, 0, `✓ ${plan.last_phase?.id || trail[trail.length - 1]?.id || 'done'}`];
    }
    const active = plan.active;
    const done = amount(active?.done ?? plan.rem_done_steps ?? plan.done_steps);
    const total = active?.total ?? plan.rem_total_steps ?? plan.total_steps;
    if (!Number.isFinite(total)) return;
    const { open, parallelLabel } = forwardHorizon(plan);
    const suffix = parallelLabel || (active ? ` · ${open ? `+${open}p` : 'final'}` : '');
    return [done, active?.claimed ?? plan.rem_claimed_steps, total, `${active?.id ? `${active.id} · ` : ''}${done}/${total}${suffix}`, false, Boolean(active)];
  }

  function contextProgress(ctx) {
    return [ctx, 0, 100, `CTX ${numeric(ctx, 0, '%')}`, true];
  }

  function progressContent(progress, className) {
    const [done, claimed, total, text, context, steps] = progress;
    const node = element('span', undefined, className);
    if (total > 0 || !text.startsWith('✓')) node.append(meter(done, claimed, total, context, steps));
    node.append(element('span', text));
    return node;
  }

  function previewHeading(heading, hidden) {
    if (hidden <= 0) return heading;
    const line = element('div', undefined, 'preview-heading');
    line.append(heading, omitted(hidden));
    return line;
  }

  function planContent(plan, compact = false, horizonLimit = Infinity) {
    const fragment = document.createDocumentFragment();
    const pipeline = records(plan.pipeline);
    const legacy = records(plan.phases);
    const phases = new Map(legacy.map((phase) => [phase.id, phase]));
    const active = record(plan.active) ? plan.active : undefined;
    const rich = plan.total_phases != null || active;
    for (const phase of [...(rich || !legacy.length ? pipeline : []), ...(active ? [active] : [])]) {
      phases.set(phase.id, { ...phases.get(phase.id), ...phase });
    }
    const horizon = forwardHorizon(plan);
    const { parallelLabel, parallelExtra } = horizon;
    // Keep legacy phase labels and prefer the producer's original status.
    if (rich) for (const phase of horizon.parallel) {
      phases.set(phase.id, { ...phases.get(phase.id), ...phase, status: phase.status || 'in_progress' });
    }
    const rows = [...phases.values()];
    const heading = plan.project ? `Plan · ${plan.project}` : 'Plan';
    if (compact) {
      const phase = active ?? rows[0];
      const done = phase?.done ?? phase?.done_steps ?? plan.rem_done_steps;
      const total = phase?.total ?? phase?.total_steps ?? plan.rem_total_steps;
      const name = element('h4', plan.complete ? `${heading} ✓` :
        `${heading}${parallelLabel}${phase ? ` · ${phaseLabel(phase)}` : ''}${Number.isFinite(total) ? ` · ${amount(done)}/${total}` : ''}`);
      oneLine(name);
      fragment.append(name, meter(done, phase?.claimed ?? plan.rem_claimed_steps, total));
      if (horizonLimit >= 0) fragment.append(horizonContent(plan, horizon, horizonLimit));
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
    if (parallelExtra) fragment.append(element('p',
      `+${parallelExtra} in progress · Details omitted from this snapshot`, 'muted'));
    fragment.append(horizonContent(plan, horizon));
    return fragment;
  }

  function horizonContent(plan, { upcoming, ahead }, limit = Infinity) {
    const fragment = document.createDocumentFragment();
    const shown = upcoming.slice(0, limit);
    const hidden = ahead + upcoming.length - shown.length;
    if (shown.length || hidden > 0) {
      const strip = element('p', undefined, 'forward-horizon');
      strip.setAttribute('aria-label', 'Forward horizon');
      shown.forEach((phase) => {
        if (strip.children.length) strip.append(' → ');
        strip.append(element('span', `○ ${phase.id} · ${amount(phase.done)}/${amount(phase.total)}`));
      });
      if (hidden > 0) strip.append(`${shown.length ? ' · ' : ''}+${hidden} ahead`);
      fragment.append(strip);
    }
    if (plan.done_phases > 0) fragment.append(element('p', `${plan.done_phases} ${plan.done_phases === 1 ? 'phase' : 'phases'} complete`, 'prior-phases muted'));
    return fragment;
  }

  function planSteps(active, rows, showLocked, limit = Infinity) {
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
      const chars = Array.from(string(step.id));
      const id = element('strong', limit !== Infinity && chars.length > 18 ?
        `…${chars.slice(-17).join('')}` : chars.join('') || '—', 'step-id');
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
    if (list.children.length) fragment.append(list);
    else if (!eligible.length) fragment.append(element('p', rows.length ? 'All reported steps are locked' : 'No active steps reported', 'muted'));
    const hidden = amount(active.omitted_steps) + Math.max(0, eligible.length - limit);
    if (hidden) fragment.append(omitted(hidden));
    return fragment;
  }

  function memoryContent(nunc, limit = 8, compact = false) {
    const section = element('section', undefined, 'nunc-memory');
    const list = element('ul');
    const slots = records(nunc.slots);
    section.append(element('h4', `Nunc memory${nunc.count != null ? ` · ${nunc.count}` : ''}`));
    for (const { id, head } of slots.slice(0, limit)) {
      const row = element('li');
      const text = prose('span', head, 'slot-head');
      if (compact) oneLine(text);
      row.append(element('span', string(id), 'slot-id'), text);
      list.append(row);
    }
    if (list.children.length) section.append(list);
    const hidden = (nunc.omitted ?? Math.max(0, amount(nunc.count) - slots.length)) + Math.max(0, slots.length - limit);
    if (hidden > 0) section.append(omitted(hidden));
    return section;
  }

  const ownsPlan = (panel) => record(panel?.plan) && personaRoleClass(panel.meta?.persona) === 'orchestrator';

  function renderInspect(panel, snapshot, selectionNote, spriteCache, limits) {
    const detail = get('detail');
    const clipped = Boolean(limits);
    const { memory: memoryLimit = 8, children: childLimit = Infinity,
      trail: trailLimit = Infinity, steps: stepLimit = Infinity, horizon: horizonLimit = Infinity, intent: intentLimit = 1 } = limits ?? {};
    const meta = panel?.meta ?? {};
    const { model, think, ctx, win, cache, cost: panelCost, mesh, sub } = meta;
    const blockedKind = meta.blocked_kind ?? panel?.kind;
    const links = normalizePanelBindings(snapshot?.cito, panel?.panel_key);
    const { usage, git, intent } = panel?.detail ?? {};
    const children = subagents(panel);
    const activeTools = records(panel?.detail?.in_flight);
    const completed = records(panel?.detail?.tools);
    const nuncOmitted = !record(panel?.nunc) && wasOmitted(snapshot, 'nunc');
    const citoOmitted = wasOmitted(snapshot, 'cito');
    const detailOmitted = panel?.detail_omitted || (!record(panel?.detail) && wasOmitted(snapshot, 'detail'));
    const key = JSON.stringify(panel ? [panel.panel_key, titleLabel(panel), roleLabel(panel), panel.host_id, session(panel), panel.companions,
      panel.stale, panel.cwd, displayState(panel), panel.message, model, think, ctx, win, cache, panelCost, blockedKind, mesh, sub,
      usage, git, intent, children, activeTools.map(({ name, summary }) => [name, summary]), completed, panel.nunc,
      tv ? panel.plan : null, panel.meta?.persona, spriteCache !== undefined, detailOmitted, nuncOmitted, citoOmitted, links,
      clipped, childLimit, memoryLimit, trailLimit, stepLimit, horizonLimit, intentLimit, compactTV()] :
      [snapshot?.bootstrapping, selectionNote]);
    const samePanel = currentPanel?.panel_key === panel?.panel_key;
    // Clock samples track run identity even when names and rendered copy did not change.
    currentPanel = panel;
    if (detailKey === key) return;
    detailKey = key;
    timedTools = [];
    const keepIntent = samePanel && intent === intentBlock?.prompt;
    const intentFocused = document.activeElement === intentBlock?.toggle;
    if (!keepIntent) {
      const expanded = samePanel && isExpanded(intentBlock?.toggle);
      intentSize?.disconnect();
      intentBlock = typeof intent === 'string' && intent ? buildIntent(intent, expanded) : undefined;
    }
    const scroll = samePanel ? workbench.scrollTop : 0;
    const state = panel && displayState(panel);
    const fallback = blockers[state];
    const reasons = fallback ? [...new Set([panel.message !== fallback && panel.message,
      !blockerTags.has(blockedKind) && blockedKind, fallback].filter(Boolean))] : [];
    const ticket = state === 'unattended' ? 'Unattended claim' : state === 'error' ? 'Error' :
      blockerTags.get(blockedKind) ?? 'Question';
    const ticketKey = !tv && fallback ? JSON.stringify([state, ticket, reasons]) : undefined;
    const keepTicket = samePanel && ticketKey === ticketBlock?.key;
    const ticketFocused = document.activeElement === ticketBlock?.toggle;
    if (!keepTicket) {
      const expanded = samePanel && isExpanded(ticketBlock?.toggle);
      ticketSize?.disconnect();
      ticketBlock = ticketKey ? buildTicket(state, ticket, reasons, false, ticketKey, expanded) : undefined;
    }
    if (!panel) {
      replace(detail, element('p', selectionNote || (!snapshot || snapshot.bootstrapping ? 'Waiting for fleet data…' :
        tv ? 'No active panels' : 'Select a panel to inspect'), 'muted'));
      if (intentFocused || ticketFocused) focusAt(viewButton('inspect'));
      return;
    }
    const heading = element('div', undefined, 'wb-head');
    const identity = element('div', undefined, 'repo-col');
    const title = element('h3');
    const repoTitle = repoCellFor(panel);
    repoTitle.classList.remove('repo-col');
    title.append(repoTitle);
    oneLine(title);
    identity.append(title);
    const anchor = element('span', undefined, 'wb-anchor');
    anchor.append(element('span', [panel.host_id, session(panel)].filter(Boolean).join(' · '), 'host-col'));
    if (panel.stale) anchor.append(element('span', 'STALE', 'wb-stale'));
    heading.append(identity, element('span', roleLabel(panel), 'role-col'), anchor,
      element('span', [model, think].filter(Boolean).join(' • '), 'wb-model muted'));
    heading.title = [...Array.from(heading.children, (node) => node.textContent),
      ...records(panel.companions).map(({ kind, label }) => `[${label || kind}]`)].filter(Boolean).join(' · ');
    const vitals = element('dl', undefined, 'vitals-strip');
    const gauge = (percent, context) => {
      const node = element('span', undefined, 'vital-gauge');
      if (Number.isFinite(percent)) node.append(meter(percent, 0, 100, context));
      node.append(element('strong', numeric(percent, 0, '%')));
      return node;
    };
    const ctxReading = element('dd', undefined, 'vital-usage');
    ctxReading.append(gauge(ctx, true), ' ', element('span',
      `${tokens(usage?.ctx_tok)} / ${Number.isFinite(usage?.win_tok) ? tokens(usage.win_tok) : win || '—'}`));
    const cacheReading = element('dd', undefined, 'vital-usage');
    const activity = element('span', `↑${tokens(usage?.in_tok)} ↓${tokens(usage?.out_tok)} · ${numeric(usage?.turns)}t`);
    activity.title = `${tokens(usage?.in_tok)} input tokens · ${tokens(usage?.out_tok)} output tokens · ${numeric(usage?.turns)} turns`;
    cacheReading.append(gauge(cache, false), ' ', activity);
    if (Number.isFinite(usage?.cache_tok)) cacheReading.title = `${tokens(usage.cache_tok)} cached tokens`;
    const clean = git?.dirty === 0 && git.ins === 0 && git.del === 0;
    const diff = [git?.dirty, git?.ins, git?.del].some(Number.isFinite);
    const gitStatus = clean ? '✓ clean' : diff ?
      `±${numeric(git.dirty)} +${numeric(git.ins)}/−${numeric(git.del)}${git.wt === true ? ' wt' : ''}` : '—';
    const gitReading = element('dd', undefined, 'git-cwd');
    gitReading.title = [gitStatus, panel.cwd].filter(Boolean).join(' · ');
    const status = element('span', gitStatus, clean ? 'git-status git-clean' : 'git-status');
    if (diff && !clean) {
      const balance = element('span', undefined, 'git-balance');
      balance.setAttribute('aria-hidden', 'true');
      const total = amount(git.ins) + amount(git.del);
      if (total > 0) {
        const additions = element('span');
        additions.style.width = `${amount(git.ins) / total * 100}%`;
        balance.classList.add('has-diff');
        balance.append(additions);
      }
      status.append(balance);
    }
    gitReading.append(status);
    if (panel.cwd) {
      const tail = element('span', undefined, 'cwd-tail');
      const path = element('bdi', formatCwdTail(panel.cwd));
      path.dir = 'ltr';
      tail.append(path);
      gitReading.append(tail);
    }
    for (const [title, reading] of [['CTX', ctxReading], ['Cache · Tokens', cacheReading],
      ['Cost', element('dd', cost(panelCost), 'vital-cost')], ['Git / cwd', gitReading]]) {
      const cell = element('div');
      cell.append(element('dt', title), reading);
      vitals.append(cell);
    }
    const content = [heading];
    if (fallback) content.push(tv ? buildTicket(state, ticket, reasons, clipped).callout : ticketBlock.callout);
    content.push(vitals);
    const primary = element('div', undefined, 'detail-stack');
    if (tv && ownsPlan(panel)) {
      const section = element('section');
      if (clipped) section.className = 'spotlight-plan';
      section.append(planContent(panel.plan, clipped, horizonLimit));
      const active = panel.plan.active;
      if (record(active)) section.append(planSteps(active, records(active.steps), !clipped, stepLimit));
      primary.append(section);
    }
    const childCount = Math.max(amount(sub), children.length);
    if (childCount) {
      const pending = Math.max(0, amount(sub) - children.length);
      const showPending = pending > 0 && childLimit > 0;
      const shown = children.slice(0, Math.max(Number(childLimit > 0 && children.length > 0), childLimit - Number(showPending)));
      const table = element('table', undefined, clipped ? 'subagents compact' : 'subagents');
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
        const runId = string(child.id).split('/').pop().replace(/\.jsonl$/, '');
        const id = element('td', runId ? `#${runId.slice(-4)}` : '—');
        const persona = string(child.persona);
        const roleCell = element('td');
        const kind = personaArchetype(persona);
        const frames = !compactTV() && (spriteCache?.companions?.get(kind) ?? spriteCache?.get(kind)?.get('idle'));
        if (frames?.length) {
          const img = element('img', undefined, 'child-sprite');
          img.src = spriteDataUrl(frames[0]);
          img.alt = '';
          roleCell.append(img);
        }
        roleCell.append(formatRoleLabel(persona, undefined, clipped));
        row.append(roleCell, id,
          element('td', [child.active_tool, child.thinking && 'Thinking'].filter(Boolean).join(' · ') || cleanStatus(child.status)),
          element('td', age(child.age_s) || '—'));
        if (clipped) [roleCell, row.children[2]].forEach((cell) => {
          const text = element('span');
          text.append(...cell.childNodes);
          oneLine(text);
          cell.append(text);
        });
        id.title = child.id || '';
        body.append(row);
      }
      if (showPending) {
        const row = element('tr');
        const count = element('td', `${pending} active subagent ${pending === 1 ? 'run' : 'runs'} in flight`, 'muted');
        count.colSpan = 4;
        if (clipped) oneLine(count);
        row.append(count);
        body.append(row);
      }
      table.append(thead, body);
      const section = element('section');
      section.append(previewHeading(element('h4', `Live subagents · ${childCount}`), childCount - shown.length - (showPending ? pending : 0)));
      if (body.children.length) section.append(table);
      primary.append(section);
    }
    if (memoryLimit >= 0) {
      if (record(panel.nunc)) primary.append(memoryContent(panel.nunc, memoryLimit, clipped));
      else if (nuncOmitted) primary.append(unavailable('Nunc memory'));
    }
    if (!clipped && (links.length || mesh)) {
      const list = element('ul');
      const lines = links.map(({ hub, public_id, listener_id, unread_count }) => [hub,
        public_id || shortId(listener_id), unread_count > 0 && `${unread_count} unread`].filter(Boolean).join(' · '));
      for (const text of links.length ? lines : [mesh]) list.append(element('li', text));
      const section = element('section');
      section.append(element('h4', 'Cito bindings'), list);
      primary.append(section);
    }
    if (!clipped && citoOmitted) primary.append(unavailable('Cito bindings'));
    const tools = [...activeTools, ...completed];
    if (tools.length) {
      const list = element('ul', undefined, 'tool-trail');
      const shown = clipped ? tools.slice(0, trailLimit) : tools;
      for (const [index, tool] of shown.entries()) {
        const { name, summary, ms } = tool;
        const running = index < activeTools.length;
        const row = element('li');
        const elapsed = element('span', !running && Number.isFinite(ms) ? duration(ms) : '', 'tool-time');
        if (running) timedTools.push(elapsed);
        const toolName = element('span', name || 'Tool', 'tool-name');
        if (clipped) oneLine(toolName);
        row.append(toolName);
        if (running || toolFailed(tool)) row.append(element('span', running ? ' (running)' : ' (error)', 'tool-status'));
        row.append(elapsed);
        if (typeof summary === 'string' && summary && summary !== name) {
          const copy = prose('span', summary, 'tool-summary muted');
          if (clipped) oneLine(copy);
          row.append(copy);
        }
        list.append(row);
      }
      const trail = element('section', undefined, 'trail');
      const heading = element('h4', 'Recent tool trail');
      trail.append(previewHeading(heading, tools.length - shown.length));
      if (list.children.length) trail.append(list);
      primary.append(trail);
    }
    if (intentBlock && intentLimit) primary.append(intentBlock.section);
    if (primary.children.length) content.push(primary);
    if (detailOmitted) content.push(unavailable('Detail'));
    replace(detail, ...content);
    intentBlock?.update();
    ticketBlock?.update();
    if (intentFocused) restoreToggleFocus(intentBlock?.toggle);
    if (ticketFocused) restoreToggleFocus(ticketBlock?.toggle);
    if (workbench.scrollTop !== scroll) workbench.scrollTop = scroll;
  }

  const isExpanded = (toggle) => toggle?.getAttribute('aria-expanded') === 'true';

  function restoreToggleFocus(toggle) {
    focusAt(toggle && !toggle.hidden ? toggle : viewButton('inspect'));
  }

  function setToggleHidden(toggle, hidden) {
    const focused = hidden && document.activeElement === toggle;
    toggle.hidden = hidden;
    if (focused) restoreToggleFocus(toggle);
  }

  function configureToggle(toggle, copy, expandedClass, initial, update) {
    toggle.type = 'button';
    toggle.setAttribute('aria-controls', copy.id);
    const setExpanded = (expanded) => {
      toggle.setAttribute('aria-expanded', String(expanded));
      copy.classList.toggle(expandedClass, expanded);
      setText(toggle, expanded ? 'Less' : 'More');
      if (expanded) toggle.hidden = false;
    };
    setExpanded(initial);
    toggle.onclick = () => { setExpanded(!isExpanded(toggle)); update(); };
  }

  function buildTicket(state, label, reasons, clipped, key, expanded = false) {
    const callout = element('p', undefined, 'callout action-ticket');
    callout.dataset.state = state;
    const copy = tv ? callout : element('span', undefined, 'action-ticket-copy');
    copy.append(element('strong', label), ' ');
    reasons.forEach((reason, i) => {
      if (i) copy.append(' · ');
      copy.append(renderMarkdownInline(reason));
    });
    if (clipped) oneLine(callout);
    callout.title = reasons.map(stripMarkdown).join(' · ');
    if (tv) return { callout };
    copy.id = 'action-ticket-copy';
    const toggle = element('button', undefined, 'action-ticket-toggle');
    toggle.hidden = true;
    const update = () => {
      if (isExpanded(toggle) || !copy.clientHeight) return;
      // Measure without reserving toggle space, even after a resize or collapse.
      // Taking it out of flow (rather than hiding it) keeps keyboard focus.
      if (!toggle.hidden) toggle.style.position = 'absolute';
      const overflow = copy.scrollHeight > copy.clientHeight + 1;
      toggle.style.position = '';
      setToggleHidden(toggle, !overflow);
    };
    configureToggle(toggle, copy, 'action-ticket-expanded', expanded, update);
    callout.append(copy, toggle);
    ticketSize.observe(copy);
    return { key, callout, toggle, update };
  }

  function buildIntent(prompt, expanded) {
    const { tag, text } = curateIntent(prompt);
    const section = element('section', undefined, 'task-intent');
    const copy = element('p', undefined, 'intent-text');
    copy.id = 'task-intent-text';
    if (tag) copy.append(element('span', tag, 'intent-tag mono'), ' ');
    copy.append(renderMarkdownInline(text));
    section.append(element('h4', tag ? 'Task intent' : 'Prompt preview'), copy);
    const toggle = tv ? null : element('button', undefined, 'intent-toggle');
    const update = () => {
      if (toggle && copy.clientHeight) setToggleHidden(toggle, !isExpanded(toggle) && copy.scrollHeight <= copy.clientHeight + 1);
    };
    if (toggle) {
      toggle.hidden = true;
      configureToggle(toggle, copy, 'intent-expanded', expanded, update);
      section.append(toggle);
      intentSize.observe(copy);
    }
    return { prompt, section, toggle, update };
  }

  const locked = element('button', 'Show locked');
  locked.type = 'button';
  locked.setAttribute('aria-controls', 'plan-steps');
  locked.onclick = () => { showLocked = !showLocked; onChange(); };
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
  const seismograph = element('canvas', undefined, 'seismograph');
  seismograph.height = 16;
  seismograph.setAttribute('role', 'img');
  const pulseHead = element('div', undefined, 'section-head');
  const pulseOmitted = omitted(0);
  pulseHead.append(element('h4', 'Fleet Pulse'), pulseOmitted, element('span', '15m · coverage unknown', 'pulse-caption muted'));
  pulse.append(pulseHead, seismograph, timeline, emptyPulse);
  let seismographKey;
  let pulseEvents;
  get('plan').append(project, locked, steps, memory);

  function renderPlan(panel, snapshot, selectionNote) {
    const plan = record(panel?.plan) ? panel.plan : undefined;
    const nuncOmitted = wasOmitted(snapshot, 'nunc') && !record(panel?.nunc);
    const key = JSON.stringify([Boolean(panel), plan, panel?.nunc, nuncOmitted, showLocked, snapshot?.bootstrapping, selectionNote]);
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
    if (hadLockedFocus && locked.hidden) viewButton('plan')?.focus({ preventScroll: true });
    replace(steps, ...(active ? [planSteps(active, rows, showLocked)] : []));
    replace(memory, ...(record(panel?.nunc) ? [memoryContent(panel.nunc)] : nuncOmitted ? [unavailable('Nunc memory')] : []));
  }

  function renderPulse(snapshot, panelKey, limit = Infinity) {
    const ambient = limit !== Infinity;
    const shed = wasOmitted(snapshot, 'events');
    const all = shed ? [] : records(snapshot?.events);
    const events = all.slice().reverse().slice(0, limit);
    const key = JSON.stringify([panelKey, all, limit, shed]);
    if (pulseKey === key) return;
    pulseKey = key;
    pulseEvents = all;
    seismographKey = undefined;
    seismograph.setAttribute('aria-label', shed ? 'Fleet Pulse history omitted' : 'Fleet Pulse, last 15 minutes. Continuous coverage unknown.');
    timeline.classList.toggle('compact', ambient);
    const rows = events.map(({ ts, text, panel_key, from, to, kind, actor, action, reason }) => {
      const row = element('li');
      const date = new Date(ts);
      if (Number.isFinite(date.getTime())) {
        const time = element('time', date.toLocaleTimeString('en-GB'), 'muted');
        time.dateTime = date.toISOString();
        row.append(time);
      }
      const icon = kind === 'subagents_spawned' ? 'subagents' : kind === 'vectl_progress' ? kind : to ?? from;
      const message = text || (from === null ? 'Agent joined' : to === null ? 'Agent left' : `Agent → ${states[to] || to}`);
      const structured = string(actor) && string(action);
      const copy = prose('span', structured ? actor : message);
      if (structured) {
        copy.append(` ${action}`);
        if (string(reason)) copy.append(': ', renderMarkdownInline(reason));
      }
      if (limit !== Infinity) oneLine(copy);
      row.append(createStatusIcon(icon), copy);
      if (panel_key === panelKey) row.dataset.selected = 'true';
      return row;
    });
    replace(timeline, ...rows);
    timeline.hidden = rows.length === 0;
    emptyPulse.hidden = all.length > 0;
    pulseOmitted.hidden = !ambient || events.length === all.length;
    setText(pulseOmitted, `+${all.length - events.length} omitted`);
    setText(emptyPulse, shed ? 'Fleet transitions omitted from this update' : 'No transitions yet');
  }

  function renderAmbient(panel, snapshot, selectionNote, spriteCache, panelKey) {
    const height = window.innerHeight;
    const plan = ownsPlan(panel);
    // Keep operational previews ahead of optional prose as the viewport shrinks.
    // Pinning still opens the complete, scrollable detail and Pulse history.
    const limits = plan ? (height >= 1800 ? { intent: 0, memory: 1, children: 2, trail: 1, steps: 2, pulse: 2, horizon: 1 } :
      height > 920 ? { intent: 0, memory: 0, children: 1, trail: 1, steps: 1, pulse: 1, horizon: 0 } :
        { intent: 0, memory: height > 780 ? 0 : -1, children: 1, trail: height > 780 ? 1 : 0,
          steps: Number(height > 700), pulse: Number(height > 700), horizon: height > 780 ? 0 : -1 }) :
      height >= 1800 ? { intent: 1, memory: 2, children: 3, trail: 2, pulse: 5 } :
        height > 780 ? { intent: 0, memory: 2, children: 1, trail: 2, pulse: height <= 920 ? 4 : 5 } :
          { intent: 0, memory: 0, children: 1, trail: 1, pulse: 2 };
    workbench.scrollTop = 0;
    renderInspect(panel, snapshot, selectionNote, spriteCache, limits);
    renderPulse(snapshot, panelKey, limits.pulse);
  }

  function render({ snapshot, panelKey, panel, selectionNote, spriteCache, view, ambient }) {
    const destination = view === 'inspect' || view === 'plan' ? get(view) : null;
    if (!destination) {
      pulse.remove();
      selection.remove();
      return;
    }
    if (view === 'plan') renderPlan(panel, snapshot, selectionNote);
    if (selection.parentElement !== destination) destination.prepend(selection);
    selection.hidden = !panel || !selectionNote;
    setText(selection, panel ? selectionNote : '');
    if (pulse.parentElement !== destination) destination.append(pulse);
    if (ambient) renderAmbient(panel, snapshot, selectionNote, spriteCache, panelKey);
    else {
      if (view === 'inspect') renderInspect(panel, snapshot, selectionNote, spriteCache);
      renderPulse(snapshot, panelKey);
    }
  }

  function drawActivity({ snapshot, frame, dim, dark, toolElapsed }) {
    const width = seismograph.clientWidth;
    if (width) {
      const key = JSON.stringify([snapshot?.generated_at_ms, width, frame, dim, dark]);
      if (key !== seismographKey) {
        seismograph.width = width;
        // The bounded incoming ring does not certify continuous time coverage.
        paintSeismograph(seismograph, pulseEvents, { snapshot, frame });
        seismographKey = key;
      }
    }
    if (!get('inspect').hidden && timedTools.length) {
      const tools = records(currentPanel?.detail?.in_flight);
      timedTools.forEach((node, i) => setText(node, toolElapsed(currentPanel.panel_key, tools[i])));
    }
  }

  return { render, drawActivity, planProgress, contextProgress, progressContent };
}
