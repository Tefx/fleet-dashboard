import { buildCitoModel } from './cito-model.mjs';
import { classifyHostLoad } from './host-sys.mjs';
import { assignAgentCallsigns } from './persona.mjs';

export const DELTA_EVENT_LIMIT = 120;
const DONE_WINDOW_SEC = 300;

/** @typedef {'blocked'|'error'|'unattended'|'working'|'done'|'idle'} PanelState */
/**
 * @typedef {object} Panel
 * @property {string} host_id
 * @property {string} block_id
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
 * @property {{complete: boolean, rem_claimed_steps: number, project?: string, done_phases?: number,
 * done_steps?: number, rem_done_steps?: number, rem_total_steps?: number}|null} [plan] Projected vectl/plan.
 */

/** @param {string} hostId @param {string} blockId @returns {string} */
export function panelKey(hostId, blockId) {
  return JSON.stringify([hostId, blockId]);
}

/** @param {string|null|undefined} persona */
const isOrchestrator = (persona) => typeof persona === 'string' && persona.toLowerCase().includes('orchestrator');

/** @param {Panel} panel @returns {PanelState} */
export function effectivePanelState({ state, age_sec, meta, plan }) {
  if (state === 'blocked' || state === 'error' || state === 'working') return state;
  if (meta && isOrchestrator(meta.persona) && meta.sub === 0 && meta.rem === 0 &&
    plan?.complete === false && Number.isSafeInteger(plan.rem_claimed_steps) && plan.rem_claimed_steps > 0) {
    return 'unattended';
  }
  return state === 'done' && typeof age_sec === 'number' && age_sec >= 0 && age_sec < DONE_WINDOW_SEC ? 'done' : 'idle';
}

const count = (value) => Number.isSafeInteger(value) && value > 0 ? value : 0;
const length = (list) => Array.isArray(list) ? list.length : 0;
const subagentCount = (panel) => Math.max(count(panel.meta?.sub), length(panel.detail?.subagents), length(panel.subagents));

