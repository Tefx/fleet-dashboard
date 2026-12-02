import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { devNull, homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { bindCitoListeners, buildCitoModel, decodeMesh } from '../core/cito-model.mjs';
import { panelKey } from '../core/normalize.mjs';

const runFile = promisify(execFile);
const DIRECTORY_INTERVAL_MS = 20_000;
const DIRECTORY_BYTES = 256 * 1024;
const RECEIPT_HISTORY_LIMIT = 4096;
const identifier = (value) => typeof value === 'string' && value.length > 0;
const STAT_KEYS = ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'];
const listenerKey = (hub, id) => JSON.stringify(['listener', hub, id]);
const signalKey = (hub, id) => JSON.stringify([hub, id]);
const SCHEMA = `SELECT
  EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'local_sent_idempotency') AS has_sent,
  EXISTS(SELECT 1 FROM pragma_table_info('local_listeners') WHERE name = 'harness') AS has_harness,
  EXISTS(SELECT 1 FROM pragma_table_info('local_signals') WHERE name = 'from_harness') AS has_from_harness;`;
const SENT = `SELECT json_group_array(json_object('hub',hub,'signal_id',signal_id,'to_listener_id',to_listener_id))
  FROM (SELECT hub, signal_id, to_listener_id FROM local_sent_idempotency
    WHERE status != 'PENDING_PUBLISH' AND signal_id != '' ORDER BY rowid DESC LIMIT 200)`;

// Read the daemon's local state DB, not the hub DB. Hidden and old hub-incarnation
// traffic is not eligible. Bound previews to retained recipients; count all eligible unread rows.
const query = ({ has_sent, has_harness, has_from_harness }) => `
WITH listeners AS (
  SELECT hub, listener_id, public_id, session_id, endpoint_pid, substr(title,1,120) AS title,
    ${has_harness ? 'harness' : 'NULL'} AS harness
  FROM local_listeners WHERE status IN ('ACTIVE','REBINDING')
  ORDER BY (status = 'ACTIVE') DESC, hub, listener_id LIMIT 200
), eligible AS (
  SELECT s.* FROM local_signals s JOIN local_listeners l USING (hub, listener_id)
  WHERE s.activity_hidden = 0 AND l.status IN ('ACTIVE','REBINDING')
    AND s.hub_url IS l.hub_url AND s.state != 'EXPIRED_UNSENT'
), recent AS (
  SELECT e.* FROM eligible e JOIN listeners USING (hub, listener_id)
  ORDER BY (acknowledged_at_ms IS NULL) DESC, created_at DESC, hub, signal_id, listener_id LIMIT 200
), unread_by_listener AS (
  SELECT hub, listener_id, count(*) AS n FROM eligible WHERE acknowledged_at_ms IS NULL GROUP BY hub, listener_id
)
SELECT (SELECT json_group_array(json_object('hub',l.hub,'listener_id',l.listener_id,
  'public_id',public_id,'session_id',session_id,'endpoint_pid',endpoint_pid,'title',title,'harness',harness,
  'unread_count',coalesce(u.n,0))) FROM listeners l LEFT JOIN unread_by_listener u USING (hub, listener_id)) AS listeners,
  (SELECT json_group_array(json_object('hub',hub,'signal_id',signal_id,'listener_id',listener_id,
    'from_listener_id',from_listener_id,'from_title',substr(from_title,1,120),
    'from_harness',${has_from_harness ? 'from_harness' : 'NULL'},
    'ts',created_at,'acknowledged_at_ms',acknowledged_at_ms,'preview',message)) FROM recent) AS signals,
  (SELECT coalesce(sum(n),0) FROM unread_by_listener) AS unread,
  (${has_sent ? SENT : "SELECT '[]'"}) AS sent;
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
    const url = `http://127.0.0.1:${port}/health`;
    const options = { method: 'GET', signal, redirect: 'error' };
    let response;
    try {
      response = await fetchHealth(url, options);
    } catch (error) {
      // Older fetch implementations can reuse a socket the server just closed.
      const socketClosed = [error?.cause?.code, error?.code].some((code) => code === 'ECONNRESET' || code === 'UND_ERR_SOCKET');
      if (signal.aborted || !socketClosed) return false;
      response = await fetchHealth(url, options);
    }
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
    const run = async (sql) => {
      const { stdout } = await runFile(sqliteBin, ['-init', devNull, '-batch', '-bail', '-readonly', '-json', uri, sql], {
        encoding: 'utf8', timeout: 2_000, killSignal: 'SIGKILL', maxBuffer: 2 * 1024 * 1024,
      });
      return JSON.parse(stdout)[0];
    };
    // Probe optional schema pieces independently on the staged copy or the
    // immutable URI, whose source fingerprint is checked after both reads.
    const { listeners, signals, unread, sent } = await run(query(await run(SCHEMA)));
    if (!walBefore && !(await stable())) return { status: 'stale' };
    return { status: 'ok', db: { listeners: JSON.parse(listeners), signals: JSON.parse(signals), sent: JSON.parse(sent), unread } };
  } catch (error) {
    if (error.code === 'ENOENT' && error.syscall === `spawn ${sqliteBin}`) return { status: 'disabled' };
    return { status: 'degraded' };
  } finally {
    if (staging) await rm(staging, { recursive: true, force: true }).catch(() => {});
  }
}

