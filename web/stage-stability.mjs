const clock = () => performance.now();
const identity = p => p ? JSON.stringify([p.panel_key, p.session_id, p.meta?.sid]) : '';
const rawState = p => p.display_state || p.effective_state || p.state || 'idle';
const activeStates = ['working', 'sub_wait'];
const launchTool = 'larva_subagent';
const waitTools = ['larva_subagent_wait', 'larva_subagent_select'];
const defaultDelays = { wait: 3000, work: 1000, thinking: 1200, dispatch: 3000, idle: 15000 };
const hasLaunch = calls => Array.isArray(calls) && calls.some(call => call?.name === launchTool);

function crewCount(p, previous) {
  const count = Math.max(p.detail?.subagents?.length || 0, p.subagents?.length || 0,
    Number.isSafeInteger(p.meta?.sub) ? p.meta.sub : 0);
  // A reduced frame can lose the roster without the child processes changing.
  return p.detail_omitted ? Math.max(count, previous || 0) : count;
}

function mergeOrder(retained, preferred) {
  if (!retained.length) return preferred;
  const existing = new Set(retained), incoming = new Map();
  let anchor = null;
  // Insert each new peer before its next established neighbor in the proposed
  // order. Established neighbors keep their order even if their priorities change.
  for (let i = preferred.length - 1; i >= 0; i--) {
    const member = preferred[i];
    if (existing.has(member)) anchor = member;
    else {
      if (!incoming.has(anchor)) incoming.set(anchor, []);
      incoming.get(anchor).push(member);
    }
  }
  return retained.flatMap(member => [...(incoming.get(member) || []).reverse(), member])
    .concat((incoming.get(null) || []).reverse());
}

