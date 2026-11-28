const CAROUSEL_MS = 12000;
const PREEMPT_MS = 10000;
const PIN_MS = 90000;
const DIM_MS = 600000;
const SHIFT_MS = 180000;
const shifts = [[0, 0], [2, -2], [-2, 2], [2, 2], [-2, -2]];

export function isUrgentState(state) {
  return state === 'blocked' || state === 'error' || state === 'unattended';
}

export function createFocusState(now) {
  return { mode: 'auto_carousel', panelKey: null, advanceAt: now + CAROUSEL_MS,
    origin: now, idleSince: null };
}

export function isBackKey({ key, keyCode }) {
  return key === 'Escape' || key === 'Backspace' || keyCode === 10009;
}

function fullyIdle(snapshot, connected) {
  return connected && snapshot?.bootstrapping === false && snapshot.stale === false &&
    snapshot.hosts.length > 0 && snapshot.hosts.every((host) => host.reachable === true) &&
    snapshot.summary.complete_inventory === true && snapshot.summary.working === 0 &&
    Object.entries(snapshot.summary).every(([state, count]) => !isUrgentState(state) || count === 0) &&
    snapshot.cito.unread_count === 0;
}

function auto(state, active, urgent, now) {
  const mode = urgent.length ? 'auto_preempt' : 'auto_carousel';
  const interval = urgent.length ? PREEMPT_MS : CAROUSEL_MS;
  const candidates = urgent.length ? urgent : active;
  if (!candidates.length) return { mode, panelKey: null, advanceAt: Infinity };
  const i = candidates.indexOf(state.panelKey);
  const changed = state.mode !== mode;
  if (changed || i < 0 || now >= state.advanceAt) {
    const next = i < 0 ? 0 : changed ? i : (i + 1) % candidates.length;
    return { mode, panelKey: candidates[next] ?? null, advanceAt: now + interval };
  }
  return { mode, panelKey: state.panelKey, advanceAt: state.advanceAt };
}

/** Reduce one observation or input. Input locks the previously rendered key, not the incoming inventory. */
export function updateFocus(state, { now, snapshot, sseConnected, action }) {
  const panels = snapshot?.panels ?? [];
  const active = [];
  const urgent = [];
  for (const panel of panels) {
    if (panel.effective_state !== 'idle') active.push(panel.panel_key);
    if (isUrgentState(panel.effective_state)) urgent.push(panel.panel_key);
  }
  const pinned = state.mode === 'user_pinned';
  let selection;
  switch (action?.type) {
    case 'back':
      if (pinned) selection = auto(state, active, urgent, now);
      break;
    case 'activity':
      if (!pinned) selection = { mode: state.mode, panelKey: state.panelKey, advanceAt: state.advanceAt };
      break;
    case 'pause':
    case 'pin':
    case 'select': {
      const paused = action.type === 'pause' ? !state.paused : pinned && state.paused;
      selection = { mode: 'user_pinned', paused,
        panelKey: action.type === 'select' && pinned ? action.panelKey : state.panelKey,
        releaseAt: paused ? Infinity : now + PIN_MS };
      break;
    }
  }
  selection = selection ?? (pinned && now < state.releaseAt ?
    { mode: state.mode, panelKey: state.panelKey, paused: state.paused,
      releaseAt: action ? (state.paused ? Infinity : now + PIN_MS) : state.releaseAt } :
    auto(state, active, urgent, now));
  const idleSince = fullyIdle(snapshot, sseConnected) ? (action ? now : state.idleSince ?? now) : null;
  const dim = idleSince !== null && now - idleSince >= DIM_MS;
  const shiftIndex = Math.floor((now - state.origin) / SHIFT_MS);
  const nextAt = Math.min(selection.releaseAt ?? selection.advanceAt,
    dim || idleSince === null ? Infinity : idleSince + DIM_MS, state.origin + (shiftIndex + 1) * SHIFT_MS);
  return { state: { ...selection, origin: state.origin, idleSince },
    handled: action?.type === 'back' && pinned, dim, nextAt,
    shift: shifts[shiftIndex % shifts.length],
    backgroundUrgent: selection.mode === 'user_pinned' ? urgent.filter((key) => key !== selection.panelKey).length : 0 };
}
