import { buildCitoModel } from './cito-model.mjs';
import { classifyHostLoad } from './host-sys.mjs';
import { assignAgentCallsigns, personaRoleClass } from './persona.mjs';

export const DELTA_EVENT_LIMIT = 120;
const DONE_WINDOW_SEC = 300;

/** @typedef {'blocked'|'error'|'unattended'|'working'|'done'|'idle'} PanelState */
/**
 * @typedef {object} Panel
 * @property {string} host_id
 * @property {string} block_id
 * @property {string} [session_id]
 * @property {string} [cwd]
 * @property {string} [state] Raw state from the collector.
 * @property {number} [age_sec] Seconds since the raw state began.
 * @property {{persona?: string|null, sub?: number, rem?: number, tool?: string, last?: string}|null} [meta] pi/meta
 * @property {{subagents?: unknown[], in_flight?: Array<{name?: string}>}|null} [detail] pi/detail.
 * @property {unknown[]} [subagents] A flat HUD observation may carry subagents directly.
 * @property {string} [tool]
 * @property {string} [repo_name]
 * @property {string} [window_label]
 * @property {string} [title]
 * @property {string} [message]
 * @property {string} [kind]
 * @property {boolean} [stale]
 * @property {{complete?: boolean|null, rem_claimed_steps?: number, project?: string, done_phases?: number,
 * total_phases?: number, active?: object|null, done_steps?: number, rem_done_steps?: number,
 * rem_total_steps?: number}|null} [plan] Projected vectl/plan.
 */

/** @param {string} hostId @param {string} blockId @returns {string} */
export function panelKey(hostId, blockId) {
  return JSON.stringify([hostId, blockId]);
}

/** Fill the completion flag at legacy OSC ingress, not on already-projected snapshots.
 * @template {Panel['plan']} T @param {T} plan */
export function normalizePlan(plan) {
  return !plan || typeof plan.complete === 'boolean' ? plan :
    { ...plan, complete: plan.total_phases > 0 && plan.done_phases === plan.total_phases && !plan.active };
}

/** @param {Panel} panel @returns {PanelState} */
export function effectivePanelState(panel) {
  const { state, age_sec, meta, plan } = panel;
  if (state === 'blocked' || state === 'error' || state === 'working') return state;
  if (meta && personaRoleClass(meta.persona) === 'orchestrator' && subagentCount(panel) === 0 && meta.rem === 0 &&
    plan?.complete === false && Number.isSafeInteger(plan.rem_claimed_steps) && plan.rem_claimed_steps > 0) {
    return 'unattended';
  }
  return state === 'done' && typeof age_sec === 'number' && age_sec >= 0 && age_sec < DONE_WINDOW_SEC ? 'done' : 'idle';
}

const count = (value) => Number.isSafeInteger(value) && value > 0 ? value : 0;
const length = (list) => Array.isArray(list) ? list.length : 0;
/** @param {Panel} panel */
export const subagentCount = (panel) => Math.max(count(panel.meta?.sub), length(panel.detail?.subagents), length(panel.subagents));

/** @typedef {PanelState|'sub_wait'|'rem_wait'} DisplayState */
/** @param {Panel} panel @param {PanelState} state @param {number} subagents @param {number} reminders @returns {DisplayState} */
function displayPanelState(panel, state, subagents, reminders) {
  if (state === 'blocked' || state === 'error' || state === 'unattended') return state;
  if (state === 'working') {
    const inFlight = panel.detail?.in_flight;
    const tool = panel.meta?.tool ?? panel.tool ?? (Array.isArray(inFlight) ? inFlight[0]?.name : undefined);
    const activeTool = typeof tool === 'string' ? tool.trim() : '';
    return activeTool === 'larva_subagent_wait' || activeTool === 'larva_subagent_select' ||
      (subagents > 0 && !activeTool) ? 'sub_wait' : state;
  }
  if (subagents > 0) return 'sub_wait';
  const role = personaRoleClass(panel.meta?.persona);
  // An advisor's review remains done until its normal expiry, even with reminders.
  if (reminders > 0 && (role === 'orchestrator' || (role !== 'advisor' && panel.state === 'done'))) return 'rem_wait';
  return state;
}

function pulseLabel(...values) {
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const text = value.replace(/[\x00-\x1f\x7f-\x9f]+/g, ' ').trim();
    if (text) return text.length > 100 ? `${text.slice(0, 99)}…` : text;
  }
  return '';
}

const LIFETIME = '[]';
const validSteps = (n) => Number.isSafeInteger(n) && n >= 0;
const legacyScope = (plan) => JSON.stringify({ done: plan.done_phases, total: plan.rem_total_steps });
const sharedPlanKey = ({ host_id, cwd, plan }) => plan?.project && typeof cwd === 'string' && cwd.length > 0
  ? JSON.stringify([host_id, cwd, plan.project]) : null;

