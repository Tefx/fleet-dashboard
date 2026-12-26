// The TV has one remote focus, independent of the project being followed.
const tabs = ['Vectl', 'Inspect', 'Cito', 'Pulse', 'Hosts'];
const groups = { persona: 'Persona', urgency: 'Urgency', session: 'Session', host: 'Host', mission: 'Mission', priority: 'Flat list' };
const filters = { all: 'All', active: 'Active', urgent: 'Urgent', working: 'Working', wait: 'Waiting', idle: 'Idle' };
const displayRows = [
  ['theme', 'Theme', { light: 'Day', dark: 'Night', auto: 'Auto' }],
  ['layout', 'Layout', { auto: 'Auto', scroll: 'Scroll', standard: 'Standard' }],
  ['light', 'Paper light', { original: 'Original', soft: 'Soft', low: 'Low' }],
  ['camera', 'Long scroll', { smart: 'Stay', tour: 'Tour', fixed: 'Manual' }],
];
const states = {
  blocked: ['Needs input', 'warning'], error: ['Failed', 'danger'], unattended: ['Unattended', 'warning'],
  working: ['Working', 'good'], sub_wait: ['Waiting', 'violet'], rem_wait: ['Reminder', 'violet'],
  idle: ['Idle', 'muted'], done: ['Done', 'accent'],
};
const remoteCodes = {
  8: 'Back', 13: 'Enter', 19: 'MediaPlayPause', 27: 'Back', 33: 'ChannelUp', 34: 'ChannelDown',
  37: 'ArrowLeft', 38: 'ArrowUp', 39: 'ArrowRight', 40: 'ArrowDown', 113: 'Setup',
  415: 'MediaPlayPause', 427: 'ChannelUp', 428: 'ChannelDown', 10009: 'Back', 10135: 'Setup', 10252: 'MediaPlayPause',
};
const shortcuts = new Map([
  ['Escape', 'Back'], ['Backspace', 'Back'], ['PageUp', 'ChannelUp'], ['PageDown', 'ChannelDown'],
  ['F2', 'Setup'], ['Tools', 'Setup'], ['MediaPlay', 'MediaPlayPause'], ['MediaPause', 'MediaPlayPause'],
  [' ', 'MediaPlayPause'], ['T', 'Theme'], ['t', 'Theme'],
]);
const commands = new Set([...Object.values(remoteCodes), 'Theme']);

export function wallCommand({ key, keyCode, shiftKey, ctrlKey, altKey, metaKey }) {
  if (key === 'Exit' || keyCode === 10182 || ctrlKey || altKey || metaKey) return;
  if (key === 'Tab') return shiftKey ? 'ArrowLeft' : 'ArrowRight';
  const command = remoteCodes[keyCode] || shortcuts.get(key) || key;
  if (commands.has(command)) return command;
}

const records = list => Array.isArray(list) ? list.filter(item => item && typeof item === 'object') : [];
const state = p => p.display_state ?? p.effective_state ?? p.state ?? 'idle';
const urgent = p => ['blocked', 'error', 'unattended'].includes(state(p));
const rank = p => urgent(p) ? 0 : state(p) === 'working' ? 1 :
  ['sub_wait', 'rem_wait'].includes(state(p)) ? 2 : state(p) === 'done' ? 3 : 4;
const omitted = (s, name) => s?.omitted_sections?.includes(name);
const session = p => p.session_label || p.session_id || 'Unknown session';
const title = p => p.callsign || p.title || p.block_label || p.repo_name || 'Agent';
const repo = p => p.repo_name || p.window_label || p.block_label || 'Unknown repo';
const readable = value => value ? String(value).replace(/_/g, ' ').replace(/^./, c => c.toUpperCase()) : 'Unknown';
const join = (...words) => words.filter(word => word != null && word !== '').join(' · ');
const number = (n, suffix = '', digits = 0) => Number.isFinite(n) ? n.toFixed(digits) + suffix : '—';
const count = (n, noun) => number(n) + ' ' + noun + (n === 1 ? '' : 's');
const time = ms => Number.isFinite(ms) ? new Date(ms).toLocaleTimeString('en-GB', { hour12: false }) : '—';
const age = sec => !Number.isFinite(sec) || sec < 0 ? '' : sec < 60 ? Math.floor(sec) + 's' :
  sec < 3600 ? Math.floor(sec / 60) + 'm' : Math.floor(sec / 3600) + 'h';
const children = p => records(p.detail?.subagents ?? p.subagents);
const runs = p => Math.max(p.meta?.sub || 0, children(p).length, records(p.subagents).length);
const memory = p => p.nunc?.count ?? p.meta?.nunc_count ?? (Number(String(p.meta?.nunc || '').replace(/^[↻!]/, '')) || records(p.nunc?.slots).length);
const locationOf = p => [p.host_id, session(p), p.window_index != null ? '#' + p.window_index : ''].filter(Boolean).join(' / ');

function node(tag, cls, ...kids) {
  const el = document.createElement(tag);
  el.className = cls;
  for (const child of kids.flat()) {
    if (child == null || child === false) continue;
    if (typeof child === 'object') el.append(child);
    else {
      const text = document.createTextNode('');
      text.textContent = String(child);
      el.append(text);
    }
  }
  return el;
}
const div = (cls, ...kids) => node('div', cls, ...kids);
const span = (cls, ...kids) => node('span', cls, ...kids);
const line = (...kids) => div('wline', ...kids);
const flex = (...kids) => span('wflex', ...kids);
const dim = text => span('wdim', text);
const section = (label, extra) => div('wline wsection', label, extra ? dim(extra) : null);
const info = (name, detail, meta) => div('winfo', line(span('wstrong', name), dim(meta)), detail ? div('wcopy', detail) : null);
function button(cls, action, ...kids) {
  const b = node('button', cls, ...kids);
  b.type = 'button';
  b.onclick = action;
  return b;
}
function replace(el, ...kids) {
  el.textContent = '';
  el.append(...kids.filter(Boolean));
}

// Preserve mounted buttons, artwork and focus when the visible seats change.
function reconcile(parent, children) {
  const keep = new Set(children);
  for (const child of Array.from(parent.children)) if (!keep.has(child)) child.remove();
  children.forEach((child, i) => {
    if (parent.children[i] !== child) parent.insertBefore(child, parent.children[i] || null);
  });
}

function textOf(el, value) {
  if (el.textContent !== String(value)) el.textContent = value;
}

function progress(phase) {
  const bar = div('wsteps');
  const total = phase.total || 0, done = phase.done || 0, claims = phase.claimed || 0;
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(phase.done)) return dim('Step counts unavailable');
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-label', phase.name || phase.id || 'Phase completion');
  bar.setAttribute('aria-valuemin', '0');
  bar.setAttribute('aria-valuemax', String(total));
  bar.setAttribute('aria-valuenow', String(done));
  if (total <= 32) {
    for (let i = 0; i < total; i++) bar.append(span(i < done ? 'wfinished' : i < done + claims ? 'wclaimed' : ''));
  } else {
    for (const [cls, size] of [['wfinished', done], ['wclaimed', claims], ['', total - done - claims]]) {
      if (size > 0) {
        const block = span(cls);
        block.style.flexGrow = String(size);
        bar.append(block);
      }
    }
  }
  return bar;
}

function stepStyle(step) {
  if (['done', 'completed', 'skipped'].includes(step.status)) {
    return [step.status === 'skipped' ? 'Skipped' : 'Done', 'CircleCheck', 'good'];
  }
  if (step.locked || step.status === 'locked') return ['Locked', 'LockKeyhole', 'muted'];
  if (step.status === 'pending') return ['Ready', 'CircleDashed', 'good'];
  if (step.status === 'rejected') return ['Rejected', 'CircleAlert', 'danger'];
  return [readable(step.status), 'CircleDot', 'accent'];
}

function phaseTitle(phase) {
  const id = String(phase.id || ''), name = String(phase.name || '');
  if (id && name.toLowerCase().startsWith(id.toLowerCase()) &&
      !/[a-z0-9]/i.test(name.charAt(id.length))) return name;
  return join(id, name);
}

function phaseCount(phase) {
  const total = phase.total ?? phase.total_steps;
  return Number.isFinite(total) ? number(phase.done ?? phase.done_steps) + '/' + total : '';
}

function wallPlan({ p, plan, planTools, owner, projectCount, recent, snapshot, inWorkbench, ico, changeProject, roleName }) {
  const active = plan.active;
  const { parallel = [], parallelExtra = 0, otherClaims, future, other, extra } = planTools.phaseHorizon(plan);
  const project = div('wline wproject', flex(ico('FolderGit2'), span('wcut', plan.project || repo(p))),
    dim(join(p.stale ? 'Last known' : '', owner ? title(owner) : 'Reported by ' + title(p), p.meta?.branch)));
  const panel = div('wplan', project, section('Recently completed', 'Last 15m'));
  const visible = inWorkbench ? recent : recent.slice(0, 1);
  for (const t of visible) panel.append(div('wline wphase', flex(ico('CircleCheck'), span('wcut', join(t.id, t.name))),
    dim(age((snapshot.generated_at_ms - t.ts) / 1000))));
  if (visible.length < recent.length) panel.append(dim('+' + (recent.length - visible.length) + ' more recently completed'));
  if (!recent.length) panel.append(dim(omitted(snapshot, 'plan') ? 'History unavailable' : 'No completion observed'));
  if (parallel.length || parallelExtra) {
    panel.append(section(active ? 'Also in progress' : 'In progress', count(parallel.length + parallelExtra, 'phase')));
    for (const phase of parallel) panel.append(div('wline wphase',
      flex(ico('Workflow'), span(inWorkbench ? 'wphase-name' : 'wcut', phaseTitle(phase))),
      dim(join(phaseCount(phase), phase.claimed ? phase.claimed + ' claimed' : ''))));
    if (parallelExtra) panel.append(dim('+' + count(parallelExtra, 'running phase') + ' without details'));
  }
  if (otherClaims) panel.append(flex(ico('Workflow'), count(otherClaims, 'step') + ' claimed in other phases'));
  if (active) {
    const steps = records(active.steps);
    const locked = steps.filter(x => x.locked).length;
    const ready = steps.filter(x => !x.locked && x.status === 'pending').length;
    panel.append(div('wline wactive', flex(ico('CircleDot'), join(active.id, readable(active.status))),
      span('wnumber', number(active.done) + ' / ' + number(active.total))),
    node('h1', '', active.name || active.id), progress(active),
    div('wdim wsplit', join(number(active.done) + ' done', number(active.claimed) + ' claimed',
      locked ? locked + ' locked' : '', ready ? ready + ' ready' : '', active.omitted_steps ? active.omitted_steps + ' omitted' : '')));
    for (const step of steps) {
      const [name, icon, tone] = stepStyle(step);
      panel.append(div('wline wstep', flex(ico(icon), span(inWorkbench ? '' : 'wcut', step.name || step.id)),
        span('wstate w-' + tone, name)));
    }
  } else if (!parallel.length && !parallelExtra) {
    panel.append(node('h1', '', plan.complete ? 'Plan complete' : 'Current phase unavailable'));
    if (!plan.complete) panel.append(dim(number(plan.rem_done_steps) + ' / ' + number(plan.rem_total_steps) + ' open-phase steps done'));
  }
  if (!plan.complete) {
    for (const [label, phases] of [['Up next', future], ['Other open phases', other]]) {
      if (!phases.length) continue;
      panel.append(section(label));
      for (const t of phases) panel.append(div('wline wphase', span('wcut', join(t.id, t.name)), dim(
        t.status === 'pending' ? count(t.total, 'step') : join(readable(t.status), number(t.done) + '/' + number(t.total)))));
    }
    if (extra) panel.append(dim('+' + count(extra, 'open phase') + ' not shown'));
  }
  if (projectCount > 1) panel.append(button('wchange wline', changeProject, flex(ico('Layers'), count(projectCount, 'project')),
    flex('Switch', ico('ArrowRight'))));
  if (inWorkbench) {
    if (active?.steps?.length) {
      panel.append(section('Dependencies', active.id));
      for (const x of records(active.steps)) panel.append(info(join(x.id, x.name),
        join(x.depends_on?.length ? 'After ' + x.depends_on.join(' + ') : 'No reported prerequisites',
          x.agent ? roleName(x.agent) : ''), stepStyle(x)[0]));
    }
    panel.append(section('Source', p.host_id), info(p.cwd || repo(p), join(
      plan.total_steps != null ? plan.done_steps + '/' + plan.total_steps + ' steps' : '',
      plan.total_phases != null ? plan.done_phases + '/' + plan.total_phases + ' phases' : ''), title(p)));
  }
  return panel;
}

function describe(p) {
  if (p.stale) return ['Stale', 'warning'];
  if (p.thinking && state(p) === 'working') return ['Thinking', 'accent'];
  return states[state(p)] || ['Unknown', 'muted'];
}

function signalRoute(signal, snapshot, nameFor) {
  function label(id, fallback) {
    const name = nameFor?.(id);
    if (name) return name;
    // Details can keep receiving signals while the network is off screen.
    const actor = id && snapshot.cito?.actors?.find(a => a.id === id);
    const panel = actor?.kind !== 'human' && actor?.panel_key &&
      snapshot.panels.find(p => p.panel_key === actor.panel_key);
    return panel?.callsign || actor?.label || fallback || 'Unknown';
  }
  return label(signal.fromActor, signal.from_label) + ' → ' + label(signal.toActor, signal.to_label);
}

function team(p, { board, roleName }) {
  const group = board.companions(p);
  const names = group.roles.map(r => (r.count > 1 ? r.count + '× ' : '') + roleName(r.persona));
  if (group.unknown && names.length) names.push('+' + group.unknown);
  return { ...group, text: group.count ? join('Larva ' + group.count, ...names) : '' };
}

function agentPreview(p, snapshot, context) {
  const { avatar, roleName, ico, markdown, focus } = context;
  const card = node('aside', 'wside');
  if (!p) return card;
  const m = p.meta || {}, r = runs(p), n = memory(p), c = snapshot.cito;
  const [status] = describe(p);
  const detail = p.message || m.last || p.detail?.intent || p.detail?.in_flight?.[0]?.summary;
  card.append(div('widentity wflex', avatar(p, 'hero'), div('wfill', node('h2', 'wcut', title(p)),
    div('wdim wcut', join(roleName(m.persona), repo(p))))), div('wlocation wcut', locationOf(p)),
  div('wask' + (urgent(p) ? ' need' : ''), line(flex(ico(urgent(p) ? 'CircleAlert' : 'Activity'), status), dim(age(p.age_sec))),
    detail ? div('wquestion', markdown.renderMarkdownInline(detail)) : null));
  if (r || m.rem) {
    card.append(section('Larva', join(count(r, 'run'), m.rem != null ? count(m.rem, 'reminder') : '')));
    const items = team(p, context).roles.slice(0, 2);
    for (const x of items) card.append(div('wline wrun',
      flex(avatar(x, 'tiny', 'portrait'), span('wcut', roleName(x.persona))), dim(number(x.count))));
    if (!items.length && r) card.append(dim('Roles unavailable'));
  }
  if (n) {
    const slot = p.nunc?.slots?.[0];
    card.append(section('Nunc', count(n, 'slot')), div('wcopy', slot?.head ?
      markdown.renderMarkdownInline(slot.head) : 'Headers unavailable'));
  }
  if (omitted(snapshot, 'cito')) card.append(section('Cito', 'Omitted from this update'));
  else if (c && (c.unread_count || c.unread_count === null || focus.isCitoUncertain(c))) {
    const signal = records(c.signals).find(s => s.unread);
    card.append(section('Cito', join(focus.isCitoUncertain(c) ? 'Last known' : '', number(c.unread_count) + ' unread')));
    if (signal) card.append(div('wcopy', signalRoute(signal, snapshot),
      signal.text ? ' · ' : '', signal.text ? markdown.renderMarkdownInline(signal.text) : null));
  }
  if (!r && !n) {
    card.append(section('Session', m.model), div('wcopy', join('Context ' + number(m.ctx, '%'), 'Cache ' + number(m.cache, '%'))));
    if (p.detail?.intent && p.detail.intent !== detail) card.append(div('wcopy', markdown.renderMarkdownInline(p.detail.intent)));
  }
  return card;
}