// This state belongs to the stage only. Keep snapshot panels intact for
// telemetry, activity, search and actions that depend on their reported state.
export function createStageStability({ key = identity, state = rawState, now = clock, delays } = {}) {
  const timings = { ...defaultDelays, ...delays };
  const records = new Map();
  let nextAt = Infinity, orderScope, orders = new Map();

  function advance() {
    const at = now();
    let changed = false;
    nextAt = Infinity;
    function ready(deadline) {
      if (deadline <= at) return true;
      nextAt = Math.min(nextAt, deadline);
      return false;
    }
    for (const record of records.values()) {
      if (!record.present) continue;
      let visible = record.raw;
      if (!record.stale && activeStates.includes(record.raw)) {
        if (record.launching || !ready(record.dispatchUntil)) {
          visible = 'delegating';
        } else if (record.state === 'working' && record.raw === 'sub_wait') {
          if (!ready(record.rawSince + timings.wait)) visible = 'working';
        } else if (record.state === 'sub_wait' && record.raw === 'working' && !record.explicitWork) {
          if (!ready(record.rawSince + timings.work)) visible = 'sub_wait';
        }
      }
      let thinking = false;
      if (!record.stale && visible === 'working' && record.raw === 'working') {
        thinking = record.rawThinking;
        if (thinking !== record.thinking && (thinking || !record.explicitWork) &&
            !ready(record.thinkingSince + timings.thinking)) thinking = record.thinking;
      }
      const canRest = record.raw === 'idle' && !record.stale && ready(record.idleSince + timings.idle);
      if (record.state !== visible || record.thinking !== thinking || record.canRest !== canRest) changed = true;
      record.state = visible;
      record.thinking = thinking;
      record.canRest = canRest;
    }
    return changed;
  }

  function observe(panels, { retainMissing = false } = {}) {
    const at = now();
    const seen = new Set();
    for (const p of panels) {
      const id = key(p), raw = state(p), stale = Boolean(p.stale);
      const previous = records.get(id);
      const tool = p.meta?.tool || p.tool || p.detail?.in_flight?.[0]?.name || p.in_flight?.[0]?.name;
      const count = crewCount(p, previous?.count);
      const dispatchable = !stale && activeStates.includes(raw);
      const launching = dispatchable && (tool === launchTool || hasLaunch(p.detail?.in_flight) || hasLaunch(p.in_flight));
      const explicitWork = Boolean(tool && tool !== launchTool && !waitTools.includes(tool));
      const addedCrew = dispatchable && previous?.present && !previous.stale && !explicitWork && count > previous.count;
      let dispatchUntil = dispatchable ? previous?.dispatchUntil ?? -Infinity : -Infinity;
      if (launching || addedCrew || (dispatchable && previous?.launching)) dispatchUntil = at + timings.dispatch;

      const thinking = p.thinking === true || p.detail?.thinking === true;
      const record = previous || {};
      const reinitialize = !previous || previous.stale !== stale;
      if (previous?.raw !== raw || reinitialize) {
        // Idle agents at initial load can occupy the tray immediately.
        record.idleSince = raw === 'idle' && previous && !previous.stale && previous.raw !== 'idle' ? at : -Infinity;
        record.rawSince = at;
      }
      if (previous?.rawThinking !== thinking || reinitialize) record.thinkingSince = at;
      if (reinitialize) {
        record.state = raw;
        record.thinking = false;
      }
      Object.assign(record, { present: true, raw, stale, rawThinking: thinking, count, launching, explicitWork, dispatchUntil });
      seen.add(id);
      records.set(id, record);
    }
    for (const [id, record] of records) {
      if (seen.has(id)) continue;
      if (retainMissing) record.present = false;
      else records.delete(id);
    }
    return advance();
  }

  function display(p) {
    const record = records.get(key(p));
    if (record?.present) return { state: record.state, thinking: record.thinking };
    return { state: state(p), thinking: !p.stale && p.thinking === true };
  }

  function shouldRest(p, eligible) {
    return Boolean(eligible && (records.get(key(p))?.canRest ?? true));
  }

  function order(groups, { scope, arrange } = {}) {
    if (scope !== orderScope) {
      orderScope = scope;
      orders = new Map();
    }
    const groupOf = new Map(), byId = new Map();
    let hasNewMember = false;
    for (const [, members, id] of groups) {
      const retained = new Set(orders.get(id));
      for (const panel of members) {
        const member = key(panel);
        groupOf.set(member, id);
        byId.set(member, panel);
        if (!retained.has(member)) hasNewMember = true;
      }
    }
    const suggested = new Map();
    if (hasNewMember && arrange) {
      for (const panel of arrange([...byId.values()])) {
        const member = key(panel), id = groupOf.get(member);
        if (!suggested.has(id)) suggested.set(id, []);
        suggested.get(id).push(member);
      }
    }
    for (const [id, members] of orders) {
      const retained = members.filter(member => groupOf.has(member) ? groupOf.get(member) === id : records.has(member));
      if (retained.length) orders.set(id, retained);
      else orders.delete(id);
    }
    return groups.map(([label, members, id, group]) => {
      const preferred = suggested.get(id) || members.map(key);
      const positions = mergeOrder(orders.get(id) || [], preferred);
      orders.set(id, positions);
      return [label, positions.map(member => byId.get(member)).filter(Boolean), id, group];
    });
  }

  return { observe, advance, deadline: () => nextAt, display, shouldRest, order };
}

// A change requested by counts must persist. An explicit change of scope
// (such as a layout setting or viewport breakpoint) takes effect immediately.
export function createLayoutHysteresis({ now = clock } = {}) {
  let current, scope, expires = Infinity;
  function choose(desired, { scope: nextScope, expandDelay = 15000, collapseDelay = 4000 } = {}) {
    if (current === undefined || scope !== nextScope) {
      current = desired;
      scope = nextScope;
      expires = Infinity;
    } else if (desired === current) {
      expires = Infinity;
    } else {
      const at = now();
      if (expires === Infinity) expires = at + (desired === 'scroll' ? expandDelay : collapseDelay);
      if (at >= expires) {
        current = desired;
        expires = Infinity;
      }
    }
    return current;
  }
  return { choose, deadline: () => expires };
}
