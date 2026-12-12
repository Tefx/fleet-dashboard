// The TV has one remote focus, independent of the project being followed.
const tabs = ['Vectl', 'Inspect', 'Cito', 'Pulse', 'Hosts'];
const groups = { persona: 'Persona', urgency: 'Urgency', session: 'Session', host: 'Host', mission: 'Mission', priority: 'Flat list' };
const filters = { all: 'All', active: 'Active', urgent: 'Urgent', working: 'Working', wait: 'Waiting', idle: 'Idle' };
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

function wallPlan({ p, plan, planTools, owner, projectCount, recent, snapshot, inWorkbench, ico, changeProject, roleName }) {
  const active = plan.active;
  const project = div('wline wproject', flex(ico('FolderGit2'), span('wcut', plan.project || repo(p))),
    dim(join(p.stale ? 'Last known' : '', owner ? title(owner) : 'Reported by ' + title(p), p.meta?.branch)));
  const panel = div('wplan', project, section('Recently completed', 'Last 15m'));
  const visible = inWorkbench ? recent : recent.slice(0, 1);
  for (const t of visible) panel.append(div('wline wphase', flex(ico('CircleCheck'), span('wcut', join(t.id, t.name))),
    dim(age((snapshot.generated_at_ms - t.ts) / 1000))));
  if (visible.length < recent.length) panel.append(dim('+' + (recent.length - visible.length) + ' more recently completed'));
  if (!recent.length) panel.append(dim(omitted(snapshot, 'plan') ? 'History unavailable' : 'No completion observed'));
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
  } else {
    panel.append(node('h1', '', plan.complete ? 'Plan complete' : 'Current phase unavailable'));
    if (!plan.complete) panel.append(dim(number(plan.rem_done_steps) + ' / ' + number(plan.rem_total_steps) + ' open-phase steps done'));
  }
  if (!plan.complete) {
    const { future, other, extra } = planTools.phaseHorizon(plan);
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
  return p.stale ? ['Stale', 'warning'] : states[state(p)] || ['Unknown', 'muted'];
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
          'Pressure ' + (sys.pressure || '—'))), chart));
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
  const { plan, future, recent, other, extra } = entry;
  const active = plan.active;
  const current = plan.complete ? 'Plan complete' : active ? join(active.id, active.name) : 'No current phase';
  const phase = active && { id: active.id, name: active.name, done: active.done, total: active.total, claimed: active.claimed };
  const upcoming = future[0];
  const steps = records(active?.steps);
  const doing = steps.find(s => ['claimed', 'active', 'in_progress'].includes(s.status));
  const task = doing || steps.find(s => !s.locked && s.status === 'pending');
  const next = !plan.complete && upcoming ? join(upcoming.id, upcoming.name) : '';
  const work = plan.complete ? '' : task ? join(doing ? '' : 'Ready', task.name || task.id) :
    !next && other.length + extra ? count(other.length + extra, 'other open phase') :
      !next && active && plan.total_phases - plan.done_phases === 1 ? 'Final phase' : '';
  const last = recent[0];
  const finished = last && join(last.id, last.name, age((at - last.ts) / 1000),
    recent.length > 1 ? '+' + (recent.length - 1) : '');
  const stats = plan.complete ? join(Number.isFinite(plan.total_phases) ? count(plan.total_phases, 'phase') : '',
    Number.isFinite(plan.total_steps) ? count(plan.total_steps, 'step') : '') : '';
  return { current, phase, next, work, finished, stats, complete: plan.complete };
}