async function readDirectory(hub, port, { citoBin, configPath, env }) {
  try {
    const { stdout } = await runFile(citoBin, ['find', '--json', '--hub', hub, '--limit', '50'], {
      encoding: 'utf8', timeout: 2_000, killSignal: 'SIGKILL', maxBuffer: DIRECTORY_BYTES,
      env: { ...env, CITO_CONFIG_PATH: configPath, CITO_DAEMON_PORT: String(port), CITO_DISABLE_UI: '1' },
    });
    const { peers } = JSON.parse(stdout);
    if (!Array.isArray(peers)) return undefined;
    return peers.flatMap((row) => {
      if (!row || row.hub !== hub || !identifier(row.session_id) || !identifier(row.listener_id ?? row.public_id)) return [];
      return [{ hub, session_id: row.session_id, listener_id: row.listener_id ?? row.public_id,
        public_id: identifier(row.public_id) ? row.public_id : null }];
    });
  } catch { return undefined; }
}

// A literal DB ID takes precedence over a qualified spelling in the same hub.
function indexEvidence(inbound, sent, dbKeys) {
  const aliases = new Map();
  for (const rows of [inbound, sent]) for (const row of rows) {
    const { hub, signal_id } = row;
    const qualified = `${hub}:${signal_id}`;
    const ids = [signal_id];
    if (qualified !== signal_id && !dbKeys.has(signalKey(hub, qualified))) ids.push(qualified);
    for (const id of ids) {
      if (!aliases.has(id)) aliases.set(id, []);
      aliases.get(id).push(row);
    }
  }
  return aliases;
}

// An alias is usable only when all evidence in its hub names the same value.
function indexUnique(rows, keys, value) {
  const index = new Map();
  for (const row of rows) for (const id of keys(row)) {
    if (!identifier(id)) continue;
    const key = listenerKey(row.hub, id);
    const candidate = value(row);
    if (!index.has(key)) index.set(key, candidate);
    else if (index.get(key) !== candidate) index.set(key, null);
  }
  return index;
}