/** @param {Panel['plan']} before @param {Panel['plan']} after */
function stepRange(before, after) {
  if (!before || !after || before.project !== after.project) return null;
  if (validSteps(before.done_steps) && validSteps(after.done_steps)) return { scope: LIFETIME, from: before.done_steps, to: after.done_steps };
  // Old bridges only report remaining-phase totals, which reset on phase changes.
  const scope = legacyScope(after);
  if (legacyScope(before) !== scope || !validSteps(before.rem_done_steps) || !validSteps(after.rem_done_steps)) return null;
  return { scope, from: before.rem_done_steps, to: after.rem_done_steps };
}

function planProgress(previous, current) {
  const plans = new Map();
  const retained = new Map();
  for (const panel of current) {
    const shared = sharedPlanKey(panel);
    if (panel.stale) {
      if (shared) {
        const counters = retained.get(shared) ?? new Map();
        retained.set(shared, counters);
        for (const [scope, steps] of [[LIFETIME, panel.plan.done_steps], [legacyScope(panel.plan), panel.plan.rem_done_steps]]) {
          if (validSteps(steps)) counters.set(scope, Math.max(counters.get(scope) ?? 0, steps));
        }
      }
      continue;
    }
    const key = panelKey(panel.host_id, panel.block_id);
    const before = previous.get(key);
    if (!before || before.session_id !== panel.session_id || before.cwd !== panel.cwd) continue;
    const range = stepRange(before.plan, panel.plan);
    if (!range) continue;
    const id = shared ?? key;
    const plan = plans.get(id) ?? new Map();
    plans.set(id, plan);
    const { scope, from, to } = range;
    const progress = plan.get(scope);
    if (!progress) plan.set(scope, { key, scope, from, to });
    else {
      // The most advanced observation on each side is the shared plan baseline.
      progress.from = Math.max(progress.from, from);
      if (to > progress.to) Object.assign(progress, { key, to });
    }
  }
  const changes = new Map();
  for (const [id, plan] of plans) {
    // Prefer Vectl's lifetime counter when available, never add legacy deltas to it.
    const progress = plan.get(LIFETIME) ?? (plan.size === 1 ? plan.values().next().value : null);
    if (!progress) continue;
    const baseline = Math.max(progress.from, retained.get(id)?.get(progress.scope) ?? 0);
    if (progress.to > baseline) changes.set(progress.key, progress.to - baseline);
  }
  return changes;
}

/**
 * @typedef {'joined'|'left'|'started_working'|'blocked'|'finished'|'error'|'state_changed'|'vectl_progress'|'subagents_spawned'} EventKind
 * @typedef {{panel_key: string, ts: number, from: PanelState|null, to: PanelState|null, kind?: EventKind,
 * actor?: string, action?: string, reason?: string|null, text?: string}} DeltaEvent
 */

/**
 * Pure bounded event ring, oldest first. Use comparable full inventories for
 * additions/removals (null endpoint). Stale current panels only contribute their
 * last admitted plan baselines. Progress events keep both state endpoints.
 * @param {Panel[]} previousPanels
 * @param {Panel[]} currentPanels
 * @param {DeltaEvent[]} events Previous event ring.
 * @param {number} atMs Observation time in milliseconds.
 * @returns {DeltaEvent[]}
 */
export function deltaEvents(previousPanels, currentPanels, events, atMs) {
  const ring = [...events];
  const previous = new Map(previousPanels.map((panel) => [panelKey(panel.host_id, panel.block_id), panel]));
  const progress = planProgress(previous, currentPanels);
  /** @param {string} key @param {PanelState|null} from @param {PanelState|null} to @param {Panel} panel
   * @param {EventKind} kind @param {string} action @param {string|null} [reason] */
  function record(key, from, to, panel, kind, action, reason = null) {
    const actor = pulseLabel(panel.repo_name, panel.window_label, panel.title, panel.meta?.persona, 'Agent');
    const text = `${actor} ${action}${reason === null ? '' : `: ${reason}`}`;
    ring.push({ kind, panel_key: key, ts: atMs, from, to, actor, action, reason, text });
  }
  for (const panel of currentPanels) {
    const key = panelKey(panel.host_id, panel.block_id);
    const before = previous.get(key);
    previous.delete(key);
    if (panel.stale) continue;
    const to = effectivePanelState(panel);
    if (!before) {
      record(key, null, to, panel, 'joined', 'joined');
      continue;
    }
    const from = effectivePanelState(before);
    if (from !== to) {
      if (to === 'working') record(key, from, to, panel, 'started_working', 'started working');
      else if (to === 'blocked') record(key, from, to, panel, 'blocked', 'blocked', pulseLabel(panel.message, panel.kind, 'needs input'));
      else if (to === 'done') record(key, from, to, panel, 'finished', 'finished', pulseLabel(panel.meta?.last, 'ready for review'));
      else if (to === 'error') record(key, from, to, panel, 'error', 'error', pulseLabel(panel.message, 'failed'));
      else record(key, from, to, panel, 'state_changed', `is ${to}`);
    }
    if (before.session_id !== panel.session_id) continue;
    const steps = progress.get(key);
    if (steps) record(key, from, to, panel, 'vectl_progress', `completed +${steps} Vectl step${steps === 1 ? '' : 's'}`);
    const spawned = subagentCount(panel) - subagentCount(before);
    if (spawned > 0) record(key, from, to, panel, 'subagents_spawned', `spawned ${spawned} subagent${spawned === 1 ? '' : 's'}`);
  }
  for (const [key, panel] of previous) record(key, effectivePanelState(panel), null, panel, 'left', 'left');
  // A local sampling await can let another host publish a later observation first.
  return ring.sort((a, b) => a.ts - b.ts).slice(-DELTA_EVENT_LIMIT);
}

