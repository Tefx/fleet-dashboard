import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { devNull, homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { bindCitoListeners, buildCitoModel, decodeMesh } from '../core/cito-model.mjs';
import { panelKey } from '../core/normalize.mjs';

const runFile = promisify(execFile);
const identifier = (value) => typeof value === 'string' && value.length > 0;
const STAT_KEYS = ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'];
const listenerKey = (hub, id) => JSON.stringify(['listener', hub, id]);
const signalKey = (hub, id) => JSON.stringify([hub, id]);
const SENT = `SELECT json_group_array(json_object('hub',hub,'signal_id',signal_id,'to_listener_id',to_listener_id))
  FROM (SELECT hub, signal_id, to_listener_id FROM local_sent_idempotency
    WHERE status != 'PENDING_PUBLISH' AND signal_id != '' ORDER BY rowid DESC LIMIT 200)`;

// Read the daemon's local state DB, not the hub DB. Hidden and old hub-incarnation
// traffic is not eligible. Bound previews to retained recipients; count all eligible unread rows.
const query = (sent) => `
WITH listeners AS (
  SELECT hub, listener_id, public_id, session_id, endpoint_pid, substr(title,1,120) AS title
  FROM local_listeners WHERE status IN ('ACTIVE','REBINDING')
  ORDER BY (status = 'ACTIVE') DESC, hub, listener_id LIMIT 200
), eligible AS (
  SELECT s.* FROM local_signals s JOIN local_listeners l USING (hub, listener_id)
  WHERE s.activity_hidden = 0 AND l.status IN ('ACTIVE','REBINDING')
    AND s.hub_url IS l.hub_url AND s.state != 'EXPIRED_UNSENT'
), recent AS (
  SELECT e.* FROM eligible e JOIN listeners USING (hub, listener_id)
  ORDER BY created_at DESC, hub, signal_id, listener_id LIMIT 200
), unread_by_listener AS (
  SELECT hub, listener_id, count(*) AS n FROM eligible WHERE acknowledged_at_ms IS NULL GROUP BY hub, listener_id
)
SELECT (SELECT json_group_array(json_object('hub',l.hub,'listener_id',l.listener_id,
  'public_id',public_id,'session_id',session_id,'endpoint_pid',endpoint_pid,'title',title,'unread_count',coalesce(u.n,0)))
  FROM listeners l LEFT JOIN unread_by_listener u USING (hub, listener_id)) AS listeners,
  (SELECT json_group_array(json_object('hub',hub,'signal_id',signal_id,'listener_id',listener_id,
    'from_listener_id',from_listener_id,'from_title',substr(from_title,1,120),
    'ts',created_at,'acknowledged_at_ms',acknowledged_at_ms,'preview',substr(message,1,121))) FROM recent) AS signals,
  (SELECT coalesce(sum(n),0) FROM unread_by_listener) AS unread,
  (${sent}) AS sent;
`;

function portNumber(value) {
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) value = Number(value);
  return Number.isSafeInteger(value) && value >= 1 && value <= 65_535 ? value : null;
}

/** Explicit CLI/environment values are validated; unavailable optional config falls back quietly. */
export async function resolveCitoPort({ citoPort, env = process.env, configPath = join(homedir(), '.cito', 'config.json') } = {}) {
  const override = citoPort ?? env.CITO_DAEMON_PORT;
  if (override != null) {
    const port = portNumber(override);
    if (port === null) throw new TypeError('Invalid Cito daemon port');
    return port;
  }
  try { return portNumber(JSON.parse(await readFile(configPath, 'utf8'))?.daemonPort) ?? 4290; }
  catch { return 4290; }
}

async function health(fetchHealth, port, timeoutMs) {
  try {
    const signal = AbortSignal.timeout(timeoutMs);
    const response = await fetchHealth(`http://127.0.0.1:${port}/health`, { method: 'GET', signal, redirect: 'error' });
    if (!response.ok) {
      await response.body?.cancel();
      return false;
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
      size += chunk.length;
      if (size > 16_384) return false;
      chunks.push(chunk);
    }
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return payload?.ok === true;
  } catch { return false; }
}