function panelOwnership(panels, listeners, hostId) {
  const matches = new Map();
  const owners = new Map();
  const sidOwners = new Map();
  function prefer(index, id, rank, key) {
    const previous = index.get(id);
    if (!previous || rank > previous.rank || (rank === previous.rank && key < previous.key)) {
      index.set(id, { rank, key });
    }
  }
  for (const panel of panels) {
    const key = panelKey(panel.host_id, panel.block_id);
    const sid = !panel.meta?.sid_truncated && panel.meta?.sid;
    const candidates = bindCitoListeners(panel, listeners, hostId);
    matches.set(key, candidates);
    if (!panel.stale && identifier(sid)) prefer(sidOwners, sid, Number(panel.host_id === hostId), key);
    for (const row of candidates) {
      const localPid = panel.host_id === hostId && Number.isSafeInteger(panel.pid) && panel.pid > 0 && panel.pid === row.endpoint_pid;
      // Live SID > live local PID > historical SID; only a local PID corroborates a SID.
      const rank = (panel.stale ? 0 : 4) + (identifier(sid) ? 2 : 0) + Number(localPid);
      prefer(owners, listenerKey(row.hub, row.listener_id), rank, key);
    }
  }
  return { matches, owners, sidOwners };
}

function reconcileReceipts(dbKeys, hints, previousReceipts) {
  const activeOscIds = new Set(hints.map(({ id }) => id));
  const receipts = new Map();
  const sqliteByOsc = new Map();
  for (const [key, priorOscId] of previousReceipts ?? []) {
    // A canonical SQLite key always owns itself, even if previously used as an alias.
    const oscId = dbKeys.has(priorOscId) ? undefined : priorOscId;
    if (dbKeys.has(key) || activeOscIds.has(oscId)) {
      receipts.set(key, oscId);
      if (oscId !== undefined) sqliteByOsc.set(oscId, key);
    }
  }
  const exact = new Set();
  const candidates = new Map();
  for (const { id, receiptKey: key } of hints) {
    if (key === null) continue;
    if (id === key) exact.add(key);
    else if (!dbKeys.has(id) && !receipts.has(id) && (sqliteByOsc.get(id) ?? key) === key) {
      // Competing panel-scoped IDs cannot both claim a single SQLite delivery.
      if (!candidates.has(key)) candidates.set(key, id);
      else if (candidates.get(key) !== id) candidates.set(key, null);
    }
  }
  for (const key of dbKeys) {
    const priorOscId = receipts.get(key);
    const candidate = candidates.get(key);
    const oscId = candidate === null ? undefined : priorOscId ?? candidate;
    receipts.set(key, oscId);
    if (oscId !== undefined) sqliteByOsc.set(oscId, key);
    else if (priorOscId !== undefined) sqliteByOsc.delete(priorOscId);
  }
  return { receipts, sqliteByOsc, exact };
}

function receiptIdentity(id, alias, provisional = false) {
  return { id, ...(alias !== undefined && { receipt_aliases: [alias], ...(provisional === true && { provisional_id: true }) }) };
}

