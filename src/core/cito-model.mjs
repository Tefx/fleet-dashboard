const NODE_LIMIT = 6;
const EDGE_LIMIT = 12;
const LINE_LIMIT = 2;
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
 * @param {{host_id: string, pid?: number|null, meta?: {sid?: string|null, sid_truncated?: boolean}|null}} panel
 * @param {Listener[]} listeners Stable order; place preferred bindings first.
 * @param {string} citoHostId Host where listener endpoint PIDs were observed.
 * @returns {Listener|null}
 */
export function bindCitoListener(panel, listeners, citoHostId) {
  const { sid, sid_truncated } = panel.meta ?? {};
  if (sid_truncated) return null;
  if (sid != null) {
    return identifier(sid) ? (listeners.find((row) => row.session_id === sid) ?? null) : null;
  }
  if (!identifier(citoHostId) || panel.host_id !== citoHostId || !pidValue(panel.pid)) return null;
  return listeners.find((row) => row.endpoint_pid === panel.pid) ?? null;
}

/**
 * @typedef {{id?: string, from: string, to: string, direction: 'inbound'|'outbound', preview?: string}} Signal
 * @typedef {{id?: string, from: string, to: string, preview?: string}} TxHint
 * @typedef {{id?: string, from: string, to: string, direction: 'inbound'|'outbound',
 * source: 'sqlite'|'osc', text: string}} SignalLine
 */

function previewLine(preview) {
  if (typeof preview !== 'string') return '';
  const line = preview.replace(/[\x00-\x1f\x7f-\x9f\s]+/g, ' ').trim();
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

/**
 * Up to two lines, SQLite first (newest first within each input). Hints can
 * neither replace a SQLite origin nor claim inbound status. Without an ID,
 * deduplicate hints by directional endpoint pair.
 * @param {Signal[]} sqliteSignals
 * @param {TxHint[]} txHints pi/detail.cito_tx projected with the sending panel's bound origin.
 * @returns {SignalLine[]}
 */
export function reconcileCitoSignals(sqliteSignals, txHints) {
  const lines = [];
  for (const [input, source] of [[sqliteSignals, 'sqlite'], [txHints, 'osc']]) {
    for (const { id, from, to, direction, preview } of input) {
      if (!identifier(from) || !identifier(to)) continue;
      if (source === 'sqlite' && direction !== 'inbound' && direction !== 'outbound') continue;
      const hasId = identifier(id);
      if (source === 'osc' && lines.some((line) => hasId && line.id !== undefined ? line.id === id :
        line.from === from && line.to === to)) continue;
      lines.push({ ...(hasId ? { id } : {}), from, to,
        direction: source === 'sqlite' ? direction : 'outbound', source, text: previewLine(preview) });
      if (lines.length === LINE_LIMIT) return lines;
    }
  }
  return lines;
}

/**
 * @typedef {{id: string, rail: 'local'|'remote', label?: string}} CitoNode
 * @typedef {{from: string, to: string}} CitoEdge
 */

/**
 * Build a serializable topology in input priority order. Node IDs and SQLite
 * message IDs are opaque; the collector scopes them before calling. Edges only
 * connect retained nodes. Unread totals come from the collector, not previews.
 * @param {{lifecycle?: string, db_status?: string, source?: string, nodes?: CitoNode[],
 * edges?: CitoEdge[], sqliteSignals?: Signal[], txHints?: TxHint[], unreadCount?: number}} [input]
 * @returns {{lifecycle: string, db_status: string, source: string, unread_count: number,
 * rails: {local: CitoNode[], remote: CitoNode[]}, edges: CitoEdge[],
 * summary_lines: SignalLine[]}}
 */
export function buildCitoModel({ lifecycle = 'unloaded', db_status = 'absent', source = 'disabled',
  nodes = [], edges = [], sqliteSignals = [], txHints = [], unreadCount = 0 } = {}) {
  const rails = { local: [], remote: [] };
  const retained = new Set();
  for (const { id, rail, label } of nodes) {
    if ((rail !== 'local' && rail !== 'remote') || rails[rail].length === NODE_LIMIT ||
      !identifier(id) || retained.has(id)) continue;
    retained.add(id);
    rails[rail].push({ id, rail, label });
    if (retained.size === 2 * NODE_LIMIT) break;
  }
  const visibleEdges = [];
  const pairs = new Set();
  for (const { from, to } of edges) {
    if (!retained.has(from) || !retained.has(to)) continue;
    const key = JSON.stringify([from, to]);
    if (pairs.has(key)) continue;
    pairs.add(key);
    visibleEdges.push({ from, to });
    if (visibleEdges.length === EDGE_LIMIT) break;
  }
  return { lifecycle, db_status, source, unread_count: count(unreadCount) ? unreadCount : 0,
    rails, edges: visibleEdges, summary_lines: reconcileCitoSignals(sqliteSignals, txHints) };
}