function inspect(p, snapshot, { roleName, graph, markdown }) {
  const panel = div('wbody');
  if (!p) return panel;
  const m = p.meta || {}, d = p.detail || {}, u = d.usage || {}, g = d.git || {};
  const status = describe(p)[0];
  panel.append(section('Session', locationOf(p)), info(join(title(p), roleName(m.persona), status),
    p.message && markdown.renderMarkdownInline(p.message), join(m.model, m.think, age(p.age_sec))));
  if (d.intent) panel.append(info('Prompt preview', markdown.renderMarkdownInline(d.intent)));
  if (p.detail_omitted || !p.detail && omitted(snapshot, 'detail')) panel.append(dim('Session details omitted from this update.'));
  const changes = g.dirty === 0 && g.ins === 0 && g.del === 0 ? 'Clean' :
    g.dirty != null ? join(count(g.dirty, 'file'), '+' + number(g.ins), '−' + number(g.del)) : 'Git status unavailable';
  panel.append(info(join(repo(p), m.branch, g.wt ? 'Worktree' : ''), p.cwd, changes),
    info(join('Context ' + number(m.ctx, '%'), 'Cache ' + number(m.cache, '%'), count(u.turns, 'turn')),
      join('Tokens ' + number(u.ctx_tok) + ' / ' + number(u.win_tok), 'In ' + number(u.in_tok), 'Out ' + number(u.out_tok),
        'Cached ' + number(u.cache_tok)), Number.isFinite(m.cost) ? '$' + m.cost.toFixed(2) : null));
  const companions = records(p.companions).map(c => c.label || c.kind);
  if (companions.length) panel.append(info('Companions', join(...companions)));
  const list = children(p), n = runs(p);
  if (n || m.rem) {
    panel.append(section('Larva', join(count(n, 'run'), m.rem != null ? count(m.rem, 'reminder') : '')));
    for (const x of list) panel.append(info(roleName(x.persona), join(x.id, x.phase, x.model, x.thinking_level,
      x.active_tool, x.thinking ? 'Thinking' : '', x.tool_call_count != null ? count(x.tool_call_count, 'tool call') : ''),
    join(readable(x.status), age(x.age_s))));
    if (n > list.length) panel.append(dim(count(n - list.length, 'run') + ' without details'));
  }
  const slots = records(p.nunc?.slots), missing = Math.max(p.nunc?.omitted || 0, memory(p) - slots.length);
  if (slots.length || memory(p) || omitted(snapshot, 'nunc')) {
    panel.append(section('Nunc', !p.nunc && omitted(snapshot, 'nunc') ? 'Omitted from this update' : count(memory(p), 'slot')));
    for (const x of slots) panel.append(info(x.id, x.head && markdown.renderMarkdownInline(x.head)));
    if (missing > 0) panel.append(dim(count(missing, 'slot') + ' without headers'));
  }
  const bindings = graph.normalizePanelBindings(snapshot.cito, p.panel_key);
  if (bindings.length) panel.append(section('Cito bindings'), ...bindings.map(x =>
    info(x.hub, x.public_id || x.listener_id, number(x.unread_count) + ' unread')));
  const running = records(d.in_flight), tools = records(d.tools);
  if (running.length || tools.length) {
    panel.append(section('Tool history'));
    for (const t of running.concat(tools)) {
      const elapsed = running.includes(t) ? join('Running', age(t.elapsed_ms / 1000)) : number(t.ms, ' ms');
      panel.append(info(t.name, t.summary && markdown.renderMarkdownInline(t.summary), join(t.err || t.is_error ? 'Error' : '', elapsed)));
    }
  }
  return panel;
}

function hostsView(snapshot, live, widgets, paint) {
  const view = div('wbody', section('Hosts', 'Last 15m'));
  if (omitted(snapshot, 'inventory')) view.append(dim('Host inventory omitted from this update.'));
  for (const host of snapshot.hosts) {
    const { host_id: name, history = [] } = host;
    const sys = host.sys || {};
    const known = live && !host.stale && host.reachable && host.complete_inventory && !omitted(snapshot, 'inventory');
    const level = !host.reachable ? (snapshot.bootstrapping ? 'unavailable' : 'offline') :
      !live || host.stale ? 'stale' : host.load_level || (host.eco ? 'eco' : 'unavailable');
    const agents = snapshot.panels.filter(p => p.host_id === name);
    const sum = predicate => known ? agents.filter(predicate).length : '—';
    const rack = node('canvas', 'wrack');
    rack.width = 24;
    rack.height = 36;
    const chart = node('canvas', 'whistory');
    chart.setAttribute('aria-label', name + ' CPU and RAM history over 15 minutes');
    chart.setAttribute('role', 'img');
    const used = sys.mem_used_bytes / 1073741824, total = sys.mem_total_bytes / 1073741824;
    view.append(div('whost', section(flex(rack, name), readable(level)),
      div('wcopy', join(sum(urgent) + ' urgent', sum(p => state(p) === 'working') + ' working',
        sum(p => rank(p) === 2) + ' waiting', sum(p => state(p) === 'idle') + ' idle')),
      div('wstats wflex', span('wcpu', 'CPU ' + number(sys.cpu_pct, '%')),
        span('wram', 'RAM ' + number(sys.mem_pct, '%') + (Number.isFinite(total) ? ' (' + number(used, '', 1) + '/' + number(total, ' GB', 1) + ')' : '')),
        join('Load ' + number(sys.load1 ?? sys.load_avg?.[0], '', 1), 'Swap ' + number(sys.swap_gb, ' GB', 1),
          'Pressure ' + (sys.pressure || '—')),
        widgets.hostSensorReadings(sys).map(([field, value]) => span('', field + ' ' + value))), chart));
    paint.push(() => {
      widgets.paintHostRack(rack, host, { level });
      widgets.paintHistory(chart, Array.isArray(history) ? history : []);
    });
  }
  if (!snapshot.hosts.length) view.append(dim('No hosts reported.'));
  return view;
}

function pulseView(snapshot, { widgets, markdown }, paint) {
  const shed = omitted(snapshot, 'events'), now = snapshot.generated_at_ms;
  const view = div('wbody', section('Fleet Pulse', 'Last 15m · Coverage unknown'));
  if (shed) {
    view.append(dim('Events omitted from this update.'));
    return view;
  }
  const events = records(snapshot.events).filter(e => e.ts <= now && e.ts >= now - 900000);
  const chart = node('canvas', 'wpulse');
  chart.setAttribute('aria-label', 'Fleet Pulse over the last fifteen minutes');
  chart.setAttribute('role', 'img');
  view.append(chart);
  paint.push(() => {
    chart.width = chart.clientWidth || 320;
    chart.height = 16;
    widgets.paintSeismograph(chart, events, { snapshot });
  });
  const byKey = new Map(snapshot.panels.map(p => [p.panel_key, p]));
  for (const event of events.reverse()) view.append(info(event.actor ? join(event.actor, event.action) : event.text,
    event.reason && markdown.renderMarkdownInline(event.reason), join(byKey.get(event.panel_key)?.callsign, time(event.ts))));
  if (!events.length) view.append(dim('No events observed in this window.'));
  return view;
}

// A project may be observed by several agents. Its execution is shown once,
// on the owning orchestrator. Ownership never follows the carousel or filter.
function execution(entry, at) {
  const { plan, future, recent, other, extra, parallelExtra = 0 } = entry;
  const active = plan.active;
  const concurrent = plan.complete ? [] : entry.parallel || [];
  const primary = active || concurrent[0];
  const current = plan.complete ? 'Plan complete' : primary ? phaseTitle(primary) : parallelExtra ? 'In progress' : 'No current phase';
  const phase = primary && { id: primary.id, name: primary.name, done: primary.done ?? primary.done_steps,
    total: primary.total ?? primary.total_steps, claimed: primary.claimed };
  const parallel = concurrent.slice(active ? 0 : 1).map(p => ({
    id: p.id, title: phaseTitle(p), progress: phaseCount(p),
  }));
  const upcoming = future[0];
  const steps = records(active?.steps);
  const doing = steps.find(s => ['claimed', 'active', 'in_progress'].includes(s.status));
  const task = doing || steps.find(s => !s.locked && s.status === 'pending');
  const next = !plan.complete && upcoming ? phaseTitle(upcoming) : '';
  const work = plan.complete ? '' : task ? join(doing ? '' : 'Ready', task.name || task.id) :
    !next && other.length + extra ? count(other.length + extra, 'other open phase') :
      !next && !parallel.length && !parallelExtra && active && plan.total_phases - plan.done_phases === 1 ? 'Final phase' : '';
  const last = recent[0];
  const elapsed = last && join(age((at - last.ts) / 1000), recent.length > 1 ? '+' + (recent.length - 1) : '');
  const finished = last && join(phaseTitle(last), elapsed);
  const shortFinish = last && join(last.id || last.name, elapsed);
  const stats = plan.complete ? join(Number.isFinite(plan.total_phases) ? count(plan.total_phases, 'phase') : '',
    Number.isFinite(plan.total_steps) ? count(plan.total_steps, 'step') : '') : '';
  return { current, phase, parallel, parallelExtra, otherClaims: entry.otherClaims,
    next, work, finished, shortFinish, stats, complete: plan.complete };
}

function inlinePlan(data, subject, ico, packed, featured) {
  const { current, phase, parallel, parallelExtra, next, work, finished, complete, stats } = data;
  const measured = phase && phase.total > 0 && Number.isFinite(phase.done);
  const meter = measured ? span('wmeter wflex', progress(phase),
    span('wnumber', number(phase.done) + '/' + number(phase.total))) : null;
  const sub = span('whorizon wflex',
    next ? span('wflex wnext', ico('ArrowRight'), span('wcut', next)) : null,
    finished ? span('wflex w-good wrecent', ico('CircleCheck'), span('wcut', packed ? data.shortFinish : finished)) : null,
    !finished && stats ? span('wcut', stats) : null);
  let lanes;
  if (data.otherClaims) {
    const label = count(data.otherClaims, 'step') + ' claimed in other phases';
    lanes = span('wparallel wflex', ico('Workflow'), span('wcut', packed ?
      '+' + count(data.otherClaims, 'claim') : count(data.otherClaims, 'claim') + ' elsewhere'));
    lanes.title = label;
    lanes.setAttribute('aria-label', label);
  } else if (parallel.length || parallelExtra) {
    const total = parallel.length + parallelExtra;
    const visible = parallel.slice(0, featured ? 3 : packed && total > 2 ? 1 : 2);
    lanes = span('wparallel wflex', ico('Workflow'),
      visible.map(p => span('wbranch wflex', span('wcut', featured ? p.title : p.id), span('wratio', p.progress))),
      visible.length < total ? span('wratio', '+' + (total - visible.length)) : null);
    lanes.title = join('Also in progress', ...parallel.map(p => (p.title + ' ' + p.progress).trim()),
      parallelExtra ? '+' + count(parallelExtra, 'running phase') + ' without details' : '');
    lanes.setAttribute('aria-label', lanes.title);
  }
  return span('wlinework winline-plan' + (lanes && packed && measured ? ' wsplit-meter' : ''),
    subject, span('wcurrent wcut' + (complete ? ' w-good' : ''), current), meter, lanes,
    work && span('wstatement', work), sub);
}

// Keep urgent work, unread messages and fresh telemetry visible together.
// The detailed views retain the complete observed signal and event feeds.
function activityItems(snapshot, nameFor, selected, context) {
  const now = snapshot.generated_at_ms;
  const alerts = [], updates = [];
  const roster = new Map();
  for (const p of snapshot.panels) {
    roster.set(p.panel_key, p);
    if (p !== selected && urgent(p) && !p.stale) {
      const [status, tone] = describe(p);
      alerts.push({ icon: 'CircleAlert', tone, name: join(title(p), status),
        text: p.message || p.meta?.blocked_kind || p.detail?.intent || repo(p), age: age(p.age_sec) });
    }
  }
  if (!omitted(snapshot, 'cito')) {
    for (const s of records(snapshot.cito?.signals)) {
      if (!s.unread && (!Number.isFinite(s.ts) || s.ts < now - 900000 || s.ts > now)) continue;
      updates.push({ icon: s.unread ? 'Mail' : 'MessagesSquare', tone: s.unread ? 'violet' : 'muted',
        unread: s.unread, name: signalRoute(s, snapshot, nameFor),
        text: s.text || (s.unread ? 'Unread signal' : 'Cito signal'), ts: s.ts });
    }
  }
  if (!omitted(snapshot, 'events')) {
    for (const e of records(snapshot.events)) {
      if (!Number.isFinite(e.ts) || e.ts < now - 900000 || e.ts > now) continue;
      const p = roster.get(e.panel_key);
      updates.push({ icon: 'Activity', tone: 'accent', name: (p && title(p)) || e.actor || 'Fleet',
        text: join(e.action || e.text || readable(e.kind), e.reason), ts: e.ts });
    }
  }
  updates.sort((a, b) => Number(Boolean(b.unread)) - Number(Boolean(a.unread)) || (b.ts || 0) - (a.ts || 0));
  const shown = alerts.slice(0, 1).concat(updates.slice(0, 3), alerts.slice(1)).slice(0, 3);
  const pulse = updates.find(item => item.icon === 'Activity');
  if (pulse && !shown.includes(pulse)) shown[shown.length - 1] = pulse;
  for (const p of snapshot.panels) {
    if (shown.length >= 3) break;
    if (p.stale) continue;
    const crew = team(p, context), note = p.nunc?.slots?.[0]?.head;
    if (p !== selected && crew.count) shown.push({ icon: 'Workflow', tone: 'muted', name: title(p), text: crew.text });
    if (shown.length < 3 && note) shown.push({
      icon: 'NotebookText', tone: 'muted', name: join(title(p), 'Nunc'), text: note });
    if (shown.length < 3 && !crew.count && !note && p !== selected && state(p) === 'working' && p.message) shown.push({
      icon: 'CircleDot', tone: 'good', name: join(title(p), 'Working'), text: p.message, age: age(p.age_sec) });
  }
  return shown.map(item => ({ ...item, age: item.age || (Number.isFinite(item.ts) ? age((now - item.ts) / 1000) : '') }));
}

const cue = {
  working: 'Zap', idle: 'Moon', done: 'CircleCheck', error: 'CircleAlert', sub_wait: 'Hourglass',
  rem_wait: 'Bell', blocked: 'MessageCircleQuestion', unattended: 'TriangleAlert', stale: 'WifiOff', delegating: 'Workflow',
};

function stateGlyph(status, thinking, role) {
  if (status !== 'working') return cue[status] || 'Activity';
  if (thinking) return 'Brain';
  if (role === 'forgemaster') return 'Hammer';
  if (/architect|planner/.test(role)) return 'DraftingCompass';
  if (/auditor|tester|reviewer|verifier/.test(role)) return 'ScanEye';
  if (/frontend|uiux/.test(role)) return 'WandSparkles';
  if (/firmware/.test(role)) return 'Cpu';
  if (/orchestrator/.test(role)) return 'Workflow';
  return 'Zap';
}

function symbol(ico, icon, label) {
  const node = span('wflex wsymbol', ico(icon), span('wreader', label));
  node.title = label;
  return node;
}

