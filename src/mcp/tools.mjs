import { projectHostSensors } from '../core/host-sys.mjs';
import { phaseHorizon, planKey } from '../core/plan-history.mjs';
import { projects } from '../../web/board.mjs';

const textFilter = (description) => ({ type: 'string', minLength: 1, maxLength: 512, description });
const host = textFilter('Exact configured host ID.');
const project = textFilter('Case-insensitive substring of the reported project or repository name.');
const limit = { type: 'integer', minimum: 1, maximum: 100, default: 20, description: 'Maximum number of result rows.' };
const state = { type: 'string', enum: ['blocked', 'error', 'unattended', 'working', 'sub_wait', 'rem_wait', 'done', 'idle'],
  description: 'State shown by the dashboard. Use blocked for sessions waiting for user input.' };

function tool(name, description, properties) {
  return { name, description, inputSchema: { type: 'object', properties, additionalProperties: false },
    annotations: { readOnlyHint: true } };
}

export const fleetTools = [
  tool('fleet_hosts', 'Read reported temperatures in Celsius, measured fan RPM, and current load. Missing sensor keys indicate unavailable readings.', { host, limit }),
  tool('fleet_sessions', 'List Pi panels and their current display state, session IDs and project. One Rex session may contain several Pi panels.', {
    host, session: textFilter('Exact Pi session ID, Rex session ID, or panel key.'), state, project, limit,
  }),
  tool('fleet_plans', 'Read Vectl plan progress grouped by project checkout, including active and concurrent phase counts. The host filter selects reports from that host.', { host, project, limit }),
  tool('fleet_cito', 'Read the Fleet Cito observation, including unread counts, visible topology or recent signal previews. All reads leave signals untouched.', {
    view: { type: 'string', enum: ['summary', 'actors', 'routes', 'signals'], default: 'summary' },
    unread_only: { type: 'boolean', description: 'Only return routes or signals with unread activity.' }, limit,
  }),
];

function validate(definition, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new TypeError('Expected a tool argument object.');
  const { properties } = definition.inputSchema;
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(properties, key)) throw new TypeError('Unknown argument: ' + key);
    const field = properties[key];
    if (field.enum && !field.enum.includes(value)) throw new TypeError(key + ' must be one of: ' + field.enum.join(', '));
    if (field.type === 'integer' && (!Number.isInteger(value) || value < field.minimum || value > field.maximum)) {
      throw new TypeError(key + ' must be an integer from ' + field.minimum + ' to ' + field.maximum);
    }
    if (field.type === 'string' && (typeof value !== 'string' || !value.trim() || value.length > field.maxLength)) {
      throw new TypeError('Invalid string for ' + key);
    }
    if (field.type === 'boolean' && typeof value !== 'boolean') throw new TypeError(key + ' must be a boolean');
  }
}

function pick(row, keys) {
  return Object.fromEntries(keys.filter(key => row?.[key] !== undefined).map(key => [key, row[key]]));
}

function matchesProject(query, ...names) {
  return !query || names.some(name => name?.toLowerCase().includes(query.toLowerCase()));
}

function list(key, rows, max, projectRow) {
  return { total: rows.length, [key]: rows.slice(0, max).map(projectRow) };
}

function hosts(snapshot, args) {
  const rows = snapshot.hosts.filter(h => !args.host || h.host_id === args.host);
  return list('hosts', rows, args.limit, h => ({
    ...pick(h, ['host_id', 'reachable', 'complete_inventory', 'active_agents', 'eco', 'load_level']),
    sample_ts: h.sys?.ts ?? null, cpu_pct: h.sys?.cpu_pct ?? null, mem_pct: h.sys?.mem_pct ?? null,
    sensors: projectHostSensors(h.sys),
  }));
}

