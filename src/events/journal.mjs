import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, open } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const DAY = 86_400_000;
const schema = `
PRAGMA journal_mode=WAL;
BEGIN IMMEDIATE;
CREATE TABLE IF NOT EXISTS journal_meta (id INTEGER PRIMARY KEY CHECK(id=1), epoch TEXT NOT NULL, floor INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS source_state (source TEXT PRIMARY KEY, state TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL, dedupe_key TEXT,
  type TEXT NOT NULL, ts_ms INTEGER NOT NULL, recorded_ms INTEGER NOT NULL, data TEXT NOT NULL, UNIQUE(source,dedupe_key));
CREATE TABLE IF NOT EXISTS deliveries (id TEXT PRIMARY KEY, active INTEGER NOT NULL, cursor INTEGER NOT NULL,
  retry_seq INTEGER, attempts INTEGER NOT NULL DEFAULT 0, retry_at_ms INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0, last_failed_seq INTEGER, last_failure TEXT);
CREATE TABLE IF NOT EXISTS failed_deliveries (id TEXT NOT NULL, seq INTEGER NOT NULL, reason TEXT NOT NULL,
  failed_ms INTEGER NOT NULL, PRIMARY KEY(id,seq));`;
const bounds = 'SELECT epoch,floor,max(floor,coalesce((SELECT max(seq) FROM events),0)) AS tail FROM journal_meta';
const sqlText = s => "'" + s.replaceAll("'", "''") + "'";
const integer = n => {
  if (!Number.isSafeInteger(n) || n < 0) throw new TypeError('Expected a nonnegative safe integer');
  return String(n);
};
const validType = s => typeof s === 'string' && /^[a-z][a-z0-9_.-]{0,79}$/.test(s);
export { validType as isEventType };

