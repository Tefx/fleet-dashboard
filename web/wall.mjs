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
const cycle = (choices, current) => choices[(choices.indexOf(current) + 1) % choices.length];

// The standby cohort remains reachable via ordinary paging and the directional pad.
export function wallRows(snapshot, group, filter, host, unread = () => 0, uncertain = false) {
  const buckets = new Map(), standby = [];
  for (const p of records(snapshot?.panels)) {
    if (host !== 'all' && host !== p.host_id) continue;
    if (filter === 'active' && state(p) === 'idle' || filter === 'urgent' && !urgent(p) ||
        filter === 'working' && state(p) !== 'working' || filter === 'wait' && rank(p) !== 2 ||
        filter === 'idle' && state(p) !== 'idle') continue;
    const idleAge = p.age_sec - (p.state === 'done' ? 300 : 0);
    if (state(p) === 'idle' && idleAge > 900 && !p.stale && !p.meta?.rem && !unread(p) && !uncertain &&
        !omitted(snapshot, 'cito') && snapshot.cito?.unread_count !== null) {
      standby.push(p);
      continue;
    }
    let key;
    switch (group) {
      case 'priority': key = ''; break;
      case 'host': key = p.host_id; break;
      case 'session': key = JSON.stringify([p.host_id, p.session_id ?? session(p)]); break;
      case 'urgency': key = String(rank(p)); break;
      case 'mission':
        key = JSON.stringify([p.host_id, p.repo_name, p.cwd ? ['cwd', p.cwd] :
          p.plan?.project ? ['project', p.plan.project] : ['panel', p.panel_key]]);
        break;
      default: key = p.meta?.persona || 'agent';
    }
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(p);
  }
  const ordered = [...buckets.values()];
  for (const list of ordered) list.sort((a, b) => rank(a) - rank(b));
  if (group === 'urgency') ordered.sort((a, b) => rank(a[0]) - rank(b[0]));
  return ordered.flat().concat(standby);
}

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

