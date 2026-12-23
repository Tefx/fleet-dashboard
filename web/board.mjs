// A board row is one reported project. Never merge different working trees by display name.
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const running = (plan) =>
  !plan.complete &&
  plan.active &&
  (plan.active.claimed > 0 ||
    !plan.active.status ||
    ['active', 'in_progress', 'claimed'].includes(plan.active.status));

// Dashboard panels carry roleClass. Raw snapshot panels still carry the persona ID.
const orchestrator = (p) =>
  p.roleClass === 'orchestrator' ||
  (!p.roleClass &&
    ['vectl-orchestrator', 'orchestrator', 'commander'].includes(p.meta?.persona || p.persona));

function reporterOrder(a, b) {
  return (
    Number(orchestrator(b)) - Number(orchestrator(a)) ||
    Number(Boolean(a.stale)) - Number(Boolean(b.stale)) ||
    (b.plan.done_steps ?? -1) - (a.plan.done_steps ?? -1) ||
    Number(Boolean(running(b.plan))) - Number(Boolean(running(a.plan))) ||
    Number(b.focused === true) - Number(a.focused === true) ||
    compare(a.panel_key, b.panel_key)
  );
}

function checkout({ cwd, plan }) {
  if (!cwd || !plan.project || !(plan.total_phases > 0)) return null;
  return JSON.stringify([cwd, plan.project, plan.total_phases]);
}

// The bridge can trim either list from the end. Between reports a completed
// phase leaves the open pipeline and enters the completion trail instead.
function compatiblePrefix(before, after, removals) {
  let next = 0;
  for (const phase of before) {
    if (next === after.length) break;
    if (!phase.id || !after[next].id) return false;
    if (phase.id === after[next].id) next++;
    else if (removals-- <= 0) return false;
  }
  return true;
}

// With only a queue prefix, a completed lead can disappear from both lists.
// Attribute an edit to that one phase only when its original size explains
// the drop in open steps and the revised size explains all completed steps.
function editedAtHandoff(before, after) {
  const lead = before.active;
  if (!lead?.id || !after.active?.id || lead.id === after.active.id ||
      after.done_phases !== before.done_phases + 1 || !Number.isSafeInteger(before.done_phases) ||
      !before.more_phases || before.pipeline?.[0]?.id !== lead.id ||
      after.pipeline?.[0]?.id !== after.active.id) return false;
  if (![before, after].every(p => [p.done_steps, p.rem_done_steps, p.total_steps, p.rem_total_steps]
    .every(n => Number.isSafeInteger(n) && n >= 0) &&
    p.total_steps - p.rem_total_steps === p.done_steps - p.rem_done_steps)) return false;
  const original = before.rem_total_steps - after.rem_total_steps;
  const revised = original + after.total_steps - before.total_steps;
  return original > 0 && original === lead.total && revised > 0 &&
    revised === (after.done_steps - after.rem_done_steps) - (before.done_steps - before.rem_done_steps);
}

// The last update from a sleeping checkout can predate edits to both the
// completed lead and the remaining queue. Only fold an older, untouched
// queue into a live owner. The caller checks checkout, branch, named tail,
// common phase totals, pipeline order and uniqueness of the owner.
function dormantQueue(owner, observers, phaseHorizon) {
  const after = owner.plan, first = observers[0].plan.active?.id;
  if (owner.stale || !Number.isFinite(owner.age_sec) || !first || !after.last_phase.total) return false;
  if (after.active?.id === first || after.pipeline?.some(p => p.id === first) ||
      after.parallel?.some(p => p.id === first) ||
      after.phases?.some(p => p.id === first && p.status !== 'done' && p.status !== 'completed')) return false;
  const coherent = p => [p.total_steps, p.done_steps, p.rem_total_steps, p.rem_done_steps, p.done_phases]
    .every(n => Number.isSafeInteger(n) && n >= 0) &&
    p.done_phases + (p.pipeline?.length || 0) + (p.more_phases || 0) === p.total_phases &&
    p.rem_done_steps <= p.rem_total_steps && p.rem_total_steps <= p.total_steps &&
    p.total_steps - p.rem_total_steps === p.done_steps - p.rem_done_steps;
  const pending = phase => phase?.id === first && phase.status === 'pending' && !phase.claimed && !phase.done;
  return coherent(after) && observers.every(p => {
    const before = p.plan;
    return isResting(p) && Number.isFinite(p.age_sec) && p.age_sec > owner.age_sec &&
      (p.meta?.branch || p.branch) === (owner.meta?.branch || owner.branch) &&
      before.last_phase?.id === after.last_phase.id && before.last_phase.name === after.last_phase.name &&
      before.last_phase.total === after.last_phase.total && before.total_phases === after.total_phases && coherent(before) &&
      !before.complete && before.more_phases > 0 && pending(before.active) && pending(before.pipeline?.[0]) &&
      before.rem_done_steps === 0 && before.rem_claimed_steps === 0 &&
      !before.parallel_count && !phaseHorizon(before).parallel?.length &&
      after.done_phases > before.done_phases && after.total_steps > before.total_steps &&
      before.active.total > 0 && after.done_steps - after.rem_done_steps >= before.done_steps + before.active.total;
  });
}

