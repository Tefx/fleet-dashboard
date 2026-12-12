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

function samePlan(a, b) {
  // Unfinished steps can be inserted between the two snapshots. Allow the
  // count to change only when the change is explained by a shared named phase.
  const deltaSteps = a.total_steps - b.total_steps;
  const namedPhase = (x, y) => !!x?.id && x.id === y?.id && !!x.name && x.name === y.name;
  const edited =
    Number.isFinite(deltaSteps) &&
    deltaSteps !== 0 &&
    namedPhase(a.last_phase, b.last_phase) &&
    namedPhase(a.active, b.active) &&
    a.active.total - b.active.total === deltaSteps
      ? a.active.id
      : null;
  if (a.total_steps != null && b.total_steps != null && a.total_steps !== b.total_steps && !edited)
    return false;
  if (a.last_phase?.id && b.last_phase?.id && a.last_phase.id !== b.last_phase.id) return false;
  const phases = (p) =>
    [...(p.phases || []), ...(p.pipeline || []), p.active, p.last_phase].filter((row) => row?.id);
  const right = phases(b);
  let shared = false;
  for (const left of phases(a)) {
    for (const other of right) {
      if (left.id !== other.id) continue;
      shared = true;
      const x = left.total ?? left.total_steps,
        y = other.total ?? other.total_steps;
      if (x != null && y != null && x !== y && (left.id !== edited || x - y !== deltaSteps)) return false;
    }
  }
  if (!shared) return false;
  const delta =
    Number.isFinite(a.done_phases) && Number.isFinite(b.done_phases) ? b.done_phases - a.done_phases : 0;
  const [before, after] = delta < 0 ? [b, a] : [a, b];
  const moved = Math.abs(delta);
  // If both pipelines were shed, equal tail IDs alone cannot reconcile
  // conflicting reports of the active phase at the same completion count.
  if (
    !moved &&
    !a.pipeline?.length &&
    !b.pipeline?.length &&
    a.active?.id &&
    b.active?.id &&
    a.active.id !== b.active.id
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

const rank = (row) => (running(row.plan) ? 0 : row.recent.length ? 1 : row.plan.complete ? 3 : 2);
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
    const matches = candidates.filter((group) => samePlan(group[0].plan, observers[0].plan));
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

  const persona = (p) => p.meta?.persona || p.persona;
  const state = (p) => p.display_state || p.effective_state || p.state;
  for (let pass = 0; pass < 2; pass++) {
    let moved = false;
    for (let i = 1; i < order.length; i++) {
      for (let j = i + 1; j < order.length; j++) {
        const a = order[i],
          b = order[j];
        if (persona(a) !== persona(b) || state(a) !== state(b) || change(i, j) + change(j, i) >= 0) continue;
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
