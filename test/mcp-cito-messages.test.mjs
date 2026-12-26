import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { citoMessagesTool, createCitoMessageReader } from '../src/mcp/cito-messages.mjs';

const now = 1_800_000_000_000;
const hub = 'home';
const hasSqlite = (() => {
  try { execFileSync('sqlite3', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; }
})();
const needsSqlite = { skip: !hasSqlite && 'sqlite3 missing' };
const text = value => `CAST(X'${Buffer.from(value).toString('hex')}' AS TEXT)`;

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'fleet-cito-hub-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const db = join(dir, 'hub #1?.sqlite');
  const sql = query => execFileSync('sqlite3', ['-batch', db], { input: query, encoding: 'utf8' }).trim();
  sql(`CREATE TABLE hub_meta(key TEXT PRIMARY KEY, json_val TEXT);
    CREATE TABLE hub_kv(key TEXT PRIMARY KEY, value BLOB);
    CREATE TABLE hub_signals(seq INTEGER PRIMARY KEY AUTOINCREMENT, signal_id TEXT, subject TEXT, created_ms INTEGER, data BLOB, acked_at_ms INTEGER);
    INSERT INTO hub_kv VALUES ('alice',cast('{"harness":"human"}' AS BLOB)),('pi-9',cast('{"harness":"pi"}' AS BLOB)),('old',X'FF');
    CREATE INDEX idx_hub_signal_id ON hub_signals(signal_id);
    CREATE INDEX idx_hub_subject_seq ON hub_signals(subject,seq);`);
  const read = createCitoMessageReader({ hubs: { [hub]: db }, now: () => now });
  return { sql, db, read: args => read({ hub, ...args }) };
}

function insert(id, message, ts = now, to = 'alice', extras = {}) {
  const data = { message, from: { listener_id: 'builder', host_name: 'workstation' }, ...extras };
  return `INSERT INTO hub_signals(signal_id,subject,created_ms,data) VALUES(${id === null ? 'NULL' : text(id)}, ${text('cito.signal.' + to)}, ${ts}, cast(${text(JSON.stringify(data))} AS BLOB));`;
}

test('message queries use explicit trusted names and validate arguments before opening a store', async () => {
  assert.equal(citoMessagesTool.annotations.readOnlyHint, true);
  for (const bad of [[], null, new Map(), true]) assert.throws(() => createCitoMessageReader({ hubs: bad }), /mapping/);
  assert.throws(() => createCitoMessageReader({ sqliteBin: 4 }), /executable/);
  assert.throws(() => createCitoMessageReader({ hubs: { HOME: './hub.sqlite' } }), /absolute/);
  assert.throws(() => createCitoMessageReader({ hubs: { Local: '/hub.sqlite' } }), /Hub name/);
  const read = createCitoMessageReader({ hubs: { [hub]: '/unavailable/hub.sqlite' } });
  for (const target of ['external', 'HOME', '__proto__']) {
    await assert.rejects(read({ hub: target, view: 'get', cito_signal_id: 'same-id' }), /not configured/);
  }
  await assert.rejects(read({ hub, view: 'bad' }), /Invalid view/);
  await assert.rejects(read({ hub, view: 'get', cito_signal_id: 'x', to_kind: 'human' }), /List filters/);
  await assert.rejects(read({ hub, view: 'list', limit: 51 }), /limit/);
  await assert.rejects(read({ hub, view: 'get' }), /requires/);
  await assert.rejects(read({ hub, view: 'list', cito_signal_id: 'x' }), /only available with get/);
  await assert.rejects(read({ hub, view: 'list' }), /store is unavailable/);
});