function inlinePlan(data, subject, ico) {
  const { current, phase, next, work, finished, complete, stats } = data;
  const meter = phase && phase.total > 0 && Number.isFinite(phase.done) ?
    span('wmeter wflex', progress(phase), span('wnumber', number(phase.done) + '/' + number(phase.total))) : null;
  const sub = span('whorizon wflex',
    work && !(finished && next) ? span('wcut', work) : null,
    next ? span('wflex wnext', ico('ArrowRight'), span('wcut', next)) : null,
    finished ? span('wflex w-good wrecent', ico('CircleCheck'), span('wcut', finished)) : null,
    !finished && stats ? span('wcut', stats) : null);
  return span('wlinework winline-plan',
    subject, span('wcurrent wcut' + (complete ? ' w-good' : ''), current), meter, sub);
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

// Balance lines before stretching the last stations to fill their width.
export function stageLayout(count) {
  const lines = count <= 3 ? 1 : count <= 6 ? 2 : count <= 12 ? 3 : 4;
  const columns = Math.ceil(count / lines);
  const tracks = columns <= 3 ? 6 : columns * (columns - 1);
  const spans = [], widths = [];
  for (let line = 0; line < lines; line++) {
    const cells = Math.floor(count / lines) + Number(line < count % lines);
    widths.push(cells);
    for (let i = 0; i < cells; i++) spans.push(tracks / cells);
  }
  return { lines, columns, tracks, spans, widths };
}

export function createWall(context) {
  const { root, ico, avatar, roleName, recentFor, planTools, focus, widgets, graph, persona, markdown } = context;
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
  const stage = div('wstage');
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
  const summary = div('wsummary wflex');
  const capacity = 24;
  let turnAt = Infinity;
  const listeners = [];
  const on = (target, name, fn) => {
    target.addEventListener(name, fn);
    listeners.push(() => target.removeEventListener(name, fn));
  };
  const html = document.documentElement;
  const now = () => performance.now();
  let dark = context.theme === 'dark';
  if (!embedded && !params.has('theme')) {
    try {
      const preference = localStorage.getItem('fleet.tv.theme');
      if (preference) dark = preference === 'dark';
    } catch { /* The wall can run without storage. */ }
  }
  let snapshot = null, group = Object.keys(groups).includes(context.group) ? context.group : 'persona';
  let host = '', filter = 'all', page = 0, tab = 0, chip = 0, zone = 'stage';
  let rows = [], projects = [], selected, held = null, workKey = '', stageKey = '', tabsKey = '', chipsKey = '';
  let pinnedSession = '';
  const sessionKey = context.model?.sessionKey || (p => p ? JSON.stringify([p.panel_key, p.session_id, p.meta?.sid]) : '');
  let ambientKey, sideKey, activityKey, mapKey, mapSize, mapView, workshopKey, summaryKey, hostKey;
  const byAgent = new Map(), captions = new Map();
  let resting = [], idleReturn = null;
  let overlay = false, dialog = null, menu = null, drawer = 0, quiet = false, dimmed = false;
  let preferredX = null, pageDirection = 1;
  let connected = false, lost = false, auth = false, announced = false, destroyed = false;
  let lastNotice = -Infinity;
  let pausedOnLoad = context.paused, timer, lastPower, resizeFrame, viewportKey = '';
  let tf = focus.createFocusState(now());
  const live = () => connected && !lost && !snapshot?.stale;
  const pinned = () => tf.mode === 'user_pinned';
  const pageSize = () => zone === 'work' ? 9 : rows.length > capacity ?
    Math.ceil(rows.length / Math.ceil(rows.length / capacity)) : capacity;
  const at = () => rows.findIndex(row => row === selected);
  const unread = p => graph.normalizePanelBindings(snapshot?.cito, p.panel_key)
    .reduce((sum, binding) => sum + (binding.unread_count || 0), 0);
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
    projects = context.board.projects(snapshot.panels, planTools, recentFor);
    byAgent.clear();
    for (const entry of projects) {
      for (const p of entry.observers) byAgent.set(p, entry);
    }
    const calm = p => {
      const project = associated(p);
      const owner = project?.owner === p;
      return !(owner && project.recent.length) && context.board.isResting(p, unread(p), owner);
    };
    const input = idleReturn ? { panels: snapshot.panels.filter(calm) } : snapshot;
    const buckets = context.board.wallGroups(input, group, filter, host, roleName);
    const all = buckets.flatMap(([, members]) => members);
    const canRest = filter === 'all' && !lost && !omitted(snapshot, 'cito') && !focus.isCitoUncertain(snapshot.cito);
    resting = canRest ? all.filter(p => !(pinned() && sessionKey(p) === pinnedSession) && calm(p)) : [];
    if (resting.length === all.length) resting = [];
    if (!resting.length && zone === 'idle') zone = 'stage';
    const asleep = new Set(resting);
    captions.clear();
    rows = [];
    const onStage = resting.length ?
      context.board.groupPanels(all.filter(p => !asleep.has(p)), group, roleName) : buckets;
    for (const [name, visible, id] of onStage) {
      for (const p of visible) {
        if (name) captions.set(p, { name, id, size: visible.length });
        rows.push(p);
      }
    }
    if (group === 'persona' && rows.length <= capacity && context.board.workshopOrder) {
      rows = context.board.workshopOrder(rows, snapshot.cito, projects, stageLayout(rows.length).columns);
    }
    if (rows.length !== oldCount || rows[oldIndex]?.panel_key !== selected?.panel_key) preferredX = null;
  }

  function theme(value, save = false) {
    dark = value;
    wall.classList.toggle('dark', dark);
    html.classList.toggle('theme-dark', dark);
    html.classList.toggle('dark', dark);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = dark ? '#101621' : '#f8f9fc';
    if (save && !embedded) {
      try { localStorage.setItem('fleet.tv.theme', dark ? 'dark' : 'light'); } catch { /* Optional persistence. */ }
    }
  }

  function setPower(value) {
    if (lastPower !== value && announced) {
      post('fleet:power-state', { dim: value });
      lastPower = value;
    }
  }

  function advance(action) {
    const previous = tf;
    // Filters may change the carousel, but must never certify an idle fleet.
    const canRest = live() && !snapshot.panels.some(p => p.stale || ['working', 'sub_wait', 'rem_wait'].includes(state(p)) || urgent(p));
    // Keep auto-focus inside the current page. Fleet-wide alerts and idle
    // eligibility still reflect every agent, including those off screen.
    const size = pageSize();
    let visible = rows;
    if (rows.length > size && zone === 'stage' && !pinned()) {
      const pages = Math.ceil(rows.length / size);
      page %= pages;
      if (!action && live() && !document.hidden && !overlay && !dialog && now() >= turnAt) {
        page = (page + 1) % pages;
        turnAt = Infinity;
      }
      visible = rows.slice(page * size, (page + 1) * size);
    }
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
      if (rows.length <= capacity) zone = 'stage';
      else if (!page) pageDirection = 1;
      else if ((page + 1) * pageSize() >= rows.length) pageDirection = -1;
    }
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
    if (rows.length <= capacity || pinned() || overlay || dialog || document.hidden || !live()) turnAt = Infinity;
    else if (!Number.isFinite(turnAt) || action) turnAt = now() + 20000;
    const nextAt = Math.min(turnAt, result.nextAt);
    if (!document.hidden && !lost && Number.isFinite(nextAt)) {
      timer = setTimeout(() => refresh(), Math.max(1, Math.ceil(nextAt - now())));
    }
  }

  function select(index, column = null) {
    preferredX = column;
    held = null;
    if (!rows.length) {
      zone = 'top';
      chip = 0;
      refresh({ type: 'pin' });
      return;
    }
    zone = 'stage';
    tab = 0;
    const target = rows[Math.min(rows.length - 1, Math.max(0, index))];
    refresh({ type: 'select', panelKey: target.panel_key });
  }

  function position() {
    const size = pageSize(), start = page * size;
    const { widths } = stageLayout(Math.min(size, rows.length - start));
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
    const { widths, line, first, column } = position();
    const width = widths[line];
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      return select(first + Math.max(0, Math.min(width - 1, column + delta)));
    }
    if (line === 0 && delta < 0) {
      if (rows.length <= capacity) return controls();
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
    const first = (page + delta) * pageSize();
    if (first >= 0 && first < rows.length) select(first);
    else refresh({ type: 'activity' });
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

  function openSettings(options = null) {
    if (!options && embedded) {
      refresh({ type: 'activity' });
      post('fleet:open-hub-setup');
      return;
    }
    menu = options;
    drawer = menu ? Math.max(0, menu.entries.findIndex(([value]) => value === menu.current)) : 0;
    dialog = div('wshade');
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

  function settings() {
    const choices = menu ? menu.entries.map(([value, label]) => [
      label, value === menu.current ? ico('CircleCheck') : '', () => {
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
      },
    ]) : [
      ['Theme', dark ? 'Dark' : 'Light', () => { theme(!dark, true); refresh({ type: 'pin' }); }],
      ['Close settings', 'Back', () => closeSettings()],
      ['Desktop view', '', context.exit],
    ];
    const sheet = menu ? div('wsheet wmenu', node('h2', '', menu.title), dim('↑ ↓  Choose     OK  Apply     Back  Cancel')) :
      div('wsheet', node('h2', '', 'Display and remote'),
        info('Agents', 'Move with the arrows. OK opens details. Press Up above the first row for controls.'),
        info('Rotation', 'Use Pause or Resume above the agents, Play/Pause on the remote, or Space.'),
        info('Workbench', 'Right changes view. OK switches projects. Left or Back returns to agents.'),
        info('Paging', 'Use Channel + / − or Page Up / Down. Back releases a pin before leaving TV mode.'));
    choices.forEach(([name, label, action], i) => {
      const choice = button('wchoice wline' + (drawer === i ? ' ring' : ''), action, span('wcut', name), dim(label));
      if (menu) choice.setAttribute('aria-pressed', String(menu.entries[i][0] === menu.current));
      sheet.append(choice);
    });
    replace(dialog, sheet);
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
    if (chip === 4) return openSettings();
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
      else if (key === 'Enter') dialog.querySelector('.ring').click();
      else if (key.startsWith('Arrow')) {
        drawer = Math.max(0, Math.min(menu ? menu.entries.length - 1 : 2, drawer + delta));
        settings();
      }
      return;
    }
    if (key === 'Setup') return openSettings();
    if (key === 'Theme' && !embedded) {
      theme(!dark, true);
      return refresh({ type: 'activity' });
    }
    if (quiet || dimmed) return select(Math.max(0, at()));
    if (key === 'Back') {
      if (zone === 'work') return leaveWork();
      if (zone === 'idle') return select(at());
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
      if (key === 'ArrowUp') return select(at());
      return;
    }
    if (zone === 'top') {
      if (key === 'ArrowDown') return rows.length ? select(Math.max(0, at())) : work(4);
      if (key === 'Enter') return changeChip(chip);
      if (!vertical) chip = Math.max(0, Math.min(chips.children.length - 1, chip + delta));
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
    const prior = wall.querySelector('.wmat .ring');
    if (prior !== target) prior?.classList.remove('ring');
    if (target) target.classList.add('ring');
    if (!overlay && !dialog && !document.hidden) {
      if (target && target !== document.activeElement) target.focus({ preventScroll: true });
      if (!target && wall.contains(document.activeElement)) document.activeElement.blur();
    }
  }

  function header() {
    const details = [
      ['Group', groups[group]], ['Show', filters[filter]], ['Host', host === '' ? 'All' : host],
      ['', tf.paused ? 'Resume' : 'Pause', tf.paused ? 'Play' : 'Pause'], ['', embedded ? 'Setup' : 'Display', 'Settings2'],
    ];
    const next = JSON.stringify(details);
    if (next !== chipsKey) {
      chipsKey = next;
      replace(chips, ...details.map(([label, value, icon], i) => {
        const item = button('wchip wflex' + (i === 3 ? ' wpause' : ''), () => changeChip(i), label ? dim(label) : ico(icon),
          span('wcut', value), label ? ico('ChevronsUpDown') : null);
        item.title = [label, value].filter(Boolean).join(' ');
        if (label) item.setAttribute('aria-haspopup', 'dialog');
        if (i === 3) item.setAttribute('aria-label', value + ' rotation');
        return item;
      }));
    }
    const text = auth ? 'Sign in required' : lost ? 'Offline' : !snapshot.panels.length && snapshot.bootstrapping ? 'Connecting' :
      !connected ? 'Reconnecting' : snapshot.stale ? 'Stale' : tf.paused ? 'Paused' : pinned() ? 'Pinned' :
        tf.mode === 'auto_preempt' ? 'Attention' : 'Auto';
    if (mode.textContent !== text) {
      replace(mode, ico(!live() ? 'WifiOff' : tf.paused ? 'Pause' : 'Radio'), span('', text));
      mode.className = 'wmode wflex w-' + (!live() || tf.mode === 'auto_preempt' ? 'warning' : pinned() ? 'accent' : 'good');
    }
    const reachable = snapshot.hosts.filter(h => h.reachable && !h.stale).length;
    const total = snapshot.hosts.length;
    const metrics = [['Server', 'Hosts', total ? reachable + '/' + total : '—', reachable !== total]];
    const runCount = snapshot.panels.reduce((sum, p) => sum + runs(p), 0);
    const slots = snapshot.panels.reduce((sum, p) => sum + memory(p), 0);
    if (runCount || snapshot.panels.some(p => p.meta?.larva)) metrics.push(['Workflow', 'Larva', number(runCount)]);
    if (slots || snapshot.panels.some(p => p.nunc)) metrics.push(['NotebookText', 'Nunc', number(slots)]);
    const summaryNext = JSON.stringify(metrics);
    if (summaryNext !== summaryKey) {
      summaryKey = summaryNext;
      replace(summary, ...metrics.map(([icon, label, count, problem]) =>
        span('wflex' + (problem ? ' w-warning' : ''), ico(icon), label, span('wmetric', count))));
    }
    clock.textContent = time(Date.now()).slice(0, 5);
  }

  function rowData(p, featured) {
    const meta = p.meta || {};
    const [status, tone] = describe(p);
    const entry = associated(p);
    const owns = entry?.owner?.panel_key === p.panel_key;
    const crew = team(p, context);
    const grouping = captions.get(p), caption = grouping?.name || role(p);
    const message = (urgent(p) ? p.message || meta.blocked_kind : p.detail?.in_flight?.[0]?.summary) ||
      p.message || p.detail?.intent || meta.last || p.title || '';
    const note = [p.nunc?.slots?.[0]?.head, p.detail?.intent, meta.last, meta.model, meta.branch, p.host_id]
      .find(value => value && value !== message);
    const linked = entry && !owns ? entry.owner ? 'Following ' + title(entry.owner) : 'Vectl report' : '';
    const ctx = Number.isFinite(meta.ctx) ? 'CTX ' + number(meta.ctx, '%') : '';
    const alerts = omitted(snapshot, 'cito') ? 0 : unread(p);
    const counts = [
      ['Workflow', 'Larva', crew.count], ['NotebookText', 'Nunc', memory(p)],
      ['Bell', 'Reminders', meta.rem],
    ].filter(([, , n]) => n > 0);
    const contextRows = [];
    if (featured) {
      const shown = new Set(owns ? [] : [message, linked || note]);
      for (const [icon, value] of [['CircleDot', p.detail?.intent || (owns && message)],
        ['Workflow', crew.text], ['NotebookText', p.nunc?.slots?.[0]?.head],
        ['FolderGit2', meta.branch], ['Settings2', join(meta.model, meta.think)]]) {
        if (!value || shown.has(value)) continue;
        contextRows.push([icon, value]);
        shown.add(value);
        if (contextRows.length === 3) break;
      }
      if (locationOf(p)) contextRows.push(['Server', locationOf(p)]);
    }
    return { key: p.panel_key, name: title(p), persona: meta.persona, variant: p.portraitVariant, contextRows,
      alerts, crew, state: p.stale ? 'stale' : state(p), thinking: p.thinking === true,
      status, tone, caption, grouping, role: role(p), subject: owns ? join(entry.name, entry.scope) : repo(p),
      message: message || note || '—', note: message && note, linked, ctx, counts,
      metric: p.stale ? 'Last known' : alerts ? alerts + ' unread' : ctx,
      plan: owns ? execution(entry, snapshot.generated_at_ms) : null };
  }

  function agentWork(item) {
    const resources = span('wresources wflex', item.counts.map(([icon, label, n]) => {
      const metric = span('wflex', ico(icon), number(n));
      metric.title = label + ' ' + number(n);
      metric.setAttribute('aria-label', metric.title);
      return metric;
    }));
    const subject = span('wsubject wflex',
      item.plan ? span('wvectl w-accent', 'Vectl') : ico('FolderGit2'), span('wcut', item.subject), resources);
    if (item.plan) return inlinePlan(item.plan, subject, ico);
    const detail = item.linked ? span('wfollows wcut w-accent', item.linked) :
      item.note ? span('wcut', markdown.renderMarkdownInline(item.note)) : null;
    return span('wlinework', subject, span('wstatement', markdown.renderMarkdownInline(item.message)),
      span('wflex wmeta', detail));
  }

  function roster() {
    const countPerPage = pageSize();
    const start = page * countPerPage;
    const wide = zone !== 'work';
    const batch = rows.slice(start, start + countPerPage);
    const featured = wide && batch.length > 0 && batch.length <= 3;
    const items = batch.map(p => rowData(p, featured));
    const tray = wide && resting.length > 0;
    const next = JSON.stringify([wide, items, rows.length, page, snapshot.bootstrapping, group, filter, host,
      tray && resting.map(p => [p.panel_key, title(p), p.meta?.persona, p.portraitVariant])]);
    if (next !== stageKey) {
      stageKey = next;
      const pageButton = (delta, disabled) => {
        const btn = button('wpage', () => turnPage(delta), ico(delta > 0 ? 'ChevronRight' : 'ChevronLeft'));
        btn.setAttribute('aria-label', delta > 0 ? 'Next page' : 'Previous page');
        btn.disabled = disabled;
        return btn;
      };
      const navigation = flex(pageButton(-1, !page), (page + 1) + ' / ' + Math.max(1, Math.ceil(rows.length / countPerPage)),
        pageButton(1, start + countPerPage >= rows.length));
      const summary = rows.length > countPerPage ? navigation : dim(items.filter(item => item.status === 'Working').length + ' working');
      const heading = div('wstage-top wline', node('h2', '', 'Agents', dim('  ' + (rows.length + resting.length))), summary);
      const layout = stageLayout(items.length);
      const lines = wide ? layout.lines : Math.max(items.length, 7);
      stage.style.gridTemplateColumns = wide ? 'repeat(' + layout.tracks + ', minmax(0, 1fr))' : 'minmax(0, 1fr)';
      stage.style.gridTemplateRows = (wide ? '2.38em' : 'var(--wheading)') + ' repeat(' + lines + ', minmax(0, 1fr))' + (tray ? ' 2.12em' : '');
      stage.classList.toggle('workshop', wide);
      stage.dataset.motion = items.length > 12 ? 'crowd' : items.length > 4 ? 'team' : 'full';
      stage.classList.toggle('wfeatured', featured);
      stage.classList.toggle('wsingle', featured && items.length === 1);
      stage.classList.toggle('wsparse', wide && layout.lines === 2);
      stage.classList.toggle('wcompact', wide && layout.columns >= 4);
      stage.classList.toggle('wpacked', wide && layout.lines === 4);
      stage.classList.toggle('wcrowded', wide && layout.columns >= 5);
      stage.classList.toggle('wdense', !wide && items.length === countPerPage);
      // Every station in a row shares the same space for a wrapped phase.
      const wrap = [];
      if (wide && !featured && layout.lines < 4) {
        for (const width of layout.widths) {
          const band = items.slice(wrap.length, wrap.length + width);
          const long = band.some(item => item.plan?.current.length > 30);
          wrap.push(...band.map(() => long));
        }
      }
      const nodes = items.map((item, local) => {
        const i = start + local;
        const name = span('wstrong wcut', item.name);
        const badge = wide && group === 'urgency' && item.caption === item.status && item.grouping && context.ui?.groupCaption;
        const state = span('wstate w-' + item.tone, span('wdot'), badge ?
          badge(item.caption, item.grouping.size, item.grouping.id, 'group-state') : item.status);
        const art = avatar(rows[i], wide ? 'hero' : 'large');
        const mail = wide && item.alerts ? span('station-mail', ico('Mail'), number(item.alerts)) : null;
        if (mail) mail.setAttribute('aria-label', number(item.alerts) + ' unread');
        const crew = wide && item.crew.roles.length ? span('wcompanions', item.crew.roles
          .slice(0, featured ? 4 : layout.columns > 4 ? 2 : 3).map(r => avatar(r, 'child', 'portrait'))) : null;
        if (crew) {
          crew.title = item.crew.text;
          crew.setAttribute('aria-label', crew.title);
        }
        const tag = badge ? span('wcut wsub', item.role) : item.grouping && context.ui?.groupCaption ?
          context.ui.groupCaption(item.caption, item.grouping.size, item.grouping.id, 'wsub') : span('wcut wsub', item.caption);
        const body = wide ? [
          span('wagent wflex', span('station-pilot', art, mail, crew), span('wagent-label', span('wline', name,
            item.ctx ? span('wctx', item.ctx) : null), tag, state)), agentWork(item),
          featured ? span('wcontext', item.contextRows.map(([icon, value]) =>
            span('wflex', ico(icon), span('wcut', markdown.renderMarkdownInline(value))))) : null,
        ] : [art, span('wfill', span('wline', name, state), span('wline wsub',
          span('wcut', join(item.caption, item.subject)), span('wnumber', item.metric)))];
        const card = button('wrow ' + (wide ? 'wstation station' : 'wflex'), event => {
          if (event?.target?.closest('.wlinework')) {
            selected = rows[i];
            held = null;
            return work(associated(selected) ? 0 : 1);
          }
          if (i === at() && zone === 'stage') command('Enter');
          else select(i);
        }, ...body);
        if (wide) {
          card.dataset.panelKey = item.key;
          card.dataset.state = item.state;
          card.style.gridColumn = 'span ' + layout.spans[local];
          if (wrap[local]) card.classList.add('wlong');
          card.title = join(item.name, item.caption, item.status, item.subject, item.plan?.current || item.message,
            item.plan?.next, item.plan?.finished, item.crew.text, item.ctx, item.alerts ? item.alerts + ' unread' : '');
        }
        return card;
      });
      if (!items.length) nodes.push(div('wempty', snapshot.bootstrapping ? 'Connecting to Fleet…' :
        host !== '' || filter !== 'all' ? 'No agents match. Change Show or Host above.' : 'No agents reported.'));
      if (tray) {
        const preview = resting.slice(0, 8);
        const trayButton = button('widle wflex', showIdle, ico('Moon'), 'Idle ' + resting.length,
          preview.map(p => span('idle-agent wflex', avatar(p, 'tiny', 'sleep'),
            preview.length <= 5 ? span('wcut', title(p)) : null)),
          resting.length > preview.length ? dim('+' + (resting.length - preview.length)) : null, ico('ChevronRight'));
        trayButton.setAttribute('aria-label', 'Show ' + resting.length + ' idle agents');
        nodes.push(trayButton);
      }
      replace(stage, heading, ...nodes);
    }
    let active;
    stage.querySelectorAll('.wrow').forEach((row, i) => {
      const pressed = start + i === at();
      row.classList.toggle('chosen', pressed);
      row.setAttribute('aria-pressed', String(pressed));
      if (pressed) active = row;
    });
    return active;
  }

  function networkOverview() {
    const c = snapshot.cito;
    const actors = records(c?.actors);
    const routes = records(c?.routes);
    const unavailable = omitted(snapshot, 'cito');
    const stale = !live() || focus.isCitoUncertain(c);
    const hasNetwork = !unavailable && (actors.length || routes.length);
    const next = hasNetwork ? JSON.stringify([actors, routes, c.panel_bindings, c.unread_count,
      c.signals?.map(s => [s.fromActor, s.toActor]),
      c.topology_counts, stale, dark, snapshot.panels.map(p => [p.panel_key, p.meta?.persona, p.callsign,
        p.portraitVariant, p.display_state, p.stale])]) : null;
    if (!hasNetwork) {
      mapKey = mapSize = mapView = null;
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
    if (next !== mapKey) {
      mapKey = next;
      mapSize = null;
      const info = join(count(actors.length, 'actor'), count(routes.length, 'route'),
        c.topology_counts?.omitted_active_routes ? '+' + c.topology_counts.omitted_active_routes + ' omitted' : '');
      replace(mapHeading, node('h2', '', 'Cito'), dim(info), stale ? span('w-warning', 'Last known') :
        c.unread_count === null ? dim('Unread unknown') : c.unread_count ? span('w-violet', c.unread_count + ' unread') : null);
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

  // The host strip can change the floor height. Draw only after it has been
  // measured and only when geometry, selection or topology actually changes.
  function workshop() {
    if (!mapView || quiet || zone === 'work') {
      if (workshopKey) stage.querySelector('.workshop-lines')?.remove();
      workshopKey = null;
      return;
    }
    const key = [stageKey, mapKey, mapSize, viewportKey, selected?.panel_key];
    if (workshopKey && key.every((part, i) => part === workshopKey[i])) return;
    workshopKey = key;
    const c = snapshot.cito;
    const stale = !live() || focus.isCitoUncertain(c);
    context.network.drawWorkshop?.(stage, stale ? { ...c, stale } : c, selected || null);
  }

  function activityOverview() {
    const items = activityItems(snapshot, mapView?.nameFor, selected, context);
    const p = selected, m = p?.meta || {};
    const [status, tone] = p ? describe(p) : tf.panelKey ? ['Selected agent unavailable', 'warning'] : ['No agent selected', 'muted'];
    const stale = !live() || p?.stale;
    const label = p ? join(title(p), stale ? 'Last known' : status) : status;
    const detail = p && (urgent(p) ? p.message || m.blocked_kind : p.detail?.intent || p.message);
    const copy = detail || p?.nunc?.slots?.[0]?.head || p?.cwd || (p ? repo(p) : '');
    const meta = p ? join(p.host_id, Number.isFinite(m.ctx) ? 'CTX ' + number(m.ctx, '%') : '', age(p.age_sec)) : '';
    const shed = omitted(snapshot, 'events');
    const crew = p ? team(p, context).text : '';
    const next = JSON.stringify([items, label, tone, copy, meta, crew, shed]);
    if (next === activityKey) return;
    activityKey = next;
    const focus = div(crew ? 'wspot wteam' : 'wspot', line(node('h2', 'wcut w-' + (stale ? 'warning' : tone), label),
      span('wdim wcut', meta)), div('wcopy', markdown.renderMarkdownInline(copy)),
      crew ? span('wdim wcut', crew) : null);
    const lines = items.map(item => div('wupdate wflex', span('wflex w-' + item.tone, ico(item.icon)),
      div('wfill', line(span('wcut wstrong', item.name), dim(item.age)),
        div('wcut wcopy', markdown.renderMarkdownInline(item.text)))));
    replace(activity, focus, ...(lines.length ? lines : [dim(shed ? 'Events omitted' : 'No recent activity observed')]));
  }

  function hostLoads() {
    const hosts = snapshot.hosts;
    const key = JSON.stringify([live(), hosts, dark, viewportKey, omitted(snapshot, 'inventory')]);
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
      const caption = span('whost-id wflex', span('wdot w-' + tone), span('wcut', name),
        state ? span('w-warning', state) : null);
      const cpu = 'CPU ' + number(sys.cpu_pct, '%');
      const ram = 'RAM ' + number(sys.mem_pct, '%');
      const load = 'Load ' + number(sys.load1 ?? sys.load_avg?.[0], '', 1);
      const chart = hosts.length <= 3 && Array.isArray(h.history) && h.history.some(Boolean) ? node('canvas', 'wtrend') : null;
      if (chart) charts.push(() => widgets.paintHistory(chart, h.history, { inline: true }));
      const cell = button('whost-load wflex', () => work(4), caption, chart,
        span('wcpu', cpu), span('wram', ram), span('wload', load));
      cell.title = join(name, state, cpu, ram, load);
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
        const side = agentPreview(subject, snapshot, context);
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
      zone === 'idle' ? [['↑', 'Agents'], ['OK', 'Show idle agents']] :
      zone === 'paging' ? [['← →', 'Page'], ['OK', pageDirection > 0 ? 'Next page' : 'Previous page'], ['↑', 'Controls'], ['↓', 'Agents']] :
      zone === 'work' ? [['↑ ↓', 'Scroll'], ['→', 'Next view'], ['OK', !tab && canSwitchProject() ? 'Switch plan' : 'Next view'], ['←', 'Agents']] :
      [['← ↑ ↓ →', 'Move'], ['OK', 'Details'], ['⏯', tf.paused ? 'Resume' : 'Pause']];
    if (zone === 'stage' && rows.length > pageSize()) pairs.push(['CH ±', 'Page']);
    if (zone === 'stage' && position().line === 0) pairs.push(['↑', rows.length > capacity ? 'Pages' : 'Controls']);
    if (zone === 'stage' && resting.length && position().line === position().widths.length - 1) pairs.push(['↓', 'Idle']);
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
    advance(action);
    // The temporary idle view follows the remote pin. Explicit Show filters
    // stay selected until changed via the top controls.
    if (idleReturn && !pinned() && !dialog && !overlay) {
      idleReturn = null;
      filter = 'all';
      rebuild();
      advance();
    }
    wall.classList.toggle('wall-dim', dimmed);
    wall.classList.toggle('paused', Boolean(tf.paused) || !live() || dimmed || overlay);
    header();
    hostLoads();
    if (quiet) {
      const cast = snapshot.panels.slice(0, 7);
      const key = JSON.stringify([snapshot.panels.length, snapshot.hosts.length,
        cast.map(p => [p.panel_key, p.meta?.persona, p.portraitVariant])]);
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
      const target = zone === 'work' ? bench : zone === 'top' ? chips.children[chip] :
        zone === 'idle' ? stage.querySelector('.widle') : zone === 'paging' ? stage.querySelectorAll('.wpage')[pageDirection > 0 ? 1 : 0] : row;
      mark(pinned() ? target || chips.children[0] : null);
    }
    workshop();
    hints();
    if (dialog) settings();
  }

  function update(next, status = {}) {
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
    rebuild();
    refresh();
  }

  function receive(event) {
    const data = event.data;
    if (!embedded || event.source !== window.parent || data?.mountId !== mountId) return;
    if (data.type === 'fleet:tizen-key' && typeof data.key === 'string' && Number.isInteger(data.keyCode)) {
      overlay = false;
      commandEvent({ key: data.key, keyCode: data.keyCode });
    } else if (data.type === 'fleet:set-theme' && ['dark', 'light'].includes(data.theme)) {
      theme(data.theme === 'dark');
      refresh();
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
  theme(dark);
  const brand = () => ico('Fleet', 32);
  const logo = embedded ? div('wbrand wflex', brand(), 'Fleet') : button('wbrand wflex', context.exit, brand(), 'Fleet');
  if (!embedded) logo.setAttribute('aria-label', 'Return to desktop');
  mode.setAttribute('role', 'status');
  head.append(logo, chips, summary, div('wstatus wflex', mode, clock));
  bench.tabIndex = -1;
  bench.setAttribute('role', 'region');
  stage.setAttribute('aria-label', 'Agents');
  stage.setAttribute('role', 'region');
  root.append(wall);
  on(document, 'keydown', commandEvent);
  on(window, 'resize', resize);
  on(scroll, 'scroll', cues);
  on(document, 'visibilitychange', () => refresh());
  if (embedded) {
    on(window, 'message', receive);
    on(window, 'blur', () => { overlay = true; refresh(); });
    on(window, 'focus', () => { overlay = false; refresh(); });
  }
  const clockTick = setInterval(() => {
    if (!document.hidden) clock.textContent = time(Date.now()).slice(0, 5);
  }, 10000);
  update(null, { connected: false });

  function destroy() {
    destroyed = true;
    for (const off of listeners) off();
    clearInterval(clockTick);
    hideGuide();
    clearTimeout(timer);
    cancelAnimationFrame(resizeFrame);
    wall.remove();
    html.classList.remove('tv');
  }

  return { update, destroy };
}