function samePlan(owner, observers, phaseHorizon) {
  const observer = observers[0];
  const a = owner.plan, b = observer.plan;
  // Active reports need an edit that accounts for the entire difference.
  const deltaSteps = a.total_steps - b.total_steps;
  const total = (phase) => phase.total ?? phase.total_steps;
  let edited;
  if (a.total_steps != null && b.total_steps != null && a.total_steps !== b.total_steps) {
    const named = (x, y) => !!x?.id && x.id === y?.id && !!x.name && x.name === y.name;
    if (!Number.isFinite(deltaSteps) || !named(a.last_phase, b.last_phase)) return false;
    if (named(a.active, b.active)) {
      const explainsEdit = (x, y) =>
        named(x, y) && Number.isFinite(total(x)) && Number.isFinite(total(y)) && total(x) - total(y) === deltaSteps;
      const candidates = (plan) => [plan.active, ...(phaseHorizon(plan).parallel || [])];
      const peers = candidates(b);
      edited = candidates(a).find((x) => peers.some((y) => explainsEdit(x, y)))?.id;
      if (!edited) return false;
    } else {
      const branch = p => p.meta?.branch || p.branch;
      if (!branch(owner) || branch(owner) !== branch(observer) ||
          !(editedAtHandoff(a, b) || editedAtHandoff(b, a) || dormantQueue(owner, observers, phaseHorizon))) return false;
    }
  }
  if (a.last_phase?.id && b.last_phase?.id && a.last_phase.id !== b.last_phase.id) return false;
  const phases = (p) =>
    [...(p.phases || []), ...(p.pipeline || []), ...(p.parallel || []), p.active, p.last_phase]
      .filter((row) => row?.id);
  const right = phases(b);
  let shared = false;
  for (const left of phases(a)) {
    for (const other of right) {
      if (left.id !== other.id) continue;
      shared = true;
      const x = total(left), y = total(other);
      if (x != null && y != null && x !== y && (left.id !== edited || x - y !== deltaSteps)) return false;
    }
  }
  if (!shared) return false;
  const delta =
    Number.isFinite(a.done_phases) && Number.isFinite(b.done_phases) ? b.done_phases - a.done_phases : 0;
  const [before, after] = delta < 0 ? [b, a] : [a, b];
  const moved = Math.abs(delta);
  // If both pipelines were shed, equal tail IDs alone cannot reconcile
  // conflicting lead phases. Two reporters can focus different phases
  // when each explicitly lists the other's phase as running in parallel.
  if (
    !moved &&
    !a.pipeline?.length &&
    !b.pipeline?.length &&
    a.active?.id &&
    b.active?.id &&
    a.active.id !== b.active.id &&
    !(a.parallel?.some((p) => p.id === b.active.id) && b.parallel?.some((p) => p.id === a.active.id))
  )
    return false;
  const completed = (p) => (p.phases || []).filter((row) => row.status === 'done');
  const open = (p) => (p.phases || []).filter((row) => row.status !== 'done');
  return (
    compatiblePrefix(before.pipeline || [], after.pipeline || [], moved) &&
    compatiblePrefix(open(before), open(after), moved) &&
    compatiblePrefix(completed(after), completed(before), moved)
  );
}

const rank = (row) =>
  row.parallel.length || row.parallelExtra || running(row.plan) ? 0 : row.recent.length ? 1 : row.plan.complete ? 3 : 2;
const latest = (row) => row.recent[0]?.ts ?? 0;
const folder = (panel, depth) => panel.cwd?.split(/[\\/]/).filter(Boolean).slice(-depth).join('/');