export function createWall(context) {
  const { layout, cast, personas, stability, workshopScroll } = context;
  const avatar = (panel, kind, pose) => cast.illustratedAvatar(panel, kind, pose, personas, context.avatar);
  const { root, ico, roleName, recentFor, planTools, focus, widgets, graph, persona, markdown } = context;
  const params = new URLSearchParams(location.search);
  const mountId = params.get('embed') === 'tizen' && params.get('mount');
  const embedded = Boolean(mountId && window.parent !== window);
  // Tizen widget origins can be opaque. The only messages to the parent are
  // mount-scoped lifecycle signals. Keep credentials and dashboard data out.
  const post = (type, fields = {}) => {
    if (embedded) window.parent.postMessage({ type, mountId, ...fields }, '*');
  };
  const media = window.matchMedia('(prefers-reduced-motion: reduce)');
  const mat = div('wmat');
  const wall = div('wall', mat);
  cast.mountArtwork(wall, context.query);
  const stage = div('wstage');
  const viewport = div('wscroll-viewport');
  const indexRail = div('wscroll-index');
  indexRail.setAttribute('role', 'group');
  indexRail.setAttribute('aria-label', 'Browse all agents on the scroll');
  const head = div('wtop wline');
  const scroll = div('wscroll');
  const bar = div('wtabs wflex');
  const bench = div('wbench', bar, scroll);
  const mapHeading = div('wsection-head wline');
  const mapBody = div('wmap');
  const network = div('wnetwork', mapHeading, mapBody);
  const activity = div('wactivity');
  const overview = div('woverview', network, activity);
  const main = div('wmain', stage, overview);
  const loads = div('whosts');
  loads.setAttribute('role', 'region');
  loads.setAttribute('aria-label', 'Host load');
  const footer = div('wfoot wline');
  let guideTimer;
  const cito = div('wmesh');
  const clock = span('wtime');
  const mode = span('wmode wflex');
  const chips = div('wchips wflex');
  const tally = div('wtally wflex');
  const onStage = span('wcount');
  let tallyKey;
  const summary = div('wsummary wflex');
  const rosterCapacity = 24;
  let turnAt = Infinity;
  const listeners = [];
  const on = (target, name, fn, options) => {
    target.addEventListener(name, fn, options);
    listeners.push(() => target.removeEventListener(name, fn, options));
  };
  const html = document.documentElement;
  const now = () => performance.now();
  const storagePrefix = embedded ? 'fleet.tv.tizen.' : 'fleet.tv.';
  let shellTheme = params.get('theme');
  let dark = context.theme === 'dark', temporary = false;
  const display = {};
  for (const [name, , choices] of displayRows) {
    // The entry document resolves the theme before the first paint.
    let value = name === 'theme' ? html.dataset.tvTheme || context.theme : params.get(name);
    if (!value && name !== 'theme') {
      try { value = window.localStorage.getItem(storagePrefix + name); } catch { /* Optional storage. */ }
    }
    const keys = Object.keys(choices);
    display[name] = keys.includes(value) ? value : keys[0];
  }
  const scrollLimit = () => layout.scrollCapacity(window.innerWidth, window.innerHeight);
  let snapshot = null, group = Object.keys(groups).includes(context.group) ? context.group : 'persona';
  let host = '', filter = 'all', page = 0, tab = 0, chip = 0, zone = 'stage';
  let rows = [], projects = [], selected, held = null, workKey = '', stageKey = '', tabsKey = '', chipsKey = '';
  let stations = [];
  const cards = new Map(), figures = new Map(), indexSeats = new Map();
  let mural = null, viewportState, scrollScene = false, sceneMode, indexFocus, seekCenter = false;
  let previousTarget, restingKey, trayButton, heading, empty, previousSeatKeys;
  let tourDirection = 1, cameraAt = Infinity, cameraHold = 0, lastAttention = -Infinity;
  let pendingAttention = new Map(), offscreenUrgent = new Set(), sceneMotionUntil = 0;
  let pinnedSession = '';
  const sessionKey = context.model?.sessionKey || (p => p ? JSON.stringify([p.panel_key, p.session_id, p.meta?.sid]) : '');
  const staged = stability.createStageStability({ key: sessionKey, state, now });
  const layoutChoice = stability.createLayoutHysteresis({ now });
  const feedback = context.network.createStationFeedback?.({ root, sessionKey, isCitoUncertain: focus.isCitoUncertain });
  let ambientKey, sideKey, activityKey, mapKey, mapSize, mapView, workshopKey, summaryKey, hostKey;
  const byAgent = new Map(), captions = new Map();
  let resting = [], idleReturn = null;
  let overlay = false, dialog = null, menu = null, drawer = 0, quiet = false, dimmed = false;
  let preferredX = null, pageDirection = 1;
  let connected = false, lost = false, auth = false, announced = false, destroyed = false;
  let lastNotice = -Infinity;
  let pausedOnLoad = context.paused, timer, lastPower, resizeFrame, updateFrame, routeTimer, viewportKey = '';
  let observation, connection, lastAttentionState, prepared, lastPainted;
  let swipe, suppressClickUntil = 0, wheelDistance = 0, wheelAt = -Infinity;
  let tf = focus.createFocusState(now());
  const live = () => connected && !lost && !snapshot?.stale;
  const pinned = () => tf.mode === 'user_pinned';
  function pageSize() {
    if (zone === 'work') return 9;
    if (sceneMode === 'scroll') return Math.max(rows.length, 1);
    const capacity = rosterCapacity;
    return rows.length > capacity ? Math.ceil(rows.length / Math.ceil(rows.length / capacity)) : capacity;
  }
  const at = () => rows.findIndex(row => row === selected);
  let bindings = new Map();
  const unread = p => bindings.get(p.panel_key) || 0;
  const role = p => roleName(p.meta?.persona) || 'Engineering';
  const associated = p => byAgent.get(p);
  function holdProject(entry, linked) {
    held = entry ? { key: entry.key, source: sessionKey(entry.panel), linked } : null;
  }
  function tracked() {
    if (!held) return associated(selected);
    const entry = held.linked ? associated(selected) : projects.find(row => row.key === held.key);
    // A project key may outlive its reporter. Never transfer a hold to a
    // different session, including one that reused the same Rex panel.
    return entry?.key === held.key && sessionKey(entry.panel) === held.source ? entry : null;
  }
  const canSwitchProject = () => projects.length > 1 || (projects.length === 1 && !tracked());

  function rebuild() {
    const oldIndex = at(), oldCount = rows.length;
    if (prepared !== snapshot) {
      prepared = snapshot;
      bindings = new Map(snapshot.panels.map(p => [p.panel_key, graph.normalizePanelBindings(snapshot.cito, p.panel_key)
        .reduce((sum, binding) => sum + (binding.unread_count || 0), 0)]));
      projects = context.board.projects(snapshot.panels, planTools, recentFor);
      byAgent.clear();
      for (const entry of projects) for (const p of entry.observers) byAgent.set(p, entry);
    }
    const calm = p => {
      const project = associated(p);
      const owner = project?.owner === p;
      return !(owner && project.recent.length) && context.board.isResting(p, unread(p), owner);
    };
    const input = idleReturn ? { ...snapshot, panels: snapshot.panels.filter(calm) } : snapshot;
    const buckets = context.board.wallGroups(input, group, filter, host, roleName);
    const all = buckets.flatMap(([, members]) => members);
    const canRest = filter === 'all' && !lost && !omitted(snapshot, 'cito') && !focus.isCitoUncertain(snapshot.cito);
    resting = canRest ? all.filter(p => !(pinned() && sessionKey(p) === pinnedSession) &&
      staged.shouldRest(p, calm(p))) : [];
    if (resting.length === all.length) resting = [];
    if (!resting.length && zone === 'idle') zone = 'stage';
    const asleep = new Set(resting);
    captions.clear();
    rows = [];
    const visibleGroups = resting.length ?
      context.board.groupPanels(all.filter(p => !asleep.has(p)), group, roleName, snapshot.hosts) : buckets;
    const order = staged.order(visibleGroups, {
      scope: JSON.stringify([group, filter, host, Boolean(idleReturn)]),
      arrange: group === 'persona' && context.board.workshopOrder ?
        panels => context.board.workshopOrder(panels, snapshot.cito, projects, scrollLimit()) : undefined,
    });
    for (const [name, visible, id] of order) {
      for (const p of visible) {
        if (name) captions.set(p, { name, id, size: visible.length });
        rows.push(p);
      }
    }
    if (rows.length !== oldCount || sessionKey(rows[oldIndex]) !== sessionKey(selected)) preferredX = null;
  }

  function nightTime() {
    const hour = new Date().getHours();
    return display.theme === 'auto' ? hour < 7 || hour >= 19 : display.theme === 'dark';
  }

  function applyDisplay() {
    dark = nightTime();
    html.dataset.tvTheme = display.theme;
    wall.dataset.layout = display.layout;
    wall.dataset.light = display.light;
    wall.classList.toggle('dark', dark);
    html.classList.toggle('theme-dark', dark);
    html.classList.toggle('dark', dark);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = dark ? '#0c2437' : '#f6ecd8';
  }

  function setDisplay(name, value) {
    display[name] = value;
    if (name === 'layout') preferredX = null;
    if (name === 'camera') cameraAt = Infinity;
    const saved = embedded && name === 'theme' ? JSON.stringify({ base: shellTheme, choice: value }) : value;
    try { window.localStorage.setItem(storagePrefix + name, saved); } catch { temporary = true; }
    // An explicit change also updates a bookmarked override on this page.
    if (!embedded && params.has(name) && window.history) {
      const url = new URL(location.href);
      url.searchParams.set(name, value);
      window.history.replaceState(window.history.state, '', url.href);
    }
    applyDisplay();
    refresh({ type: dialog ? 'pin' : 'activity' });
  }

  function syncClock() {
    if (document.hidden) return;
    clock.textContent = time(Date.now()).slice(0, 5);
    if (display.theme === 'auto' && dark !== nightTime()) {
      applyDisplay();
      refresh();
    }
  }

  function setPower(value) {
    if (lastPower !== value && announced) {
      post('fleet:power-state', { dim: value });
      lastPower = value;
    }
  }

  function resolveScene() {
    const desired = layout.wallLayout(seats(rows), window.innerWidth, window.innerHeight, display.layout).featured ?
      'scroll' : 'standard';
    const scope = [display.layout, group, filter, host, scrollLimit(), Boolean(idleReturn), Boolean(rows.length)].join('/');
    sceneMode = layoutChoice.choose(desired, { scope, expandDelay: 15000, collapseDelay: 4000 });
  }

  const overflowing = () => sceneMode === 'scroll' && rows.length > scrollLimit() && zone !== 'work';

  function camera(action) {
    if (sceneMode !== 'scroll' || zone === 'work' || !rows.length) {
      cameraAt = Infinity;
      pendingAttention.clear();
      offscreenUrgent.clear();
      if (sceneMode !== 'scroll') viewportState = null;
      return null;
    }
    const timestamp = now();
    const keys = rows.map(sessionKey);
    const columns = Math.min(scrollLimit(), keys.length);
    const target = sessionKey(rows.find(p => p.panel_key === action?.panelKey)) || sessionKey(selected);
    const opts = { selected: target, reveal: action?.type === 'select' && zone === 'stage', center: seekCenter };
    seekCenter = false;
    let view = workshopScroll.workshopViewport(keys, columns, viewportState, opts);
    const canMove = overflowing() && live() && !document.hidden && !overlay && !dialog && zone === 'stage';
    const visible = new Set(keys.slice(view.first, view.last));
    const outside = new Set(rows.filter(p => !p.stale && urgent(p) && !visible.has(sessionKey(p))).map(sessionKey));
    for (const key of pendingAttention.keys()) if (!outside.has(key)) pendingAttention.delete(key);
    for (const key of outside) if (!offscreenUrgent.has(key)) pendingAttention.set(key, timestamp + 1800);
    offscreenUrgent = outside;
    let moveTo;
    if (action?.type === 'back') cameraHold = timestamp + 20000;
    const eligible = canMove && !action && !tf.paused && (!pinned() || timestamp >= tf.releaseAt);
    const mayMove = eligible && timestamp >= cameraHold;
    if (!canMove || pinned() || display.camera !== 'tour') cameraAt = Infinity;
    else if (!Number.isFinite(cameraAt)) cameraAt = timestamp + 40000;
    if (mayMove && display.camera !== 'fixed' && timestamp >= lastAttention + 60000) {
      moveTo = rows.find(p => (pendingAttention.get(sessionKey(p)) ?? Infinity) <= timestamp);
      if (moveTo) {
        pendingAttention.delete(sessionKey(moveTo));
        lastAttention = timestamp;
        cameraAt = display.camera === 'tour' ? timestamp + 40000 : Infinity;
      }
    }
    if (!moveTo && mayMove && timestamp >= cameraAt && !rows.some(p => !p.stale && urgent(p))) {
      const max = keys.length - columns;
      if (view.offset === 0) tourDirection = 1;
      if (view.offset === max) tourDirection = -1;
      const offset = Math.max(0, Math.min(max, view.offset + tourDirection));
      moveTo = rows[offset + Math.floor(columns / 2)];
      cameraAt = timestamp + 40000;
    } else if (timestamp >= cameraAt) cameraAt = timestamp + 40000;
    if (moveTo) view = workshopScroll.workshopViewport(keys, columns, view, { selected: sessionKey(moveTo), center: true });
    if (viewportState?.offset !== view.offset || view.jump) stage.dataset.scrollJump = String(view.jump);
    viewportState = view;
    return moveTo || null;
  }

  function advance(action) {
    const previous = tf, cameraTarget = camera(action);
    // Filters may change the carousel, but must never certify an idle fleet.
    const canRest = live() && !snapshot.panels.some(p => p.stale || ['working', 'sub_wait', 'rem_wait'].includes(state(p)) || urgent(p));
    // Keep auto-focus inside the current page. Fleet-wide alerts and idle
    // eligibility still reflect every agent, including those off screen.
    const size = pageSize();
    let visible = rows;
    if (viewportState && sceneMode === 'scroll' && zone !== 'work') {
      visible = rows.slice(viewportState.first, viewportState.last);
    } else if (rows.length > size && zone === 'stage' && !pinned()) {
      const pages = Math.ceil(rows.length / size);
      page %= pages;
      if (!action && live() && !document.hidden && !overlay && !dialog && now() >= turnAt) {
        page = (page + 1) % pages;
        turnAt = Infinity;
      }
      visible = rows.slice(page * size, (page + 1) * size);
    }
    if (cameraTarget) tf = { ...tf, panelKey: cameraTarget.panel_key };
    // A newly selected seat can be just outside the previous view.
    const result = focus.updateFocus(tf, { now: now(), snapshot: { ...snapshot, panels: visible },
      sseConnected: canRest, action, overlayOpen: overlay || Boolean(dialog) });
    tf = lost && !action ? previous : result.state;
    const current = rows.find(p => p.panel_key === tf.panelKey);
    if (!pinned()) pinnedSession = '';
    else if (action?.type === 'select' || previous.mode !== 'user_pinned') pinnedSession = sessionKey(current);
    if (!pinned() && !overlay && !dialog) {
      zone = 'stage';
      preferredX = null;
      tab = 0;
      held = null;
    }
    const matchesPin = !pinned() || sessionKey(current) === pinnedSession;
    selected = !tf.panelKey ? visible[0] : matchesPin ? current : null;
    if (selected) page = Math.floor(at() / pageSize());
    else page = 0;
    if (zone === 'paging') {
      if (rows.length <= pageSize()) zone = 'stage';
      else if (!page) pageDirection = 1;
      else if ((page + 1) * pageSize() >= rows.length) pageDirection = -1;
    }
    if (zone === 'index' && !overflowing()) zone = 'stage';
    if (!rows.length && zone === 'stage') zone = 'top';
    if (pausedOnLoad && selected) {
      pausedOnLoad = false;
      if (!tf.panelKey) advance({ type: 'select', panelKey: selected.panel_key });
      advance({ type: 'pause' });
      return;
    }
    quiet = result.quiet;
    dimmed = result.dim;
    mat.style.transform = 'translate(' + result.shift[0] + 'px,' + result.shift[1] + 'px)';
    setPower(dimmed);
    clearTimeout(timer);
    if (rows.length <= pageSize() || pinned() || overlay || dialog || document.hidden || !live()) turnAt = Infinity;
    else if (!Number.isFinite(turnAt) || action) turnAt = now() + 20000;
    const watchAttention = !pinned() && overflowing() && display.camera !== 'fixed' ?
      Math.max(cameraHold, lastAttention + 60000, Math.min(...pendingAttention.values())) : Infinity;
    const nextAt = Math.min(turnAt, result.nextAt, staged.deadline(), layoutChoice.deadline(), cameraAt,
      watchAttention > now() ? watchAttention : Infinity);
    if (!document.hidden && !lost && Number.isFinite(nextAt)) {
      timer = setTimeout(() => refresh(), Math.max(1, Math.ceil(nextAt - now())));
    }
  }

  function select(index, column = null, center = false) {
    preferredX = column;
    held = null;
    if (!rows.length) {
      zone = 'top';
      chip = 0;
      refresh({ type: 'pin' });
      return;
    }
    zone = 'stage';
    seekCenter = center;
    tab = 0;
    const target = rows[Math.min(rows.length - 1, Math.max(0, index))];
    refresh({ type: 'select', panelKey: target.panel_key });
  }

  function seats(batch) {
    return batch.map(p => ({ plan: associated(p)?.owner === p }));
  }

  function pageLayout(batch) {
    return layout.wallLayout(seats(batch), window.innerWidth, window.innerHeight, zone === 'work' ? 'standard' : sceneMode);
  }

  function position() {
    const size = pageSize(), start = page * size;
    const { widths } = pageLayout(rows.slice(start, start + size));
    const index = Math.max(start, at());
    let line = 0, first = start;
    while (line + 1 < widths.length && index >= first + widths[line]) first += widths[line++];
    return { widths, line, first, column: index - first };
  }

  function controls() {
    zone = 'top';
    chip = 0;
    refresh({ type: 'select', panelKey: selected?.panel_key ?? null });
  }

  function move(key, delta) {
    if (!selected) return select(0);
    if (sceneMode === 'scroll') {
      if (key === 'ArrowLeft' || key === 'ArrowRight') return select(at() + delta);
      if (delta < 0) return controls();
      if (overflowing()) {
        indexFocus = sessionKey(selected);
        zone = 'index';
        return refresh({ type: 'pin' });
      }
    }
    const { widths, line, first, column } = position();
    const width = widths[line];
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      return select(first + Math.max(0, Math.min(width - 1, column + delta)));
    }
    if (line === 0 && delta < 0) {
      if (rows.length <= pageSize()) return controls();
      zone = 'paging';
      pageDirection = (page + 1) * pageSize() < rows.length ? 1 : -1;
      return refresh({ type: 'select', panelKey: selected.panel_key });
    }
    const next = widths[line + delta];
    if (!next && delta > 0 && resting.length) {
      zone = 'idle';
      return refresh({ type: 'select', panelKey: selected.panel_key });
    }
    if (!next) return select(at(), preferredX);
    // Keep the original horizontal position across a narrower row so an
    // immediate reversal always returns to the same agent.
    const x = preferredX ?? (column + .5) / width;
    return select(first + (delta > 0 ? width : -next) + Math.floor(x * next), x);
  }

  function turnPage(delta) {
    if (overflowing()) return select(Math.max(0, at()) + delta * Math.max(1, scrollLimit() - 2), null, true);
    const first = (page + delta) * pageSize();
    if (first >= 0 && first < rows.length) select(first);
    else refresh({ type: 'activity' });
  }

  function openTrends() {
    const url = new URL(location.href);
    url.searchParams.set('view', 'trends');
    if (host) url.searchParams.set('host', host);
    location.assign(url.href);
  }

  function work(index) {
    zone = 'work';
    tab = index % tabs.length;
    if (!tab && !held) {
      const entry = associated(selected);
      // Entering Vectl from another tab is an explicit request to browse
      // projects, even for an agent without a report. Updates never do this.
      if (entry) holdProject(entry, true);
      else if (selected) holdProject(projects[0], false);
    }
    refresh({ type: selected ? 'select' : 'pin', panelKey: selected?.panel_key });
  }

  function switchProject() {
    const p = tracked();
    if (!canSwitchProject()) return work(1);
    holdProject(projects[(projects.indexOf(p) + 1) % projects.length], false);
    work(0);
  }

  function leaveWork() {
    if (selected) return select(at());
    // Returning from a vanished session must not pin the first live agent.
    held = null;
    tab = 0;
    zone = 'stage';
    refresh({ type: 'pin' });
  }

  function hubSetup() {
    if (dialog) closeSettings();
    else refresh({ type: 'activity' });
    post('fleet:open-hub-setup');
  }

  let sheetKey;
  function openSettings(options = null) {
    sheetKey = null;
    menu = options;
    drawer = menu ? Math.max(0, menu.entries.findIndex(([value]) => value === menu.current)) : 0;
    dialog = div(menu ? 'wshade' : 'wshade wdisplay');
    dialog.onclick = event => { if (event.target === dialog) closeSettings(); };
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', menu?.title || 'Display and remote');
    mat.setAttribute('aria-hidden', 'true');
    wall.append(dialog);
    refresh({ type: 'pin' });
  }

  function closeSettings(action = { type: 'activity' }) {
    dialog.remove();
    dialog = null;
    menu = null;
    mat.removeAttribute('aria-hidden');
    refresh(action);
  }

  function menuSheet() {
    const sheet = div('wsheet wmenu', node('h2', '', menu.title), dim('↑ ↓  Choose     OK  Apply     Back  Cancel'));
    menu.entries.forEach(([value, label], i) => {
      const current = value === menu.current;
      const choice = button('wchoice wline' + (drawer === i ? ' ring' : ''), () => {
        if (chip === 0) {
          group = value;
          context.setGroup?.(group);
        }
        if (chip === 1 || chip === 2) idleReturn = null;
        if (chip === 1) filter = value;
        if (chip === 2) host = value;
        rebuild();
        const item = rows.find(p => p.panel_key === selected?.panel_key) || rows[0];
        preferredX = null;
        closeSettings({ type: 'select', panelKey: item?.panel_key ?? null });
      }, span('wcut', label), current && ico('CircleCheck'));
      choice.setAttribute('aria-pressed', String(current));
      sheet.append(choice);
    });
    return sheet;
  }

  function displaySheet() {
    const sheet = div('wsheet', node('h2', '', 'Display and remote'),
      dim('↑ ↓  Move      ← →  Change      Back  Done'));
    const hints = {
      theme: 'Auto uses Day from 07:00 to 19:00 local time.',
      layout: display.layout === 'scroll' ? 'Move across the workshop with ← →.' :
        display.layout === 'standard' ? 'Portraits for up to 24 agents at a glance.' : 'Uses the full roster for larger teams.',
      light: 'Adjusts Fleet only. TV backlight stays unchanged.',
      camera: display.camera === 'smart' ? 'Stays in place and brings sustained alerts into view.' :
        display.camera === 'tour' ? 'Moves between views with time to read each one.' : 'Moves only when you navigate.',
    };
    displayRows.forEach(([name, label, options], i) => {
      const choices = div('woptions');
      choices.setAttribute('role', 'group');
      choices.setAttribute('aria-label', label);
      for (const [value, text] of Object.entries(options)) {
        const selected = value === display[name];
        const option = button('woption' + (drawer === i && selected ? ' ring' : ''), () => {
          drawer = i;
          setDisplay(name, value);
        }, text);
        option.setAttribute('aria-pressed', String(selected));
        choices.append(option);
      }
      sheet.append(div('wsetting', span('wstrong', label), choices, dim(hints[name])));
    });
    const last = displayRows.length;
    sheet.append(button('wchoice wline' + (drawer === last ? ' ring' : ''), () => closeSettings(), 'Done', dim('Back')),
      button('wchoice wline' + (drawer === last + 1 ? ' ring' : ''), embedded ? hubSetup : context.exit,
        embedded ? 'TV setup' : 'Desktop view', ico('ChevronRight')),
      div('wremote-help', 'OK opens details. Right changes views. OK in Vectl switches plans. Play/Pause holds rotation.'));
    if (temporary) sheet.append(span('w-warning', 'Preferences last for this session only.'));
    return sheet;
  }

  function settings() {
    const next = menu ? drawer : JSON.stringify([drawer, display, scrollLimit(), temporary]);
    if (!menu) {
      // Follow the stage through idle-strip docking and the TV pixel shift.
      const box = main.getBoundingClientRect();
      dialog.style.setProperty('--sheet-top', Math.floor(box.top) + 'px');
      dialog.style.setProperty('--sheet-right', Math.floor(window.innerWidth - box.right) + 'px');
      dialog.style.setProperty('--sheet-height', Math.ceil(box.bottom) - Math.floor(box.top) + 'px');
    }
    if (sheetKey !== next) {
      sheetKey = next;
      replace(dialog, menu ? menuSheet() : displaySheet());
    }
    if (overlay || document.hidden) return;
    const choice = dialog.querySelector('.ring');
    choice.focus({ preventScroll: true });
    choice.scrollIntoView?.({ block: 'nearest' });
  }

  function togglePause() {
    if (zone !== 'work' && tf.paused) return refresh({ type: 'back' });
    if (zone !== 'work') zone = 'stage';
    if (!tf.panelKey && selected) advance({ type: 'select', panelKey: selected.panel_key });
    return refresh({ type: 'pause' });
  }

  function changeChip(index) {
    chip = index;
    zone = 'top';
    if (chip === 3) return togglePause();
    if (chip === 4) return openTrends();
    if (chip === 5) return openSettings();
    const hosts = [...new Set(snapshot.hosts.map(h => h.host_id))];
    openSettings([
      { title: 'Group', current: group, entries: Object.entries(groups) },
      { title: 'Show', current: filter, entries: Object.entries(filters) },
      { title: 'Host', current: host, entries: [['', 'All'], ...hosts.map(id => [id, id])] },
    ][chip]);
  }

  function showIdle() {
    if (!resting.length) return;
    idleReturn = { key: sessionKey(selected) };
    const first = resting[0];
    filter = 'idle';
    rebuild();
    select(rows.indexOf(first));
  }

  function leaveIdle() {
    const previous = idleReturn.key;
    idleReturn = null;
    filter = 'all';
    zone = 'stage';
    // Release the idle selection before calculating the main stage again.
    pinnedSession = '';
    rebuild();
    select(rows.findIndex(p => sessionKey(p) === previous));
  }

  function command(key) {
    const vertical = key === 'ArrowUp' || key === 'ArrowDown';
    const delta = key === 'ArrowUp' || key === 'ArrowLeft' || key === 'ChannelUp' ? -1 : 1;
    if (dialog) {
      if (key === 'Back' || key === 'Setup') closeSettings();
      else if (!menu && drawer < displayRows.length && (key === 'Enter' || key === 'ArrowLeft' || key === 'ArrowRight')) {
        const [name, , choices] = displayRows[drawer];
        const values = Object.keys(choices);
        const index = (values.indexOf(display[name]) + delta + values.length) % values.length;
        setDisplay(name, key === 'Enter' && name === 'theme' ? (dark ? 'light' : 'dark') : values[index]);
      } else if (key === 'Enter') dialog.querySelector('.ring').click();
      else if (vertical || menu && key.startsWith('Arrow')) {
        drawer = Math.max(0, Math.min(menu ? menu.entries.length - 1 : displayRows.length + 1, drawer + delta));
        settings();
      }
      return;
    }
    if (key === 'Setup') return embedded ? hubSetup() : openSettings();
    if (key === 'Theme' && !embedded) return setDisplay('theme', dark ? 'light' : 'dark');
    if (quiet || dimmed) return select(Math.max(0, at()));
    if (key === 'Back') {
      if (zone === 'work') return leaveWork();
      if (zone === 'idle' || zone === 'index') return select(at());
      if (idleReturn && (zone === 'stage' || !rows.length)) return leaveIdle();
      if (zone === 'paging' || zone === 'top' && selected && pinned()) return select(Math.max(0, at()));
      if (pinned()) return refresh({ type: 'back' });
      if (embedded) post('fleet:root-back');
      else context.exit();
      return;
    }
    if (key === 'ChannelUp' || key === 'ChannelDown') return turnPage(delta);
    if (key === 'MediaPlayPause') return togglePause();
    if (zone === 'idle') {
      if (key === 'Enter') return showIdle();
      if (key === 'ArrowUp') {
        if (!overflowing()) return select(at());
        zone = 'index';
        indexFocus = sessionKey(selected);
        return refresh({ type: 'pin' });
      }
      return;
    }
    if (zone === 'index') {
      const index = rows.findIndex(p => sessionKey(p) === indexFocus);
      if (key === 'Enter') return select(Math.max(0, index), null, true);
      if (key === 'ArrowUp') return select(at());
      if (key === 'ArrowDown') {
        if (resting.length) zone = 'idle';
      } else indexFocus = sessionKey(rows[Math.max(0, Math.min(rows.length - 1, index + delta))]);
      return refresh({ type: 'pin' });
    }
    if (zone === 'top') {
      if (key === 'ArrowDown') return rows.length ? select(Math.max(0, at())) : work(4);
      if (key === 'Enter') return changeChip(chip);
      if (!vertical) chip = (chip + delta + chips.children.length) % chips.children.length;
      return refresh({ type: 'pin' });
    }
    if (zone === 'paging') {
      if (key === 'ArrowUp') return controls();
      if (key === 'ArrowDown') return select(Math.max(0, at()));
      if (key === 'Enter') return turnPage(pageDirection);
      pageDirection = delta;
      return refresh({ type: 'pin' });
    }
    if (zone === 'work') {
      if (key === 'ArrowLeft') return leaveWork();
      if (vertical) {
        advance({ type: 'pin' });
        scroll.scrollTop += delta * (window.innerWidth >= 2560 ? 240 : 120);
        cues();
        return;
      }
      if (key === 'Enter' && !tab) return switchProject();
      return work(tab + 1);
    }
    if (key === 'Enter') return selected ? work(associated(selected) ? 0 : 1) : select(0);
    return move(key, delta);
  }

  function commandEvent(event) {
    if (document.hidden || overlay || event.defaultPrevented) return;
    const key = wallCommand(event);
    if (!key || key === 'Theme' && embedded) return;
    if (typeof event.preventDefault === 'function') event.preventDefault();
    if (event.repeat && !key.startsWith('Arrow')) return;
    command(key);
    if (destroyed || dialog || overlay) return;
    clearTimeout(guideTimer);
    guideTimer = setTimeout(hideGuide, 5000);
    hints();
  }

  function mark(target) {
    if (previousTarget !== target) {
      previousTarget?.classList.remove('ring');
      target?.classList.add('ring');
      previousTarget = target;
    }
    const lifted = target && zone === 'stage' ? figures.get(sessionKey(selected)) : null;
    if (mural && mural.active !== lifted) {
      if (mural.active) {
        mural.active.figure.classList.remove('lifted');
        delete mural.active.slot.dataset.lifted;
      }
      if (lifted && mural.parentNode) {
        lifted.figure.classList.add('lifted');
        lifted.slot.dataset.lifted = 'true';
      }
      mural.active = lifted || null;
    }
    if (!overlay && !dialog && !document.hidden) {
      if (target && target !== document.activeElement) target.focus({ preventScroll: true });
      if (!target && wall.contains(document.activeElement)) document.activeElement.blur();
    }
  }

  function header() {
    const details = [
      ['Group', groups[group], 'UsersRound'], ['Show', filters[filter], 'ListFilter'], ['Host', host === '' ? 'All' : host, 'Server'],
      ['', tf.paused ? 'Resume' : 'Pause', tf.paused ? 'Play' : 'Pause'], ['', 'Trends', 'TrendingUp'], ['', 'Display', 'Settings2'],
    ];
    const next = JSON.stringify(details);
    if (next !== chipsKey) {
      chipsKey = next;
      replace(chips, ...details.map(([label, value, icon], i) => {
        const item = button('wchip wflex' + (i === 3 ? ' wpause' : ''), () => changeChip(i), ico(icon), label && dim(label),
          span(i === 4 ? 'wstrong' : 'wcut', value), label ? ico('ChevronsUpDown') : null);
        item.title = [label, value].filter(Boolean).join(' ');
        item.setAttribute('aria-label', item.title);
        item.classList.toggle('filtered', (i === 1 && filter !== 'all') || (i === 2 && Boolean(host)));
        if (i !== 3 && i !== 4) item.setAttribute('aria-haspopup', 'dialog');
        if (i === 3) item.setAttribute('aria-label', value + ' rotation');
        return item;
      }));
    }
    const attention = snapshot.panels.some(p => urgent(p) && !p.stale);
    const text = auth ? 'Sign in required' : lost ? 'Offline' : !snapshot.panels.length && snapshot.bootstrapping ? 'Connecting' :
      !connected ? 'Reconnecting' : snapshot.stale ? 'Stale' : tf.paused ? 'Paused' : pinned() ? 'Pinned' :
        attention ? 'Attention' : 'Auto';
    if (mode.textContent !== text) {
      replace(mode, ico(!live() ? 'WifiOff' : tf.paused ? 'Pause' : 'Radio'), span('', text));
      mode.className = 'wmode wflex w-' + (!live() || attention ? 'warning' : pinned() ? 'accent' : 'good');
    }
    const reachable = snapshot.hosts.filter(h => h.reachable && !h.stale).length;
    const total = snapshot.hosts.length;
    const metrics = [['Server', 'Hosts', total ? reachable + '/' + total : '—', reachable !== total]];
    const runCount = snapshot.panels.reduce((sum, p) => sum + runs(p), 0);
    const slots = snapshot.panels.reduce((sum, p) => sum + memory(p), 0);
    if (runCount || snapshot.panels.some(p => p.meta?.larva)) metrics.push(['Network', 'Larva', number(runCount)]);
    if (slots || snapshot.panels.some(p => p.nunc)) metrics.push(['NotebookText', 'Nunc', number(slots)]);
    const reminders = snapshot.panels.reduce((sum, p) => sum + (p.meta?.rem || 0), 0);
    if (reminders) metrics.push(['Bell', 'Reminders', reminders]);
    const totals = [
      ['working', 'good', p => state(p) === 'working'],
      ['waiting', 'violet', p => ['sub_wait', 'rem_wait'].includes(state(p))],
      ['alerts', 'danger', urgent], ['done', 'accent', p => state(p) === 'done'],
      ['idle', 'muted', p => state(p) === 'idle'],
    ].map(([label, tone, check]) => [label, tone, rows.filter(p => !p.stale && check(p)).length +
      (label === 'idle' ? resting.length : 0)]);
    totals.push(['stale', 'warning', rows.filter(p => p.stale).length]);
    const tallyNext = JSON.stringify([totals, rows.length]);
    if (tallyNext !== tallyKey) {
      tallyKey = tallyNext;
      replace(tally, ...totals.filter(t => t[2]).map(([label, tone, n]) =>
        span('wflex w-' + tone, span('wdot'), n + ' ' + (label === 'alerts' && n === 1 ? 'alert' : label))));
      onStage.textContent = rows.length + ' on stage';
    }
    head.classList.toggle('expanded', zone === 'top' || zone === 'work' || quiet);
    const summaryNext = JSON.stringify(metrics);
    if (summaryNext !== summaryKey) {
      summaryKey = summaryNext;
      replace(summary, ...metrics.map(([icon, label, count, problem]) =>
        span('wflex' + (problem ? ' w-warning' : ''), symbol(ico, icon, label), span('wmetric', count))));
    }
    clock.textContent = time(Date.now()).slice(0, 5);
  }

  function stageStatus(p) {
    const observed = staged.display(p);
    if (p.stale) return { state: 'stale', thinking: false, status: 'Stale', tone: 'warning' };
    const [status, tone] = observed.thinking ? ['Thinking', 'accent'] :
      observed.state === 'delegating' ? ['Delegating', 'good'] : states[observed.state] || ['Unknown', 'muted'];
    return { ...observed, status, tone };
  }

  function rowData(p, featured) {
    const meta = p.meta || {};
    const entry = associated(p);
    const owns = entry?.owner?.panel_key === p.panel_key;
    const crew = team(p, context);
    const grouping = captions.get(p), caption = grouping?.name || role(p);
    const message = (urgent(p) ? p.message || meta.blocked_kind : p.detail?.in_flight?.[0]?.summary) ||
      p.message || p.detail?.intent || meta.last || p.title || '';
    const note = [p.nunc?.slots?.[0]?.head, p.detail?.intent, meta.last, meta.model, meta.branch, p.host_id]
      .find(value => value && value !== message);
    const linked = entry && !owns ? entry.owner ? 'Following ' + title(entry.owner) : 'Vectl report' : '';
    const ctx = Number.isFinite(meta.ctx) ? number(meta.ctx, '%') : '';
    const alerts = omitted(snapshot, 'cito') ? 0 : unread(p);
    const counts = [
      ['Network', 'Larva', crew.count], ['NotebookText', 'Nunc', memory(p)],
      ['Bell', 'Reminders', meta.rem],
    ].filter(([, , n]) => n > 0);
    const contextRows = [];
    if (featured) {
      const shown = new Set(owns ? records(entry.plan.active?.steps).filter(s => s.status === 'claimed').map(s => s.name) : [message]);
      if (linked) shown.add(linked);
      for (const [icon, value] of [['CircleDot', p.detail?.intent || (owns && message)],
        ['Network', crew.text], ['NotebookText', p.nunc?.slots?.[0]?.head]]) {
        if (!value || shown.has(value)) continue;
        contextRows.push([icon, value]);
        shown.add(value);
      }
    }
    return { key: p.panel_key, name: title(p), persona: meta.persona, variant: p.portraitVariant, contextRows,
      alerts, crew, ...stageStatus(p), caption, grouping, role: role(p), subject: owns ? join(entry.name, entry.scope) : repo(p),
      host: p.host_id, location: locationOf(p), branch: meta.branch, elapsed: age(p.age_sec), follows: !owns && entry?.owner && title(entry.owner),
      message: message || note || '—', note: message && note, linked, ctx, counts,
      metric: p.stale ? 'Last known' : alerts ? alerts + ' unread' : ctx,
      plan: owns ? execution(entry, snapshot.generated_at_ms) : null };
  }

  function metricsFor(item, featured, narrow) {
    const parts = [];
    if (item.host) parts.push(['Server', 'Host', item.host]);
    if (featured && item.branch && !narrow) parts.push(['GitBranch', 'Branch', item.branch]);
    if (item.ctx && (!featured || narrow)) parts.push(['Gauge', 'CTX', item.ctx]);
    for (const metric of item.counts) {
      if (metric[1] !== 'Larva') parts.push(metric);
    }
    if (item.elapsed) parts.push(['Clock3', 'Age', item.elapsed]);
    return span('wresources wflex', parts.map(([icon, label, value]) => {
      const metric = span(label === 'Age' ? 'wflex wage' : 'wflex', ico(icon), span('wcut', value));
      metric.title = label === 'Host' ? item.location : label + ' ' + value;
      metric.setAttribute('aria-label', metric.title);
      return metric;
    }));
  }

  function agentWork(item, featured, packed) {
    const subject = span('wsubject wflex', item.plan ? symbol(ico, 'FlagTriangleRight', 'Vectl') :
      ico('FolderGit2'), span('wcut', item.subject));
    if (item.plan) return inlinePlan(item.plan, subject, ico, packed, featured);
    let detail;
    if (item.linked) {
      if (featured || !item.follows) detail = span('wfollows wcut w-accent', ico('CornerDownRight'), item.linked);
    } else if (item.note && !(featured && item.contextRows.length)) {
      detail = span('wcut', markdown.renderMarkdownInline(item.note));
    }
    return span('wlinework', subject, span('wstatement', markdown.renderMarkdownInline(item.message)),
      span('wflex wmeta', detail));
  }

  function part(record, name, values, build) {
    const key = JSON.stringify(values);
    let current = record.parts.get(name);
    if (current?.key === key) return current.node;
    const next = build();
    if (current?.node && next && current.node.parentNode) current.node.replaceWith(next);
    current = { key, node: next };
    record.parts.set(name, current);
    return next;
  }

  function positionIdentity(p) {
    return [p.callsign, p.meta?.persona, p.persona, p.portraitId, p.portraitVariant, p.kind, p.human];
  }

  function stationFor(p, item, geometry) {
    const key = sessionKey(p);
    let record = cards.get(key);
    if (!record) {
      const row = button('wrow', event => {
        if (suppressClickUntil > now()) return;
        const index = rows.findIndex(panel => sessionKey(panel) === key);
        if (index === -1) return;
        if (event?.target?.closest('.wlinework')) {
          selected = rows[index];
          held = null;
          return work(associated(selected) ? 0 : 1);
        }
        if (index === at() && zone === 'stage') command('Enter');
        else select(index);
      });
      record = { row, key, parts: new Map(), pilot: span('station-pilot'),
        bookmark: span('wbookmark', ico('Send')) };
      record.agent = span('wagent wflex', record.pilot);
      cards.set(key, record);
    }
    const { row, pilot } = record;
    const { wide, featured, roomy, detailed, narrow, columns, width, band, first, weight, packed, spanCount, shift } = geometry;
    const tight = weight < .26;
    if (record.wide !== wide) {
      record.wide = wide;
      for (const name of ['name', 'status', 'compact', 'identity']) record.parts.delete(name);
    }
    const styleKey = JSON.stringify([geometry, item.state, item.thinking, item.name.length, item.crew.count > 0,
      Boolean(item.plan), (item.plan?.current?.length || 0) > 24]);
    if (record.styleKey !== styleKey) {
      record.styleKey = styleKey;
      const oldWide = row.classList.contains('wstation');
      if (oldWide !== wide || !row.classList.contains('wflex') && !wide) {
        row.classList.toggle('wflex', !wide);
        row.classList.toggle('wstation', wide);
        row.classList.toggle('station', wide);
      }
      row.dataset.panelKey = item.key;
      row.dataset.state = item.state;
      row.style.gridColumn = wide ? 'span ' + spanCount : '';
      if (shift != null) row.style.setProperty('--seat-shift', shift);
      row.dataset.band = String(band);
      row.dataset.width = String(width);
      for (const [name, flag] of [
        ['first', first], ['plan-owner', Boolean(item.plan)], ['wshort', weight < .37],
        ['wmedium', weight >= .30 && weight < .37], ['wlong', item.name.length > (width === 5 ? 6 : 9)],
        ['wcompact-name', item.name.length > 13], ['wlong-phase', (item.plan?.current?.length || 0) > 24],
        ['wtight', tight], ['wmini', weight < .218], ['wthinking', item.thinking], ['wdelegating', item.crew.count > 0],
      ]) row.classList.toggle(name, wide && flag);
    }
    const glyph = stateGlyph(item.state, item.thinking, item.persona);
    const badge = wide && group === 'urgency' && item.caption === item.status && item.grouping && context.ui?.groupCaption;
    const stateNode = part(record, 'status', [glyph, featured, item.status, item.tone, badge && item.grouping], () =>
      span('wstate w-' + item.tone, featured ? null : ico(glyph),
        badge ? badge(item.caption, item.grouping.size, item.grouping.id, 'group-state') : item.status));
    const art = part(record, 'portrait', [featured, wide, positionIdentity(p)], () => featured ? null : avatar(p, wide ? 'hero' : 'large'));
    if (art?.dataset) {
      const pose = item.thinking ? 'think' : item.state;
      if (art.dataset.pose !== pose) art.dataset.pose = pose;
    }
    const name = part(record, 'name', item.name, () => span('wstrong wcut', item.name));
    let result;
    if (!wide) {
      const info = part(record, 'compact', [item.name, item.status, item.tone, item.caption, item.subject, item.metric], () =>
        span('wfill', span('wline', name, stateNode), span('wline wsub',
          span('wcut', join(item.caption, item.subject)), span('wnumber', item.metric))));
      result = [art, info];
    } else {
      const mail = part(record, 'mail', item.alerts, () => {
        if (!item.alerts) return null;
        const mark = span('station-mail', ico('Mail'), number(item.alerts));
        mark.setAttribute('aria-label', number(item.alerts) + ' unread');
        return mark;
      });
      const limit = featured && !narrow ? 4 : columns > 4 ? 2 : 3;
      const crew = crewBadge(record, item.crew, limit);
      const seal = part(record, 'seal', [featured, glyph, item.tone, item.status], () => {
        if (!featured) return null;
        const mark = span('wseal w-' + item.tone, ico(glyph));
        mark.title = item.status;
        return mark;
      });
      reconcile(pilot, [art, mail, crew, seal].filter(Boolean));
      const identity = part(record, 'identity', [featured, narrow, detailed, tight, group, item.grouping,
        item.name, item.role, item.status, item.tone, item.caption, item.ctx, item.subject, item.follows,
        Boolean(item.plan), tight && item.crew], () => {
        const tag = badge ? span('wcut wsub', item.role) : item.grouping && context.ui?.groupCaption ?
          context.ui.groupCaption(item.caption, item.grouping.size, item.grouping.id, 'wsub') : span('wcut wsub', item.caption);
        const role = item.grouping && group !== 'persona' && !badge && item.caption !== item.role ?
          span('wrole wcut', item.role) : null;
        let side = !detailed && !item.plan && group !== 'mission' ? span('wrepo wcut', item.subject) : null;
        if (tight && item.crew.count) {
          side = span('wcrew-count wflex', ico('Network'), item.crew.count);
          side.title = item.crew.text;
          side.setAttribute('aria-label', side.title);
        }
        const owner = !detailed && item.follows ?
          span('wowner wflex', symbol(ico, 'CornerDownRight', 'Following '), span('wcut', item.follows)) : null;
        const ctx = !narrow && item.ctx ? span('wctx wflex', symbol(ico, 'Gauge', 'CTX'), item.ctx) : null;
        return span('wagent-label', featured ? [name, tag, stateNode, role, ctx] :
          [line(name, side), line(tag, role), line(stateNode, owner)]);
      });
      reconcile(record.agent, [pilot, identity]);
      const work = part(record, 'work',
        [detailed, packed, item.subject, item.plan, item.message, item.linked, item.note, item.follows, item.contextRows.length],
        () => agentWork(item, detailed, packed));
      const contextLines = part(record, 'notes', [detailed, item.contextRows], () => detailed ?
        span('wcontext', ...item.contextRows.map(([icon, value]) =>
          span(icon === 'Network' ? 'wflex wteam-label' : icon === 'CircleDot' ? 'wflex wintent' : 'wflex',
            ico(icon), span('wcut', icon === 'Network' ? value.replace(/^Larva /, '') :
              markdown.renderMarkdownInline(value))))) : null);
      const metrics = part(record, 'metrics', [detailed, narrow || roomy, item.host, item.location, item.branch,
        item.ctx, item.counts.filter(metric => metric[1] !== 'Larva'), Boolean(item.elapsed)], () =>
        metricsFor(item, detailed, narrow || roomy));
      if (contextLines) {
        if (metrics.parentNode !== contextLines) contextLines.append(metrics);
      }
      const crewLine = part(record, 'crew line', [detailed, tight, item.crew.text], () =>
        !detailed && !tight && item.crew.count ?
          span('wcrew wflex', ico('Network'), span('wcut', item.crew.text.replace(/^Larva /, ''))) : null);
      result = [record.bookmark, record.agent, work, contextLines, crewLine, !detailed && metrics];
      const text = join(item.name, item.caption, item.status, item.subject, item.plan?.current || item.message,
        item.plan?.next, item.plan?.finished, item.crew.text, item.ctx, item.alerts ? item.alerts + ' unread' : '');
      if (row.title !== text) row.title = text;
      const elapsed = metrics.querySelector('.wage');
      if (elapsed && elapsed.title !== 'Age ' + item.elapsed) {
        elapsed.title = 'Age ' + item.elapsed;
        elapsed.setAttribute('aria-label', elapsed.title);
        textOf(elapsed.querySelector('.wcut'), item.elapsed);
      }
      if (featured) observeStation(record, [row, identity, work, contextLines].filter(Boolean));
    }
    if (!featured) observeStation(record, []);
    reconcile(row, result.filter(Boolean));
    record.alerts = item.alerts;
    return record;
  }

  function crewBadge(record, crew, limit) {
    if (!crew.count) return null;
    const signature = JSON.stringify([crew, limit]);
    if (!record.crew) record.crew = { node: span('wcompanions'), portraits: new Map(), count: span('wcrew-overflow') };
    const badge = record.crew;
    if (signature !== badge.signature) {
      badge.signature = signature;
      const portraits = new Map();
      for (const role of crew.roles.slice(0, limit)) {
        const name = role.persona;
        portraits.set(name, badge.portraits.get(name) || avatar(role, 'child', 'portrait'));
      }
      badge.portraits = portraits;
      textOf(badge.count, crew.count);
      reconcile(badge.node, [...portraits.values(), badge.count]);
      badge.node.title = crew.text;
      badge.node.setAttribute('aria-label', crew.text);
    }
    return badge.node;
  }

  function figureFor(p, index, count, print, moving) {
    const key = sessionKey(p);
    let record = figures.get(key);
    const identity = JSON.stringify(positionIdentity(p));
    if (!record || record.identity !== identity) {
      const figure = span('wfigure', avatar(p, 'hero', 'portrait'));
      record = { identity, figure, slot: span('wscroll-seat'), home: index };
      figures.set(key, record);
    }
    const { figure, slot } = record;
    const pose = (moving ? 'scroll' : print) + '/' + (moving ? record.home : index) + '/' + (moving ? 0 : count);
    if (record.pose !== pose) {
      record.pose = pose;
      figure.classList.remove('turned');
      delete figure.dataset.artist;
      // Faces stay oriented to their original side when the camera moves.
      const castIndex = cast.framePortrait(p);
      const artisan = print === 'atelier' && !p.human && p.kind !== 'shell' &&
        cast.placeArtisan(figure, castIndex, moving ? record.home : index, count);
      if (!artisan && (moving || !print)) figure.classList.toggle('turned', cast.facingInward(castIndex, moving ? record.home : index, count));
    }
    if (record.stale !== Boolean(p.stale)) {
      record.stale = Boolean(p.stale);
      figure.classList.toggle('stale', record.stale);
    }
    if (!moving) return figure;
    if (figure.parentNode !== slot) slot.append(figure);
    slot.style.setProperty('--seat-shift', index - viewportState.offset);
    return slot;
  }

  function trayFor(show) {
    if (!show) return null;
    const preview = resting.slice(0, 8);
    const key = JSON.stringify([resting.length, preview.map(p => [sessionKey(p), positionIdentity(p), title(p), repo(p)])]);
    if (key === restingKey) return trayButton;
    restingKey = key;
    if (!trayButton) trayButton = button('widle wflex', showIdle);
    replace(trayButton, ico('Moon'), span('', 'Idle ' + resting.length), ...preview.map(p => {
      const face = span('idle-agent wflex', avatar(p, 'tiny', 'sleep'), preview.length <= 5 ? span('wcut', title(p)) : null);
      face.title = join(title(p), role(p), repo(p));
      return face;
    }), resting.length > preview.length ? dim('+' + (resting.length - preview.length)) : null, ico('ChevronRight'));
    trayButton.setAttribute('aria-label', 'Show ' + resting.length + ' idle agents');
    return trayButton;
  }

  function scrollIndex() {
    const peers = new Set();
    if (!omitted(snapshot, 'cito') && selected && !focus.isCitoUncertain(snapshot.cito)) {
      const all = new Set(rows.map(p => p.panel_key));
      for (const route of context.network.workshopLinks?.(snapshot.cito, all, selected.panel_key) || []) {
        if (route.focused) peers.add(route.a === selected.panel_key ? route.b : route.a);
      }
    }
    const children = rows.map((p, index) => {
      const key = sessionKey(p);
      let seat = indexSeats.get(key);
      if (!seat) {
        const selectSeat = () => select(rows.findIndex(panel => sessionKey(panel) === key), null, true);
        seat = { row: button('windex-seat', selectSeat), parts: new Map() };
        indexSeats.set(key, seat);
      }
      const { row } = seat;
      const status = stageStatus(p);
      const glyph = stateGlyph(status.state, status.thinking, p.meta?.persona);
      const entry = associated(p);
      const project = entry?.owner === p ? entry : null;
      const active = project?.plan.active;
      const running = project?.parallel || [];
      let percent = null;
      if (project?.plan.complete) percent = 100;
      else if (active) percent = active.total > 0 ? Math.max(0, Math.min(100, 100 * (active.done || 0) / active.total)) : 0;
      const alerts = unread(p);
      const linked = peers.has(p.panel_key);
      const label = join(title(p), status.status, project?.name || repo(p), active && phaseTitle(active),
        active && phaseCount(active), ...running.map(phase => join(phaseTitle(phase), phaseCount(phase))),
        alerts ? count(alerts, 'unread message') : '', linked ? 'Cito route with ' + title(selected) : '');
      if (row.title !== label) {
        row.title = label;
        row.setAttribute('aria-label', label);
      }
      const inView = index >= viewportState.first && index < viewportState.last;
      const pressed = inView && p === selected;
      if (row.dataset.inView !== String(inView)) row.dataset.inView = String(inView);
      if (row.dataset.state !== status.state) row.dataset.state = status.state;
      if (seat.pressed !== pressed) {
        row.setAttribute('aria-pressed', String(pressed));
        seat.pressed = pressed;
      }
      row.tabIndex = -1;
      const face = part(seat, 'face', positionIdentity(p), () => avatar(p, 'tiny', 'portrait'));
      const seal = part(seat, 'seal', [glyph, status.tone], () => span('windex-state w-' + status.tone, ico(glyph)));
      const caption = part(seat, 'caption', title(p), () => span('windex-name wcut', title(p)));
      const mail = part(seat, 'mail', Boolean(alerts), () => alerts ? span('windex-signal', ico('Mail')) : null);
      const link = part(seat, 'route', linked, () => linked ? span('windex-link', ico('Workflow')) : null);
      const meter = part(seat, 'progress', percent, () => {
        if (percent === null) return null;
        const fill = node('i', '');
        fill.style.width = percent + '%';
        return span('windex-progress', fill);
      });
      reconcile(row, [face, caption, seal, mail, link, meter].filter(Boolean));
      return row;
    });
    if (zone === 'index' && !rows.some(p => sessionKey(p) === indexFocus)) indexFocus = sessionKey(selected) || sessionKey(rows[0]);
    if (!indexRail.pan) indexRail.pan = [-1, 1].map(delta => {
      const control = button('wscroll-pan', () => turnPage(delta), ico(delta < 0 ? 'ChevronLeft' : 'ChevronRight'));
      control.setAttribute('aria-label', delta < 0 ? 'Pan left' : 'Pan right');
      return control;
    });
    const [left, right] = indexRail.pan;
    left.disabled = viewportState.first === 0;
    right.disabled = viewportState.last === rows.length;
    reconcile(indexRail, [left, ...children, right]);
    return indexRail;
  }

  function animateLayout(before, activeNodes, featured, figuresOnly = false) {
    if (!before || !before.size) return;
    for (const node of activeNodes) node.reflowAnimation?.cancel();
    const after = new Map(activeNodes.map(node => [node, node.getBoundingClientRect()]));
    for (const [node, to] of after) {
      const from = before.get(node);
      if (!from || !Number.isFinite(from.left) || !Number.isFinite(to.left)) continue;
      const x = from.left - to.left, y = from.top - to.top;
      if (Math.abs(x) < 1 && Math.abs(y) < 1) continue;
      const transform = figuresOnly ? getComputedStyle(node).transform : 'none';
      const rest = transform && transform !== 'none' ? ' ' + transform : '';
      node.reflowAnimation = node.animate?.([{ transform: 'translate(' + x + 'px,' + y + 'px)' + rest }, { transform: transform || 'none' }],
        { duration: 340, easing: 'cubic-bezier(.2,.68,.22,1)' });
      if (node.reflowAnimation) sceneMotionUntil = now() + 350;
    }
    if (featured || figuresOnly) return;
    for (const [node, from] of before) {
      if (after.has(node) || !node.animate || !node.cloneNode || !from.width || stage.querySelector('.wdeparture')) continue;
      const base = stage.getBoundingClientRect();
      const exit = node.cloneNode(true);
      exit.classList.remove('station', 'ring', 'chosen');
      exit.classList.add('wdeparture');
      exit.setAttribute('aria-hidden', 'true');
      exit.disabled = true;
      exit.tabIndex = -1;
      Object.assign(exit.style, { position: 'absolute', pointerEvents: 'none', left: from.left - base.left + 'px',
        top: from.top - base.top + 'px', width: from.width + 'px', height: from.height + 'px', zIndex: '4' });
      stage.append(exit);
      const animation = exit.animate([{ opacity: 1 }, { opacity: 0, transform: 'translateY(.45em)' }],
        { duration: 180, fill: 'both', easing: 'ease-out' });
      animation.onfinish = () => exit.remove();
      animation.oncancel = animation.onfinish;
    }
  }

  function roster() {
    const countPerPage = pageSize();
    const start = page * countPerPage;
    const wide = zone !== 'work';
    const batch = rows.slice(start, start + countPerPage);
    const metrics = pageLayout(batch);
    const featured = wide && metrics.featured;
    const roomy = wide && !featured && batch.length > 0 && metrics.lines === 1;
    const detailed = featured || roomy;
    const narrow = featured && metrics.columns >= 4;
    const paging = rows.length > countPerPage;
    const tray = wide && resting.length > 0;
    const docked = tray && snapshot.hosts.length <= 2 && window.innerWidth > window.innerHeight;
    mat.classList.toggle('wdocked', docked);
    const overflow = featured && overflowing();
    scrollScene = featured && (overflow || scrollScene && batch.length === scrollLimit());
    const first = scrollScene ? viewportState.start : 0;
    const last = scrollScene ? viewportState.end : batch.length;
    const windowed = batch.slice(first, last);
    const print = featured ? scrollScene ? 'atelier' : cast.composition(batch) : '';
    const weights = metrics.weights.map(w => 'minmax(0, ' + w + 'fr)').join(' ');
    const lines = wide ? metrics.lines : Math.max(batch.length, 7);
    const next = JSON.stringify([wide, featured, scrollScene, overflow, docked, weights, tray, paging, page, group, print,
      metrics.widths, windowed.map(sessionKey), viewportState?.offset, batch.length, !batch.length && snapshot.bootstrapping]);
    const reframe = next !== stageKey;
    const moving = reframe && wide && stageKey && !scrollScene && !media.matches && !wall.classList.contains('paused') && batch.length <= 12;
    const before = moving ? new Map(stations.map(record => [record.row, record.row.getBoundingClientRect()])) : null;
    const beforeFigures = moving && featured && mural ? new Map(Array.from(figures.values())
      .filter(art => art.figure.parentNode === mural).map(art => [art.figure, art.figure.getBoundingClientRect()])) : null;
    const oldSeatKeys = new Set(stations.map(record => record.key));
    if (reframe) {
      measuredScene = null;
      stageKey = next;
      stage.style.gridTemplateColumns = wide && !scrollScene ? 'repeat(' + metrics.tracks + ', minmax(0, 1fr))' : 'minmax(0, 1fr)';
      stage.style.gridTemplateRows = wide ? (paging ? '2em ' : '') + weights + (overflow ? ' 2.65em' : '') +
        (tray ? docked ? ' 2.66em' : ' 2.25em' : '') : 'var(--wheading) repeat(' + lines + ', minmax(0, 1fr))';
      stage.dataset.lines = String(lines);
      stage.dataset.size = String(metrics.columns);
      stage.dataset.group = group;
      stage.dataset.motion = windowed.length > 12 ? 'crowd' : windowed.length > 4 ? 'team' : 'full';
      stage.dataset.print = print;
      for (const [name, flag] of [
        ['wpaged', paging], ['has-idle', tray], ['wleaders', metrics.leaders], ['workshop', wide],
        ['wfeatured', featured], ['wroomy', roomy], ['wguild', print === 'guild'], ['wtable', print === 'atelier'],
        ['wsingle', featured && batch.length === 1], ['wsparse', wide && metrics.lines === 2], ['wcompact', wide && metrics.columns >= 4],
        ['wpacked', wide && metrics.lines >= 4], ['wcrowded', wide && metrics.columns >= 5], ['wdense', !wide && batch.length === countPerPage],
        ['wscroll-scene', scrollScene],
      ]) stage.classList.toggle(name, Boolean(flag));
    }
    if (scrollScene) {
      stage.style.setProperty('--scroll-columns', metrics.columns);
      stage.style.setProperty('--scroll-progress', viewportState.progress);
      stage.dataset.scrollLeft = String(viewportState.first > 0);
      stage.dataset.scrollRight = String(viewportState.last < rows.length);
      if (reframe && oldSeatKeys.size && viewport.animate && !media.matches && !wall.classList.contains('paused') && stage.dataset.scrollJump !== 'true') {
        sceneMotionUntil = now() + 350;
      }
    }
    const selectedIndex = at();
    let active, band = 0, bandStart = 0;
    stations = windowed.map((p, index) => {
      const local = index + first;
      if (!featured) while (local >= bandStart + metrics.widths[band] && band < metrics.lines - 1) bandStart += metrics.widths[band++];
      const geometry = { wide, featured, roomy, detailed, narrow, columns: metrics.columns,
        width: metrics.widths[band], band, first: scrollScene ? local === viewportState.first : local === bandStart,
        weight: metrics.weights[band], packed: metrics.lines >= 4, spanCount: metrics.spans[local],
        shift: scrollScene ? local - viewportState.offset : null };
      const record = stationFor(p, rowData(p, detailed), geometry);
      const pressed = start + local === selectedIndex;
      if (pressed !== record.pressed) {
        record.row.classList.toggle('chosen', pressed);
        record.row.setAttribute('aria-pressed', String(pressed));
        record.pressed = pressed;
      }
      const inView = !scrollScene || local >= viewportState.first && local < viewportState.last;
      record.row.tabIndex = inView ? 0 : -1;
      if (scrollScene) {
        if (record.row.dataset.inView !== String(inView)) {
          record.row.dataset.inView = String(inView);
          record.row.setAttribute('aria-hidden', String(!inView));
        }
      } else if (record.row.dataset.inView != null) {
        delete record.row.dataset.inView;
        record.row.removeAttribute('aria-hidden');
      }
      if (pressed && inView) active = record.row;
      return record;
    });
    if (!mural && featured) {
      mural = div('wmural');
      mural.setAttribute('aria-hidden', 'true');
    }
    if (mural) mural.classList.toggle('wscroll-mural', scrollScene);
    const painting = featured ? windowed.map((p, i) => figureFor(p, i + first, batch.length, print, scrollScene)) : [];
    if (featured && !print && !scrollScene) {
      mural.engraving = mural.engraving || [cast.engraving('west'), cast.engraving('east')];
      painting.push(...mural.engraving);
    }
    if (featured) reconcile(mural, painting);
    const panes = stations.map(record => record.row);
    let header = null;
    if (!wide || paging) {
      const key = JSON.stringify([page, paging, batch.length, rows.length, resting.length]);
      if (heading?.key !== key) {
        const pageButton = (delta, disabled) => {
          const btn = button('wpage', () => turnPage(delta), ico(delta > 0 ? 'ChevronRight' : 'ChevronLeft'));
          btn.setAttribute('aria-label', delta > 0 ? 'Next page' : 'Previous page');
          btn.disabled = disabled;
          return btn;
        };
        const navigation = flex(pageButton(-1, !page), (page + 1) + ' / ' + Math.max(1, Math.ceil(rows.length / countPerPage)),
          pageButton(1, start + countPerPage >= rows.length));
        heading = { key, working: dim('') };
        heading.node = div('wstage-top wline', node('h2', '', 'Agents', dim('  ' + (rows.length + resting.length))),
          paging ? navigation : heading.working);
      }
      if (!paging) textOf(heading.working, batch.filter(p => state(p) === 'working').length + ' working');
      header = heading.node;
    }
    if (!batch.length) {
      empty = empty || div('wempty');
      textOf(empty, snapshot.bootstrapping ? 'Connecting to Fleet…' :
        host !== '' || filter !== 'all' ? 'No agents match. Change Show or Host above.' : 'No agents reported.');
      panes.push(empty);
    }
    const previousLines = stage.querySelector('.workshop-lines');
    const paintLayer = featured ? [mural] : [];
    if (scrollScene) reconcile(viewport, [...paintLayer, ...panes, previousLines].filter(Boolean));
    reconcile(stage, [header, ...(scrollScene ? [viewport] : [...paintLayer, ...panes]), overflow && scrollIndex(),
      trayFor(tray), !scrollScene && previousLines].filter(Boolean));
    if (reframe) {
      animateLayout(before, panes, featured);
      if (beforeFigures?.size) animateLayout(beforeFigures, painting.filter(art => art.classList.contains('wfigure')), true, true);
      if (!media.matches && !wall.classList.contains('paused') && oldSeatKeys.size && windowed.length <= 12) {
        const priorKeys = previousSeatKeys || oldSeatKeys;
        for (const record of stations) {
          if (priorKeys.has(record.key)) continue;
          const entrance = featured ? figures.get(record.key)?.figure : record.pilot;
          entrance?.animate?.([{ opacity: .2, transform: 'translateY(.65em)' }, { opacity: 1, transform: 'none' }],
            { duration: 370, easing: 'cubic-bezier(.17,.72,.25,1)' });
        }
      }
    }
    previousSeatKeys = new Set(rows.map(sessionKey));
    const liveKeys = new Set([...snapshot.panels, ...rows].map(sessionKey));
    const mounted = new Set(stations.map(record => record.key));
    for (const [key, record] of cards) if (!mounted.has(key)) {
      observeStation(record, []);
      if (!liveKeys.has(key) || scrollScene) cards.delete(key);
    }
    for (const key of figures.keys()) if (!liveKeys.has(key) || scrollScene && !mounted.has(key)) figures.delete(key);
    for (const key of indexSeats.keys()) if (!liveKeys.has(key)) indexSeats.delete(key);
    return active;
  }

  function networkOverview() {
    const c = snapshot.cito;
    const actors = records(c?.actors);
    const routes = records(c?.routes);
    const unavailable = omitted(snapshot, 'cito');
    const stale = !live() || focus.isCitoUncertain(c);
    const hasNetwork = !unavailable && (actors.length || routes.length);
    if (!hasNetwork) {
      const next = JSON.stringify([unavailable, c?.unread_count, snapshot.summary.complete_inventory,
        snapshot.hosts.slice(0, 4).map(h => [h.host_id, h.reachable, h.stale]),
        snapshot.panels.map(p => [p.host_id, state(p)])]);
      if (!mapView && next === mapKey) return;
      mapKey = next;
      mapSize = mapView = null;
      replace(mapHeading, node('h2', '', 'Sessions'), unavailable ? dim('Cito omitted') :
        c?.unread_count ? span('w-violet', c.unread_count + ' unread') : null);
      const sessions = snapshot.hosts.slice(0, 4).map(h => {
        const agents = snapshot.panels.filter(p => p.host_id === h.host_id);
        const known = h.reachable && !h.stale && snapshot.summary.complete_inventory;
        return div('wquick-host wline', span('wcut', h.host_id), dim(known ?
          join(count(agents.length, 'agent'), agents.filter(p => state(p) === 'working').length + ' working') : 'Incomplete'));
      });
      replace(mapBody, ...(sessions.length ? sessions : [dim('Waiting for host inventory…')]));
      return;
    }
    // Only the Human inbox reads signal previews. Listener bindings, packet
    // text and telemetry can change independently of the visible rail.
    const human = actors.find(a => a.kind === 'human');
    const bound = new Set(actors.map(a => a.panel_key));
    const next = JSON.stringify([actors, routes, c.unread_count, c.topology_counts?.omitted_active_routes, stale,
      human && c.signals?.filter(s => s.toActor === human.id).map(s => s.fromActor),
      snapshot.panels.filter(p => bound.has(p.panel_key)).map(p => [p.panel_key, p.meta?.persona, p.callsign,
        p.portraitVariant, p.display_state, p.stale, p.repo_name, p.host_id])]);
    if (!mapView || next !== mapKey) {
      mapKey = next;
      mapSize = null;
      const info = join(count(actors.length, 'actor'), count(routes.length, 'route'),
        c.topology_counts?.omitted_active_routes ? '+' + c.topology_counts.omitted_active_routes + ' omitted' : '');
      replace(mapHeading, node('h2', '', symbol(ico, 'Waypoints', 'Cito')), dim(info), stale ? span('w-warning', 'Last known') :
        c.unread_count === null ? dim('Unread unknown') : c.unread_count ? span('w-violet wflex', ico('Mail'), c.unread_count + ' unread') : null);
      mapView = context.network.createNetwork({ cito: stale ? { ...c, stale } : c, panels: snapshot.panels,
        ui: context.ui, avatar, compact: true, tv: true });
      replace(mapBody, mapView);
    }
    const size = mapBody.clientWidth + '/' + mapBody.clientHeight;
    if (mapSize !== size) {
      mapSize = size;
      mapView.draw();
    }
  }

  // TV engines can underreport scroll overflow. Measure the natural text
  // boxes and resize only the shared painting to avoid a feedback loop.
  let measuredScene, sceneRoom, fitFrame, roomTimer;
  const sceneObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(queueFit) : null;

  function observeStation(record, elements) {
    if (!sceneObserver) return;
    const before = record.observed || [];
    const previous = new Set(before);
    const current = new Set(elements);
    for (const element of before) if (!current.has(element)) sceneObserver.unobserve(element);
    for (const element of elements) if (!previous.has(element)) sceneObserver.observe(element);
    record.observed = elements;
  }

  function queueFit() {
    if (destroyed || quiet || fitFrame != null || !stage.classList.contains('wfeatured')) return;
    measuredScene = null;
    fitFrame = requestAnimationFrame(() => {
      fitFrame = null;
      const previous = sceneRoom;
      fitScene();
      if (previous !== sceneRoom) workshop();
    });
  }

  function fitScene() {
    if (!stage.classList.contains('wfeatured') || !stage.clientHeight || document.hidden) return;
    const key = [stageKey, stage.clientHeight, stage.clientWidth];
    if (measuredScene && key.every((value, i) => value === measuredScene[i])) return;
    measuredScene = key;
    let room = Infinity;
    for (const { row } of stations) {
      const style = getComputedStyle(row);
      const pilot = row.querySelector('.station-pilot').getBoundingClientRect();
      const work = row.querySelector('.wlinework').getBoundingClientRect();
      const notes = row.querySelector('.wcontext').getBoundingClientRect();
      // The work bottom already includes the name, role and both upper gaps.
      const fixed = work.bottom - pilot.bottom + notes.height + parseFloat(style.rowGap) + parseFloat(style.paddingBottom);
      room = Math.min(room, row.getBoundingClientRect().height - fixed);
    }
    const limit = Math.max(0, Math.floor(room) - 2);
    if (!Number.isFinite(room)) return;
    if (!Number.isFinite(limit) || limit === sceneRoom) return;
    clearTimeout(roomTimer);
    const setRoom = () => {
      sceneRoom = limit;
      stage.style.setProperty('--scene-room', limit + 'px');
    };
    // Reserve room immediately when copy grows. Wait for the text to settle
    // before returning that space to the illustration.
    if (sceneRoom == null || limit < sceneRoom) setRoom();
    else roomTimer = setTimeout(() => {
      if (destroyed || document.hidden) return;
      setRoom();
      workshop();
    }, 900);
  }

  // The host strip can change the floor height. Draw only after it has been
  // measured and only when geometry, selection or topology actually changes.
  function workshop() {
    if (!mapView || quiet || zone === 'work') {
      stage.querySelector('.workshop-lines')?.remove();
      workshopKey = null;
      return;
    }
    if (now() < sceneMotionUntil && !media.matches && !wall.classList.contains('paused')) {
      stage.querySelector('.workshop-lines')?.remove();
      clearTimeout(routeTimer);
      routeTimer = setTimeout(() => { workshopKey = null; workshop(); }, Math.ceil(sceneMotionUntil - now()) + 20);
      return;
    }
    const c = snapshot.cito;
    const stale = !live() || focus.isCitoUncertain(c);
    // The rail also shows inbox history and labels. The floor needs only
    // panel-to-panel routes and clearance for letters under the panorama.
    const routes = JSON.stringify([
      c.actors?.map(a => [a.id, a.kind, a.panel_key]),
      c.routes?.map(r => [r.from, r.to, r.bidirectional, r.recent, Boolean(r.unread)]),
      stage.classList.contains('wfeatured') && stations.map(station => station.alerts),
    ]);
    const key = [stageKey, routes, stale, sceneRoom, mapSize, viewportKey, selected?.panel_key];
    if (workshopKey && key.every((part, i) => part === workshopKey[i])) return;
    workshopKey = key;
    context.network.drawWorkshop?.(stage, stale ? { ...c, stale } : c, selected || null);
  }

  function activityOverview() {
    const items = activityItems(snapshot, mapView?.nameFor, selected, context);
    const p = selected, m = p?.meta || {};
    const shown = p && stageStatus(p);
    const [status, tone] = shown ? [shown.status, shown.tone] :
      tf.panelKey ? ['Selected agent unavailable', 'warning'] : ['No agent selected', 'muted'];
    const stale = !live() || p?.stale;
    const label = p ? join(title(p), stale ? 'Last known' : status) : status;
    const detail = p && (urgent(p) ? p.message || m.blocked_kind : p.detail?.intent || p.message);
    const copy = detail || p?.nunc?.slots?.[0]?.head || p?.cwd || (p ? repo(p) : '');
    const meta = p ? join(p.host_id, Number.isFinite(m.ctx) ? 'CTX ' + number(m.ctx, '%') : '', age(p.age_sec)) : '';
    const shed = omitted(snapshot, 'events');
    const crew = p ? team(p, context).text : '';
    const note = p?.nunc?.slots?.[0]?.head;
    const next = JSON.stringify([items, label, tone, copy, meta, crew, shed, note, m.rem, m.persona]);
    if (next === activityKey) return;
    activityKey = next;
    const focus = div('wspot', line(flex(span('wbookmark', ico('Send')), node('h2', 'wcut', p ? title(p) : label),
      p && span('wstate w-' + tone, ico(stale ? 'WifiOff' : stateGlyph(shown.state, shown.thinking, m.persona)), stale ? 'Last known' : status)),
      dim(p ? age(p.age_sec) : '')),
      div('wcopy', markdown.renderMarkdownInline(copy)),
      crew || m.rem ? div('wflex wdim', crew && symbol(ico, 'Network', 'Larva '), crew && span('wcut', crew.replace(/^Larva /, '')),
        m.rem ? ico('Bell') : null, m.rem || null) : null,
      note && note !== copy ? div('wflex wdim', ico('NotebookText'), span('wcut', markdown.renderMarkdownInline(note))) : null);
    focus.title = meta;
    const lines = items.map(item => div('wupdate wflex', span('wflex w-' + item.tone, ico(item.icon)),
      div('wfill', line(span('wcut wstrong', item.name), dim(item.age)),
        div('wcut wcopy', markdown.renderMarkdownInline(item.text)))));
    replace(activity, focus, node('h2', 'wpulse-title wflex', ico('Activity'), 'Pulse'), ...(lines.length ? lines : [dim(shed ? 'Events omitted' : 'No recent activity observed')]));
  }

  function hostLoads() {
    const hosts = snapshot.hosts;
    const connectedToHub = connected && !lost;
    const key = JSON.stringify([live(), connectedToHub, hosts, dark, viewportKey, omitted(snapshot, 'inventory')]);
    if (key === hostKey) return;
    hostKey = key;
    const columns = Math.max(1, Math.ceil(hosts.length / Math.ceil(Math.max(1, hosts.length) / 4)));
    loads.style.gridTemplateColumns = 'repeat(' + columns + ', minmax(0, 1fr))';
    loads.classList.toggle('wsmall', hosts.length > 3);
    mat.classList.toggle('wmany', hosts.length > 4);
    const seen = new Map();
    const charts = [];
    const cells = hosts.map(h => {
      const base = h.host_id || 'Host', n = 1 + (seen.get(base) || 0);
      seen.set(base, n);
      const sys = h.sys || {};
      const name = n > 1 ? base + ' #' + n : base;
      const state = !h.reachable ? snapshot.bootstrapping ? 'Connecting' : 'Offline' :
        h.stale || !live() ? 'Stale' : '';
      const level = state || h.load_level;
      const tone = level === 'critical' ? 'danger' : state || ['high', 'warm'].includes(level) ? 'warning' : 'good';
      const active = connectedToHub ? h.active_agents : null;
      const activityLabel = active == null ? 'Active agent count unavailable' : count(active, 'active agent');
      const activity = span('host-active-count', ico('UsersRound', 14), number(active));
      activity.title = activityLabel;
      activity.dataset.active = String(active > 0);
      activity.setAttribute('aria-hidden', 'true');
      const caption = span('whost-id wflex', span('wdot w-' + tone), span('wcut', name),
        state ? span('w-warning', state) : null, activity);
      const cpu = 'CPU ' + number(sys.cpu_pct, '%');
      const ram = 'RAM ' + number(sys.mem_pct, '%');
      const load = 'Load ' + number(sys.load1 ?? sys.load_avg?.[0], '', 1);
      const chart = hosts.length <= 3 && Array.isArray(h.history) && h.history.some(Boolean) ? node('canvas', 'wtrend') : null;
      if (chart) charts.push(() => widgets.paintHistory(chart, h.history, { inline: true }));
      const cell = button('whost-load wflex', () => work(4), caption, chart,
        span('wcpu', cpu), span('wram', ram), span('wload', load));
      cell.title = join(name, state, activityLabel, cpu, ram, load,
        ...widgets.hostSensorReadings(sys).map(([field, value]) => field + ' ' + value));
      cell.setAttribute('aria-label', cell.title);
      return cell;
    });
    replace(loads, ...(cells.length ? cells : [dim(omitted(snapshot, 'inventory') ?
      'Host inventory omitted' : 'Waiting for host telemetry…')]));
    charts.forEach(draw => draw());
  }

  function present() {
    const home = zone !== 'work';
    main.classList.toggle('overview', home);
    if (home) {
      if (!overview.parentNode) {
        main.querySelector('.wside')?.remove();
        bench.replaceWith(overview);
        main.classList.remove('wsolo');
        mapSize = null;
        workKey = '';
      }
      networkOverview();
      mapView?.focusPanel?.(selected || null);
      activityOverview();
    } else {
      if (!bench.parentNode) overview.replaceWith(bench);
      workbench();
    }
  }

  function cues() {
    bench.classList.toggle('wmore', scroll.scrollHeight - scroll.clientHeight > scroll.scrollTop + 2);
    bench.classList.toggle('wabove', scroll.scrollTop > 1);
  }

  function workbench() {
    const entry = tracked();
    const key = JSON.stringify([tab, sessionKey(selected), entry?.key, sessionKey(entry?.panel)]);
    const previous = workKey === key ? scroll.scrollTop : 0;
    workKey = key;
    const unreadCount = snapshot.cito?.unread_count;
    const signature = JSON.stringify([tab, unreadCount]);
    if (signature !== tabsKey) {
      tabsKey = signature;
      replace(bar, ...tabs.map((name, i) => {
        const item = button('wtab wflex', () => work(i), name, i === 2 && unreadCount ? span('wbadge', unreadCount) : null);
        item.setAttribute('aria-pressed', String(tab === i));
        return item;
      }));
    }
    bench.setAttribute('aria-label', tabs[tab] + ' workbench');
    main.classList.toggle('wsolo', tab !== 0);
    const paint = [];
    const p = entry?.panel;
    let content;
    if (tab === 0) {
      if (p) content = wallPlan({ p, plan: entry.plan, planTools, owner: entry.owner, projectCount: projects.length,
        recent: entry.recent, snapshot, ico, roleName, inWorkbench: zone === 'work', changeProject: switchProject });
      else if (held) content = div('wbody',
        dim(!selected && held.linked ? 'The selected agent is unavailable.' : 'The selected project is unavailable.'),
        canSwitchProject() ? button('wchange wline', switchProject, 'View available project', ico('ArrowRight')) : null);
      else if (selected) content = dim('No Vectl plan reported for these agents.');
      else content = div('wbody', section('Fleet'), dim(snapshot.bootstrapping ? 'Waiting for a snapshot…' :
        tf.panelKey ? 'The selected agent is unavailable. Press Back to resume.' : 'No agent selected.'));
    } else if (tab === 1) content = selected ? inspect(selected, snapshot, context) :
      dim(tf.panelKey ? 'The selected agent is unavailable.' : 'No agent selected.');
    else if (tab === 2) {
      const model = snapshot.cito;
      if (omitted(snapshot, 'cito')) content = dim('Cito omitted from this update.');
      else if (!graph.hasCito(model, focus.isCitoUncertain(model))) content = dim('No Cito signals reported.');
      else {
        content = cito;
        paint.push(() => graph.renderCito(cito, model, !live() || focus.isCitoUncertain(model),
          media.matches || tf.paused, { tv: true, full: true, panels: snapshot.panels, selectedPanelKey: selected?.panel_key,
            network: context.network, avatar, focusPanel: selected,
            height: Math.floor(scroll.clientHeight * 0.52), markdown, personaMonogram: persona.personaMonogram,
            nowMs: snapshot.generated_at_ms }));
      }
    } else if (tab === 3) content = pulseView(snapshot, context, paint);
    else content = hostsView(snapshot, live(), widgets, paint);
    if (scroll.firstChild !== content) replace(scroll, content);
    const prior = main.querySelector('.wside');
    if (tab) prior?.remove();
    else {
      const subject = p || selected;
      // A stream heartbeat should not restart the hero's animation.
      const next = JSON.stringify([subject?.panel_key, subject?.portraitVariant, subject?.meta, subject?.stale,
        subject?.display_state, subject?.callsign, subject?.repo_name, subject?.message, subject?.nunc,
        subject && [age(subject.age_sec), locationOf(subject), children(subject), subject.detail?.intent,
          subject.detail?.in_flight?.[0]?.summary], omitted(snapshot, 'cito'), unreadCount,
        focus.isCitoUncertain(snapshot.cito), snapshot.cito?.signals?.find(s => s.unread)]);
      if (!prior || next !== sideKey) {
        sideKey = next;
        const side = agentPreview(subject, snapshot, { ...context, avatar });
        if (prior) prior.replaceWith(side);
        else main.append(side);
      }
    }
    for (const draw of paint) draw();
    scroll.scrollTop = previous;
    cues();
  }

  function hideGuide() {
    clearTimeout(guideTimer);
    guideTimer = undefined;
    footer.querySelector('.wkeys')?.remove();
  }

  function keyGuide() {
    const pairs = zone === 'top' ? [['← →', 'Control'], ['OK', chip === 3 ? tf.paused ? 'Resume' : 'Pause' : 'Open'], ['↓', rows.length ? 'Agents' : 'Hosts']] :
      zone === 'idle' ? [['↑', overflowing() ? 'Index' : 'Agents'], ['OK', 'Show idle agents']] :
      zone === 'index' ? [['← →', 'Browse'], ['OK', 'Bring into view'], ['↑', 'Agents']] :
      zone === 'paging' ? [['← →', 'Page'], ['OK', pageDirection > 0 ? 'Next page' : 'Previous page'], ['↑', 'Controls'], ['↓', 'Agents']] :
      zone === 'work' ? [['↑ ↓', 'Scroll'], ['→', 'Next view'], ['OK', !tab && canSwitchProject() ? 'Switch plan' : 'Next view'], ['←', 'Agents']] :
      [['← ↑ ↓ →', 'Move'], ['OK', 'Details'], ['⏯', tf.paused ? 'Resume' : 'Pause']];
    if (zone === 'stage' && overflowing()) pairs.push(['CH ±', 'Pan'], ['↓', 'Index']);
    else if (zone === 'stage' && rows.length > pageSize()) pairs.push(['CH ±', 'Page']);
    if (zone === 'stage' && position().line === 0) pairs.push(['↑', rows.length > pageSize() ? 'Pages' : 'Controls']);
    if (zone === 'stage' && !overflowing() && resting.length && position().line === position().widths.length - 1) pairs.push(['↓', 'Idle']);
    pairs.push(['Back', idleReturn && zone === 'stage' ? 'All agents' : zone !== 'stage' && rows.length ? 'Return' : pinned() ? 'Auto' : embedded ? 'Exit' : 'Desktop']);
    return div('wkeys wflex', pairs.map(([key, desc]) => flex(node('kbd', '', key), desc)));
  }

  function hints() {
    if (quiet || dimmed || document.hidden || overlay || dialog) hideGuide();
    const urgentCount = snapshot.panels.filter(p => urgent(p) && !p.stale).length;
    const notice = auth ? 'Authentication required' : !live() ? snapshot.generated_at_ms ?
      'Last update ' + time(snapshot.generated_at_ms) : 'Waiting for the hub' :
      urgentCount ? urgentCount + (urgentCount === 1 ? ' needs attention' : ' need attention') :
      snapshot.summary.complete_inventory === false || omitted(snapshot, 'inventory') ? 'Partial inventory' : '';
    replace(footer, guideTimer != null && keyGuide(), notice && span('w-warning', notice));
  }

  function refresh(action) {
    if (destroyed || !snapshot) return;
    if (staged.advance()) rebuild();
    resolveScene();
    advance(action);
    // The temporary idle view follows the remote pin. Explicit Show filters
    // stay selected until changed via the top controls.
    if (idleReturn && !pinned() && !dialog && !overlay) {
      idleReturn = null;
      filter = 'all';
      rebuild();
      resolveScene();
      advance();
    }
    wall.classList.toggle('wall-dim', dimmed);
    wall.classList.toggle('paused', Boolean(tf.paused) || !live() || dimmed || overlay);
    header();
    hostLoads();
    if (quiet) {
      mat.classList.remove('wdocked');
      const cast = snapshot.panels.slice(0, 7);
      const key = JSON.stringify([snapshot.panels.length, snapshot.hosts.length,
        cast.map(p => [p.panel_key, p.callsign, p.meta?.persona, p.portraitVariant])]);
      if (key !== ambientKey) {
        ambientKey = key;
        const gallery = div('wambient', flex(...cast.map(p => avatar(p, 'hero', 'sleep'))), node('h1', '', 'All quiet'),
          dim(count(snapshot.panels.length, 'agent') + ' resting across ' + count(snapshot.hosts.length, 'host')));
        replace(mat, head, gallery, loads, footer);
      }
      mark(null);
    } else {
      ambientKey = undefined;
      if (!main.parentNode) replace(mat, head, main, loads, footer);
      const row = roster();
      present();
      if (!measuredScene) fitScene();
      const target = zone === 'work' ? bench : zone === 'top' ? chips.children[chip] :
        zone === 'idle' ? trayButton : zone === 'paging' ? stage.querySelectorAll('.wpage')[pageDirection > 0 ? 1 : 0] :
          zone === 'index' ? indexSeats.get(indexFocus)?.row : row;
      mark(pinned() ? target || chips.children[0] : null);
    }
    workshop();
    hints();
    if (dialog) settings();
  }

  function paintObservation() {
    updateFrame = null;
    const next = observation;
    const status = connection;
    if (destroyed) return;
    const wasLost = lost, wasAuth = auth;
    connected = status.connected ?? Boolean(next);
    auth = Boolean(status.authRequired);
    lost = Boolean(status.lost || auth);
    snapshot = next || snapshot || { panels: [], hosts: [], summary: {}, bootstrapping: true };
    if (lost && (!wasLost || auth !== wasAuth || now() - lastNotice >= 5000)) {
      lastNotice = now();
      announced = false;
      post('fleet:hub-lost', auth ? { authRequired: true } : {});
    } else if (next && !lost && !announced) {
      announced = true;
      lastPower = undefined;
      post('fleet:ready');
    }
    if (host !== '' && !snapshot.hosts.some(h => h.host_id === host) && !omitted(snapshot, 'inventory')) host = '';
    // Recovery can replace a trimmed frame at the same revision.
    prepared = null;
    rebuild();
    refresh();
    feedback?.(snapshot, status);
    lastPainted = snapshot;
  }

  function update(next, status = {}) {
    if (destroyed) return;
    if (next) staged.observe(next.panels, { retainMissing: Boolean(next.stale || status.lost ||
      next.summary?.complete_inventory === false || omitted(next, 'inventory')) });
    observation = next;
    const connectionChanged = !connection || ['connected', 'lost', 'authRequired'].some(name => status[name] !== connection[name]);
    connection = status;
    const attention = JSON.stringify(next?.panels.filter(p => urgent(p) || p.stale)
      .map(p => [sessionKey(p), state(p), Boolean(p.stale)]));
    const immediate = !lastPainted || connectionChanged || status.lost || status.authRequired ||
      attention !== lastAttentionState || typeof requestAnimationFrame !== 'function';
    lastAttentionState = attention;
    if (immediate) {
      if (updateFrame != null) cancelAnimationFrame(updateFrame);
      paintObservation();
    } else if (updateFrame == null) updateFrame = requestAnimationFrame(paintObservation);
  }

  function receive(event) {
    const data = event.data;
    if (!embedded || event.source !== window.parent || data?.mountId !== mountId) return;
    if (data.type === 'fleet:tizen-key' && typeof data.key === 'string' && Number.isInteger(data.keyCode)) {
      overlay = false;
      commandEvent({ key: data.key, keyCode: data.keyCode });
    } else if (data.type === 'fleet:set-theme' && ['dark', 'light'].includes(data.theme) && data.theme !== shellTheme) {
      // The installed shell repeats its startup theme after every reconnect.
      // Only a new selection in native Setup should replace a local override.
      shellTheme = data.theme;
      setDisplay('theme', shellTheme);
    }
  }

  function resize() {
    cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(() => {
      const nextKey = window.innerWidth + '/' + window.innerHeight;
      if (viewportKey !== nextKey) {
        viewportKey = nextKey;
        refresh();
      }
    });
  }

  html.classList.add('tv');
  applyDisplay();
  const brand = () => ico('Send', 32);
  const logo = embedded ? div('wbrand wflex', brand(), 'Fleet') : button('wbrand wflex', context.exit, brand(), 'Fleet');
  if (!embedded) logo.setAttribute('aria-label', 'Return to desktop');
  mode.setAttribute('role', 'status');
  head.append(logo, chips, tally, onStage, summary, div('wstatus wflex', mode, clock));
  bench.tabIndex = -1;
  bench.setAttribute('role', 'region');
  stage.setAttribute('aria-label', 'Agents');
  stage.setAttribute('role', 'region');
  root.append(wall);
  on(document, 'keydown', commandEvent);
  on(window, 'resize', resize);
  on(scroll, 'scroll', cues);
  on(viewport, 'wheel', event => {
    const dx = event.shiftKey ? event.deltaY : event.deltaX;
    if (!overflowing() || !dx || !event.shiftKey && Math.abs(dx) < Math.abs(event.deltaY)) return;
    event.preventDefault();
    const at = now();
    if (at - wheelAt > 200) wheelDistance = 0;
    wheelAt = at;
    wheelDistance += dx * (event.deltaMode === 1 ? 18 : 1);
    if (Math.abs(wheelDistance) < 70) return;
    const direction = Math.sign(wheelDistance);
    wheelDistance = 0;
    const target = viewportState.first + Math.floor(viewportState.columns / 2) + direction;
    select(target, null, true);
  }, { passive: false });
  on(viewport, 'pointerdown', event => {
    if (overflowing() && event.pointerType === 'touch') swipe = { x: event.clientX, y: event.clientY, id: event.pointerId };
  });
  on(viewport, 'pointercancel', () => { swipe = null; });
  on(viewport, 'pointerup', event => {
    if (!swipe || swipe.id !== event.pointerId) return;
    const dx = event.clientX - swipe.x, dy = event.clientY - swipe.y;
    swipe = null;
    if (Math.abs(dx) < Math.max(36, Math.abs(dy))) return;
    suppressClickUntil = now() + 500;
    const steps = Math.max(1, Math.round(Math.abs(dx) / (viewport.clientWidth / viewportState.columns)));
    select(viewportState.first + Math.floor(viewportState.columns / 2) - Math.sign(dx) * steps, null, true);
  });
  on(document, 'visibilitychange', () => { measuredScene = null; applyDisplay(); refresh(); });
  if (embedded) {
    on(window, 'message', receive);
    on(window, 'blur', () => { overlay = true; refresh(); });
    on(window, 'focus', () => { overlay = false; refresh(); });
  }
  const clockTick = setInterval(syncClock, 10000);
  update(null, { connected: false });

  function destroy() {
    destroyed = true;
    sceneObserver?.disconnect();
    for (const off of listeners) off();
    clearInterval(clockTick);
    hideGuide();
    clearTimeout(timer);
    clearTimeout(roomTimer);
    clearTimeout(routeTimer);
    cancelAnimationFrame(resizeFrame);
    cancelAnimationFrame(fitFrame);
    cancelAnimationFrame(updateFrame);
    wall.remove();
    html.classList.remove('tv');
  }

  return { update, destroy };
}
