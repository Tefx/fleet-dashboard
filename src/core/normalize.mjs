import { buildCitoModel } from './cito-model.mjs';

export const DELTA_EVENT_LIMIT = 120;
const DONE_WINDOW_SEC = 300;

/** @typedef {'blocked'|'error'|'unattended'|'working'|'done'|'idle'} PanelState */
/**
 * @typedef {object} Panel
 * @property {string} host_id
 * @property {string} block_id
 * @property {string} [state] Raw state from the collector.
 * @property {number} [age_sec] Seconds since the raw state began.
 * @property {{persona?: string|null, sub?: number, rem?: number}|null} [meta] pi/meta
 * @property {{complete: boolean, rem_claimed_steps: number}|null} [plan] Projected vectl/plan.
 */

/** @param {string} hostId @param {string} blockId @returns {string} */
export function panelKey(hostId, blockId) {
  return JSON.stringify([hostId, blockId]);
}

/** @param {Panel} panel @returns {PanelState} */
export function effectivePanelState({ state, age_sec, meta, plan }) {
  if (state === 'blocked' || state === 'error' || state === 'working') return state;
  if (typeof meta?.persona === 'string' && meta.persona.toLowerCase().includes('orchestrator') &&
    meta.sub === 0 && meta.rem === 0 &&
    plan?.complete === false && Number.isSafeInteger(plan.rem_claimed_steps) && plan.rem_claimed_steps > 0) {
    return 'unattended';
  }
  return state === 'done' && typeof age_sec === 'number' && age_sec >= 0 && age_sec < DONE_WINDOW_SEC ? 'done' : 'idle';
}

/**
 * @typedef {{panel_key: string, ts: number, from: PanelState|null, to: PanelState|null}} DeltaEvent
 */

/**
 * Pure bounded event ring, oldest first. Use comparable full inventories for
 * additions/removals (null endpoint); do not treat partial polls as removals.
 * @param {Panel[]} previousPanels
 * @param {Panel[]} currentPanels
 * @param {DeltaEvent[]} events Previous event ring.
 * @param {number} atMs Observation time in milliseconds.
 * @returns {DeltaEvent[]}
 */
export function deltaEvents(previousPanels, currentPanels, events, atMs) {
  const ring = events.slice(-DELTA_EVENT_LIMIT);
  const previous = new Map(previousPanels.map((panel) => [panelKey(panel.host_id, panel.block_id), effectivePanelState(panel)]));
  function record(panel_key, from, to) {
    if (from === to) return;
    if (ring.length === DELTA_EVENT_LIMIT) ring.shift();
    ring.push({ panel_key, ts: atMs, from, to });
  }
  for (const panel of currentPanels) {
    const key = panelKey(panel.host_id, panel.block_id);
    record(key, previous.get(key) ?? null, effectivePanelState(panel));
    previous.delete(key);
  }
  for (const [key, from] of previous) record(key, from, null);
  return ring;
}

/**
 * @typedef {{seq?: number, generated_at_ms?: number, bootstrapping?: boolean, stale?: boolean,
 * collector_mode?: string, frame_truncated?: boolean,
 * hosts?: Array<{host_id: string, reachable?: boolean, complete_inventory?: boolean}>,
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
  const summary = { total_panels: panels.length, working: 0, blocked: 0, error: 0,
    unattended: 0, done: 0, idle: 0, hosts_total: hosts.length, hosts_reachable: 0,
    complete_inventory: hosts.length > 0 };
  for (const { reachable, complete_inventory } of hosts) {
    if (reachable === true) summary.hosts_reachable++;
    if (reachable !== true || complete_inventory !== true) summary.complete_inventory = false;
  }
  const normalizedPanels = panels.map((panel) => {
    const effective_state = effectivePanelState(panel);
    summary[effective_state]++;
    return { ...panel, panel_key: panelKey(panel.host_id, panel.block_id), effective_state };
  });
  return { v: 1, seq, generated_at_ms, bootstrapping, stale, collector_mode, frame_truncated,
    summary, hosts: [...hosts], panels: normalizedPanels, cito: cito ?? buildCitoModel(),
    events: events.slice(-DELTA_EVENT_LIMIT) };
}