function projectTopology(panels, db, hostId, directory = [], previousReceipts) {
  const inbound = db?.signals ?? [];
  const sent = db?.sent ?? [];
  const inboundKeys = new Set(inbound.map(({ hub, signal_id }) => signalKey(hub, signal_id)));
  const dbKeys = new Set([...inboundKeys, ...sent.map(({ hub, signal_id }) => signalKey(hub, signal_id))]);
  const evidence = indexEvidence(inbound, sent, dbKeys);
  const addresses = ({ listener_id, public_id }) => [listener_id, public_id];
  const dbListeners = db?.listeners ?? [];
  const localAliases = indexUnique(dbListeners, addresses, ({ listener_id }) => listener_id);
  const localId = (hub, id) => localAliases.get(listenerKey(hub, id));
  const directoryRows = directory.flatMap((row) => {
    const ids = new Set(addresses(row).map((id) => localId(row.hub, id)).filter(identifier));
    if (ids.size > 1) return [];
    return [{ ...row, original_id: row.listener_id, listener_id: ids.values().next().value ?? row.listener_id }];
  });
  const aliases = indexUnique([...dbListeners, ...directoryRows], (row) => [...addresses(row), row.original_id],
    ({ listener_id }) => listener_id);
  const canonical = (hub, id) => aliases.get(listenerKey(hub, id)) ?? id;
  const listenerIds = ({ listener_id }) => [listener_id];
  const sessions = indexUnique(directoryRows, listenerIds, ({ session_id }) => session_id);
  const publicIds = indexUnique(directoryRows.filter(({ hub, listener_id, public_id }) =>
    identifier(public_id) && canonical(hub, public_id) === listener_id), listenerIds, ({ public_id }) => public_id);
  const listeners = dbListeners.map((row) => {
    const key = listenerKey(row.hub, row.listener_id);
    return { ...row, public_id: row.public_id ?? publicIds.get(key) ?? null, session_id: row.session_id ?? sessions.get(key) };
  });
  const localKeys = new Set(listeners.map(({ hub, listener_id }) => listenerKey(hub, listener_id)));
  const remoteRows = new Map(directoryRows.filter(({ hub, listener_id, session_id }) => {
    const key = listenerKey(hub, listener_id);
    return !localKeys.has(key) && sessions.get(key) === session_id;
  }).map((row) => [listenerKey(row.hub, row.listener_id), row]));
  const remoteAddresses = new Set([...inbound.map(({ hub, from_listener_id }) => [hub, from_listener_id]),
    ...sent.map(({ hub, to_listener_id }) => [hub, to_listener_id])]
    .filter(([, id]) => identifier(id)).map(([hub, id]) => listenerKey(hub, canonical(hub, id))));
  const { matches, owners, sidOwners } = panelOwnership(panels, [...listeners, ...remoteRows.values()], hostId);
  const nodes = new Map();
  const listenerTitles = new Map(listeners.map(({ hub, listener_id, title }) => [listenerKey(hub, listener_id), title?.trim()]));
  const bindings = new Map();
  const oscHints = [];
  const focusedNodes = new Set();
  const boundNodes = new Set();
  let unread = db?.unread ?? 0;
  function node(id, rail, label, kind, hub, panel_key = null) {
    const existing = nodes.get(id);
    if (!existing) nodes.set(id, { id, rail, label, kind, hub, panel_key });
    else if (kind === 'human') existing.kind = kind;
    return id;
  }
  for (const panel of panels) {
    const { host_id, block_id, focused } = panel;
    const key = panelKey(host_id, block_id);
    const badge = decodeMesh(panel.meta?.mesh);
    const panelLabel = panel.callsign?.trim() || panel.repo_name?.trim() || badge?.label || panel.title?.trim() || 'Agent';
    const tx = panel.detail?.cito_tx;
    const hints = panel.stale ? [] : (Array.isArray(tx) ? tx : [tx])
      .filter((hint) => identifier(hint?.to) || identifier(hint?.sig ?? hint?.id));
    const candidates = matches.get(key);
    const matched = candidates.filter(({ hub, listener_id }) => {
      const id = listenerKey(hub, listener_id);
      return owners.get(id)?.key === key && (localKeys.has(id) || remoteAddresses.has(id) || (!panel.stale && (badge || hints.length)));
    });
    const sidOwner = !panel.meta?.sid_truncated && sidOwners.get(panel.meta?.sid);
    if (!matched.length && (panel.stale || candidates.some(({ hub, listener_id }) =>
      owners.get(listenerKey(hub, listener_id))?.key !== key) || (sidOwner && sidOwner.key !== key))) continue;
    const hasLocal = matched.some(({ hub, listener_id }) => localKeys.has(listenerKey(hub, listener_id)));
    const oscUnread = !hasLocal && !panel.stale && (!db || host_id !== hostId) ? badge?.unread_count ?? null : null;
    unread += oscUnread ?? 0;
    if (matched.length) bindings.set(key, matched.map(({ hub, listener_id, public_id, unread_count, harness }, i) => {
      const id = listenerKey(hub, listener_id);
      const human = harness === 'human';
      node(id, localKeys.has(id) ? 'local' : 'remote', listenerTitles.get(id) || (human ? '@Human' : panelLabel),
        human ? 'human' : 'agent', hub, key);
      boundNodes.add(id);
      if (focused) focusedNodes.add(id);
      // A badge is panel-scoped; never credit it once per directory match.
      return { hub, listener_id, public_id, unread_count: unread_count ?? (i === 0 ? oscUnread : null) };
    }));
    if (!badge && !matched.length && !hints.length) continue;
    const osc = matched.length ? null : node(JSON.stringify(['osc', host_id, block_id]),
      host_id === hostId ? 'local' : 'remote', panelLabel, 'agent', null, key);
    if (osc !== null) {
      if (focused) focusedNodes.add(osc);
      boundNodes.add(osc);
      // A mesh badge is a label, not an identity. Scope the fallback to its panel.
      bindings.set(key, [{ hub: null, listener_id: osc, public_id: null, unread_count: oscUnread }]);
    }
    const boundHubs = new Set(matched.map(({ hub }) => hub));
    const boundHub = boundHubs.size === 1 ? matched[0].hub : null;
    for (const hint of hints) {
      const rawId = hint.sig ?? hint.id;
      const hintedHub = identifier(hint.hub) ? hint.hub : null;
      const matches = (evidence.get(rawId) ?? []).filter((row) => {
        const { hub, signal_id } = row;
        if (hintedHub !== null ? hub !== hintedHub : boundHubs.size && !boundHubs.has(hub) && `${hub}:${signal_id}` !== rawId) {
          return false;
        }
        const matchedAtHub = matched.filter((listener) => listener.hub === hub);
        const target = identifier(hint.to) ? canonical(hub, hint.to) : null;
        if (row.to_listener_id !== undefined) {
          // Sent records prove a local send, but do not identify its listener.
          return (matchedAtHub.length > 0 || (hintedHub !== null && host_id === hostId)) &&
            (target === null || target === canonical(hub, row.to_listener_id));
        }
        const receiver = canonical(hub, row.listener_id);
        const sender = identifier(row.from_listener_id) ? canonical(hub, row.from_listener_id) : null;
        if (matchedAtHub.length) {
          return (matchedAtHub.some(({ listener_id }) => listener_id === receiver) &&
            (target === null || target === sender || target === receiver)) ||
            (matchedAtHub.some(({ listener_id }) => listener_id === sender) && (target === null || target === receiver));
        }
        if (target === null || target !== receiver) return false;
        if (sender === null) return true;
        const senderKey = listenerKey(hub, sender);
        const owner = owners.get(senderKey);
        return !localKeys.has(senderKey) && (!owner || owner.key === key);
      });
      const receipts = new Set(matches.map(({ hub, signal_id }) => signalKey(hub, signal_id)));
      const destinations = new Map(matches.filter((row) => row.to_listener_id !== undefined)
        .map((row) => [JSON.stringify([row.hub, canonical(row.hub, row.to_listener_id)]), row]));
      const ambiguous = receipts.size > 1 || destinations.size > 1;
      // The reported OSC ID does not depend on directory/SQLite resolution.
      // An unqualified receipt is panel-scoped.
      const id = identifier(rawId) ? (hintedHub === null ? JSON.stringify(['osc-receipt', key, rawId]) :
        signalKey(hintedHub, rawId)) : null;
      const receiptKey = !ambiguous && receipts.size === 1 ? receipts.values().next().value : null;
      oscHints.push({ id, receiptKey, ambiguous, receipt: destinations.values().next().value,
        hint, hintedHub, boundHub, matched, osc, host_id, panelLabel });
    }
  }
  const { receipts, sqliteByOsc, exact } = reconcileReceipts(dbKeys, oscHints, previousReceipts);
  const reports = new Map();
  for (const { id, receiptKey, ambiguous, receipt, hint, hintedHub, boundHub, matched, osc, host_id, panelLabel } of oscHints) {
    const priorKey = sqliteByOsc.get(id);
    const correlated = receiptKey !== null && (receiptKey === id || receiptKey === priorKey);
    if (inboundKeys.has(id) || (correlated && inboundKeys.has(receiptKey))) continue;
    const hub = ambiguous ? null : (correlated ? receipt?.hub : null) ?? hintedHub ?? boundHub;
    const origin = matched.filter((row) => row.hub === hub);
    const from = ambiguous ? null : origin.length === 1 ? listenerKey(hub, origin[0].listener_id) : osc;
    const target = (correlated ? receipt?.to_listener_id : null) ?? hint.to;
    const alias = hub !== null && identifier(target) ? aliases.get(listenerKey(hub, target)) : undefined;
    const targetId = alias ?? target;
    const to = ambiguous || alias === null || !identifier(targetId) || (hub === null && matched.length) ? null :
      hub !== null ? listenerKey(hub, targetId) : JSON.stringify(['osc-peer', host_id, targetId]);
    if (id === null && (from === null || to === null)) continue;
    const useCanonical = correlated && (exact.has(receiptKey) || hintedHub !== null ||
      (receipt && `${receipt.hub}:${receipt.signal_id}` === (hint.sig ?? hint.id)));
    const canonicalAlias = correlated ? receiptKey : (priorKey !== undefined && !dbKeys.has(priorKey) ? priorKey : undefined);
    const identity = useCanonical ? receiptIdentity(receiptKey, receipts.get(receiptKey), false) :
      receiptIdentity(id, canonicalAlias, canonicalAlias !== undefined && canonicalAlias !== id);
    const envelope = { ...identity, hub, from, to, from_label: from === null ? null : panelLabel, ts: hint.ts, preview: hint.preview };
    const reportKey = correlated ? receiptKey : id ?? JSON.stringify([from, to]);
    const previous = reports.get(reportKey);
    if (!previous) reports.set(reportKey, envelope);
    else if (previous.from !== from || previous.to !== to) {
      reports.set(reportKey, { ...previous, from: null, to: null, from_label: null });
    }
  }
  for (const { hub, listener_id, harness } of listeners) {
    const id = listenerKey(hub, listener_id);
    const kind = harness === 'human' ? 'human' : identifier(harness) ? 'agent' : 'peer';
    node(id, 'local', listenerTitles.get(id) || (kind === 'human' ? '@Human' : kind === 'agent' ? 'Agent' : 'Peer'), kind, hub);
  }
  const sqliteSignals = inbound.flatMap((row) => {
    const { hub, signal_id, listener_id, from_listener_id, from_title, from_harness, ts, preview } = row;
    const to = listenerKey(hub, listener_id);
    if (!nodes.has(to)) return [];
    let from = null;
    if (identifier(from_listener_id)) {
      const id = listenerKey(hub, canonical(hub, from_listener_id));
      const title = from_title?.trim();
      const human = from_harness === 'human';
      from = node(id, 'remote', title || (human ? '@Human' : 'Peer'), human ? 'human' : 'peer', hub);
    }
    const unread = row.acknowledged_at_ms == null;
    const key = signalKey(hub, signal_id);
    return [{ ...receiptIdentity(key, receipts.get(key)), hub, from, to, direction: 'inbound', from_label: from_title,
      ts, unread, acknowledged: !unread, preview }];
  });
  const txHints = [...reports.values()];
  for (const { to, hub } of txHints) {
    if (to !== null) node(to, 'remote', 'Peer', 'peer', hub);
  }
  // SQLite retains at most 400 rows. Evict older OSC-only associations first.
  for (const key of receipts.keys()) {
    if (receipts.size <= RECEIPT_HISTORY_LIMIT) break;
    if (!dbKeys.has(key)) receipts.delete(key);
  }
  return { receipts, topology: { nodes: [...nodes.values()], sqliteSignals, txHints, focusedNodes, boundNodes,
    panelBindings: Object.fromEntries(bindings), unreadCount: unread } };
}