test('retained Hub index uses stable sequence pages and permits incremental polls', needsSqlite, async t => {
  const { sql, read } = await fixture(t);
  const window = 30 * 60_000;
  sql(insert('expired', 'old', now - window) + insert('first', 'first', now - window + 1) +
    insert('agent', 'not a Human recipient', now - 1, 'pi-9') + insert('latest', 'latest', now, 'alice', {
      from: { title: 'Build coordinator', listener_id: 'builder', user: 'alice' },
    }));
  const query = { view: 'list', since_ts: now - window, to_kind: 'human', limit: 1 };
  const first = await read(query);
  assert.equal(first.retention_ms, window);
  assert.equal(first.retained_since_ts, now - window + 1);
  assert.equal(first.high_water_seq, 4);
  assert.equal(first.messages[0].cito_signal_id, 'latest');
  assert.equal(first.messages[0].to_kind, 'human');
  assert.equal(first.messages[0].from_label, 'Build coordinator');
  sql(insert('later', 'later'));
  const second = await read({ ...query, cursor: first.next_cursor });
  assert.equal(second.high_water_seq, 4);
  assert.equal(second.messages[0].from_label, 'builder');
  assert.deepEqual(second.messages.map(m => m.cito_signal_id), ['first']);
  assert.equal(second.next_cursor, null);
  await assert.rejects(read({ ...query, to: 'pi-9', cursor: first.next_cursor }), /cursor/);
  const delta = await read({ view: 'list', after_seq: first.high_water_seq, to: 'alice' });
  assert.deepEqual(delta.messages.map(m => m.cito_signal_id), ['later']);
  const empty = await read({ to: 'absent' });
  assert.deepEqual(empty.messages, []);
  assert.equal(empty.high_water_seq, 5);
  await assert.rejects(read({ view: 'get', cito_signal_id: 'expired' }), /not found/);

  for (const cfg of ['{}', '{"max_age":null}', '{"max_age":0}', '{"max_age":604800000000000}']) {
    sql(`INSERT OR REPLACE INTO hub_meta VALUES ('stream:CITO_SIGNALS',${text(cfg)});`);
    const page = await read({});
    const age = JSON.parse(cfg).max_age;
    assert.equal(page.retention_ms, age === 0 ? null : (age ?? 1_800_000_000_000) / 1_000_000);
    assert.equal(page.messages.some(row => row.cito_signal_id === 'expired'), age === 0 || age > 1_800_000_000_000);
  }
});

test('get pages retain report structure, scrub complete credentials before clipping and never ACK', needsSqlite, async t => {
  const { sql, read } = await fixture(t);
  const id = "native:owner's-report";
  const prefix = '# Phase 2\n\nResults: passed=41\n- tests\n\n';
  const message = prefix + '界'.repeat(5600) + '\nAuthorization: Bearer example-value\n\n' + '🌙'.repeat(5_000) + '\nDone.';
  const expected = message.replace('Authorization: Bearer example-value', '[redacted]');
  sql(insert(id, message));
  const [row] = (await read({ view: 'list' })).messages;
  assert.ok(row.text_truncated);
  assert.equal(Array.from(row.preview).length, 120);
  const pages = [];
  let cursor;
  do {
    const result = await read({ view: 'get', cito_signal_id: id, ...(cursor && { cursor }) });
    assert.equal(result.sanitized, true);
    assert.ok(Buffer.byteLength(result.message) <= 16 * 1024);
    pages.push(result.message);
    cursor = result.next_cursor;
  } while (cursor);
  assert.equal(pages.length, 3);
  assert.equal(pages.join(''), expected);
  assert.equal(sql('SELECT acked_at_ms IS NULL FROM hub_signals;'), '1');
});

test('indexes tolerate missing directory rows and malformed legacy records', needsSqlite, async t => {
  const { sql, read } = await fixture(t);
  sql(insert(null, 'Native ID in payload', now, 'unknown', { signal_id: 'legacy' }) +
    insert('agent', 'A report', now, 'old') +
    `INSERT INTO hub_signals(signal_id,subject,created_ms,data) VALUES ('damaged','cito.signal.old',${now},X'FF');`);
  const { messages } = await read({ view: 'list' });
  assert.equal(messages.length, 3);
  assert.ok(messages.every(row => row.to_kind === null));
  assert.equal(messages[0].preview, null);
  await assert.rejects(read({ view: 'get', cito_signal_id: 'damaged' }), /no message body/);
  assert.equal((await read({ view: 'get', cito_signal_id: 'legacy' })).message, 'Native ID in payload');
  sql(insert('legacy', 'Different record'));
  await assert.rejects(read({ view: 'get', cito_signal_id: 'legacy' }), /Multiple/);
});

test('the read-only Hub reader sees committed uncheckpointed WAL data', needsSqlite, async t => {
  const { sql, db, read } = await fixture(t);
  sql('PRAGMA journal_mode=WAL;');
  const writer = spawn('sqlite3', ['-batch', db], { stdio: ['pipe', 'pipe', 'inherit'] });
  const closed = once(writer, 'exit');
  try {
    const ready = once(writer.stdout, 'data');
    writer.stdin.write(insert('wal', 'Committed report') + '\n.print ready\n');
    await ready;
    assert.equal((await read({ view: 'get', cito_signal_id: 'wal' })).message, 'Committed report');
  } finally {
    writer.stdin.end();
    await closed;
  }
});

