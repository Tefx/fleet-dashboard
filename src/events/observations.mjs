// Project the same panel identity, status summary and canonical checkout as the MCP.
import { projects } from '../../web/board.mjs';
import { clipUtf8 } from '../core/c7-redact.mjs';
import { planKey, phaseHorizon, reportedPhases } from '../core/plan-history.mjs';
import { sessionStatus } from '../mcp/tools.mjs';

const label = (value, bytes = 512) => typeof value === 'string' ? clipUtf8(value, bytes) : null;
const identity = panel => JSON.stringify([panel.panel_key, panel.session_id]);
const piSession = panel => panel.meta?.sid_truncated ? null : panel.meta?.sid ?? null;
const panelInfo = panel => ({
  host_id: label(panel.host_id), panel_key: label(panel.panel_key, 1024), callsign: label(panel.callsign),
  project: label(panel.plan?.project || panel.repo_name),
});

export function planGroups(panels) {
  return projects(panels, { planKey, phaseHorizon }, panel => panel.plan.recent_phases ?? []);
}

function planTransition(row, previous, ts, emit) {
  const { plan, panel, key } = row;
  const reporter = identity(panel);
  const sameReporter = previous?.reporter === reporter;
  const accepted = new Map(previous?.phases);
  const prior = new Map(previous?.observed);
  const observed = new Map();
  const fields = () => ({ ...panelInfo(panel), plan_key: label(key, 2048) });
  let namedCompletions = 0;
  let unidentified = previous?.unidentified ?? 0;
  for (const [id, phase] of reportedPhases(plan)) {
    const done = phase.status === 'done' || phase.status === 'completed';
    observed.set(id, done);
    if (done && accepted.get(id) === false) {
      if (unidentified && (!sameReporter || !prior.has(id))) {
        // A previously unseen completion is now identified by a later trail.
        unidentified--;
      } else {
        namedCompletions++;
        const oldName = previous?.activeName?.[0] === id ? previous.activeName[1] : null;
        emit('plan.phase_completed', ts, { ...fields(), phase_id: label(id),
          phase_name: label(phase.name || oldName), completed_count: 1 });
      }
    }
    // A lagging replacement reporter cannot rearm a completed transition. A
    // later explicit reopen from the same reporter can, even after a restart.
    if (done || !accepted.get(id) || (sameReporter && prior.get(id) === true)) accepted.set(id, done);
  }
  // OSC bounds the phase trail. The counter can prove a completion even when
  // neither the new frame nor the earlier one identifies the finished phase.
  const count = Number.isSafeInteger(plan.done_phases) ? plan.done_phases : null;
  const previousCount = previous?.count;
  if (count !== null && Number.isInteger(previousCount) && count > previousCount + namedCompletions) {
    const missing = count - previousCount - namedCompletions;
    unidentified += missing;
    emit('plan.phase_completed', ts, {
      ...fields(), phase_id: null, phase_name: null, completed_count: missing,
    });
  }
  const observedComplete = typeof plan.complete === 'boolean' ? plan.complete : null;
  if (observedComplete === true && previous?.complete === false) emit('plan.completed', ts, fields());
  const reopen = sameReporter && previous?.observedComplete === true && observedComplete === false;
  const complete = previous?.complete === true && !reopen ? true : (observedComplete ?? previous?.complete ?? null);
  // Keep the accepted counter across a reporter handoff until a same-reporter
  // observation explicitly decreases it (a plan can be reopened or edited).
  let acceptedCount = count ?? previousCount ?? null;
  if (Number.isInteger(previousCount) && count !== null && count < previousCount &&
      !(sameReporter && previous.observedCount > count)) acceptedCount = previousCount;
  return { reporter, complete, observedComplete, unidentified, phases: [...accepted], observed: [...observed],
    count: acceptedCount, observedCount: count, activeName: plan.active ? [plan.active.id, label(plan.active.name)] : null };
}