function project(observation, panels, previousReceipts) {
  const { daemon, db, db_status = 'disabled', hostId = 'local', nowMs, directory } = observation ?? {};
  const { topology, receipts } = projectTopology(panels, db, hostId, directory, previousReceipts);
  const hasTopology = topology.nodes.length > 0;
  const lifecycle = db_status === 'degraded' || db_status === 'stale' ? db_status : daemon ? 'running' : 'unloaded';
  const source = db ? 'sqlite' : hasTopology ? 'osc_only' : 'disabled';
  const unreadCount = db_status === 'degraded' && source === 'disabled' ? null : topology.unreadCount;
  return { receipts, model: { ...buildCitoModel({ ...topology, lifecycle, db_status, source, unreadCount, nowMs }),
    citoAvailable: Boolean(daemon || db || hasTopology) } };
}

/** Render one observation against the current Rex panels, without I/O or history. */
export function projectCitoForPanels(observation, panels = []) {
  return project(observation, panels).model;
}

/** A publishing stream retains receipt IDs across consecutive projections. */
export function createCitoProjection() {
  let receipts;
  return (observation, panels = []) => {
    const next = project(observation, panels, receipts);
    receipts = next.receipts;
    return next.model;
  };
}

/** Passive Cito view. Call observe from the independent poller, not from Rex or HTTP handlers.
 * FLEET_CITO_HUB (or citoHub) opts in to identity lookup against one configured hub.
 */