function sessions(snapshot, args) {
  const rows = snapshot.panels.filter(p =>
    (!args.host || p.host_id === args.host) &&
    (!args.session || [p.meta?.sid, p.session_id, p.panel_key].includes(args.session)) &&
    (!args.state || args.state === p.display_state) &&
    matchesProject(args.project, p.plan?.project, p.repo_name));
  return list('sessions', rows, args.limit, p => ({
    ...pick(p, ['host_id', 'panel_key', 'callsign', 'repo_name', 'title', 'effective_state', 'age_sec', 'stale']),
    pi_session_id: p.meta?.sid ?? null, rex_session_id: p.session_id ?? null,
    state: p.display_state, project: p.plan?.project ?? null,
    ...pick(p.meta, ['persona', 'blocked_kind']),
  }));
}

function phase(row) {
  return row ? { ...pick(row, ['id', 'name', 'status', 'claimed']), done: row.done ?? row.done_steps ?? null,
    total: row.total ?? row.total_steps ?? null } : null;
}

function plans(snapshot, args) {
  const panels = snapshot.panels.filter(p => !args.host || p.host_id === args.host);
  const groups = projects(panels, { planKey, phaseHorizon }, p => p.plan.recent_phases ?? []);
  const rows = groups.filter(row => matchesProject(args.project, row.name, row.panel.repo_name));
  return list('plans', rows, args.limit, ({ name, panel, plan, observers, parallel, parallelExtra }) => ({
    project: name, host_id: panel.host_id, checkout: panel.cwd ?? null, repo_name: panel.repo_name ?? null,
    panel_key: panel.panel_key, reporters: observers.length, stale: panel.stale === true,
    ...pick(plan, ['complete', 'done_phases', 'total_phases', 'done_steps', 'total_steps']),
    active: phase(plan.active), parallel: parallel.map(phase), additional_parallel: parallelExtra,
  }));
}

function cito(snapshot, args) {
  const data = snapshot.cito ?? {}, actors = data.actors ?? [], routes = data.routes ?? [], signals = data.signals ?? [];
  const { view = 'summary', unread_only = false } = args;
  if (unread_only && view !== 'routes' && view !== 'signals') throw new TypeError('unread_only requires view routes or signals');
  const summary = { ...pick(data, ['lifecycle', 'db_status', 'source', 'now_ms', 'topology_counts']),
    unread_count: data.unread_count ?? null, actor_count: actors.length, route_count: routes.length, signal_count: signals.length };
  if (view === 'summary') return summary;
  if (view === 'actors') return { ...summary, ...list(view, actors, args.limit, a => pick(a, ['id', 'label', 'kind', 'hub', 'rail', 'panel_key'])) };
  if (view === 'signals') return { ...summary, ...list(view, signals.filter(s => !unread_only || s.unread), args.limit,
    s => pick(s, ['id', 'hub', 'from_label', 'to_label', 'direction', 'ts', 'source', 'unread', 'acknowledged', 'text'])) };
  const labels = new Map(actors.map(a => [a.id, a.label]));
  return { ...summary, ...list(view, routes.filter(r => !unread_only || r.unread > 0), args.limit, r => ({
    ...pick(r, ['from', 'to', 'unread', 'bidirectional', 'recent']),
    from_label: labels.get(r.from) ?? null, to_label: labels.get(r.to) ?? null,
  })) };
}

const handlers = { fleet_hosts: hosts, fleet_sessions: sessions, fleet_plans: plans, fleet_cito: cito };

export function runFleetTool(name, args = {}, snapshot) {
  const definition = fleetTools.find(t => t.name === name);
  if (!definition) throw new TypeError('Unknown Fleet tool: ' + name);
  validate(definition, args);
  return {
    snapshot: { ...pick(snapshot, ['snapshot_rev', 'generated_at_ms', 'collector_mode', 'bootstrapping', 'stale', 'frame_truncated', 'omitted_sections']),
      complete_inventory: snapshot.summary?.complete_inventory ?? null },
    ...handlers[name](snapshot, { limit: limit.default, ...args }),
  };
}