// Only repeated titles need a subtitle. Keep directory labels short, even for deep checkouts.
function distinguish(rows) {
  if (rows.length < 2) return;
  const hosts = new Map();
  for (const row of rows) {
    const host = row.panel.host_id;
    if (!hosts.has(host)) hosts.set(host, []);
    hosts.get(host).push(row);
  }
  for (const [host, peers] of hosts) {
    const choices = [
      (p) => p.repo_name,
      (p) => folder(p, 1),
      (p) => folder(p, 2),
      (p) => p.session_label,
      (p) => p.callsign,
      (p) => p.session_id,
    ];
    const identify =
      peers.length > 1 &&
      choices.find((label) => {
        const values = peers.map(({ panel }) => label(panel));
        return values.every(Boolean) && new Set(values).size === peers.length;
      });
    peers
      .sort((a, b) => compare(a.key, b.key))
      .forEach((row, index) => {
        const suffix = identify ? identify(row.panel) : peers.length > 1 ? '#' + (index + 1) : '';
        row.scope = [hosts.size > 1 && host, suffix].filter(Boolean).join(' · ');
      });
  }
}

export function projects(panels, planTools, recentFor) {
  const byKey = new Map(),
    byName = new Map(),
    rows = [];
  for (const panel of panels) {
    if (!panel?.plan) continue;
    const key = planTools.planKey(panel);
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(panel);
  }
  // Keep each orchestrator's native plan key. A remote observer can only
  // attach to a unique owner, never displace a local one or join another orphan.
  const owners = new Map();
  for (const observers of byKey.values()) {
    const panel = observers.sort(reporterOrder)[0];
    if (!orchestrator(panel)) continue;
    const id = checkout(panel);
    if (!id) continue;
    if (!owners.has(id)) owners.set(id, []);
    owners.get(id).push(observers);
  }
  for (const [key, observers] of byKey) {
    if (orchestrator(observers[0])) continue;
    const candidates = owners.get(checkout(observers[0])) || [];
    const matches = candidates.filter((group) => samePlan(group[0], observers, planTools.phaseHorizon));
    if (matches.length !== 1) continue;
    matches[0].push(...observers);
    byKey.delete(key);
  }
  for (const [key, observers] of byKey) {
    const panel = observers.sort(reporterOrder)[0];
    const plan = panel.plan,
      name = plan.project || panel.repo_name || panel.session_label || 'Vectl';
    const row = {
      panel,
      owner: orchestrator(panel) ? panel : null,
      observers,
      plan,
      key,
      name,
      scope: '',
      recent: recentFor(panel),
      parallel: [],
      parallelExtra: 0,
      ...planTools.phaseHorizon(plan),
    };
    rows.push(row);
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push(row);
  }
  for (const siblings of byName.values()) distinguish(siblings);
  return rows.sort(
    (a, b) =>
      Number(Boolean(a.panel.stale)) - Number(Boolean(b.panel.stale)) ||
      rank(a) - rank(b) ||
      latest(b) - latest(a) ||
      compare(a.name, b.name) ||
      compare(a.key, b.key),
  );
}

// The caller supplies the grouped roster in priority order. Only exchange
// equivalent seats, keeping the first agent and every group boundary fixed.
export function workshopOrder(panels, cito, projects, columns) {
  const order = panels.slice();
  if (order.length < 3 || order.length > 36 || !Number.isInteger(columns) || columns < 1) return order;

  const positions = new Map(order.map((p, i) => [p.panel_key, i]));
  if (positions.size !== order.length) return order;
  const peers = new Map(order.map((p) => [p.panel_key, new Set()]));
  function connect(a, b) {
    if (!a || !b || a === b || !peers.has(a) || !peers.has(b)) return;
    peers.get(a).add(b);
    peers.get(b).add(a);
  }

  // One undirected link per pair, independent of message count and recency.
  const actors = new Map();
  for (const { id, panel_key } of cito?.actors || []) {
    if (id) actors.set(id, actors.has(id) && actors.get(id) !== panel_key ? null : panel_key);
  }
  for (const { from, to } of cito?.routes || []) connect(actors.get(from), actors.get(to));
  for (const { owner, observers } of projects || []) {
    if (owner) for (const peer of observers) connect(owner.panel_key, peer.panel_key);
  }

  const distance = (a, b) =>
    Math.abs((a % columns) - (b % columns)) + Math.abs(Math.floor(a / columns) - Math.floor(b / columns));
  function change(from, to) {
    let delta = 0;
    for (const key of peers.get(order[from].panel_key)) {
      const i = positions.get(key);
      // The two agents being exchanged stay the same distance apart.
      if (i !== to) delta += distance(i, to) - distance(i, from);
    }
    return delta;
  }

  for (let pass = 0; pass < 2; pass++) {
    let moved = false;
    for (let i = 1; i < order.length; i++) {
      for (let j = i + 1; j < order.length; j++) {
        const a = order[i],
          b = order[j];
        if (personaKey(a) !== personaKey(b) || state(a) !== state(b) || change(i, j) + change(j, i) >= 0) continue;
        order[i] = b;
        order[j] = a;
        positions.set(b.panel_key, i);
        positions.set(a.panel_key, j);
        moved = true;
      }
    }
    if (!moved) break;
  }
  return order;
}

