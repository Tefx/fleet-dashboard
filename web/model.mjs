// Normalize sparse v1 projections without inventing measurements. Do not mutate
// the hub frame: it is also the source for recovery and history comparison.
const record = (value) => value && typeof value === 'object' && !Array.isArray(value);
const rows = (value) => (Array.isArray(value) ? value.filter(record) : []);
const value = (...candidates) => candidates.find(Number.isFinite);
const states = ['working', 'done', 'error', 'blocked', 'unattended', 'idle', 'sub_wait', 'rem_wait'];
const rank = ['blocked', 'error', 'unattended', 'working', 'sub_wait', 'rem_wait', 'done', 'idle'];

export function validSnapshot(frame) {
  return (
    frame?.v === 1 &&
    record(frame.summary) &&
    Array.isArray(frame.hosts) &&
    frame.hosts.every((h) => record(h) && typeof h.host_id === 'string') &&
    Array.isArray(frame.panels) &&
    frame.panels.every(
      (p) => record(p) && typeof p.panel_key === 'string' && typeof p.host_id === 'string',
    ) &&
    (frame.snapshot_rev === undefined ||
      (Number.isSafeInteger(frame.snapshot_rev) && frame.snapshot_rev >= 0))
  );
}

function normalizePhase(phase) {
  return {
    ...phase,
    done: value(phase.done, phase.done_steps),
    total: value(phase.total, phase.total_steps),
  };
}

function normalizePlan(plan) {
  if (!record(plan)) return null;
  const a = plan.active;
  const active = record(a)
    ? {
        ...normalizePhase(a),
        steps: rows(a.steps).map((s) => ({
          ...s,
          locked: s.locked === true || s.status === 'locked',
          depends_on: Array.isArray(s.depends_on) ? s.depends_on.filter((x) => typeof x === 'string') : [],
        })),
      }
    : null;
  return {
    ...plan,
    phases: rows(plan.phases).map(normalizePhase),
    pipeline: rows(plan.pipeline).map(normalizePhase),
    parallel: rows(plan.parallel).map(normalizePhase),
    parallel_count: Number.isSafeInteger(plan.parallel_count) && plan.parallel_count >= 0
      ? plan.parallel_count : undefined,
    active,
  };
}

export function projectSnapshot(frame, { persona, personas }) {
  let missingCallsign = false;
  const panels = frame.panels.map((p) => {
    const d = p.detail || {},
      m = p.meta || {},
      u = d.usage || {};
    const id = m.persona || p.persona || (p.kind === 'shell' ? 'shell' : 'agent');
    const state = p.display_state || p.effective_state || p.state;
    const session = p.session_label || p.session_id || p.window_label || '';
    const repo =
      p.repo_name || p.cwd?.split('/').filter(Boolean).pop() || p.window_label || session || p.host_id;
    const usage = {
      ...u,
      ctx_tok: value(u.ctx_tok, u.ctx),
      win_tok: value(u.win_tok, u.win),
      in_tok: value(u.in_tok, u.input),
      out_tok: value(u.out_tok, u.output),
      cache_tok: value(u.cache_tok, u.cacheRead),
    };
    const meta = {
      ...m,
      persona: id,
      branch: m.branch || d.git?.branch || '',
      rem: m.rem ?? 0,
      cost: value(m.cost, u.cost),
      ctx: value(m.ctx, usage.win_tok > 0 ? (100 * usage.ctx_tok) / usage.win_tok : null),
      cache: value(m.cache, u.cache),
    };
    const runs = rows(d.subagents ?? p.subagents).map((x) => ({ ...x }));
    personas.assignPortraitVariants(runs);
    const callsign = typeof p.callsign === 'string' && p.callsign.trim()
      ? p.callsign
      : p.kind === 'shell' ? p.block_label || p.title || 'Shell' : '';
    if (!callsign) missingCallsign = true;
    return {
      ...p,
      // On old frames, a generic top-level persona may coexist with a
      // more specific metadata role. Use the same role for its name and art.
      ...(p.persona && !callsign ? { persona: id } : {}),
      meta,
      repo_name: repo,
      session_label: session,
      plan: normalizePlan(p.plan),
      detail: {
        ...d,
        git: d.git || {},
        usage,
        subagents: runs,
        tools: rows(d.tools),
        in_flight: rows(d.in_flight),
      },
      detail_omitted: Boolean(p.detail_omitted || (!p.detail && frame.omitted_sections?.includes('detail'))),
      nunc: record(p.nunc) ? { ...p.nunc, slots: rows(p.nunc.slots) } : null,
      callsign,
      display_state: states.includes(state) ? state : 'idle',
      portraitId: personas.portraitId?.(p),
      roleClass: persona.personaRoleClass(id),
      stale: Boolean(
        p.stale || frame.hosts.some((h) => h.host_id === p.host_id && (h.stale || h.reachable === false)),
      ),
      message: p.message || m.tool || m.last || p.title || p.block_label || '',
    };
  });
  // Legacy frames can omit just some names. Reserve the others across the
  // entire inventory before sorting, filtering or joining Cito listeners.
  if (missingCallsign) persona.assignAgentCallsigns(panels, null, { preserveExisting: true });
  panels.sort(
    (a, b) =>
      rank.indexOf(a.display_state) - rank.indexOf(b.display_state) ||
      Number(b.roleClass === 'orchestrator') - Number(a.roleClass === 'orchestrator') ||
      Number(b.focused) - Number(a.focused) ||
      a.callsign.localeCompare(b.callsign),
  );
  personas.assignPortraitVariants(panels);
  const model = frame.cito || { source: 'disabled', unread_count: 0 };
  return {
    ...frame,
    panels,
    events: rows(frame.events),
    cito: {
      ...model,
      actors: rows(model.actors),
      routes: rows(model.routes),
      signals: rows(model.signals),
      panel_bindings: model.panel_bindings || {},
    },
  };
}

export function sessionKey(panel) {
  return panel ? JSON.stringify([panel.panel_key, panel.session_id, panel.meta?.sid]) : '';
}

export function preferredPlan(panels, key = '') {
  let best,
    score = -Infinity;
  for (const p of panels) {
    if (!p.plan || (key && p.projectKey !== key)) continue;
    const weight =
      (p.stale ? -100 : 0) +
      (p.plan.complete ? -10 : 0) +
      (p.plan.active ? 4 : 0) +
      (p.roleClass === 'orchestrator' ? 2 : 0) +
      Number(p.focused === true);
    if (weight > score) {
      best = p;
      score = weight;
    }
  }
  return best;
}