/**
 * @typedef {{seq?: number, generated_at_ms?: number, bootstrapping?: boolean, stale?: boolean,
 * collector_mode?: string, frame_truncated?: boolean,
 * hosts?: Array<{host_id: string, complete_inventory?: boolean} & import('./host-sys.mjs').HostLoadInput>,
 * panels?: Panel[], cito?: ReturnType<typeof buildCitoModel>|null, events?: DeltaEvent[]}} FleetSnapshotInput
 * @typedef {ReturnType<typeof normalizeFleetSnapshot>} FleetSnapshot
 */

/**
 * Build a FleetSnapshot using only caller-supplied data and clock. Hosts and
 * panels preserve collector fields; effective_state and panel_key are derived,
 * never trusted from the incoming panel. Supply cito from buildCitoModel().
 * @param {FleetSnapshotInput} [input]
 */
export function normalizeFleetSnapshot({ seq = 0, generated_at_ms = 0, bootstrapping = false,
  stale = false, collector_mode = 'active', frame_truncated = false, hosts = [], panels = [],
  cito = null, events = [] } = {}) {
  const states = { working: 0, blocked: 0, error: 0, unattended: 0, done: 0, idle: 0 };
  const display_summary = { total_panels: panels.length, ...states, sub_wait: 0, rem_wait: 0 };
  const summary = { total_panels: panels.length, ...states, sub_wait: 0, subagents: 0, reminders: 0, hosts_total: hosts.length, hosts_reachable: 0,
    complete_inventory: hosts.length > 0 };
  const normalizedHosts = hosts.map((host) => {
    if (host.reachable === true) summary.hosts_reachable++;
    if (host.reachable !== true || host.complete_inventory !== true) summary.complete_inventory = false;
    return { ...host, load_level: classifyHostLoad(host, generated_at_ms) };
  });
  const activeByHost = new Map(hosts.filter((host) => host.reachable === true && !host.stale)
    .map((host) => [host.host_id, 0]));
  const normalizedPanels = assignAgentCallsigns(panels.map((panel) => {
    const effective_state = effectivePanelState(panel);
    const subagents = subagentCount(panel);
    const reminders = count(panel.meta?.rem);
    const display_state = displayPanelState(panel, effective_state, subagents, reminders);
    display_summary[display_state]++;
    // Keep legacy state buckets intact. sub_wait is an additional display counter.
    summary[effective_state]++;
    if (display_state === 'sub_wait') summary.sub_wait++;
    summary.subagents += subagents;
    summary.reminders += reminders;
    // Match the Active roster filter. Count each root agent once.
    if (display_state !== 'idle' && !panel.stale && panel.kind !== 'shell' && activeByHost.has(panel.host_id)) {
      activeByHost.set(panel.host_id, activeByHost.get(panel.host_id) + 1);
    }
    return { ...panel, panel_key: panelKey(panel.host_id, panel.block_id), effective_state, display_state };
  }));
  // Stable sorting preserves the configured host order for equal counts.
  const active = (host) => activeByHost.get(host.host_id) ?? 0;
  normalizedHosts.sort((a, b) => active(b) - active(a));
  for (const host of normalizedHosts) {
    host.active_agents = host.complete_inventory === true ? activeByHost.get(host.host_id) ?? null : null;
  }
  return { v: 1, seq, generated_at_ms, bootstrapping, stale, collector_mode, frame_truncated,
    summary, display_summary, hosts: normalizedHosts, panels: normalizedPanels, cito: cito ?? buildCitoModel(),
    events: events.slice(-DELTA_EVENT_LIMIT) };
}
