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

export function isCitoUncertain(cito) {
  if (!cito) return false;
  if (['stale', 'degraded', 'offline'].includes(cito.lifecycle) ||
      ['stale', 'degraded', 'offline'].includes(cito.db_status)) return true;
  return cito.lifecycle !== 'running' && cito.source !== 'osc_only' && cito.source !== 'disabled';
}

function fullyIdle(snapshot, connected) {
  const cito = snapshot?.cito;
  return !isCitoUncertain(cito) && connected && snapshot?.bootstrapping === false && snapshot.stale === false &&
    snapshot.hosts.length > 0 && snapshot.hosts.every((host) => host.reachable === true) &&
    snapshot.summary.complete_inventory === true && snapshot.summary.working === 0 &&
    Object.entries(snapshot.summary).every(([state, count]) => !isUrgentState(state) || count === 0) &&
    (cito == null || cito.unread_count === 0);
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

/** Reduce one observation or input. Pin and Pause lock the previously rendered key. */
export function updateFocus(state, { now, snapshot, sseConnected, action, overlayOpen = false }) {
  const panels = snapshot?.panels ?? [];
  const active = [];
  const staleUrgent = [];
  const urgent = [];
  for (const panel of panels) {
    const display = panel.display_state ?? panel.effective_state;
    if (display === 'idle') continue;
    if (isUrgentState(display)) {
      if (panel.stale) {
        staleUrgent.push(panel.panel_key);
        continue;
      }
      urgent.push(panel.panel_key);
    }
    active.push(panel.panel_key);
  }
  const carousel = active.length ? active : staleUrgent;
  const pinned = state.mode === 'user_pinned';
  const handled = action?.type === 'back' && pinned && !overlayOpen;
  let selection;
  switch (action?.type) {
    case 'back':
      if (handled) selection = auto(state, carousel, urgent, now);
      break;
    case 'activity':
      if (!pinned) selection = { mode: state.mode, panelKey: state.panelKey, advanceAt: state.advanceAt };
      break;
    case 'pause':
    case 'pin':
    case 'select': {
      const paused = action.type === 'pause' ? !state.paused : pinned && state.paused;
      selection = { mode: 'user_pinned', paused,
        panelKey: action.type === 'select' ? action.panelKey : state.panelKey };
      break;
    }
  }
  selection = selection ?? (pinned && (state.paused || overlayOpen || now < state.releaseAt) ?
    { mode: state.mode, panelKey: state.panelKey, paused: state.paused } :
    auto(state, carousel, urgent, now));
  if (selection.mode === 'user_pinned') {
    // The frozen lease starts fresh when the last lock is gone.
    selection.releaseAt = selection.paused || overlayOpen ? Infinity :
      (action || state.releaseAt === Infinity ? now + PIN_MS : state.releaseAt);
  }
  const idleSince = fullyIdle(snapshot, sseConnected) ? (action ? now : state.idleSince ?? now) : null;
  const dim = idleSince !== null && now - idleSince >= DIM_MS;
  const shiftIndex = Math.floor((now - state.origin) / SHIFT_MS);
  const nextAt = Math.min(selection.releaseAt ?? selection.advanceAt,
    dim || idleSince === null ? Infinity : idleSince + DIM_MS, state.origin + (shiftIndex + 1) * SHIFT_MS);
  return { state: { ...selection, origin: state.origin, idleSince },
    handled, dim, nextAt,
    shift: shifts[shiftIndex % shifts.length],
    backgroundUrgent: selection.mode === 'user_pinned' ? urgent.filter((key) => key !== selection.panelKey).length : 0 };
}
