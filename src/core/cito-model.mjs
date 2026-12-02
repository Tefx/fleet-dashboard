const NODE_LIMIT = 6;
const EDGE_LIMIT = 12;
const LINE_LIMIT = 2;
const SIGNAL_LIMIT = 30;
const RECEIPT_ALIAS_LIMIT = 8;
const RECENT_MS = 30 * 60_000;
const FOCUSED = 8;
const BOUND = 2;
const identifier = (value) => typeof value === 'string' && value.length > 0;
const pidValue = (value) => Number.isSafeInteger(value) && value > 0;
const count = (value) => Number.isSafeInteger(value) && value >= 0;

/**
 * Decode a v1 pi/meta.mesh badge, not an identity: `label` or `label (unread)`.
 * @param {unknown} mesh
 * @returns {{v: 1, label: string, unread_count: number}|null}
 */
export function decodeMesh(mesh) {
  if (typeof mesh !== 'string' || /[\x00-\x1f\x7f]/.test(mesh)) return null;
  const bare = mesh.trim().replace(/^Cito ·(?: |$)/, '');
  const match = /^([^\s()]+)(?: \(([0-9]+)\))?$/.exec(bare);
  if (!match) return null;
  const unread_count = Number(match[2] ?? 0);
  return count(unread_count) ? { v: 1, label: match[1], unread_count } : null;
}

/**
 * @template {{session_id?: string|null, endpoint_pid?: number|null}} Listener
 * @param {{host_id: string, pid?: number|null, stale?: boolean, meta?: {sid?: string|null, sid_truncated?: boolean}|null}} panel
 * @param {Listener[]} listeners Stable order; place preferred bindings first.
 * @param {string} citoHostId Host where listener endpoint PIDs were observed.
 * @returns {Listener[]}
 */
export function bindCitoListeners(panel, listeners, citoHostId) {
  const { sid, sid_truncated } = panel.meta ?? {};
  if (sid_truncated) return [];
  if (sid != null) return identifier(sid) ? listeners.filter((row) => row.session_id === sid) : [];
  if (panel.stale || !identifier(citoHostId) || panel.host_id !== citoHostId || !pidValue(panel.pid)) return [];
  return listeners.filter((row) => row.endpoint_pid === panel.pid);
}

function previewLine(preview) {
  if (typeof preview !== 'string') return '';
  const line = preview.replace(/(?:\x1b\]|\x9d)(?:[^\x07\x1b\x9c]|\x1b(?!\\))*(?:\x07|\x1b\\|\x9c|$)/g, '')
    .replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*(?:[@-~]|$)/g, '')
    .replace(/[\p{Cc}\p{Bidi_Control}\s]+/gu, ' ').trim();
  const chars = [];
  for (const ch of line) {
    if (chars.length === 120) {
      chars[119] = '…';
      break;
    }
    chars.push(ch);
  }
  return chars.join('');
}

const byNewest = (a, b) => (b.ts ?? -Infinity) - (a.ts ?? -Infinity);
const recentAt = (ts, now) => ts !== null && ts <= now && now - ts <= RECENT_MS;
const pairKey = (from, to) => JSON.stringify([from, to]);
const undirected = (from, to) => from < to ? pairKey(from, to) : pairKey(to, from);

