import { CITO_SIGNAL_LIMIT, citoSignalId } from '../core/cito-model.mjs';
import { projectHostSensors } from '../core/host-sys.mjs';
import { phaseHorizon, planKey } from '../core/plan-history.mjs';
import { projects } from '../../web/board.mjs';

const textFilter = (description) => ({ type: 'string', minLength: 1, maxLength: 512, description });
const host = textFilter('Exact configured host ID.');
const project = textFilter('Case-insensitive substring of the reported project or repository name.');
const limit = { type: 'integer', minimum: 1, maximum: 100, default: 20, description: 'Maximum number of result rows.' };
const offset = { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER,
  description: 'Zero-based position in the filtered list. Defaults to 0. Use the returned next_offset for the next page.' };
const state = { type: 'string', enum: ['blocked', 'error', 'unattended', 'working', 'sub_wait', 'rem_wait', 'done', 'idle'],
  description: 'State shown by the dashboard. Use blocked for sessions waiting for user input.' };

function tool(name, description, properties) {
  return { name, description, inputSchema: { type: 'object', properties, additionalProperties: false },
    annotations: { readOnlyHint: true } };
}

const time = { type: 'integer', minimum: 0, maximum: 9_223_372_036_854 };
export const historyTool = tool('fleet_host_history',
  'Read recorded hardware or aggregate Pi activity. Start with catalog to discover hosts, metrics and coverage. Summary returns extrema and timestamps. Buckets give time trends, samples page through observations, and at reads a point. Activity summary and buckets also report observed coverage, estimated time with anyone working, and cumulative agent work time. Use Unix milliseconds and start-inclusive, end-exclusive ranges.', {
    view: { type: 'string', enum: ['catalog', 'summary', 'buckets', 'samples', 'at'], default: 'catalog' },
    domain: { type: 'string', enum: ['host', 'activity'], default: 'host',
      description: 'host reads hardware. activity reads counts of online and working Pi panels.' },
    host: { ...host, maxLength: 256, description: 'Exact host ID. Omit for whole-fleet activity or to discover hosts in catalog.' },
    metrics: { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 1, uniqueItems: true,
      description: 'Metric keys from the catalog, such as cpu_temp_c, fan_rpm, agents_online or agents_working.' },
    start_ms: { ...time, description: 'Required by summary, buckets and samples.' },
    end_ms: { ...time, description: 'Exclusive upper bound for range queries.' },
    step_ms: { ...time, minimum: 1, description: 'Bucket width in milliseconds. Choose at most 720 buckets.' },
    at_ms: { ...time, description: 'Timestamp for the at view.' },
    max_age_ms: { ...time, description: 'Use 0 for a reading at exactly at_ms. A positive value permits earlier readings within this age.' },
    limit: { type: 'integer', minimum: 1, maximum: 1000, description: 'Page size for samples (default 100).' },
    cursor: { ...textFilter('Opaque next_cursor from a samples page with the same filters.'), maxLength: 4096 },
  });

export const fleetTools = [
  tool('fleet_hosts', 'Read reported temperatures in Celsius, measured fan RPM, and current load. Missing sensor keys indicate unavailable readings.', { host, limit, offset }),
  tool('fleet_sessions', 'List Pi panels and their current display state, session IDs and project. Blocked and error panels include status_summary when Pi reports a message. One Rex session may contain several Pi panels.', {
    host, session: textFilter('Exact Pi session ID, Rex session ID, or panel key.'), state, project, limit, offset,
  }),
  tool('fleet_plans', 'Read Vectl plan progress grouped by project checkout, including active and concurrent phase counts. The host filter matches any reporting host. Each result identifies the selected reporter in host_id.', { host, project, limit, offset }),
  tool('fleet_cito', 'Read Cito unread counts, visible topology or up to ' + CITO_SIGNAL_LIMIT + ' recent preview rows. In signals, signal_window describes the feed before filtering. text_truncated is true for Fleet clipping, false for a fitting stored message and null when completeness is unknown. Use hub and cito_signal_id for correlation in Cito. Reads leave signals untouched.', {
    view: { type: 'string', enum: ['summary', 'actors', 'routes', 'signals'], default: 'summary' },
    unread_only: { type: 'boolean', description: 'Set to true for routes or signals with unread activity.' },
    to: { type: 'string', minLength: 1, description: 'Signals only. Exact recipient actor ID from the actors view.' },
    since_ts: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER,
      description: 'Signals only. Include visible signals with a known timestamp at or after this Unix time in milliseconds.' },
    limit: { ...limit, description: 'Maximum number of list rows. Ignored by the summary view.' },
    offset: { ...offset, description: offset.description + ' Only valid for actors, routes and signals.' },
  }),
  historyTool,
];