// A station shows team composition only. Detailed run telemetry stays in Inspect.
export function companions(panel) {
  const roster = panel.detail?.subagents || [];
  const other = panel.subagents || [];
  const rows = roster.length >= other.length ? roster : other;
  const count = Math.max(rows.length, Number.isSafeInteger(panel.meta?.sub) ? panel.meta.sub : 0);
  const groups = new Map();
  let unknown = count;
  for (const row of rows) {
    const persona = typeof row?.persona === 'string' && row.persona.split('->').pop().trim().split('.')[0];
    if (!persona) continue;
    groups.set(persona, (groups.get(persona) || 0) + 1);
    unknown--;
  }
  return { count, roles: Array.from(groups, ([persona, count]) => ({ persona, count })), unknown };
}

const state = (p) => p.display_state || p.effective_state || p.state || 'idle';
const priorities = [['blocked', 'error', 'unattended'], ['working'], ['sub_wait', 'rem_wait'], ['done'], ['idle']];
const urgencyLabels = ['Needs attention', 'Working', 'Waiting', 'Done', 'Idle'];

export function groupRank(p) {
  const current = state(p);
  const index = priorities.findIndex((states) => states.includes(current));
  return index < 0 ? 4 : index;
}

// Only the project's owner has responsibility for its unfinished plan. A passive
// observer can rest even while another agent is running the same checkout.
export function isResting(p, unread = 0, owner = false) {
  return Boolean(
    p && p.display_state === 'idle' &&
    !p.stale && !unread && !p.meta?.rem && !p.meta?.sub &&
    !p.running && !p.meta?.tool && !p.tool &&
    !p.detail?.in_flight?.length && !p.in_flight?.length &&
    !p.detail?.subagents?.length && !p.subagents?.length &&
    !(owner && p.plan && !p.plan.complete)
  );
}

// Normalized panels carry portrait IDs for known aliases. "unassigned" is a
// drawing fallback, never an identity shared by unrelated custom personas.
function personaKey(p) {
  if (p.portraitId && p.portraitId !== 'unassigned') return p.portraitId;
  return p.meta?.persona || p.persona || (p.kind === 'shell' ? 'shell' : 'agent');
}

const hostName = (p) => p.host_id || 'Unknown host';
const repoName = (p) => p.repo_name || folder(p, 1) || 'Unknown repo';
const panelKey = (p) => p.panel_key || p.block_id || p.callsign || null;
function groupKey(p, group) {
  const host = p.host_id || null;
  switch (group) {
    case 'persona': return personaKey(p);
    case 'host': return host;
    case 'session':
      if (p.session_id != null && p.session_id !== '') return [host, p.session_id];
      return p.session_label ? [host, 'label', p.session_label] : [host, 'panel', panelKey(p)];
    case 'mission':
      return [host, repoName(p), ...(p.cwd ? ['cwd', p.cwd] :
        p.plan?.project ? ['project', p.plan.project] : ['panel', panelKey(p)])];
    case 'urgency': return groupRank(p);
    default: return 0;
  }
}

export function groupId(panel, group = 'persona') {
  return JSON.stringify([group, groupKey(panel, group)]);
}

const names = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const byName = (a, b) => names.compare(a, b) || compare(a, b);
function memberOrder(a, b) {
  const rank = groupRank(a), diff = rank - groupRank(b);
  if (diff) return diff;
  return (
    priorities[rank].indexOf(state(a)) - priorities[rank].indexOf(state(b)) ||
    Number(orchestrator(b)) - Number(orchestrator(a)) ||
    Number(Boolean(b.focused)) - Number(Boolean(a.focused)) ||
    Number(Boolean(b.plan?.active)) - Number(Boolean(a.plan?.active)) ||
    byName(a.plan?.project || '', b.plan?.project || '') ||
    byName(a.callsign || '', b.callsign || '') ||
    compare(panelKey(a), panelKey(b))
  );
}