function signalEnvelopes(sqliteSignals, txHints, nodes) {
  const signals = [];
  const ids = new Set();
  const routes = new Set();
  for (const [input, source] of [[sqliteSignals, 'sqlite'], [txHints, 'osc']]) {
    for (const row of input) {
      const { hub = null, preview } = row;
      const id = identifier(row.id) ? row.id : null;
      const from = identifier(row.from) ? row.from : null;
      const to = identifier(row.to) ? row.to : null;
      const direction = source === 'osc' ? 'outbound' : row.direction;
      if (direction !== 'inbound' && direction !== 'outbound') continue;
      const key = pairKey(hub, id);
      const route = from !== null && to !== null ? pairKey(from, to) : null;
      if (source === 'osc' && (id !== null ? ids.has(key) : routes.has(route))) continue;
      if (id !== null) ids.add(key);
      if (route !== null) routes.add(route);
      const ts = typeof row.ts === 'number' ? row.ts : Date.parse(row.ts);
      const origin = nodes.get(from);
      const destination = nodes.get(to);
      const aliases = new Set();
      if (Array.isArray(row.receipt_aliases)) {
        for (const alias of row.receipt_aliases) {
          if (identifier(alias) && alias !== id) aliases.add(alias);
          if (aliases.size === RECEIPT_ALIAS_LIMIT) break;
        }
      }
      // Keep evidence on the feed even when layout cannot admit either endpoint.
      signals.push({ id, ...(aliases.size && { receipt_aliases: [...aliases] }),
        ...(source === 'osc' && row.provisional_id === true && aliases.size > 0 && { provisional_id: true }), hub, from, to,
        from_label: origin?.label || previewLine(row.from_label ?? from) || null,
        to_label: destination?.label || (row.to_label == null ? previewLine(to) || null : previewLine(row.to_label) || '@Human'),
        ...(origin?.kind !== undefined && { from_kind: origin.kind }),
        ...(destination?.kind !== undefined && { to_kind: destination.kind }),
        direction, ts: Number.isFinite(ts) ? ts : null,
        unread: source === 'sqlite' && row.unread === true,
        acknowledged: source === 'sqlite' && row.acknowledged === true,
        source, text: previewLine(preview) });
    }
  }
  return signals;
}

/** Keep legacy previews SQLite-first and limited to complete routes. */
function summaryLines(signals) {
  return signals.filter(({ from, to }) => from !== null && to !== null).slice(0, LINE_LIMIT)
    .map(({ id, from, to, direction, source, text }) => ({ ...(id !== null ? { id } : {}), from, to, direction, source, text }));
}

function rankEdges(edges, signals, nodes, now) {
  const pairs = new Map();
  const priority = (id) => nodes.get(id).priority;
  function add({ from, to, unread, unread_count, bidirectional, recent, ts }) {
    if (!nodes.has(from) || !nodes.has(to)) return;
    const key = undirected(from, to);
    const n = count(unread_count) ? unread_count : Number(unread === true);
    let edge = pairs.get(key);
    if (!edge) {
      edge = { from, to, unread: false, unread_count: 0, bidirectional: false, recent: false, ts: ts ?? null,
        laneUnread: [0, 0], pairUnread: 0 };
      pairs.set(key, edge);
    }
    edge.unread ||= unread === true || n > 0;
    edge.unread_count += n;
    const reverse = edge.from !== from;
    if (from !== to && bidirectional === true) edge.pairUnread += n;
    else edge.laneUnread[Number(reverse)] += n;
    edge.bidirectional ||= from !== to && (bidirectional === true || reverse);
    edge.recent ||= recent === true || recentAt(ts ?? null, now);
  }
  for (const signal of signals) add(signal);
  for (const edge of edges) add(edge);
  return [...pairs.values()].map((e) => ({ ...e, weight: 1 + (e.unread ? 4 : 0) + Math.max(priority(e.from), priority(e.to)) }))
    .sort((a, b) => b.weight - a.weight || Number(b.recent) - Number(a.recent) || byNewest(a, b));
}

function layout(nodes, rankedEdges) {
  const connected = new Set();
  for (const { from, to } of rankedEdges) {
    connected.add(from);
    connected.add(to);
  }
  // Count canonical scoped endpoints before rail or feed admission drops evidence.
  const standby_count = nodes.size - connected.size;
  const rails = { local: [], remote: [] };
  const retained = new Set();
  function admit(id) {
    const { priority, ...node } = nodes.get(id);
    if (retained.has(id) || rails[node.rail].length === NODE_LIMIT) return;
    retained.add(id);
    rails[node.rail].push({ id, ...node });
  }
  const fallback = [...nodes.keys()].sort((a, b) => nodes.get(b).priority - nodes.get(a).priority);
  for (const id of fallback) if (nodes.get(id).priority === FOCUSED) admit(id);
  for (const { from, to } of rankedEdges) {
    const missing = [...new Set([from, to])].filter((id) => !retained.has(id));
    const needed = { local: 0, remote: 0 };
    for (const id of missing) needed[nodes.get(id).rail]++;
    if (rails.local.length + needed.local > NODE_LIMIT || rails.remote.length + needed.remote > NODE_LIMIT) continue;
    for (const id of missing) admit(id);
  }
  for (const id of fallback) admit(id);
  const edges = [];
  const emittedEndpoints = new Set();
  let omitted_active_routes = 0;
  for (const ranked of rankedEdges) {
    const { from, to } = ranked;
    if (edges.length < EDGE_LIMIT && retained.has(from) && retained.has(to)) {
      const { ts, weight, laneUnread, pairUnread, ...edge } = ranked;
      edges.push(edge);
      emittedEndpoints.add(from);
      emittedEndpoints.add(to);
    } else if (ranked.unread || ranked.recent) {
      omitted_active_routes++;
    }
  }
  for (const rail of Object.values(rails)) {
    for (const node of rail) {
      if (connected.has(node.id) && !emittedEndpoints.has(node.id)) node.has_routes = true;
    }
  }
  return { rails, edges, standby_count,
    ...(omitted_active_routes > 0 && { omitted_active_routes }) };
}