function validate(definition, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new TypeError('Expected a tool argument object.');
  const { properties } = definition.inputSchema;
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(properties, key)) throw new TypeError('Unknown argument: ' + key);
    const field = properties[key];
    if (field.enum && !field.enum.includes(value)) throw new TypeError(key + ' must be one of: ' + field.enum.join(', '));
    if (field.type === 'integer' && (!Number.isSafeInteger(value) || value < field.minimum || value > field.maximum)) {
      throw new TypeError(key + ' must be an integer from ' + field.minimum + ' to ' + field.maximum);
    }
    if (field.type === 'string' && (typeof value !== 'string' || !value.trim() || value.length > field.maxLength)) {
      throw new TypeError('Invalid string for ' + key);
    }
    if (field.type === 'array' && (!Array.isArray(value) || !value.length ||
        value.some(item => typeof item !== 'string' || !item.trim() || item.includes(',')) ||
        new Set(value).size !== value.length)) throw new TypeError('Invalid metric list');
    if (field.type === 'boolean' && typeof value !== 'boolean') throw new TypeError(key + ' must be a boolean');
  }
}

function pick(row, keys) {
  return Object.fromEntries(keys.filter(key => row?.[key] !== undefined).map(key => [key, row[key]]));
}

function matchesProject(query, ...names) {
  return !query || names.some(name => name?.toLowerCase().includes(query.toLowerCase()));
}

function list(key, rows, { limit, offset }, projectRow) {
  const end = offset + limit;
  const result = { total: rows.length, [key]: rows.slice(offset, end).map(projectRow) };
  if (end < rows.length) result.next_offset = end;
  return result;
}

function hosts(snapshot, args) {
  const rows = snapshot.hosts.filter(h => !args.host || h.host_id === args.host);
  return list('hosts', rows, args, h => ({
    ...pick(h, ['host_id', 'reachable', 'complete_inventory', 'active_agents', 'eco', 'load_level']),
    sample_ts: h.sys?.ts ?? null, cpu_pct: h.sys?.cpu_pct ?? null, mem_pct: h.sys?.mem_pct ?? null,
    sensors: projectHostSensors(h.sys),
  }));
}

function piSessionId(panel) {
  return panel.meta?.sid_truncated ? null : panel.meta?.sid ?? null;
}

function sessionStatus(panel) {
  if (panel.display_state !== 'blocked' && panel.display_state !== 'error') return {};
  const message = typeof panel.message === 'string' ? panel.message.trim() : '';
  if (!message) return {};
  const chars = Array.from(message);
  return { status_summary: chars.length <= 200 ? message : chars.slice(0, 199).join('') + '…' };
}

function sessions(snapshot, args) {
  const rows = snapshot.panels.filter(p =>
    (!args.host || p.host_id === args.host) &&
    (!args.session || [piSessionId(p), p.session_id, p.panel_key].includes(args.session)) &&
    (!args.state || args.state === p.display_state) &&
    matchesProject(args.project, p.plan?.project, p.repo_name));
  return list('sessions', rows, args, p => ({
    ...pick(p, ['host_id', 'panel_key', 'callsign', 'repo_name', 'title', 'effective_state', 'age_sec', 'stale']),
    pi_session_id: piSessionId(p), rex_session_id: p.session_id ?? null,
    state: p.display_state, project: p.plan?.project ?? null,
    ...sessionStatus(p),
    ...pick(p.meta, ['persona', 'blocked_kind']),
  }));
}

function phase(row) {
  return row ? { ...pick(row, ['id', 'name', 'status', 'claimed']), done: row.done ?? row.done_steps ?? null,
    total: row.total ?? row.total_steps ?? null } : null;
}