function caption(group, key, members, roleName) {
  const p = members[0];
  switch (group) {
    case 'persona': {
      const name = roleName?.(key) || key;
      return ['agent', 'human', 'shell'].includes(name) ? name[0].toUpperCase() + name.slice(1) : name;
    }
    case 'host': return hostName(p);
    case 'session': {
      const labels = members.map((m) => m.session_label).filter(Boolean).sort(byName);
      return hostName(p) + ' · ' + (labels[0] || String(p.session_id ?? '') || 'Unknown session');
    }
    case 'mission': return repoName(p);
    case 'urgency': return urgencyLabels[key];
    default: return '';
  }
}

// Refine only colliding captions. Never include raw, composite panel keys in
// headings. Ordinals are tied to identity, independent of activity or focus.
function clarify(groups, suffix) {
  const collisions = new Map();
  for (const g of groups) {
    if (!collisions.has(g[0])) collisions.set(g[0], []);
    collisions.get(g[0]).push(g);
  }
  for (const peers of collisions.values()) {
    if (peers.length < 2) continue;
    if (!suffix) peers.sort((a, b) => compare(a[2], b[2]));
    let ordinal = 0;
    for (const g of peers) {
      if (suffix) {
        const label = suffix(g[1][0], g[3], peers);
        if (label != null && label !== '') g[0] += ' · ' + label;
      } else {
        // A real project can itself have a name ending in " · #1".
        do { ordinal++; } while (collisions.has(g[0] + ' · #' + ordinal));
        g[0] += ' · #' + ordinal;
      }
    }
  }
}

function missionScope(p, key, peers) {
  if (key[2] === 'project') return key[3];
  if (key[2] === 'panel') return p.callsign || p.session_label;
  const parts = p.cwd.split(/[\\/]/).filter(Boolean);
  let depth = parts[parts.length - 1] === key[1] ? 2 : 1;
  while (depth < parts.length && peers.some(([, [other]]) =>
    other !== p && folder(other, depth) === folder(p, depth))) depth++;
  return folder(p, depth);
}

// Seat whole persona groups before arranging collaborators within them.
function personaRank([, members, , key]) {
  if (key === 'forgemaster') return 0;
  if (['software-architect', 'architect', 'arch'].includes(key)) return 1;
  return key === 'vectl-orchestrator' || members.some(orchestrator) ? 2 : 3;
}

// Tuples are [caption, panels, stable fold ID, grouping key]. All mutations
// stay on new arrays, so filtering or arranging a grid never edits a snapshot.
export function groupPanels(panels, group = 'persona', roleName, hosts = []) {
  const buckets = new Map();
  for (const p of Array.isArray(panels) ? panels : []) {
    if (!p || typeof p !== 'object' || Array.isArray(p)) continue;
    const key = groupKey(p, group), id = JSON.stringify([group, key]);
    if (!buckets.has(id)) buckets.set(id, ['', [], id, key]);
    buckets.get(id)[1].push(p);
  }
  const groups = [...buckets.values()];
  for (const g of groups) {
    g[1].sort(memberOrder);
    g[0] = caption(group, g[3], g[1], roleName);
  }
  if (group === 'mission') {
    clarify(groups, hostName);
    clarify(groups, missionScope);
  }
  if (group === 'persona') clarify(groups, (_, key) => key);
  if (group === 'session') clarify(groups, (p) => p.session_id === p.session_label ? null : p.session_id);
  clarify(groups);
  const hostRanks = new Map(group === 'host' ? hosts.map((h, i) => [h.host_id, i]) : []);
  const hostRank = (id) => hostRanks.get(id) ?? hosts.length;
  return groups.sort((a, b) => {
    if (group === 'urgency') return a[3] - b[3];
    let rank = 0;
    if (group === 'persona') rank = personaRank(a) - personaRank(b);
    if (group === 'host') rank = hostRank(a[3]) - hostRank(b[3]);
    return rank || byName(a[0], b[0]) || compare(a[2], b[2]);
  });
}

// Apply visibility first. Filtered-out checkouts must not affect headings or
// counts, and an explicit idle filter must include every resting session.
export function wallGroups(snapshot, group, filter = 'all', host = '', roleName) {
  const rows = Array.isArray(snapshot?.panels) ? snapshot.panels : [];
  return groupPanels(rows.filter((p) => {
    if (!p || (host !== '' && host !== p.host_id)) return false;
    switch (filter) {
      case 'active': return state(p) !== 'idle';
      case 'urgent': return groupRank(p) === 0;
      case 'working': return state(p) === 'working';
      case 'wait': return groupRank(p) === 2;
      case 'idle': return state(p) === 'idle';
      default: return true;
    }
  }), group, roleName, snapshot?.hosts);
}