function wallPlan({ p, plan, planTools, selectedKey, projectCount, recent, snapshot, inWorkbench, ico, changeProject, roleName }) {
  const active = plan.active;
  const project = div('wline wproject', flex(ico('FolderGit2'), span('wcut', plan.project || repo(p))),
    dim(p.stale ? 'Last known' : selectedKey === planTools.planKey(p) ? p.meta?.branch : 'Following ' + title(p)));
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

function agentPreview(p, snapshot, { avatar, roleName, ico, markdown, focus }) {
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
    const items = children(p).slice(0, 2);
    for (const x of items) card.append(div('wline wrun',
      flex(avatar(x, 'tiny'), span('wcut', roleName(x.persona))), span('wcut wdim', x.active_tool || x.phase || readable(x.status))));
    if (!items.length && r) card.append(dim('Run details unavailable'));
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

// A completion has a timestamp only if it was observed. A completed project
// stays visible even when none of its phases finished during the time window.
function projectRow(entry, showRecent, at, open, ico, compact) {
  const { panel, plan, name, scope, recent, future, other, extra } = entry;
  const { active, complete } = plan;
  const issue = entry.observers.find(p => !p.stale && urgent(p));
  const status = panel.stale ? 'Last known' : issue ? describe(issue)[0] :
    complete ? 'Complete' : active?.status ? readable(active.status) : 'Open';
  const owner = issue?.callsign || panel.callsign;
  const tone = panel.stale ? 'warning' : issue ? describe(issue)[1] : complete ? 'good' : 'accent';
  const tag = span('wstate w-' + tone,
    ico(panel.stale ? 'WifiOff' : issue ? 'CircleAlert' : complete ? 'CircleCheck' : 'CircleDot'),
    span('wcut', join(status, scope || owner)));
  const identity = div('wcell', span('wstrong wcut', name || repo(panel)), tag);
  const phase = active ? join(active.id, active.name) : complete ? 'All phases complete' : 'No current phase reported';
  const done = active?.done ?? (complete ? plan.done_steps : plan.rem_done_steps);
  const total = active?.total ?? (complete ? plan.total_steps : plan.rem_total_steps);
  const counts = number(done) + ' / ' + number(total);
  const metric = active && total > 0 && Number.isFinite(done) ?
    div('wmeter wflex', progress(active), span('wnumber', counts)) :
    dim(complete ? join(Number.isFinite(plan.total_phases) ? count(plan.total_phases, 'phase') : '',
      Number.isFinite(total) ? count(total, 'step') : '') : Number.isFinite(total) ? counts + ' open steps' : '—');
  const execution = div('wcell wcurrent', span('wcut', phase), metric);
  let next;
  if (complete) next = dim('—');
  else if (future.length) {
    const first = future[0];
    next = div('wcell wnext', span('wcut', join(first.id, first.name)),
      dim(join(Number.isFinite(first.total) ? count(first.total, 'step') : '', future.length > 1 ? '+' + (future.length - 1) + ' more' : '')));
  } else if (other.length || extra) next = dim(count(other.length + extra, 'other open phase'));
  else next = dim(active && plan.total_phases - plan.done_phases === 1 ? 'Final phase' : '—');
  const last = recent[0];
  const completed = last ? div('wcell', span('wcut w-good', join(last.id, last.name)),
    dim(join(age((at - last.ts) / 1000), recent.length > 1 ? '+' + (recent.length - 1) + ' more' : ''))) : dim('—');
  const item = button('wproject-row', () => open(entry), identity, execution,
    compact ? null : next, showRecent ? completed : null);
  item.setAttribute('aria-label', join(name, scope, owner, status, phase, active && counts,
    future.length ? 'Next ' + join(future[0].id, future[0].name) : '', last && 'Recently completed ' + last.id));
  return item;
}

// Keep urgent work, unread messages and fresh telemetry visible together.
// The detailed views retain the complete observed signal and event feeds.
function activityItems(snapshot, nameFor) {
  const now = snapshot.generated_at_ms;
  const alerts = [], updates = [];
  const roster = new Map();
  for (const p of snapshot.panels) {
    roster.set(p.panel_key, p);
    if (urgent(p) && !p.stale) {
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
      updates.push({ icon: 'Activity', tone: 'accent', name: e.actor || (p && title(p)) || 'Fleet',
        text: join(e.action || e.text || readable(e.kind), e.reason), ts: e.ts });
    }
  }
  updates.sort((a, b) => Number(Boolean(b.unread)) - Number(Boolean(a.unread)) || (b.ts || 0) - (a.ts || 0));
  const shown = alerts.slice(0, 2).concat(updates.slice(0, 4), alerts.slice(2)).slice(0, 4);
  const pulse = updates.find(item => item.icon === 'Activity');
  if (pulse && !shown.includes(pulse)) shown[shown.length - 1] = pulse;
  for (const p of snapshot.panels) {
    if (shown.length >= 4) break;
    if (p.stale) continue;
    const child = children(p)[0], note = p.nunc?.slots?.[0]?.head;
    if (child) shown.push({ icon: 'Workflow', tone: 'muted', name: join(title(p), 'Larva'),
      text: join(child.persona, child.active_tool || child.phase || readable(child.status)), age: age(child.age_s) });
    if (shown.length < 4 && note) shown.push({
      icon: 'NotebookText', tone: 'muted', name: join(title(p), 'Nunc'), text: note });
    if (shown.length < 4 && !child && !note && state(p) === 'working' && p.message) shown.push({
      icon: 'CircleDot', tone: 'good', name: join(title(p), 'Working'), text: p.message, age: age(p.age_sec) });
  }
  return shown.map(item => ({ ...item, age: item.age || (Number.isFinite(item.ts) ? age((now - item.ts) / 1000) : '') }));
}

function brand() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 32 32');
  svg.setAttribute('aria-hidden', 'true');
  for (const [shape, color] of [['M1 16 14.5 3.5 29 3.5 15.5 16Z', 'primary'],
    ['M2 22.5 8.2 16.7 25.7 8 15.6 22.5Z', 'accent'], ['M4 28.5 10 23.5 18.5 23.5 12.5 28.5Z', 'primary']]) {
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', shape);
    path.setAttribute('fill', 'var(--' + color + ')');
    svg.append(path);
  }
  return svg;
}

export function createWall(context) {
  const { root, ico, avatar, roleName, planFor, recentFor, planTools, focus, widgets, graph, persona, markdown } = context;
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
  const board = div('wboard');
  const mapHeading = div('wsection-head wline');
  const mapBody = div('wmap');
  const network = div('wnetwork', mapHeading, mapBody);
  const activity = div('wactivity');
  const overview = div('woverview', board, network, activity);
  const main = div('wmain', stage, overview);
  const footer = div('wfoot wline');
  const cito = div('wmesh');
  const clock = span('wtime');
  const mode = span('wmode wflex');
  const chips = div('wchips wflex');
  const summary = div('wsummary wflex');
  const countPerPage = 9;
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
  let host = 'all', filter = 'all', page = 0, tab = 0, chip = 0, zone = 'stage';
  let rows = [], projects = [], selected, held = '', workKey = '', stageKey = '', tabsKey = '', chipsKey = '';
  let ambientKey, sideKey, boardKey, activityKey, mapKey, mapSize, mapView, summaryKey;
  let entries = [];
  let boardPage = 0, boardDeadline = Infinity;
  const boardPages = () => Math.max(1, Math.ceil(entries.length / 10));
  let overlay = false, dialog = null, drawer = 0, quiet = false, dimmed = false;
  let connected = false, lost = false, auth = false, announced = false, destroyed = false;
  let lastNotice = -Infinity;
  let pausedOnLoad = context.paused, timer, lastPower, resizeFrame, viewportKey = '';
  let tf = focus.createFocusState(now());
  const live = () => connected && !lost && !snapshot?.stale;
  const pinned = () => tf.mode === 'user_pinned';
  const at = () => rows.findIndex(row => row === selected);
  const unread = p => graph.normalizePanelBindings(snapshot?.cito, p.panel_key)
    .reduce((sum, binding) => sum + (binding.unread_count || 0), 0);
  const role = p => roleName(p.meta?.persona) || 'Engineering';
  const planKey = p => planTools.planKey(p);
  function tracked() {
    const own = projects.find(p => planKey(p) === planKey(selected));
    return projects.find(p => planKey(p) === held) || own || projects[0];
  }

  function rebuild() {
    rows = wallRows(snapshot, group, filter, host, unread, lost || focus.isCitoUncertain(snapshot.cito));
    // Filtering an agent must never hide a project or a fleet-wide alarm.
    entries = context.board.projects(snapshot.panels, planTools, recentFor);
    projects = entries.map(entry => entry.panel);
    if (!projects.some(p => planKey(p) === held)) held = '';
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
    const result = focus.updateFocus(tf, { now: now(), snapshot: { ...snapshot, panels: rows },
      sseConnected: canRest, action, overlayOpen: overlay || Boolean(dialog) });
    tf = lost && !action ? previous : result.state;
    if (!pinned() && !overlay && !dialog) {
      zone = 'stage';
      tab = 0;
      held = '';
    }
    const current = rows.find(p => p.panel_key === tf.panelKey);
    // A hard pin on a vanished panel must never be reassigned to another agent.
    selected = current || (!tf.panelKey ? rows[0] : null);
    if (selected) page = Math.floor(at() / countPerPage);
    else page = 0;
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
    // Only fleets too large for both columns need an independent page turn.
    boardPage %= boardPages();
    if (boardPages() === 1 || pinned() || overlay || document.hidden || !live() || quiet) boardDeadline = Infinity;
    else if (boardDeadline === Infinity || now() >= boardDeadline) {
      if (boardDeadline !== Infinity) boardPage = (boardPage + 1) % boardPages();
      boardDeadline = now() + 20000;
    }
    const nextAt = Math.min(boardDeadline, result.nextAt);
    if (!document.hidden && !lost && Number.isFinite(nextAt)) {
      timer = setTimeout(() => refresh(), Math.max(1, Math.ceil(nextAt - now())));
    }
  }

  function select(index) {
    if (!rows.length) {
      zone = 'top';
      chip = 0;
      refresh({ type: 'pin' });
      return;
    }
    zone = 'stage';
    tab = 0;
    held = '';
    const target = rows[Math.min(rows.length - 1, Math.max(0, index))];
    refresh({ type: 'select', panelKey: target.panel_key });
  }

  function turnPage(delta) {
    const first = (page + delta) * countPerPage;
    if (first >= 0 && first < rows.length) select(first);
    else refresh({ type: 'activity' });
  }

  function work(index) {
    zone = 'work';
    tab = index % tabs.length;
    refresh({ type: selected ? 'select' : 'pin', panelKey: selected?.panel_key });
  }

  function switchProject() {
    const p = tracked();
    if (projects.length <= 1) return work(1);
    held = planKey(projects[(projects.indexOf(p) + 1) % projects.length]);
    work(0);
  }

  function openSettings() {
    if (embedded) {
      refresh({ type: 'activity' });
      post('fleet:open-hub-setup');
      return;
    }
    drawer = 0;
    dialog = div('wshade');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', 'Display and remote');
    mat.setAttribute('aria-hidden', 'true');
    wall.append(dialog);
    refresh({ type: 'pin' });
  }

  function closeSettings() {
    dialog.remove();
    dialog = null;
    mat.removeAttribute('aria-hidden');
    refresh({ type: 'activity' });
  }

  function settings() {
    const choices = [
      ['Theme', dark ? 'Dark' : 'Light', () => { theme(!dark, true); refresh({ type: 'pin' }); }],
      ['Return to agents', 'Back', closeSettings],
      ['Desktop view', '', context.exit],
    ];
    const sheet = div('wsheet', node('h2', '', 'Display and remote'),
      info('Agents', 'Up and down select. Right opens details. OK pauses or resumes rotation.'),
      info('Workbench', 'Right changes view. OK switches projects. Left returns to agents.'),
      info('Paging', 'Use Channel + / − or Page Up / Down. Back releases a pin before leaving TV mode.'));
    choices.forEach(([name, label, action], i) => {
      sheet.append(button('wchoice wline' + (drawer === i ? ' ring' : ''), action, name, dim(label)));
    });
    replace(dialog, sheet);
    dialog.querySelector('.ring').focus({ preventScroll: true });
  }

  function changeChip(index) {
    chip = index;
    zone = 'top';
    if (chip === 3) return openSettings();
    if (chip === 0) group = cycle(Object.keys(groups), group);
    if (chip === 1) filter = cycle(Object.keys(filters), filter);
    if (chip === 2) host = cycle(['all', ...snapshot.hosts.map(h => h.host_id)], host);
    rebuild();
    const item = rows.find(p => p.panel_key === selected?.panel_key) || rows[0];
    refresh({ type: 'select', panelKey: item?.panel_key ?? null });
  }

  function command(key) {
    const vertical = key === 'ArrowUp' || key === 'ArrowDown';
    const delta = key === 'ArrowUp' || key === 'ArrowLeft' || key === 'ChannelUp' ? -1 : 1;
    if (dialog) {
      if (key === 'Back' || key === 'Setup') closeSettings();
      else if (key === 'Enter') dialog.querySelector('.ring').click();
      else if (key.startsWith('Arrow')) {
        drawer = Math.max(0, Math.min(2, drawer + delta));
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
      if (zone === 'work' || zone === 'top' && rows.length && pinned()) return select(Math.max(0, at()));
      if (pinned()) return refresh({ type: 'back' });
      if (embedded) post('fleet:root-back');
      else context.exit();
      return;
    }
    if (key === 'ChannelUp' || key === 'ChannelDown') return turnPage(delta);
    if (key === 'MediaPlayPause' || key === 'Enter' && zone === 'stage') {
      if (!tf.panelKey && selected) advance({ type: 'select', panelKey: selected.panel_key });
      return refresh({ type: 'pause' });
    }
    if (zone === 'top') {
      if (key === 'ArrowDown') return rows.length ? select(Math.max(0, at())) : work(4);
      if (key === 'Enter') return changeChip(chip);
      if (!vertical) chip = Math.max(0, Math.min(3, chip + delta));
      return refresh({ type: 'pin' });
    }
    if (zone === 'work') {
      if (key === 'ArrowLeft') return select(Math.max(0, at()));
      if (vertical) {
        advance({ type: 'pin' });
        scroll.scrollTop += delta * (window.innerWidth >= 2560 ? 240 : 120);
        cues();
        return;
      }
      if (key === 'Enter' && !tab) return switchProject();
      return work(tab + 1);
    }
    if (key === 'ArrowUp' && at() <= 0) {
      zone = 'top';
      chip = 0;
      return refresh({ type: 'pin' });
    }
    if (vertical) return select(at() + delta);
    if (key === 'ArrowRight') return work(0);
    select(Math.max(0, at()));
  }

  function commandEvent(event) {
    if (document.hidden || overlay || event.defaultPrevented) return;
    const key = wallCommand(event);
    if (!key || key === 'Theme' && embedded) return;
    if (typeof event.preventDefault === 'function') event.preventDefault();
    if (!event.repeat || key.startsWith('Arrow')) command(key);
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
      ['Group', groups[group]], ['Show', filters[filter]], ['Host', host === 'all' ? 'All' : host],
      ['', embedded ? 'Setup' : 'Display'],
    ];
    const next = JSON.stringify(details);
    if (next !== chipsKey) {
      chipsKey = next;
      replace(chips, ...details.map(([label, value], i) => {
        const item = button('wchip wflex', () => changeChip(i), label ? dim(label) : ico('Settings2'),
          span('wcut', value), label ? ico('ChevronsUpDown') : null);
        item.title = [label, value].filter(Boolean).join(' ');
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

  function roster() {
    const start = page * countPerPage;
    const items = rows.slice(start, start + countPerPage).map(p => {
      const meta = p.meta || {}, active = planFor(p)?.active;
      const [status, tone] = describe(p);
      const caption = group === 'host' ? p.host_id : group === 'session' ? join(p.host_id, session(p)) :
        group === 'mission' ? repo(p) : role(p);
      const note = group === 'mission' ? role(p) : repo(p), alerts = unread(p);
      const metric = p.stale ? 'Last known' : alerts ? alerts + ' unread' :
        state(p) === 'idle' && meta.rem ? count(meta.rem, 'reminder') :
        active && persona.personaRoleClass(meta.persona) === 'orchestrator' ?
          join(active.id, number(active.done) + '/' + number(active.total)) : 'CTX ' + number(meta.ctx, '%');
      return [p.panel_key, title(p), meta.persona, status, tone, join(caption, note), metric];
    });
    const next = JSON.stringify([items, rows.slice(start, start + countPerPage).map(p => p.portraitVariant), rows.length, page, snapshot.bootstrapping, filter, host]);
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
      const heading = div('wline wstage-top', node('h2', '', 'Agents', dim('  ' + rows.length)),
        rows.length > countPerPage ? navigation : dim(items.filter(item => item[3] === 'Working').length + ' working'));
      stage.style.gridTemplateRows = 'var(--wheading) repeat(' + Math.max(items.length, 7) + ', minmax(0, 1fr))';
      stage.classList.toggle('wdense', items.length === countPerPage);
      const nodes = items.map(([, name, , status, tone, note, metric], local) => {
        const i = start + local;
        return button('wrow wflex', () => {
          if (i === at() && zone === 'stage') command('Enter');
          else select(i);
        }, avatar(rows[i], 'large'), span('wfill', span('wline', span('wstrong wcut', name),
          span('wstate w-' + tone, span('wdot'), status)), span('wline wsub', span('wcut', note), span('wnumber', metric))));
      });
      if (!items.length) nodes.push(div('wempty', snapshot.bootstrapping ? 'Connecting to Fleet…' :
        host !== 'all' || filter !== 'all' ? 'No agents match. Change Show or Host above.' : 'No agents reported.'));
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

  function openPlan(entry) {
    held = entry.key;
    const agent = rows.find(p => planKey(p) === held);
    if (agent) selected = agent;
    work(0);
  }

  function plansOverview() {
    const start = page => Math.ceil(page * entries.length / boardPages());
    const offset = start(boardPage);
    const shown = entries.slice(offset, start(boardPage + 1));
    const compact = entries.length > 5;
    const at = snapshot.generated_at_ms;
    const hasRecent = !compact && shown.some(entry => entry.recent.length);
    const fallback = !entries.length ? snapshot.panels.filter(p => !p.stale && state(p) !== 'idle').slice(0, 4) : [];
    const next = JSON.stringify([entries.length, snapshot.bootstrapping, omitted(snapshot, 'plan'),
      shown.map(({ key, name, scope, panel, observers, plan, recent, future, other, extra }) => [key, name, scope, panel.stale,
        observers.map(p => [p.callsign, state(p), p.stale]),
        plan.complete, plan.active?.id, plan.active?.name, plan.active?.status, plan.active?.done, plan.active?.total, plan.active?.claimed,
        plan.total_phases, plan.done_phases, plan.done_steps, plan.total_steps, plan.rem_done_steps, plan.rem_total_steps,
        recent[0], recent.length, recent.length ? age((at - recent[0].ts) / 1000) : '', future[0], future.length,
        other.length, extra]), fallback.map(p => [title(p), p.message, state(p), repo(p)])]);
    if (next === boardKey) return;
    boardKey = next;
    overview.classList.toggle('wcompact', (shown.length || fallback.length) < 3);
    board.classList.toggle('wrecent', hasRecent);
    const lines = compact ? Math.ceil(shown.length / 2) : shown.length || fallback.length;
    board.classList.toggle('wbanks', compact);
    board.classList.toggle('wfull', lines >= 5);
    board.style.gridTemplateRows = 'var(--wheading) repeat(' + Math.max(lines, 2) + ', minmax(0, 1fr))';
    if (!entries.length) {
      const label = snapshot.bootstrapping ? 'Connecting to Fleet…' : 'No active sessions';
      replace(board, div('wsection-head wline', node('h2', '', 'Sessions'), omitted(snapshot, 'plan') ? dim('Plans omitted') : null),
        ...(fallback.length ? fallback.map(p => div('wsession wflex', span('wstrong wcut', title(p)),
          span('wstate w-' + describe(p)[1], describe(p)[0]),
          span('wcut wdim', p.message ? markdown.renderMarkdownInline(p.message) : repo(p)))) : [dim(label)]));
      return;
    }
    const total = boardPages() > 1 ? (offset + 1) + '–' + (offset + shown.length) + ' / ' + entries.length : entries.length;
    const label = node('h2', '', 'Vectl', dim('  ' + total));
    const heading = compact ? div('wsection-head wline', label, dim('Current phases')) :
      div('wsection-head wproject-head', label, dim('Current phase'), dim('Up next'), hasRecent ? dim('Finished · 15m') : null);
    replace(board, heading, ...shown.map(entry => projectRow(entry, hasRecent, at, openPlan, ico, compact)));
  }

  function networkOverview() {
    const c = snapshot.cito;
    const actors = records(c?.actors);
    const routes = records(c?.routes);
    const unavailable = omitted(snapshot, 'cito');
    const stale = !live() || focus.isCitoUncertain(c);
    const hasNetwork = !unavailable && (actors.length || routes.length);
    const next = hasNetwork ? JSON.stringify([actors, routes, c.panel_bindings, c.unread_count,
      c.topology_counts, stale, dark, snapshot.panels.map(p => [p.panel_key, p.meta?.persona, p.callsign,
        p.portraitVariant, p.display_state, p.stale])]) : null;
    if (!hasNetwork) {
      mapKey = mapSize = mapView = null;
      replace(mapHeading, node('h2', '', 'Hosts'), unavailable ? dim('Cito omitted') :
        c?.unread_count ? span('w-violet', c.unread_count + ' unread') : null);
      const hosts = snapshot.hosts.slice(0, 4).map(h => div('wquick-host wline', span('wcut', h.host_id),
        !h.reachable || h.stale ? span('w-warning', h.stale ? 'Stale' : 'Offline') :
          dim(join('CPU ' + number(h.sys?.cpu_pct, '%'), 'RAM ' + number(h.sys?.mem_pct, '%')))));
      replace(mapBody, ...(hosts.length ? hosts : [dim('Waiting for host inventory…')]));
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

  function activityOverview() {
    const items = activityItems(snapshot, mapView?.nameFor);
    const status = !live() ? 'Last known' : omitted(snapshot, 'events') ? 'Events omitted' : 'Latest';
    const next = JSON.stringify([items, status]);
    if (next === activityKey) return;
    activityKey = next;
    const heading = div('wsection-head wline', node('h2', '', 'Activity'), dim(status));
    const lines = items.map(item => div('wupdate wflex', span('wflex w-' + item.tone, ico(item.icon)),
      div('wfill', line(span('wcut wstrong', item.name), dim(item.age)),
        div('wcut wcopy', markdown.renderMarkdownInline(item.text)))));
    replace(activity, heading, ...(lines.length ? lines : [dim('No recent activity observed')]));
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
      plansOverview();
      networkOverview();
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
    const key = [tab, selected?.panel_key, planKey(tracked())].join('|');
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
    const p = tracked();
    let content;
    if (tab === 0) {
      if (p) content = wallPlan({ p, plan: planFor(p), planTools, selectedKey: planKey(selected), projectCount: projects.length,
        recent: recentFor(p), snapshot, ico, roleName, inWorkbench: zone === 'work', changeProject: switchProject });
      else if (selected) content = zone === 'work' ? dim('No Vectl plan reported for these agents.') : inspect(selected, snapshot, context);
      else content = div('wbody', section('Fleet'), dim(snapshot.bootstrapping ? 'Waiting for a snapshot…' :
        tf.panelKey ? 'The selected agent is unavailable. Press Back to resume.' : 'No agent selected.'));
    } else if (tab === 1) content = selected ? inspect(selected, snapshot, context) : dim('No agent selected.');
    else if (tab === 2) {
      const model = snapshot.cito;
      if (omitted(snapshot, 'cito')) content = dim('Cito omitted from this update.');
      else if (!graph.hasCito(model, focus.isCitoUncertain(model))) content = dim('No Cito signals reported.');
      else {
        content = cito;
        paint.push(() => graph.renderCito(cito, model, !live() || focus.isCitoUncertain(model),
          media.matches || tf.paused, { tv: true, full: true, panels: snapshot.panels, selectedPanelKey: selected?.panel_key,
            height: Math.floor(scroll.clientHeight * 0.52), markdown, personaMonogram: persona.personaMonogram,
            nowMs: snapshot.generated_at_ms }));
      }
    } else if (tab === 3) content = pulseView(snapshot, context, paint);
    else content = hostsView(snapshot, live(), widgets, paint);
    if (scroll.firstChild !== content) replace(scroll, content);
    const prior = main.querySelector('.wside');
    if (tab) prior?.remove();
    else {
      // A stream heartbeat should not restart the hero's animation.
      const next = JSON.stringify([selected?.panel_key, selected?.portraitVariant, selected?.meta, selected?.stale,
        selected?.display_state, selected?.callsign, selected?.repo_name, selected?.message, selected?.nunc,
        selected && [age(selected.age_sec), locationOf(selected), children(selected), selected.detail?.intent,
          selected.detail?.in_flight?.[0]?.summary], omitted(snapshot, 'cito'), unreadCount,
        focus.isCitoUncertain(snapshot.cito), snapshot.cito?.signals?.find(s => s.unread)]);
      if (!prior || next !== sideKey) {
        sideKey = next;
        const side = agentPreview(selected, snapshot, context);
        if (prior) prior.replaceWith(side);
        else main.append(side);
      }
    }
    for (const draw of paint) draw();
    scroll.scrollTop = previous;
    cues();
  }

  function hints() {
    const pairs = zone === 'top' ? [['← →', 'Control'], ['OK', 'Change'], ['↓', rows.length ? 'Agents' : 'Hosts']] :
      zone === 'work' ? [['↑ ↓', 'Scroll'], ['→', 'Next view'], ['OK', !tab && projects.length > 1 ? 'Switch plan' : 'Next view'], ['←', 'Agents']] :
      [['↑ ↓', 'Select'], ['→', 'Details'], ['OK', tf.paused ? 'Resume' : 'Pause']];
    if (zone === 'stage' && rows.length > countPerPage) pairs.push(['CH ±', 'Page']);
    if (zone === 'stage' && at() === 0) pairs.unshift(['↑', 'Controls']);
    pairs.push(['Back', zone !== 'stage' && rows.length ? 'Return' : pinned() ? 'Auto' : embedded ? 'Exit' : 'Desktop']);
    const keys = quiet ? dim('Press any direction to wake') :
      div('wkeys wflex', pairs.map(([key, desc]) => flex(node('kbd', '', key), desc)));
    const urgentCount = snapshot.panels.filter(p => urgent(p) && !p.stale).length;
    const notice = auth ? 'Authentication required' : !live() ? snapshot.generated_at_ms ?
      'Last update ' + time(snapshot.generated_at_ms) : 'Waiting for the hub' :
      urgentCount ? urgentCount + (urgentCount === 1 ? ' needs attention' : ' need attention') :
      snapshot.summary.complete_inventory === false || omitted(snapshot, 'inventory') ? 'Partial inventory' : '';
    replace(footer, keys, span('w-warning', notice));
  }

  function refresh(action) {
    if (destroyed || !snapshot) return;
    advance(action);
    wall.classList.toggle('wall-dim', dimmed);
    wall.classList.toggle('paused', Boolean(tf.paused) || !live() || dimmed || overlay);
    header();
    if (quiet) {
      const cast = snapshot.panels.slice(0, 7);
      const key = JSON.stringify([snapshot.panels.length, snapshot.hosts.length,
        cast.map(p => [p.panel_key, p.meta?.persona, p.portraitVariant])]);
      if (key !== ambientKey) {
        ambientKey = key;
        const gallery = div('wambient', flex(...cast.map(p => avatar(p, 'hero', 'sleep'))), node('h1', '', 'All quiet'),
          dim(count(snapshot.panels.length, 'agent') + ' resting across ' + count(snapshot.hosts.length, 'host')));
        replace(mat, head, gallery, footer);
      }
      mark(null);
    } else {
      ambientKey = undefined;
      if (!main.parentNode) replace(mat, head, main, footer);
      const row = roster();
      present();
      const target = zone === 'work' ? bench : zone === 'top' ? chips.children[chip] : row;
      mark(pinned() ? target || chips.children[0] : null);
    }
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
    if (host !== 'all' && !snapshot.hosts.some(h => h.host_id === host) && !omitted(snapshot, 'inventory')) host = 'all';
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
    clearTimeout(timer);
    cancelAnimationFrame(resizeFrame);
    wall.remove();
    html.classList.remove('tv');
  }

  return { update, destroy };
}