const HUMAN = JSON.stringify(['human']);
const actorKey = (hub, id) => JSON.stringify(identifier(hub) ? ['listener', hub, id] : ['opaque', id]);
const isHuman = (id, kind, label) => kind === 'human' || (kind == null && (id === '@Human' || label === '@Human'));

function address(id, hub) {
  if (id.startsWith('["listener",')) {
    try {
      const row = JSON.parse(id);
      if (Array.isArray(row) && row.length === 3 && identifier(row[1]) && identifier(row[2])) return row.slice(1);
    } catch { /* Other opaque identifiers need not be JSON. */ }
  }
  return [id.startsWith('["osc",') || id.startsWith('["osc-peer",') || !identifier(hub) ? null : hub, id];
}

function canonicalTopology(index, edges, envelopes, panelBindings, now) {
  const bindings = new Map();
  for (const [panel_key, rows] of Object.entries(panelBindings)) {
    for (const binding of Array.isArray(rows) ? rows : [rows]) {
      if (!identifier(binding?.listener_id)) continue;
      const { hub, listener_id, public_id } = binding;
      const keyFor = (id) => actorKey(hub, id);
      const id = keyFor(listener_id);
      for (const alias of new Set([listener_id, public_id].filter(identifier).map(keyFor))) {
        const previous = bindings.get(alias);
        if (previous === undefined) bindings.set(alias, { id, panel_key });
        else if (previous?.id !== id) bindings.set(alias, null);
        else if (previous.panel_key !== panel_key) bindings.set(alias, { id, panel_key: null });
      }
    }
  }
  const actors = new Map();
  const humanAliases = new Set();
  const canonicalId = (id) => humanAliases.has(id) ? HUMAN : id;
  const raw = new Map();
  function identity(id, hub) {
    const [scope, listenerId] = address(id, hub);
    const key = actorKey(scope, listenerId);
    const binding = bindings.get(key);
    return { id: binding?.id ?? key, panel_key: binding?.panel_key, listenerId };
  }
  for (const [id, node] of index) {
    if (isHuman(id, node.kind, node.label)) humanAliases.add(identity(id, node.hub).id);
  }
  function include(rawId, node) {
    const { hub = null, rail, kind, label, priority = 0 } = node;
    const identityRow = identity(rawId, hub);
    const { listenerId } = identityRow;
    const id = canonicalId(identityRow.id);
    const isOwner = id === HUMAN;
    const panel_key = isOwner ? null : node.panel_key ?? identityRow.panel_key ?? null;
    const old = actors.get(id);
    const prefix = label?.endsWith('…') ? label.slice(0, -1) : '';
    const friendly = label && label !== '@Human' && !(kind === 'peer' && label === 'Peer') &&
      ![rawId, listenerId, id].some((value) => value === label || (prefix && value.startsWith(prefix))) &&
      !/^(?:[a-f\d]{16,}|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})$/i.test(label) ? label : null;
    if (!old || (old.panel_key === null && panel_key !== null)) {
      actors.set(id, { id, rail, hub: isOwner ? null : hub, kind: isOwner ? 'human' : panel_key !== null ? 'agent' : kind ?? 'peer',
        panel_key, label: isOwner ? '@Human' : friendly, priority: Math.max(old?.priority ?? 0, priority) });
    } else {
      old.priority = Math.max(old.priority, priority);
      old.label ??= friendly;
    }
    return id;
  }
  for (const [id, node] of index) raw.set(id, include(id, node));
  function endpoint(id, hub, label, kind) {
    if (id === null) return null;
    return raw.get(id) ?? include(id, { rail: 'remote', hub, label, kind });
  }
  const signals = envelopes.slice(0, SIGNAL_LIMIT).map((signal) => ({ ...signal,
    fromActor: endpoint(signal.from, signal.hub, signal.from_label, signal.from_kind),
    toActor: endpoint(signal.to, signal.hub, signal.to_label, signal.to_kind),
  }));
  const canonical = (id, hub) => identifier(id) ? raw.get(id) ?? canonicalId(identity(id, hub).id) : null;
  const project = (row) => ({ ...row, from: canonical(row.from, row.hub), to: canonical(row.to, row.hub) });
  const ranked = rankEdges(edges.map(project), envelopes.map(project), actors, now);
  const { edges: admitted, standby_count } = layout(actors, ranked);
  // Keep bounded rail admission plus routes backed by the visible feed. Count
  // omissions after folding aliases and taking that union, not in raw space.
  const visible = new Set(admitted.map(({ from, to }) => undirected(from, to)));
  const publishedActors = new Set(actors.has(HUMAN) ? [HUMAN] : []);
  for (const { fromActor, toActor } of signals) {
    if (fromActor !== null) publishedActors.add(fromActor);
    if (toActor !== null) publishedActors.add(toActor);
    if (fromActor !== null && toActor !== null) visible.add(undirected(fromActor, toActor));
  }
  let omitted_active_routes = 0;
  const routes = [];
  for (const { from, to, unread, unread_count, bidirectional, recent, laneUnread, pairUnread } of ranked) {
    const key = undirected(from, to);
    if (!visible.has(key)) {
      if (unread || recent) omitted_active_routes++;
      continue;
    }
    publishedActors.add(from);
    publishedActors.add(to);
    routes.push({ key, from, to, unread: unread_count, bidirectional, recent, laneUnread, pairUnread,
      activity: unread ? 2 : recent ? 1 : 0 });
  }
  routes.sort((a, b) => b.activity - a.activity);
  const usedLabels = new Set();
  const published = [...publishedActors].sort().map((id) => {
    const { priority, ...actor } = actors.get(id);
    if (actor.label === null) {
      let hash = 2166136261;
      for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
      let short = hash & 0xffff;
      while (usedLabels.has(short)) short = (short + 1) & 0xffff;
      usedLabels.add(short);
      actor.label = `◇ peer · #${short.toString(16).padStart(4, '0')}`;
    }
    return actor;
  });
  // Top-level counts remain in raw rail/edge space until the legacy graph is removed.
  return { actors: published, routes, signals,
    topology_counts: { standby_count: standby_count - Number(actors.has(HUMAN) && !ranked.some(({ from, to }) => from === HUMAN || to === HUMAN)),
      omitted_active_routes } };
}