export function inventoryState(previous, panels, groups, ts, enabled, completeInventory) {
  const events = [];
  const emit = (type, ts_ms, data) => { if (previous && enabled.has(type)) events.push({ type, ts_ms, data }); };
  const oldPanels = new Map(previous?.panels);
  const oldPlans = new Map(previous?.plans);
  const nextPanels = new Map(completeInventory ? [] : oldPanels);
  const nextPlans = new Map(completeInventory ? [] : oldPlans);
  for (const panel of panels) {
    if (!panel.panel_key || panel.kind === 'shell') continue;
    const key = identity(panel);
    const old = oldPanels.get(key);
    if (panel.stale || !panel.display_state) {
      if (old) nextPanels.set(key, old);
      continue;
    }
    const state = panel.display_state;
    const sid = piSession(panel);
    const replaced = Boolean(sid && old?.sid && sid !== old.sid);
    if ((old || previous?.initialized) && (replaced || state !== old?.state) && (state === 'blocked' || state === 'error')) {
      emit('agent.' + state, ts, { ...panelInfo(panel), state, ...sessionStatus(panel) });
    }
    nextPanels.set(key, { sid: sid || old?.sid || null, state: state === 'blocked' || state === 'error' ? state : 'other' });
  }
  for (const row of groups) {
    const previousPlan = oldPlans.get(row.key);
    if (!row.panel.stale) nextPlans.set(row.key, planTransition(row, previousPlan, ts, emit));
    else if (previousPlan) nextPlans.set(row.key, previousPlan);
  }
  return { state: { initialized: completeInventory || Boolean(previous?.initialized), panels: [...nextPanels], plans: [...nextPlans] }, events };
}

export function reachabilityState(previous, host, reachable, ts, threshold, enabled) {
  let state = previous || { offline: false };
  const events = [];
  const emit = (type, fields) => {
    if (enabled.has(type)) events.push({ type, ts_ms: ts, data: { host_id: host, ...fields } });
  };
  if (reachable === true) {
    if (state.offline) emit('host.reachable', { unreachable_since_ms: state.since_ms, duration_ms: Math.max(0, ts - state.since_ms) });
    state = { offline: false };
  } else if (!state.offline && reachable === false) {
    if (Number.isFinite(state.last_ms) && ts === state.last_ms) return { state, events };
    const contiguous = ts > state.last_ms && ts - state.last_ms <= threshold.maxGapMs;
    const since_ms = contiguous ? state.since_ms : ts;
    if (contiguous && ts - since_ms >= threshold.durationMs) {
      state = { offline: true, since_ms };
      emit('host.unreachable', { unreachable_since_ms: since_ms, duration_ms: ts - since_ms });
    } else state = { offline: false, since_ms, last_ms: ts };
  } else if (!state.offline) state = { offline: false };
  return { state, events };
}

export function temperatureState(previous, host, samples, threshold, enabled) {
  const events = [];
  let state = { ...previous };
  for (const sample of samples) {
    const ts = sample.ts_ms;
    if (!Number.isSafeInteger(ts) || ts <= state.last_ms) continue;
    const celsius = sample.collection_ok === true ? sample.values?.cpu_temp_c : null;
    const since = state.since_ms;
    const contiguous = Number.isFinite(since) && ts - state.last_ms <= threshold.maxGapMs;
    state.last_ms = ts;
    if (state.hot) {
      if (!Number.isFinite(celsius) || celsius > threshold.recoverC) continue;
      state.hot = false;
      state.since_ms = null;
      if (enabled.has('host.temperature_recovered')) events.push({ type: 'host.temperature_recovered', ts_ms: ts,
        data: { host_id: host, cpu_temp_c: celsius, threshold_c: threshold.recoverC, hot_since_ms: since } });
    } else if (Number.isFinite(celsius) && celsius >= threshold.highC) {
      state.since_ms = contiguous ? since : ts;
      if (contiguous && ts - since >= threshold.durationMs) {
        state.hot = true;
        if (enabled.has('host.high_temperature')) events.push({ type: 'host.high_temperature', ts_ms: ts,
          data: { host_id: host, cpu_temp_c: celsius, threshold_c: threshold.highC,
            hot_since_ms: since, duration_ms: ts - since } });
      }
    } else state.since_ms = null;
  }
  return { state, events };
}