function plans(snapshot, args) {
  const groups = projects(snapshot.panels, { planKey, phaseHorizon }, p => p.plan.recent_phases ?? []);
  const rows = groups.filter(row => (!args.host || row.observers.some(p => p.host_id === args.host)) &&
    matchesProject(args.project, row.name, row.panel.repo_name));
  return list('plans', rows, args, ({ name, panel, plan, observers, parallel, parallelExtra, otherClaims }) => ({
    project: name, host_id: panel.host_id, checkout: panel.cwd ?? null, repo_name: panel.repo_name ?? null,
    panel_key: panel.panel_key, reporters: observers.length, stale: panel.stale === true,
    ...pick(plan, ['complete', 'done_phases', 'total_phases', 'done_steps', 'total_steps']),
    active: phase(plan.active), parallel: parallel.map(phase), additional_parallel: parallelExtra,
    ...(otherClaims ? { other_claimed_steps: otherClaims } : {}),
  }));
}

function cito(snapshot, args) {
  const data = snapshot.cito ?? {}, actors = data.actors ?? [], routes = data.routes ?? [], signals = data.signals ?? [];
  const { view = 'summary', unread_only = false } = args;
  const summary = { ...pick(data, ['lifecycle', 'db_status', 'source', 'now_ms', 'topology_counts']),
    unread_count: data.unread_count ?? null, actor_count: actors.length, route_count: routes.length, signal_count: signals.length };
  if (view === 'summary') return summary;
  if (view === 'actors') return { ...summary, ...list(view, actors, args, a => pick(a, ['id', 'label', 'kind', 'hub', 'rail', 'panel_key'])) };
  if (view === 'signals') {
    const times = signals.map(s => s.ts).filter(Number.isFinite);
    const signal_window = { capacity: CITO_SIGNAL_LIMIT, oldest_ts: times.length ? Math.min(...times) : null,
      newest_ts: times.length ? Math.max(...times) : null, undated_count: signals.length - times.length };
    const rows = signals.filter(s => (!unread_only || s.unread) &&
      (args.to === undefined || s.toActor === args.to) &&
      (args.since_ts === undefined || (Number.isFinite(s.ts) && s.ts >= args.since_ts)));
    return { ...summary, signal_window, ...list(view, rows, args, s => ({
      ...pick(s, ['id', 'hub', 'from_label', 'to_label', 'direction', 'ts', 'source', 'unread', 'acknowledged', 'text']),
      text_truncated: s.text_truncated ?? null, cito_signal_id: citoSignalId(s),
      from: s.fromActor ?? null, to: s.toActor ?? null,
    })) };
  }
  const labels = new Map(actors.map(a => [a.id, a.label]));
  return { ...summary, ...list(view, routes.filter(r => !unread_only || r.unread > 0), args, r => ({
    ...pick(r, ['from', 'to', 'unread', 'bidirectional', 'recent']),
    from_label: labels.get(r.from) ?? null, to_label: labels.get(r.to) ?? null,
  })) };
}

const handlers = { fleet_hosts: hosts, fleet_sessions: sessions, fleet_plans: plans, fleet_cito: cito };

export function prepareHistoryParams(args) {
  validate(historyTool, args);
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(args)) params.set(key, Array.isArray(value) ? value.join(',') : String(value));
  return params;
}

export function prepareFleetTool(name, args = {}) {
  const definition = fleetTools.find(t => t.name === name);
  if (!definition || definition === historyTool) throw new TypeError('Unknown Fleet tool: ' + name);
  validate(definition, args);
  if (name === 'fleet_cito') {
    const view = args.view ?? 'summary';
    if (args.unread_only && view !== 'routes' && view !== 'signals') throw new TypeError('unread_only requires view routes or signals');
    if (view !== 'signals' && (args.to !== undefined || args.since_ts !== undefined)) {
      throw new TypeError('to and since_ts are only available with view signals');
    }
    if (view === 'summary' && args.offset !== undefined) throw new TypeError('offset requires a list view: actors, routes or signals');
  }
  const options = { limit: limit.default, offset: 0, ...args };
  return snapshot => ({
    snapshot: { ...pick(snapshot, ['snapshot_rev', 'generated_at_ms', 'collector_mode', 'bootstrapping', 'stale', 'frame_truncated', 'omitted_sections']),
      complete_inventory: snapshot.summary?.complete_inventory ?? null },
    ...handlers[name](snapshot, options),
  });
}

export function runFleetTool(name, args, snapshot) {
  return prepareFleetTool(name, args)(snapshot);
}
