const NODE_LIMIT = 6;
const EDGE_LIMIT = 12;
const LINE_LIMIT = 2;
const SIGNAL_LIMIT = 30;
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

export function bindCitoListener(panel, listeners, citoHostId) {
  return bindCitoListeners(panel, listeners, citoHostId)[0] ?? null;
}

function previewLine(preview) {
  if (typeof preview !== 'string') return '';
  const line = preview.replace(/(?:\x1b\]|\x9d)[^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c|$)/g, '')
    .replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g, '')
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
      signals.push({ id, hub, from, to,
        from_label: nodes.get(from)?.label || previewLine(row.from_label ?? from) || null,
        to_label: nodes.get(to)?.label || previewLine(row.to_label ?? to) || null,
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

export function reconcileCitoSignals(sqliteSignals, txHints) {
  return summaryLines(signalEnvelopes(sqliteSignals, txHints, new Map()));
}

function rankEdges(edges, signals, nodes, now) {
  const pairs = new Map();
  const priority = (id) => nodes.get(id).priority;
  function add({ from, to, unread, unread_count, bidirectional, recent, ts }) {
    if (!nodes.has(from) || !nodes.has(to)) return;
    const key = pairKey(...[from, to].sort());
    const n = count(unread_count) ? unread_count : Number(unread === true);
    let edge = pairs.get(key);
    if (!edge) {
      edge = { from, to, unread: false, unread_count: 0, bidirectional: false, recent: false, ts: ts ?? null };
      pairs.set(key, edge);
    }
    edge.unread ||= unread === true || n > 0;
    edge.unread_count += n;
    edge.bidirectional ||= from !== to && (bidirectional === true || edge.from === to);
    edge.recent ||= recent === true || recentAt(ts ?? null, now);
  }
  for (const signal of signals) add(signal);
  for (const edge of edges) add(edge);
  return [...pairs.values()].map((e) => ({ ...e, weight: 1 + (e.unread ? 4 : 0) + Math.max(priority(e.from), priority(e.to)) }))
    .sort((a, b) => b.weight - a.weight || Number(b.recent) - Number(a.recent) || byNewest(a, b));
}

function layout(nodes, rankedEdges) {
  const rails = { local: [], remote: [] };
  const retained = new Set();
  function admit(id) {
    const { rail, label } = nodes.get(id);
    if (retained.has(id) || rails[rail].length === NODE_LIMIT) return;
    retained.add(id);
    rails[rail].push({ id, rail, label });
  }
  const fallback = [...nodes.keys()].sort((a, b) => nodes.get(b).priority - nodes.get(a).priority);
  for (const id of fallback) if (nodes.get(id).priority === FOCUSED) admit(id);
  for (const { from, to } of rankedEdges) {
    const a = nodes.get(from).rail, b = nodes.get(to).rail;
    if ((!retained.has(from) && rails[a].length === NODE_LIMIT) || (!retained.has(to) && rails[b].length === NODE_LIMIT)) continue;
    admit(from);
    admit(to);
  }
  for (const id of fallback) admit(id);
  const edges = rankedEdges.filter(({ from, to }) => retained.has(from) && retained.has(to)).slice(0, EDGE_LIMIT);

  // Sweep opposite-rail ranks by weighted barycenter. Keep the best ordering,
  // since a barycenter sweep on a fan-out graph need not improve every crossing.
  const cross = edges.filter(({ from, to }) => nodes.get(from).rail !== nodes.get(to).rail).map((edge) => {
    const { from, to, weight } = edge;
    const [local, remote] = nodes.get(from).rail === 'local' ? [from, to] : [to, from];
    return { local, remote, weight };
  });
  const ranks = (rail) => new Map(rails[rail].map(({ id }, i) => [id, i]));
  function crossings() {
    const l = ranks('local'), r = ranks('remote');
    let cost = 0;
    for (const [i, a] of cross.entries()) for (const b of cross.slice(i + 1)) {
      if ((l.get(a.local) - l.get(b.local)) * (r.get(a.remote) - r.get(b.remote)) < 0) cost += a.weight * b.weight;
    }
    return cost;
  }
  let best = { ...rails }, cost = crossings();
  for (const rail of ['remote', 'local', 'remote', 'local']) {
    if (!cost) break;
    const own = ranks(rail), peer = rail === 'local' ? 'remote' : 'local', opposite = ranks(peer);
    const barycenter = new Map();
    for (const { id } of rails[rail]) {
      let sum = 0, weight = 0;
      for (const edge of cross) if (edge[rail] === id) {
        sum += edge.weight * opposite.get(edge[peer]);
        weight += edge.weight;
      }
      barycenter.set(id, weight ? sum / weight : own.get(id));
    }
    rails[rail] = [...rails[rail]].sort((a, b) => barycenter.get(a.id) - barycenter.get(b.id));
    const next = crossings();
    if (next < cost) { cost = next; best = { ...rails }; }
  }
  return { rails: best, edges: edges.map(({ ts, weight, ...edge }) => edge) };
}

/** Build the read-only Cito view. IDs are opaque; the collector scopes them before calling. */
export function buildCitoModel({ lifecycle = 'unloaded', db_status = 'absent', source = 'disabled',
  nodes = [], edges = [], sqliteSignals = [], txHints = [], unreadCount = 0, panelBindings = {},
  focusedNodes = new Set(), boundNodes = new Set(), nowMs } = {}) {
  const index = new Map();
  for (const node of nodes) {
    const { id, rail, label } = node;
    if (identifier(id) && (rail === 'local' || rail === 'remote') && !index.has(id)) {
      index.set(id, { rail, label: previewLine(label) || undefined,
        priority: focusedNodes.has(id) ? FOCUSED : boundNodes.has(id) ? BOUND : 0 });
    }
  }
  const envelopes = signalEnvelopes(sqliteSignals, txHints, index);
  const summary_lines = summaryLines(envelopes);
  envelopes.sort(byNewest);
  return { lifecycle, db_status, source, unread_count: count(unreadCount) ? unreadCount : 0,
    ...layout(index, rankEdges(edges, envelopes, index, nowMs)), summary_lines,
    panel_bindings: panelBindings, signals: envelopes.slice(0, SIGNAL_LIMIT) };
}