/** @typedef {PanelState|'sub_wait'|'rem_wait'} DisplayState */
/** @param {Panel} panel @param {PanelState} state @param {number} subagents @param {number} reminders @returns {DisplayState} */
function displayPanelState(panel, state, subagents, reminders) {
  if (state === 'blocked' || state === 'error' || state === 'unattended') return state;
  if (state === 'working') {
    const inFlight = panel.detail?.in_flight;
    const tool = panel.meta?.tool ?? panel.tool ?? (Array.isArray(inFlight) ? inFlight[0]?.name : undefined);
    const activeTool = typeof tool === 'string' ? tool.trim() : '';
    return activeTool === 'larva_subagent_wait' || (subagents > 0 && !activeTool) ? 'sub_wait' : state;
  }
  if (subagents > 0) return 'sub_wait';
  if (reminders > 0 && (isOrchestrator(panel.meta?.persona) || panel.state === 'done')) return 'rem_wait';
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

/** @param {Panel['plan']} before @param {Panel['plan']} after */
function completedSteps(before, after) {
  if (!before || !after || before.project !== after.project) return 0;
  const valid = (n) => Number.isSafeInteger(n) && n >= 0;
  if (valid(before.done_steps) && valid(after.done_steps)) return after.done_steps - before.done_steps;
  // Old bridges only report remaining-phase totals, which reset on phase changes.
  if (before.done_phases !== after.done_phases || before.rem_total_steps !== after.rem_total_steps) return 0;
  return valid(before.rem_done_steps) && valid(after.rem_done_steps) ? after.rem_done_steps - before.rem_done_steps : 0;
}

/**
 * @typedef {'joined'|'left'|'started_working'|'blocked'|'finished'|'error'|'state_changed'|'vectl_progress'|'subagents_spawned'} EventKind
 * @typedef {{panel_key: string, ts: number, from: PanelState|null, to: PanelState|null, kind?: EventKind, text?: string}} DeltaEvent
 */

/**
 * Pure bounded event ring, oldest first. Use comparable full inventories for
 * additions/removals (null endpoint); do not treat partial polls as removals.
 * Progress events also carry effective-state endpoints, even when equal.
 * @param {Panel[]} previousPanels
 * @param {Panel[]} currentPanels
 * @param {DeltaEvent[]} events Previous event ring.
 * @param {number} atMs Observation time in milliseconds.
 * @returns {DeltaEvent[]}
 */
export function deltaEvents(previousPanels, currentPanels, events, atMs) {
  const ring = events.slice(-DELTA_EVENT_LIMIT);
  const previous = new Map(previousPanels.map((panel) => [panelKey(panel.host_id, panel.block_id), panel]));
  /** @param {string} key @param {PanelState|null} from @param {PanelState|null} to @param {Panel} panel
   * @param {EventKind} kind @param {string} action */
  function record(key, from, to, panel, kind, action) {
    if (ring.length === DELTA_EVENT_LIMIT) ring.shift();
    const name = pulseLabel(panel.repo_name, panel.window_label, panel.title, panel.meta?.persona, 'Agent');
    ring.push({ kind, panel_key: key, ts: atMs, from, to, text: `${name} ${action}` });
  }
  for (const panel of currentPanels) {
    const key = panelKey(panel.host_id, panel.block_id);
    const before = previous.get(key);
    previous.delete(key);
    const to = effectivePanelState(panel);
    if (!before) {
      record(key, null, to, panel, 'joined', 'joined');
      continue;
    }
    const from = effectivePanelState(before);
    if (from !== to) {
      if (to === 'working') record(key, from, to, panel, 'started_working', 'started working');
      else if (to === 'blocked') record(key, from, to, panel, 'blocked', `blocked: ${pulseLabel(panel.message, panel.kind, 'needs input')}`);
      else if (to === 'done') record(key, from, to, panel, 'finished', `finished: ${pulseLabel(panel.meta?.last, 'ready for review')}`);
      else if (to === 'error') record(key, from, to, panel, 'error', `error: ${pulseLabel(panel.message, 'failed')}`);
      else record(key, from, to, panel, 'state_changed', `is ${to}`);
    }
    const steps = completedSteps(before.plan, panel.plan);
    if (steps > 0) record(key, from, to, panel, 'vectl_progress', `completed +${steps} Vectl step${steps === 1 ? '' : 's'}`);
    const spawned = subagentCount(panel) - subagentCount(before);
    if (spawned > 0) record(key, from, to, panel, 'subagents_spawned', `spawned ${spawned} subagent${spawned === 1 ? '' : 's'}`);
  }
  for (const [key, panel] of previous) record(key, effectivePanelState(panel), null, panel, 'left', 'left');
  return ring;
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
  const summary = { total_panels: panels.length, working: 0, sub_wait: 0, blocked: 0, error: 0,
    unattended: 0, done: 0, idle: 0, subagents: 0, reminders: 0, hosts_total: hosts.length, hosts_reachable: 0,
    complete_inventory: hosts.length > 0 };
  const normalizedHosts = hosts.map((host) => {
    if (host.reachable === true) summary.hosts_reachable++;
    if (host.reachable !== true || host.complete_inventory !== true) summary.complete_inventory = false;
    return { ...host, load_level: classifyHostLoad(host, generated_at_ms) };
  });
  const normalizedPanels = assignAgentCallsigns(panels.map((panel) => {
    const effective_state = effectivePanelState(panel);
    const subagents = subagentCount(panel);
    const reminders = count(panel.meta?.rem);
    const display_state = displayPanelState(panel, effective_state, subagents, reminders);
    // Keep legacy state buckets intact. sub_wait is an additional display counter.
    summary[effective_state]++;
    if (display_state === 'sub_wait') summary.sub_wait++;
    summary.subagents += subagents;
    summary.reminders += reminders;
    return { ...panel, panel_key: panelKey(panel.host_id, panel.block_id), effective_state, display_state };
  }));
  return { v: 1, seq, generated_at_ms, bootstrapping, stale, collector_mode, frame_truncated,
    summary, hosts: normalizedHosts, panels: normalizedPanels, cito: cito ?? buildCitoModel(),
    events: events.slice(-DELTA_EVENT_LIMIT) };
}
