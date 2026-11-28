import { execFile } from 'node:child_process';
import { statSync } from 'node:fs';
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { devNull, homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { bindCitoListener, buildCitoModel, decodeMesh } from '../core/cito-model.mjs';

const runFile = promisify(execFile);
const identifier = (value) => typeof value === 'string' && value.length > 0;
const STAT_KEYS = ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'];

// Read the daemon's local state DB, not the hub DB. Hidden and old hub-incarnation
// traffic is not eligible. Limit preview rows before aggregating the output.
const QUERY = `
WITH listeners AS (
  SELECT hub, listener_id, public_id, session_id, endpoint_pid, substr(title,1,120) AS title
  FROM local_listeners WHERE status IN ('ACTIVE','REBINDING')
  ORDER BY (status = 'ACTIVE') DESC, hub, listener_id LIMIT 200
), eligible AS (
  SELECT s.* FROM local_signals s JOIN local_listeners l USING (hub, listener_id)
  WHERE s.activity_hidden = 0 AND l.status IN ('ACTIVE','REBINDING')
    AND s.hub_url IS l.hub_url AND s.state != 'EXPIRED_UNSENT'
), recent AS (
  SELECT * FROM eligible ORDER BY created_at DESC, hub, signal_id LIMIT 200
)
SELECT (SELECT json_group_array(json_object('hub',hub,'listener_id',listener_id,
  'public_id',public_id,'session_id',session_id,'endpoint_pid',endpoint_pid,'title',title)) FROM listeners) AS listeners,
  (SELECT json_group_array(json_object('hub',hub,'signal_id',signal_id,'listener_id',listener_id,
    'from_listener_id',from_listener_id,'from_title',substr(from_title,1,120),
    'preview',substr(message,1,121))) FROM recent) AS signals,
  (SELECT count(*) FROM eligible WHERE acknowledged_at_ms IS NULL) AS unread;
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

function statOrNull(statFile, path) {
  try { return statFile(path, { bigint: true }); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

function unchanged(before, after) {
  return before === null ? after === null : after !== null && STAT_KEYS.every((key) => before[key] === after[key]);
}

async function readDb(path, { sqliteBin, tempRoot, statFile }) {
  const wal = `${path}-wal`;
  let staging;
  try {
    const before = statOrNull(statFile, path);
    if (!before) return { status: 'absent' };
    const walBefore = statOrNull(statFile, wal);
    if (!before.isFile() || (walBefore && !walBefore.isFile())) return { status: 'degraded' };
    let uri = `${pathToFileURL(path).href}?immutable=1`;
    const stable = () => unchanged(before, statOrNull(statFile, path)) && unchanged(walBefore, statOrNull(statFile, wal));
    if (walBefore) {
      staging = await mkdtemp(join(tempRoot, 'fleet-hub-cito-'));
      const staged = join(staging, 'state.sqlite');
      // Wait for both copies to settle before deleting the temporary directory.
      const copies = await Promise.allSettled([copyFile(path, staged), copyFile(wal, `${staged}-wal`)]);
      if (copies.some((copy) => copy.status === 'rejected') || !stable()) return { status: 'stale' };
      uri = pathToFileURL(staged).href;
    }
    const { stdout } = await runFile(sqliteBin, ['-init', devNull, '-batch', '-bail', '-readonly', '-json', uri, QUERY], {
      encoding: 'utf8', timeout: 2_000, killSignal: 'SIGKILL', maxBuffer: 2 * 1024 * 1024,
    });
    if (!walBefore && !stable()) return { status: 'stale' };
    const [{ listeners, signals, unread }] = JSON.parse(stdout);
    return { status: 'ok', listeners: JSON.parse(listeners), signals: JSON.parse(signals), unread };
  } catch (error) {
    return { status: error.code === 'ENOENT' ? 'absent' : 'degraded' };
  } finally {
    if (staging) await rm(staging, { recursive: true, force: true });
  }
}

function project(panels, db, hostId) {
  const listeners = db.listeners ?? [];
  const nodes = new Map();
  const edges = [];
  const sqliteSignals = [];
  const txHints = [];
  let unread = 0;
  const listenerKey = (hub, id) => JSON.stringify(['listener', hub, id]);
  function node(id, rail, label, fallback) {
    const title = typeof label === 'string' && label.trim() ? label : undefined;
    const existing = nodes.get(id);
    if (!existing) nodes.set(id, { id, rail, label: title, fallback });
    else if (!existing.label && title) existing.label = title;
    return id;
  }
  for (const panel of panels) {
    const badge = decodeMesh(panel.meta?.mesh);
    const listener = bindCitoListener(panel.stale ? { ...panel, pid: null } : panel, listeners, hostId);
    if (!badge && !listener) continue;
    if (badge) unread += badge.unread_count;
    const from = listener ? node(listenerKey(listener.hub, listener.listener_id), 'local', listener.title || badge?.label) :
      node(JSON.stringify(['osc', panel.host_id, panel.block_id]), panel.host_id === hostId ? 'local' : 'remote', badge.label);
    const hints = panel.detail?.cito_tx;
    for (const hint of Array.isArray(hints) ? hints : hints ? [hints] : []) {
      if (!identifier(hint?.to)) continue;
      const target = listener && listeners.find((row) => row.hub === listener.hub &&
        (row.listener_id === hint.to || row.public_id === hint.to));
      const to = node(listener ? listenerKey(listener.hub, target?.listener_id ?? hint.to) :
        JSON.stringify(['osc-peer', panel.host_id, hint.to]), target ? 'local' : 'remote', target?.title, hint.to);
      const id = hint.sig ?? hint.id;
      edges.push({ from, to });
      txHints.push({ from, to, id: listener && identifier(id) ? JSON.stringify([listener.hub, id]) : id,
        preview: hint.preview });
    }
  }
  for (const listener of listeners) node(listenerKey(listener.hub, listener.listener_id), 'local', listener.title);
  for (const row of db.signals ?? []) {
    if (!identifier(row.from_listener_id)) continue;
    const to = listenerKey(row.hub, row.listener_id);
    if (!nodes.has(to)) continue;
    const from = node(listenerKey(row.hub, row.from_listener_id), 'remote', row.from_title);
    edges.push({ from, to });
    sqliteSignals.push({ id: JSON.stringify([row.hub, row.signal_id]), from, to, direction: 'inbound', preview: row.preview });
  }
  return { nodes: [...nodes.values()].map(({ id, rail, label, fallback }) => ({ id, rail, label: label || fallback })),
    edges, sqliteSignals, txHints, unreadCount: db.unread ?? unread };
}

/** Passive Cito view. Call collect with the latest Rex panels to reconcile OSC and DB observations. */
export function createCitoCollector({ citoPort, citoDb = 'auto', citoHostId = 'local', env = process.env,
  configPath = join(homedir(), '.cito', 'config.json'), stateDir = join(homedir(), '.cito'),
  sqliteBin = 'sqlite3', tempRoot = tmpdir(), statFile = statSync, fetchHealth = globalThis.fetch,
  healthTimeoutMs = 400,
} = {}) {
  async function collect(panels = []) {
    const port = await resolveCitoPort({ citoPort, env, configPath });
    // An HTTP response can report availability, not select a local file to read.
    const [daemon, db] = await Promise.all([health(fetchHealth, port, healthTimeoutMs), citoDb === 'off' ? { status: 'off' } :
      readDb(resolve(citoDb === 'auto' ? join(stateDir, 'state.sqlite') : citoDb), { sqliteBin, tempRoot, statFile })]);
    const lifecycle = db.status === 'degraded' || db.status === 'stale' ? db.status : daemon ? 'running' : 'unloaded';
    const source = db.status === 'ok' ? 'sqlite' : db.status === 'off' ? 'disabled' : 'osc_only';
    const topology = project(panels, db, citoHostId);
    return { ...buildCitoModel({ ...topology, lifecycle, db_status: db.status, source }),
      citoAvailable: Boolean(daemon || db.status === 'ok' || topology.nodes.length) };
  }
  return { collect };
}