function sqlite(binary, db, statement) {
  return new Promise((accept, reject) => {
    const proc = execFile(binary, ['-batch', '-bail', '-init', '/dev/null', '-cmd', '.timeout 5000', '-json', db],
      { timeout: 15000, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => error ? reject(error) : accept(stdout.trim()));
    proc.stdin.on('error', () => {});
    proc.stdin.end(statement);
  });
}

export async function openEventJournal({ db, sqliteBin = 'sqlite3', retentionMs = 7 * DAY, now = Date.now }) {
  if (typeof db !== 'string' || !db.trim()) throw new TypeError('An event journal database path is required');
  if (!Number.isSafeInteger(retentionMs) || retentionMs <= 0) throw new TypeError('Invalid event journal retention');
  const path = resolve(db);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await (await open(path, 'a', 0o600)).close();
  const run = sql => sqlite(sqliteBin, path, sql);
  const query = async sql => JSON.parse(await run(sql) || '[]');
  await run(schema + `INSERT OR IGNORE INTO journal_meta VALUES(1,${sqlText(randomUUID())},0); COMMIT;`);
  let [{ epoch, floor, tail }] = await query(bounds);
  const states = new Map((await query('SELECT source,state FROM source_state')).map(row => [row.source, row.state]));
  const listeners = new Set();
  let pending = Promise.resolve();
  function serial(action) {
    const result = pending.then(action);
    pending = result.catch(() => {});
    return result;
  }
  async function prune() {
    const cutoff = Math.max(0, now() - retentionMs);
    // Keep a contiguous suffix, including all still-pending enabled webhook deliveries.
    const [{ boundary }] = await query(`BEGIN IMMEDIATE;
      UPDATE journal_meta SET floor=coalesce((SELECT max(seq) FROM events WHERE seq < coalesce((SELECT min(seq) FROM events
        WHERE recorded_ms >= ${integer(cutoff)} OR seq > (SELECT coalesce(min(cursor),9223372036854775807) FROM deliveries WHERE active=1)),
        9223372036854775807)),floor);
      DELETE FROM events WHERE seq <= (SELECT floor FROM journal_meta);
      DELETE FROM failed_deliveries WHERE failed_ms < ${integer(cutoff)};
      COMMIT; SELECT floor AS boundary FROM journal_meta;`);
    floor = boundary;
  }
  await prune();
  const timer = setInterval(() => serial(prune).catch(error => console.error('Fleet event retention:', error.message)), Math.min(retentionMs, 3_600_000));
  timer.unref();

  function checkCursor(seq) {
    if (!Number.isSafeInteger(seq) || seq < 0) throw new TypeError('Invalid event cursor');
    if (seq < floor || seq > tail) {
      const err = new RangeError('Event cursor outside retained journal'); err.code = 'EVENT_GAP'; throw err;
    }
  }
  function state(key) { return states.has(key) ? JSON.parse(states.get(key)) : null; }
  async function commitUnlocked(key, value, events) {
    if (typeof key !== 'string' || !key.length || key.includes('\0') || key.length > 256) throw new TypeError('Invalid event source');
    const stateJson = JSON.stringify(value);
    if (stateJson === undefined || !Array.isArray(events)) throw new TypeError('Invalid event batch');
    if (states.get(key) === stateJson && !events.length) return;
    const stamp = integer(now()), source = sqlText(key);
    const inserts = events.map(event => {
      if (!isValidEvent(event)) throw new TypeError('Invalid event record');
      const data = JSON.stringify(event.data);
      if (Buffer.byteLength(data) > 8192) throw new RangeError('Event exceeds the 8 KiB payload limit');
      const dedupe = event.dedupe_key == null ? 'NULL' : sqlText(event.dedupe_key);
      return `INSERT INTO events(source,dedupe_key,type,ts_ms,recorded_ms,data) VALUES(${source},${dedupe},${sqlText(event.type)},${integer(event.ts_ms)},${stamp},${sqlText(data)}) ON CONFLICT(source,dedupe_key) DO NOTHING;`;
    });
    const [meta] = await query(`BEGIN IMMEDIATE;
      ${inserts.join('\n')}
      INSERT INTO source_state VALUES(${source},${sqlText(stateJson)}) ON CONFLICT(source) DO UPDATE SET state=excluded.state;
      COMMIT; ${bounds};`);
    states.set(key, stateJson);
    const changed = meta.tail > tail; tail = meta.tail; floor = meta.floor;
    if (changed) for (const listener of listeners) {
      try { listener(); } catch (error) { console.error('Fleet event listener:', error.message); }
    }
  }
  function isValidEvent(event) {
    return event && validType(event.type) && event.data && typeof event.data === 'object' && !Array.isArray(event.data) &&
      (event.dedupe_key == null || (typeof event.dedupe_key === 'string' && event.dedupe_key.length > 0 &&
        event.dedupe_key.length <= 1024 && !event.dedupe_key.includes('\0')));
  }
  function id(seq) { return epoch + ':' + seq; }
  async function readPage(after, types, limit) {
    checkCursor(after);
    const until = tail;
    if (after === until) return { events: [], cursor: until };
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new RangeError('Invalid event page size');
    if (types && (!Array.isArray(types) || !types.length || !types.every(validType))) throw new TypeError('Invalid event types');
    const filter = types ? ' AND type IN (' + types.map(sqlText).join(',') + ')' : '';
    const records = await query(`SELECT seq,type,ts_ms,data FROM events WHERE seq>${integer(after)} AND seq<=${integer(until)}${filter} ORDER BY seq LIMIT ${limit}`);
    const events = records.map(e => ({ event_id: id(e.seq), event_seq: e.seq, type: e.type, ts_ms: e.ts_ms, data: JSON.parse(e.data) }));
    return { events, cursor: records.length === limit ? records.at(-1).seq : until };
  }
  return {
    state, id, checkCursor,
    get epoch() { return epoch; }, get floor() { return floor; }, get tail() { return tail; },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    commit(key, value, events = []) { return serial(() => commitUnlocked(key, value, events)); },
    update(key, reduce) { return serial(async () => {
      const result = reduce(state(key));
      if (result) await commitUnlocked(key, result.state, result.events || []);
    }); },
    read(after, types, limit = 32) { return serial(() => readPage(after, types, limit)); },
    async configureWebhooks(ids) {
      return serial(() => query(`BEGIN IMMEDIATE; UPDATE deliveries SET active=0;
        ${ids.map(name => `INSERT INTO deliveries(id,active,cursor) VALUES(${sqlText(name)},1,${integer(tail)}) ON CONFLICT(id) DO UPDATE SET active=1;`).join('\n')}
        COMMIT; SELECT * FROM deliveries WHERE active=1;`));
    },
    async acknowledge(target, seq, failure) {
      return serial(() => run(`BEGIN IMMEDIATE;
        ${failure ? `INSERT OR REPLACE INTO failed_deliveries VALUES(${sqlText(target)},${integer(seq)},${sqlText(failure)},${integer(now())});` : ''}
        UPDATE deliveries SET cursor=max(cursor,${integer(seq)}),retry_seq=NULL,attempts=0,retry_at_ms=0
          ${failure ? `,failures=failures+1,last_failed_seq=${integer(seq)},last_failure=${sqlText(failure)}` : ''} WHERE id=${sqlText(target)};
        COMMIT;`));
    },
    async retry(target, seq, attempts, at) {
      return serial(() => run(`UPDATE deliveries SET retry_seq=${integer(seq)},attempts=${integer(attempts)},retry_at_ms=${integer(at)} WHERE id=${sqlText(target)}`));
    },
    maintain() { return serial(prune); },
    async close() { clearInterval(timer); await pending; listeners.clear(); },
  };
}