async function statOrNull(statFile, path) {
  try { return await statFile(path, { bigint: true }); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

function unchanged(before, after) {
  return before === null ? after === null : after !== null && STAT_KEYS.every((key) => before[key] === after[key]);
}

async function readDb(path, { sqliteBin, tempRoot, statFile }) {
  const wal = `${path}-wal`;
  let staging;
  let walBefore;
  try {
    const before = await statOrNull(statFile, path);
    if (!before) return { status: 'disabled' };
    walBefore = await statOrNull(statFile, wal);
    if (!before.isFile() || (walBefore && !walBefore.isFile())) return { status: 'degraded' };
    let uri = `${pathToFileURL(path).href}?immutable=1`;
    const stable = async () => unchanged(before, await statOrNull(statFile, path)) &&
      unchanged(walBefore, await statOrNull(statFile, wal));
    if (walBefore) {
      staging = await mkdtemp(join(tempRoot, 'fleet-hub-cito-'));
      const staged = join(staging, 'state.sqlite');
      // Wait for both copies to settle before deleting the temporary directory.
      const copies = await Promise.allSettled([copyFile(path, staged), copyFile(wal, `${staged}-wal`)]);
      if (copies.some((copy) => copy.status === 'rejected') || !(await stable())) return { status: 'stale' };
      uri = pathToFileURL(staged).href;
    }
    const run = (sent) => runFile(sqliteBin, ['-init', devNull, '-batch', '-bail', '-readonly', '-json', uri, query(sent)], {
      encoding: 'utf8', timeout: 2_000, killSignal: 'SIGKILL', maxBuffer: 2 * 1024 * 1024,
    });
    const { stdout } = await run(SENT).catch((error) => {
      // Older local DBs may not have send receipts; inbound data is still valid.
      if (!/^.*no such table: local_sent_idempotency\r?$/m.test(error.stderr ?? '')) throw error;
      return run("'[]'");
    });
    if (!walBefore && !(await stable())) return { status: 'stale' };
    const [{ listeners, signals, unread, sent }] = JSON.parse(stdout);
    return { status: 'ok', db: { listeners: JSON.parse(listeners), signals: JSON.parse(signals), sent: JSON.parse(sent), unread } };
  } catch (error) {
    if (error.code === 'ENOENT' && error.syscall === `spawn ${sqliteBin}`) return { status: 'disabled' };
    return { status: 'degraded', wal: Boolean(walBefore) };
  } finally {
    if (staging) await rm(staging, { recursive: true, force: true });
  }
}

// Qualified receipt IDs are aliases only if backed by a DB row. Never split an opaque ID on ':'.
function indexEvidence(inbound, sent) {
  const aliases = new Map();
  for (const rows of [inbound, sent]) for (const row of rows) {
    for (const id of [row.signal_id, `${row.hub}:${row.signal_id}`]) {
      if (!aliases.has(id)) aliases.set(id, []);
      aliases.get(id).push(row);
    }
  }
  return aliases;
}

function projectTopology(panels, db, hostId) {
  const listeners = db?.listeners ?? [];
  const inbound = db?.signals ?? [];
  const evidence = indexEvidence(inbound, db?.sent ?? []);
  const nodes = new Map();
  const bindings = new Map();
  const reports = new Map();
  const focusedNodes = new Set();
  const boundNodes = new Set();
  let unread = db?.unread ?? 0;
  function node(id, rail, label) {
    const existing = nodes.get(id);
    if (!existing) nodes.set(id, { id, rail, label });
    else existing.label ||= label;
    return id;
  }
  for (const panel of panels) {
    const { host_id, block_id, focused } = panel;
    const key = panelKey(host_id, block_id);
    const badge = decodeMesh(panel.meta?.mesh);
    const matched = bindCitoListeners(panel, listeners, hostId);
    if (matched.length) bindings.set(key, matched.map(({ hub, listener_id, public_id, unread_count, title }) => {
      const id = node(listenerKey(hub, listener_id), 'local', title || badge?.label || public_id || listener_id);
      boundNodes.add(id);
      if (focused) focusedNodes.add(id);
      return { hub, listener_id, public_id, unread_count };
    }));
    const tx = panel.detail?.cito_tx;
    const hints = (Array.isArray(tx) ? tx : [tx]).filter((hint) => identifier(hint?.to) || identifier(hint?.sig ?? hint?.id));
    if (!badge && !matched.length && !hints.length) continue;
    const panelLabel = badge?.label || panel.title || block_id;
    const osc = matched.length ? null : node(JSON.stringify(['osc', host_id, block_id]),
      host_id === hostId ? 'local' : 'remote', panelLabel);
    if (osc !== null) {
      if (focused) focusedNodes.add(osc);
      boundNodes.add(osc);
      // A mesh badge is a label, not an identity. Scope the fallback to its panel.
      const unread_count = badge?.unread_count ?? 0;
      // The DB total already includes local listeners beyond the retained set.
      if (!bindings.has(key) && (!db || host_id !== hostId)) unread += unread_count;
      bindings.set(key, [{ hub: null, listener_id: osc, public_id: null, unread_count }]);
    }
    const boundHubs = new Set(matched.map(({ hub }) => hub));
    const boundHub = boundHubs.size === 1 ? matched[0].hub : null;
    for (const hint of hints) {
      const rawId = hint.sig ?? hint.id;
      const hintedHub = identifier(hint.hub) ? hint.hub : null;
      const matches = (evidence.get(rawId) ?? []).filter(({ hub, signal_id }) => hintedHub !== null ? hub === hintedHub :
        !boundHubs.size || boundHubs.has(hub) || `${hub}:${signal_id}` === rawId);
      if (matches.some((row) => row.listener_id !== undefined)) continue;
      const destinations = new Map(matches.map((row) => [JSON.stringify([row.hub, row.signal_id, row.to_listener_id]), row]));
      const ambiguous = destinations.size > 1;
      const receipt = !ambiguous ? destinations.values().next().value : undefined;
      const hub = ambiguous ? null : receipt?.hub ?? hintedHub ?? boundHub;
      const id = identifier(rawId) ? (hub !== null ? signalKey(hub, receipt?.signal_id ?? rawId) : rawId) : null;
      const origin = matched.filter((row) => row.hub === hub);
      const from = ambiguous ? null : origin.length === 1 ? listenerKey(hub, origin[0].listener_id) : osc;
      const targets = hub === null || receipt ? [] : listeners.filter((row) => row.hub === hub &&
        (row.listener_id === hint.to || row.public_id === hint.to));
      const targetId = receipt?.to_listener_id ?? (targets.length === 1 ? targets[0].listener_id : hint.to);
      const to = ambiguous || targets.length > 1 || !identifier(targetId) || (hub === null && matched.length) ? null :
        hub !== null ? listenerKey(hub, targetId) : JSON.stringify(['osc-peer', host_id, targetId]);
      if (id === null && (from === null || to === null)) continue;
      const envelope = { id, hub, from, to, from_label: from === null ? null : panelLabel,
        to_label: receipt ? targetId : hint.to, ts: hint.ts, preview: hint.preview };
      const reportKey = id === null ? JSON.stringify([from, to]) : signalKey(hub, id);
      const previous = reports.get(reportKey);
      if (!previous) reports.set(reportKey, envelope);
      else if (previous.from !== from || previous.to !== to) {
        reports.set(reportKey, { ...previous, from: null, to: null, from_label: null, to_label: null });
      }
    }
  }
  for (const row of listeners) node(listenerKey(row.hub, row.listener_id), 'local', row.title || row.public_id || row.listener_id);
  const sqliteSignals = inbound.flatMap((row) => {
    const { hub, signal_id, listener_id, from_listener_id, from_title, ts, preview } = row;
    const to = listenerKey(hub, listener_id);
    if (!nodes.has(to)) return [];
    const from = identifier(from_listener_id) ? node(listenerKey(hub, from_listener_id), 'remote', from_title || from_listener_id) : null;
    const unread = row.acknowledged_at_ms == null;
    return [{ id: signalKey(hub, signal_id), hub, from, to, direction: 'inbound', from_label: from_title, to_label: listener_id,
      ts, unread, acknowledged: !unread, preview }];
  });
  const txHints = [...reports.values()];
  for (const { to, to_label } of txHints) if (to !== null) node(to, 'remote', to_label);
  return { nodes: [...nodes.values()], sqliteSignals, txHints, focusedNodes, boundNodes,
    panelBindings: Object.fromEntries(bindings), unreadCount: unread };
}

/** Render the read-only value from observe() against the current Rex panels, without I/O. */
export function projectCitoForPanels(observation, panels = []) {
  const { daemon, db, db_status = 'disabled', hostId = 'local', nowMs } = observation ?? {};
  const topology = projectTopology(panels, db, hostId);
  const hasTopology = topology.nodes.length > 0;
  const lifecycle = db_status === 'degraded' || db_status === 'stale' ? db_status : daemon ? 'running' : 'unloaded';
  const source = db ? 'sqlite' : hasTopology ? 'osc_only' : 'disabled';
  return { ...buildCitoModel({ ...topology, lifecycle, db_status, source, nowMs }),
    citoAvailable: Boolean(daemon || db || hasTopology) };
}

/** Passive Cito view. Use observe for independent polling, or collect for one-shot callers. */
export function createCitoCollector({ citoPort, citoDb = 'auto', citoHostId = 'local', env = process.env,
  configPath = join(homedir(), '.cito', 'config.json'), stateDir = join(homedir(), '.cito'),
  sqliteBin = 'sqlite3', tempRoot = tmpdir(), statFile = stat, fetchHealth = globalThis.fetch,
  healthTimeoutMs = 400, now = Date.now,
} = {}) {
  let lastGoodDb;
  let pending;
  async function readObservation() {
    const port = await resolveCitoPort({ citoPort, env, configPath });
    // An HTTP response can report availability, not select a local file to read.
    const [daemon, result] = await Promise.all([health(fetchHealth, port, healthTimeoutMs), citoDb === 'off' ? { status: 'disabled' } :
      readDb(resolve(citoDb === 'auto' ? join(stateDir, 'state.sqlite') : citoDb), { sqliteBin, tempRoot, statFile })]);
    if (result.status === 'ok') lastGoodDb = result.db;
    else if (result.status === 'disabled') lastGoodDb = undefined;
    const db_status = result.wal && lastGoodDb ? 'stale' : result.status;
    return { daemon, db: db_status === 'stale' ? lastGoodDb : result.db, db_status, hostId: citoHostId, nowMs: now() };
  }
  function observe() {
    return pending ??= readObservation().finally(() => { pending = undefined; });
  }
  async function collect(panels = []) {
    return projectCitoForPanels(await observe(), panels);
  }
  return { collect, observe };
}