/** Build the read-only Cito view. IDs are opaque; the collector scopes them before calling. */
export function buildCitoModel({ lifecycle = 'unloaded', db_status = 'absent', source = 'disabled',
  nodes = [], edges = [], sqliteSignals = [], txHints = [], unreadCount = 0, panelBindings = {},
  focusedNodes = new Set(), boundNodes = new Set(), nowMs } = {}) {
  const index = new Map();
  for (const node of nodes) {
    const { id, rail, label, kind, panel_key, hub } = node;
    if (identifier(id) && (rail === 'local' || rail === 'remote') && !index.has(id)) {
      index.set(id, { rail, label: previewLine(label) || undefined,
        ...(kind !== undefined && { kind }), ...(panel_key !== undefined && { panel_key }), ...(hub !== undefined && { hub }),
        priority: focusedNodes.has(id) ? FOCUSED : boundNodes.has(id) ? BOUND : 0 });
    }
  }
  const envelopes = signalEnvelopes(sqliteSignals, txHints, index);
  const summary_lines = summaryLines(envelopes);
  envelopes.sort(byNewest);
  return { lifecycle, db_status, source, unread_count: unreadCount === null || count(unreadCount) ? unreadCount : 0,
    ...layout(index, rankEdges(edges, envelopes, index, nowMs)), summary_lines,
    ...(Number.isFinite(nowMs) && { now_ms: nowMs }), panel_bindings: panelBindings,
    ...canonicalTopology(index, edges, envelopes, panelBindings, nowMs) };
}
