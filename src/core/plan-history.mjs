// Both the hub and its clients can observe phase transitions. Keep producer
// timestamps across reconnects. A completed phase in a first frame has no age.
const retention = 15 * 60000;
const rows = (value) => (Array.isArray(value) ? value.filter((row) => row && typeof row === 'object') : []);

export function planKey(panel) {
  if (!panel?.plan) return '';
  const project = panel.plan.project;
  return JSON.stringify(
    project && panel.cwd
      ? [panel.host_id, panel.cwd, project]
      : [panel.panel_key, panel.session_id, panel.meta?.sid, project || ''],
  );
}

const finished = (phase) => phase.status === 'done' || phase.status === 'completed';

// Partial progress alone cannot distinguish running work from a paused queue.
export function phaseInProgress(phase) {
  return !finished(phase) && (phase.status === 'in_progress' || phase.status === 'active' ||
    phase.status === 'claimed' || (Number.isSafeInteger(phase.claimed) && phase.claimed > 0));
}

export function phaseHorizon(plan) {
  const future = [], other = [], parallel = [];
  if (plan.complete) return { future, other, extra: 0 };
  const pipeline = rows(plan.pipeline);
  const seen = new Set();
  const active = plan.active?.id;
  let passed = false;
  for (const phase of pipeline) {
    if (!phase.id || seen.has(phase.id)) continue;
    seen.add(phase.id);
    if (finished(phase)) continue;
    if (phase.id === active) passed = true;
    else if (phaseInProgress(phase)) parallel.push(phase);
    else (passed ? future : other).push(phase);
  }
  // The OSC pipeline is a prefix. New producers retain overflow work, and
  // older ones sometimes expose its status only in the phase history.
  let outside = plan.active && !passed ? 1 : 0;
  for (const phase of [...rows(plan.parallel), ...rows(plan.phases)]) {
    if (!phase.id || phase.id === active || seen.has(phase.id) || !phaseInProgress(phase)) continue;
    seen.add(phase.id);
    parallel.push(phase);
    outside++;
  }
  // An omitted concurrent phase is already included in more_phases.
  // Legacy senders provide no breakdown of that aggregate.
  const parallelExtra = Number.isSafeInteger(plan.parallel_count)
    ? Math.max(0, plan.parallel_count - parallel.length) : 0;
  const extra = Math.max(0, (plan.more_phases || 0) - outside - parallelExtra);
  // A legacy prefix can stop at the lead. Its remaining-step counter still
  // proves work elsewhere, but cannot identify or count the running phases.
  const claimed = plan.active?.claimed;
  const otherClaims = extra && !parallel.length && plan.parallel_count == null &&
    Number.isSafeInteger(claimed) && claimed >= 0 && Number.isSafeInteger(plan.rem_claimed_steps) &&
    plan.rem_claimed_steps > claimed ? plan.rem_claimed_steps - claimed : 0;
  return {
    ...(parallel.length ? { parallel } : {}),
    ...(parallelExtra ? { parallelExtra } : {}),
    ...(otherClaims ? { otherClaims } : {}),
    future, other, extra,
  };
}

export function reportedPhases(plan) {
  const known = new Map();
  for (const phase of [...rows(plan.phases), ...rows(plan.parallel), ...rows(plan.pipeline), plan.active]) {
    if (phase?.id && phase.status) known.set(phase.id, phase);
  }
  return known;
}

export function createPlanHistory() {
  let prior = new Map();
  let last = -Infinity;
  // One bounded log per observed project, even with multiple reporting sessions.
  const logs = new Map();
  const clear = () => {
    prior.clear();
    last = -Infinity;
  };

  function observe(frame) {
    const now = frame?.generated_at_ms;
    if (
      !Number.isFinite(now) ||
      frame.bootstrapping ||
      frame.omitted_sections?.includes('inventory') ||
      (frame.collector_mode && frame.collector_mode !== 'active')
    ) {
      clear();
      return;
    }
    if (now < last) {
      clear();
      logs.clear();
    }
    const current = new Map();
    const projects = new Set();
    const unavailable = new Set(
      rows(frame.hosts)
        .filter((h) => h.stale || h.reachable === false)
        .map((h) => h.host_id),
    );
    for (const panel of rows(frame.panels)) {
      const key = planKey(panel);
      if (!key) continue;
      projects.add(key);
      const plan = panel.plan;
      const session = panel.session_id || panel.meta?.sid;
      const log = logs.get(key) || new Map();
      logs.set(key, log);
      for (const row of rows(plan.recent_phases)) {
        if (row.id && Number.isFinite(row.ts) && row.ts <= now && row.ts >= now - retention)
          log.set(row.id, row);
      }
      if (!session || panel.stale || !panel.panel_key || unavailable.has(panel.host_id)) continue;
      const id = JSON.stringify([key, panel.panel_key, session, panel.meta?.sid]);
      const previous = prior.get(id);
      const known = reportedPhases(plan);
      current.set(id, known);
      if (!previous || now <= last) continue;
      for (const [phaseId, next] of known) {
        const before = previous.get(phaseId);
        if (!before) continue;
        if (next.status !== 'done') {
          if (before.status === 'done') log.delete(phaseId);
          continue;
        }
        if (before.status === 'done' || log.has(phaseId)) continue;
        log.set(phaseId, {
          id: phaseId,
          name: next.name || before.name || '',
          ts: now,
          done: next.done ?? next.done_steps,
          total: next.total ?? next.total_steps,
        });
      }
    }
    for (const [key, log] of logs) {
      if (!projects.has(key)) {
        logs.delete(key);
        continue;
      }
      for (const [id, row] of log) if (row.ts < now - retention) log.delete(id);
      while (log.size > 64) log.delete(log.keys().next().value);
    }
    last = now;
    prior = current;
  }

  function recent(panel, now, minutes = 15) {
    const log = logs.get(planKey(panel));
    if (!log) return [];
    return Array.from(log.values())
      .filter((t) => t.ts <= now && t.ts >= now - minutes * 60000)
      .sort((a, b) => b.ts - a.ts);
  }

  function project(frame) {
    observe(frame);
    let changed = false;
    const panels = frame.panels.map((panel) => {
      if (!panel.plan) return panel;
      const completed = recent(panel, frame.generated_at_ms);
      if (!completed.length) return panel;
      changed = true;
      return { ...panel, plan: { ...panel.plan, recent_phases: completed } };
    });
    return changed ? { ...frame, panels } : frame;
  }
  return { observe, recent, clear, project };
}

export function planActivity(snapshot, panel, nowMs, minutes = 15) {
  const key = planKey(panel);
  if (!key) return [];
  const observers = new Set(
    rows(snapshot.panels)
      .filter((p) => planKey(p) === key)
      .map((p) => p.panel_key),
  );
  const events = [];
  for (const e of rows(snapshot.events).reverse()) {
    if (!Number.isFinite(e.ts)) continue;
    if (!observers.has(e.panel_key) || e.ts > nowMs || e.ts < nowMs - minutes * 60000) continue;
    if (e.kind === 'joined' || e.kind === 'left') observers.delete(e.panel_key);
    if (e.kind === 'vectl_progress') events.push(e);
  }
  return events.reverse();
}

export function progressCount(events) {
  return events.reduce((n, e) => n + Number(/\+(\d+)/.exec(e.action || '')?.[1] || 0), 0);
}