export function createCitoCollector({ citoPort, citoDb = 'auto', citoHostId = 'local', env = process.env,
  configPath = env.CITO_CONFIG_PATH ?? join(homedir(), '.cito', 'config.json'), stateDir = join(homedir(), '.cito'),
  sqliteBin = 'sqlite3', tempRoot = tmpdir(), statFile = stat, fetchHealth = globalThis.fetch,
  healthTimeoutMs = 400, now = Date.now, citoHub = env.FLEET_CITO_HUB, citoBin = 'cito', monotonicNow = () => performance.now(),
} = {}) {
  const project = createCitoProjection();
  let lastGood;
  let pending;
  let directory;
  let nextLookup = -Infinity;
  async function readObservation() {
    const port = await resolveCitoPort({ citoPort, env, configPath });
    // An HTTP response can report availability, not select a local file or hub.
    const dbRead = (citoDb === 'off' ? Promise.resolve({ status: 'disabled' }) :
      readDb(resolve(citoDb === 'auto' ? join(stateDir, 'state.sqlite') : citoDb), { sqliteBin, tempRoot, statFile }))
      .then((result) => ({ ...result, nowMs: now() }));
    const daemonRead = health(fetchHealth, port, healthTimeoutMs).then(async (daemon) => {
      const tick = monotonicNow();
      // Never run an unscoped search, or ask the CLI to start an unavailable daemon.
      if (!daemon) directory = undefined;
      else if (typeof citoHub === 'string' && /^[a-z0-9][a-z0-9_-]{0,31}$/.test(citoHub) && tick >= nextLookup) {
        nextLookup = tick + DIRECTORY_INTERVAL_MS;
        directory = await readDirectory(citoHub, port, { citoBin, configPath, env });
      }
      return daemon;
    });
    const [result, daemon] = await Promise.all([dbRead, daemonRead]);
    const { db, nowMs, status } = result;
    if (status === 'ok') lastGood = { db, nowMs };
    else if (status === 'disabled') lastGood = undefined;
    const stale = lastGood && (status === 'stale' || status === 'degraded');
    return { daemon, directory, hostId: citoHostId,
      ...(stale ? { ...lastGood, db_status: 'stale' } : { db, nowMs, db_status: status }) };
  }
  function observe() {
    return pending ??= readObservation().finally(() => { pending = undefined; });
  }
  async function collect(panels = []) {
    return project(await observe(), panels);
  }
  return { collect, observe };
}
