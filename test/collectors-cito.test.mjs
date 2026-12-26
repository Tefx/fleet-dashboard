import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { devNull, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createCitoCollector, projectCitoForPanels, resolveCitoPort } from '../src/collectors/cito-collector.mjs';

const liveHealth = async () => Response.json({ ok: true });
const oscPanel = { host_id: 'workstation', block_id: 'build', pid: 74, meta: { sid: 'alice-session', mesh: 'alice (3)' },
  detail: { cito_tx: [{ to: 'bob', sig: 'sent-1', preview: 'Build ready' }] } };
const oscId = (host, block) => JSON.stringify(['osc', host, block]);
const oscReceipt = (raw, block = 'build') => JSON.stringify(['osc-receipt', JSON.stringify(['workstation', block]), raw]);
const oscBinding = (host, block, unread_count) =>
  [{ hub: null, listener_id: oscId(host, block), public_id: null, unread_count }];
const schema = `
CREATE TABLE local_listeners (hub, listener_id, public_id, session_id, endpoint_pid INTEGER, title, status, hub_url);
CREATE TABLE local_signals (hub, signal_id, listener_id, from_listener_id, from_title, message, created_at,
  activity_hidden, hub_url, state, acknowledged_at_ms);
INSERT INTO local_listeners VALUES ('work','alice','alice-public','alice-session',74,'Alice','ACTIVE','local://');
INSERT INTO local_signals VALUES ('work','fresh','alice','bob','Bob','Ready for review','2026-01-02',0,'local://','RECEIVED',NULL);
INSERT INTO local_signals VALUES ('work','hidden','alice','bob','Bob','Do not project','2026-01-03',1,'local://','RECEIVED',NULL);
INSERT INTO local_signals VALUES ('work','old','alice','bob','Bob','Old hub','2026-01-03',0,'replaced','RECEIVED',NULL);
WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<205)
INSERT INTO local_signals SELECT 'work','old-'||i,'alice','bob','Bob','Archived','2026-01-01',0,'local://','DISPATCHED',1 FROM n;
`;
const hasSqlite = (() => { try { execFileSync('sqlite3', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'fleet-cito-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function fakeSqlite(root, { wal = false, fail = false, replaceStagingParent = false } = {}) {
  const path = join(root, 'sqlite');
  const marker = join(root, 'query');
  await writeFile(path, `#!${process.execPath}
const fs = require('node:fs');
const {fileURLToPath} = require('node:url');
const a = process.argv.slice(2);
const uri = new URL(a[6]);
const p = fileURLToPath(uri);
fs.writeFileSync(${JSON.stringify(marker)}, JSON.stringify({args:a.slice(0,6), uri:a[6], path:p,
  db:fs.existsSync(p), wal:fs.existsSync(p+'-wal'), shm:fs.existsSync(p+'-shm')}));
if (!a.includes('-readonly') || uri.search !== ${JSON.stringify(wal ? '' : '?immutable=1')}) process.exit(2);
if (a[7].includes('pragma_table_info')) {
  console.log(JSON.stringify([{has_sent:1, has_harness:1, has_from_harness:1}]));
  process.exit(0);
}
if ((a[7].match(/LIMIT 200/g) || []).length !== 3) process.exit(2);
if (${fail}) process.exit(3);
if (${replaceStagingParent}) {
  const parent = require('node:path').dirname(require('node:path').dirname(p));
  fs.renameSync(parent, parent + '-moved');
  fs.writeFileSync(parent, 'not a directory');
}
console.log(JSON.stringify([{listeners:'[]', signals:'[]', sent:'[]', unread:0}]));
`, { mode: 0o700 });
  return { path, marker };
}

test('Cito port precedence and passive loopback GET with the default 400ms deadline', async (t) => {
  const root = await fixture(t);
  const configPath = join(root, 'config.json');
  await writeFile(configPath, '{"daemonPort":4371}');
  assert.equal(await resolveCitoPort({ citoPort: 4373, env: { CITO_DAEMON_PORT: '4372' }, configPath }), 4373);
  assert.equal(await resolveCitoPort({ env: { CITO_DAEMON_PORT: '4372' }, configPath }), 4372);
  assert.equal(await resolveCitoPort({ env: {}, configPath }), 4371);
  assert.equal(await resolveCitoPort({ env: {}, configPath: configPath + '.missing' }), 4290);
  await assert.rejects(resolveCitoPort({ citoPort: '4351/path' }), /Invalid Cito daemon port/);
  let attempts = 0;
  const server = createServer((req, res) => {
    attempts++;
    assert.equal(req.method, 'GET');
    assert.equal(req.url, '/health');
    res.writeHead(200, { 'Content-Type': 'application/json' }).write('{"ok":');
  });
  t.after(() => { server.closeAllConnections(); return new Promise((done) => server.close(done)); });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const collector = createCitoCollector({ citoPort: server.address().port, citoDb: 'off', env: {} });
  const start = performance.now();
  const model = await collector.collect();
  const elapsed = performance.now() - start;
  assert.ok(elapsed >= 350 && elapsed < 1_500, `health deadline: ${elapsed}ms`);
  assert.equal(attempts, 1);
  assert.deepEqual([model.lifecycle, model.db_status, model.source, model.citoAvailable],
    ['unloaded', 'disabled', 'disabled', false]);
});

test('Cito health retries one transient fetch failure with the original deadline', async (t) => {
  for (const code of ['ECONNRESET', 'UND_ERR_SOCKET']) {
    for (const wrapped of [true, false]) {
      await t.test(`${wrapped ? 'cause.code' : 'code'}: ${code}`, async () => {
        const attempts = [];
        const collector = createCitoCollector({ citoPort: 4290, citoDb: 'off', env: {}, async fetchHealth(url, options) {
          attempts.push({ url, ...options });
          if (attempts.length === 1) {
            if (wrapped) throw new TypeError('fetch failed', { cause: { code } });
            throw Object.assign(new Error('socket closed'), { code });
          }
          return liveHealth();
        } });
        assert.equal((await collector.collect()).lifecycle, 'running');
        assert.equal(attempts.length, 2);
        assert.strictEqual(attempts[1].signal, attempts[0].signal);
        for (const { url, method, redirect } of attempts) {
          assert.deepEqual([url, method, redirect], ['http://127.0.0.1:4290/health', 'GET', 'error']);
        }
      });
    }
  }
});

test('Cito health fails closed without extending the deadline or retrying non-transient failures', async (t) => {
  const reset = new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
  const cases = [
    ['repeated reset', () => { throw reset; }, 2],
    ['connection refused', () => { throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } }); }, 1],
    ['HTTP error', () => Response.json({ ok: true }, { status: 503 }), 1],
    ['invalid JSON', () => new Response('{'), 1],
    ['oversized JSON', () => Response.json({ ok: true, padding: 'x'.repeat(16_384) }), 1],
    ['abort error', () => { throw new DOMException('Aborted', 'AbortError'); }, 1],
    ['timeout error', () => { throw new DOMException('Timed out', 'TimeoutError'); }, 1],
    ['reset after deadline', async (signal) => {
      await assert.rejects(delay(1_000, undefined, { signal }), { name: 'AbortError' });
      throw reset;
    }, 1],
  ];
  for (const [name, result, count] of cases) {
    await t.test(name, async () => {
      const signals = [];
      const collector = createCitoCollector({ citoPort: 4290, citoDb: 'off', env: {}, healthTimeoutMs: 50,
        async fetchHealth(_url, { signal }) {
          signals.push(signal);
          return result(signal);
        } });
      assert.equal((await collector.collect()).lifecycle, 'unloaded');
      assert.equal(signals.length, count);
      for (const signal of signals) assert.strictEqual(signal, signals[0]);
      if (name === 'reset after deadline') assert.equal(signals[0].aborted, true);
    });
  }
});

test('missing DB and missing SQLite retain OSC topology without degraded alerts', async (t) => {
  const root = await fixture(t);
  const path = join(root, 'state.sqlite');
  for (const create of [false, true]) {
    if (create) await writeFile(path, 'present');
    const model = await createCitoCollector({ citoDb: path, sqliteBin: join(root, 'missing-sqlite'),
      citoPort: 4290, fetchHealth: liveHealth, citoHostId: 'workstation' }).collect([oscPanel]);
    assert.deepEqual([model.lifecycle, model.db_status, model.source], ['running', 'disabled', 'osc_only']);
    assert.equal(model.unread_count, 3);
    assert.equal(model.actors.find(({ rail }) => rail === 'local').label, 'alice');
    assert.equal(model.signals[0].to_label, 'Peer');
    assert.equal(model.signals[0].id, oscReceipt('sent-1'));
    assert.deepEqual(model.panel_bindings, { '["workstation","build"]': oscBinding('workstation', 'build', 3) });
    assert.equal(model.signals[0].from, model.panel_bindings['["workstation","build"]'][0].listener_id);
    assert.equal(model.signals[0].ts, null);
    assert.equal(model.signals[0].source, 'osc');
  }
});

test('explicitly disabled DB still exposes live OSC without marking it stale', async () => {
  const collector = createCitoCollector({ citoDb: 'off', citoPort: 4290, fetchHealth: liveHealth,
    citoHostId: 'workstation', statFile: () => assert.fail('disabled DB must not be read') });
  const model = await collector.collect([oscPanel]);
  assert.deepEqual([model.lifecycle, model.db_status, model.source, model.citoAvailable],
    ['running', 'disabled', 'osc_only', true]);
  assert.equal(model.unread_count, 3);
  assert.deepEqual(model.panel_bindings['["workstation","build"]'], oscBinding('workstation', 'build', 3));
  const txOnly = await collector.collect([{ ...oscPanel, meta: {} }]);
  assert.deepEqual(txOnly.panel_bindings, { '["workstation","build"]': oscBinding('workstation', 'build', null) });
  assert.equal(txOnly.unread_count, 0);
});

test('OSC actor labels use human-readable panel metadata and never display opaque destination IDs', async () => {
  const collector = createCitoCollector({ citoDb: 'off', citoPort: 4290, fetchHealth: liveHealth,
    citoHostId: 'workstation' });
  const block_id = 'opaque-block-id';
  const to = 'opaque-listener-id';
  const panel = { host_id: 'workstation', block_id, detail: { cito_tx: { to, sig: 'outbound' } } };
  const panel_key = JSON.stringify([panel.host_id, block_id]);
  const title = { title: 'Terminal' };
  const badge = { ...title, meta: { mesh: 'Mesh' } };
  const repo = { ...badge, repo_name: 'Repository' };
  for (const [fields, label] of [[{ ...repo, callsign: 'Callsign' }, 'Callsign'], [repo, 'Repository'],
    [badge, 'Mesh'], [title, 'Terminal'], [{}, 'Agent']]) {
    const model = await collector.collect([{ ...panel, ...fields }]);
    assert.deepEqual(model.actors.find(({ rail }) => rail === 'local'),
      { id: model.signals[0].fromActor, rail: 'local', label, kind: 'agent', panel_key, hub: null });
    const peer = model.actors.find(({ rail }) => rail === 'remote');
    assert.deepEqual(peer, { id: model.signals[0].toActor, rail: 'remote', label: peer.label,
      kind: 'peer', panel_key: null, hub: null });
    assert.equal(model.signals[0].from_label, label);
    assert.equal(model.signals[0].to_label, 'Peer');
    assert.match(model.actors.find(({ kind }) => kind === 'peer').label, /^◇ peer · #[a-f0-9]{4}$/);
  }
});

test('qualified receipts share an ID before SQLite appears, while unknown hubs stay panel-scoped',
  { skip: !hasSqlite && 'sqlite3 missing' }, async (t) => {
    const path = join(await fixture(t), 'state.sqlite');
    const collector = createCitoCollector({ citoDb: path, citoPort: 4290, fetchHealth: liveHealth, citoHostId: 'workstation' });
    const send = (panel, to, sig) => ({ ...panel, detail: { cito_tx: [{ to, sig, ts: '2026-01-03' }] } });
    const sender = send(oscPanel, 'bob', 'work:sig_fresh');
    const other = send({ ...oscPanel, block_id: 'other', pid: 75, meta: {} }, 'carol', 'sig_fresh');
    const unknown = send({ ...other, block_id: 'unknown' }, 'carol', 'sig_fresh');
    sender.detail.cito_tx.push({ hub: 'work', sig: 'sig_fresh', to: 'bob', ts: '2026-01-03' });
    const panels = [sender, other, unknown];
    const osc = await collector.collect(panels);
    const key = '["work","sig_fresh"]';
    assert.deepEqual(osc.signals.map(({ id, source }) => [id, source]),
      [[key, 'osc'], [oscReceipt('sig_fresh', 'other'), 'osc'], [oscReceipt('sig_fresh', 'unknown'), 'osc']]);
    assert.ok(osc.signals.every(({ fromActor, toActor }) => fromActor && toActor));
    execFileSync('sqlite3', [path, `${schema} UPDATE local_signals SET signal_id='sig_fresh' WHERE signal_id='fresh';`]);
    const sqlite = await collector.collect(panels);
    const [matching] = sqlite.signals.filter(({ id }) => id === key);
    assert.equal(sqlite.signals.filter(({ id }) => id === key).length, 1);
    assert.equal(matching.source, 'sqlite');
    assert.equal(matching.unread, true);
    assert.deepEqual(sqlite.signals.filter(({ source }) => source === 'osc').map(({ id }) => id),
      [oscReceipt('sig_fresh', 'other'), oscReceipt('sig_fresh', 'unknown')]);
    const withoutHint = await collector.collect([{ ...sender, detail: {} }]);
    assert.deepEqual(withoutHint.signals.find(({ id }) => id === key), matching);
    await rm(path);
    const fallback = await collector.observe();
    assert.deepEqual(projectCitoForPanels(fallback, panels), { ...osc, now_ms: fallback.nowMs });
  });

test('unscoped receipt correlation requires current sender and destination evidence',
  { skip: !hasSqlite && 'sqlite3 missing' }, async (t) => {
    const path = join(await fixture(t), 'state.sqlite');
    execFileSync('sqlite3', [path, `${schema}
INSERT INTO local_listeners VALUES ('work','bob','bob-public','bob-session',75,'Bob','ACTIVE','local://'),
  ('work','charlie','charlie-public','charlie-session',76,'Charlie','ACTIVE','local://');
UPDATE local_signals SET from_listener_id='bob-public' WHERE signal_id='fresh';
CREATE TABLE local_sent_idempotency (hub, signal_id, to_listener_id, status);
INSERT INTO local_sent_idempotency VALUES ('work','sent-1','alice','PUBLISHED');`]);
    const options = { citoDb: path, citoPort: 4290, fetchHealth: liveHealth, citoHostId: 'workstation' };
    const collector = createCitoCollector(options);
    const observation = await collector.observe();
    await rm(path);
    const fallback = await collector.observe();
    assert.equal(fallback.db_status, 'disabled');
    const bob = observation.db.listeners.find(({ listener_id }) => listener_id === 'bob');
    const remoteBob = { ...observation, directory: [bob], db: { ...observation.db,
      listeners: observation.db.listeners.filter((row) => row !== bob) } };
    const report = (sig, block_id, to, sid) => ({ host_id: options.citoHostId, block_id, meta: { sid },
      detail: { cito_tx: { sig, to, ts: '2026-01-03' } } });
    const wrongTarget = report('fresh', 'bob', 'carol', 'bob-session');
    assert.ok(projectCitoForPanels(observation, [wrongTarget]).signals.some(({ id }) => id === oscReceipt('fresh', 'bob')),
      'even the bound sender must report a compatible destination');
    for (const [label, data, raw, to, sid, boundBeforeReporting] of [
      ['inbound wrong destination', remoteBob, 'fresh', 'carol', null],
      ['inbound local sender', observation, 'fresh', 'alice', null],
      ['inbound directory owner', remoteBob, 'fresh', 'alice', null, true],
      ['inbound unrelated bound peer', observation, 'fresh', 'alice', 'charlie-session'],
      ['inbound bound receiver with wrong destination', observation, 'fresh', 'carol', 'alice-session'],
      ['sent wrong destination', observation, 'sent-1', 'carol', null],
      ['sent bound peer with wrong destination', observation, 'sent-1', 'carol', 'charlie-session'],
      ['sent matching destination but hubless', observation, 'sent-1', 'alice', null],
    ]) {
      const sender = report(raw, 'bob', 'alice-public', 'bob-session');
      const block = sid === 'charlie-session' ? 'charlie' : 'other';
      const other = report(raw, block, to, sid);
      const key = JSON.stringify(['work', raw]);
      const senderId = oscReceipt(raw, 'bob');
      const otherId = oscReceipt(raw, block);
      const relevant = (model) => new Map(model.signals.filter(({ id }) => [key, senderId, otherId].includes(id))
        .map(({ id, source }) => [id, source]));
      const inbound = raw === 'fresh';
      const correlated = [key, inbound ? 'sqlite' : 'osc'];
      const independent = [otherId, 'osc'];
      const otherPanels = boundBeforeReporting ? [other, { ...sender, detail: {} }] : [other];
      const expectedOther = new Map(inbound ? [correlated, independent] : [independent]);
      assert.deepEqual(relevant(projectCitoForPanels(data, otherPanels)), expectedOther, label);
      for (const panels of [[sender, other], [other, sender]]) {
        assert.deepEqual(relevant(projectCitoForPanels(data, panels)), new Map([correlated, independent]), label);
        assert.deepEqual(relevant(projectCitoForPanels(fallback, panels)), new Map([[senderId, 'osc'], independent]));
      }
      assert.deepEqual(relevant(projectCitoForPanels(data, otherPanels)), expectedOther, label);
    }
  });

test('qualified OSC receipts do not rewrite literal SQLite signal IDs',
  { skip: !hasSqlite && 'sqlite3 missing' }, async (t) => {
    const path = join(await fixture(t), 'state.sqlite');
    execFileSync('sqlite3', [path, `${schema}
UPDATE local_signals SET signal_id='sig_fresh' WHERE signal_id='fresh';
INSERT INTO local_signals VALUES
  ('work','work:sig_fresh','alice','bob','Bob','Distinct delivery','2026-01-03',0,'local://','RECEIVED',NULL);`]);
    const panel = { ...oscPanel, detail: { cito_tx: { hub: 'work', id: 'work:sig_fresh', to: 'bob' } } };
    const { signals } = await createCitoCollector({ citoDb: path, citoPort: 4290, fetchHealth: liveHealth }).collect([panel]);
    assert.deepEqual(signals.slice(0, 2).map(({ id, text, source }) => [id, text, source]),
      [['["work","work:sig_fresh"]', 'Distinct delivery', 'sqlite'], ['["work","sig_fresh"]', 'Ready for review', 'sqlite']]);
    assert.ok(signals.every(({ source }) => source === 'sqlite'));
  });

test('SQLite immutable URI or private WAL pair, excludes SHM, cleanup also on query failure', async (t) => {
  const root = await fixture(t);
  const path = join(root, 'state #?.sqlite');
  await writeFile(path, 'database');
  const options = { citoDb: path, citoPort: 4290, fetchHealth: liveHealth,
    sqliteBin: join(root, 'sqlite'), tempRoot: root };
  const collector = createCitoCollector(options);
  for (const [wal, fail] of [[false, false], [true, false], [true, true]]) {
    if (wal) {
      await writeFile(`${path}-wal`, 'log');
      await writeFile(`${path}-shm`, 'native index');
    }
    const fake = await fakeSqlite(root, { wal, fail });
    const model = await collector.collect();
    const proof = JSON.parse(await readFile(fake.marker, 'utf8'));
    assert.deepEqual([model.db_status, model.source], [fail ? 'stale' : 'ok', 'sqlite']);
    assert.equal(proof.db, true);
    assert.equal(proof.wal, wal);
    assert.equal(proof.shm, false);
    assert.deepEqual(proof.args, ['-init', devNull, '-batch', '-bail', '-readonly', '-json']);
    if (!wal) assert.equal(proof.path, path);
    else assert.notEqual(proof.path, path);
    assert.ok(!(await readdir(root)).some((name) => name.startsWith('fleet-hub-cito-')));
  }
  const cold = await createCitoCollector(options).collect();
  assert.deepEqual([cold.db_status, cold.source, cold.unread_count], ['degraded', 'disabled', null]);
  assert.ok(!(await readdir(root)).some((name) => name.startsWith('fleet-hub-cito-')));
});

test('a staging cleanup error cannot replace a successful SQLite observation', async (t) => {
  const root = await fixture(t);
  const path = join(root, 'state.sqlite');
  const tempRoot = join(root, 'staging');
  await mkdir(tempRoot);
  await writeFile(path, 'database');
  await writeFile(path + '-wal', 'wal');
  const { path: sqliteBin } = await fakeSqlite(root, { wal: true, replaceStagingParent: true });
  const observation = await createCitoCollector({ citoDb: path, citoPort: 4290, fetchHealth: liveHealth,
    sqliteBin, tempRoot, now: () => 123 }).observe();
  assert.equal(await readFile(tempRoot, 'utf8'), 'not a directory');
  assert.equal((await readdir(tempRoot + '-moved')).length, 1);
  assert.deepEqual([observation.db_status, observation.db?.unread, observation.nowMs], ['ok', 0, 123]);
});

test('each BigInt DB/WAL identity field can invalidate staging before SQLite is launched', async (t) => {
  const root = await fixture(t);
  const path = join(root, 'state.sqlite');
  await writeFile(path, 'database');
  await writeFile(path + '-wal', 'wal');
  const { path: sqliteBin } = await fakeSqlite(root, { wal: true });
  for (const changedPath of [path, path + '-wal']) {
    for (const key of ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs']) {
      let observations = 0;
      const statFile = async (name, options) => {
        assert.deepEqual(options, { bigint: true });
        const fingerprint = await stat(name, options);
        assert.equal(typeof fingerprint[key], 'bigint');
        if (name === changedPath && ++observations === 2) fingerprint[key] += 1n;
        return fingerprint;
      };
      const model = await createCitoCollector({ citoDb: path, citoPort: 4290, fetchHealth: liveHealth,
        sqliteBin, tempRoot: root, statFile }).collect();
      assert.equal(observations, 2);
      assert.deepEqual([model.lifecycle, model.db_status, model.source], ['stale', 'stale', 'disabled']);
      assert.deepEqual((await readdir(root)).sort(), ['sqlite', 'state.sqlite', 'state.sqlite-wal']);
    }
  }
});

test('an asynchronously appearing WAL invalidates the immutable read', async (t) => {
  const root = await fixture(t);
  const path = join(root, 'state.sqlite');
  await writeFile(path, 'database');
  const { path: sqliteBin, marker } = await fakeSqlite(root);
  let walChecks = 0;
  const statFile = async (name, options) => {
    if (name === `${path}-wal` && ++walChecks === 2) {
      assert.equal(JSON.parse(await readFile(marker, 'utf8')).uri.endsWith('?immutable=1'), true);
      await writeFile(name, 'appeared during read');
    }
    return stat(name, options);
  };
  const model = await createCitoCollector({ citoDb: path, citoPort: 4290, fetchHealth: liveHealth,
    sqliteBin, tempRoot: root, statFile }).collect();
  assert.equal(walChecks, 2);
  assert.equal(model.db_status, 'stale');
});

test('SQLite retains listeners, inbound routes and unread counts in all four optional-schema combinations',
  { skip: !hasSqlite && 'sqlite3 missing' }, async (t) => {
    const root = await fixture(t);
    const key = (id) => JSON.stringify(['listener', 'work', id]);
    const panel_key = JSON.stringify(['workstation', 'build']);
    for (const hasSent of [false, true]) for (const hasHarness of [false, true]) {
      await t.test(`receipts ${hasSent ? 'present' : 'absent'}, harness columns ${hasHarness ? 'present' : 'absent'}`, async () => {
        const path = join(root, `${hasSent}-${hasHarness}.sqlite`);
        execFileSync('sqlite3', [path, `${schema}
UPDATE local_listeners SET title = '' WHERE listener_id = 'alice';
INSERT INTO local_listeners VALUES ('work','inbox-id','inbox-public','default',NULL,'Inbox','ACTIVE','local://');
${hasHarness ? `
ALTER TABLE local_listeners ADD COLUMN harness TEXT;
ALTER TABLE local_signals ADD COLUMN from_harness TEXT;
UPDATE local_listeners SET harness = CASE listener_id WHEN 'inbox-id' THEN 'human' ELSE 'pi' END;
UPDATE local_signals SET from_harness = 'human' WHERE from_listener_id = 'bob';` : ''}
${hasSent ? `
CREATE TABLE local_sent_idempotency (hub, signal_id, to_listener_id, status);
INSERT INTO local_sent_idempotency VALUES ('work','return','inbox-id','PUBLISHED');` : ''}`]);
        const model = await createCitoCollector({ citoDb: path, citoPort: 4290, fetchHealth: liveHealth,
          citoHostId: 'workstation' }).collect([{ ...oscPanel, callsign: 'Callsign', detail: { cito_tx: [
          { sig: 'return', ts: '2026-01-03' },
          { sig: 'direct', to: 'inbox-public', hub: 'work', ts: '2026-01-03' },
          { sig: 'peer-ping', to: 'opaque-target', ts: '2026-01-03' },
        ] } }]);
        assert.equal(model.db_status, 'ok');
        assert.equal(model.unread_count, 1);
        assert.deepEqual(model.panel_bindings[panel_key], [{ hub: 'work', listener_id: 'alice', public_id: 'alice-public', unread_count: 1 }]);
        const signal = (id) => model.signals.find((row) => row.id === id);
        const fresh = signal(JSON.stringify(['work', 'fresh']));
        assert.deepEqual([fresh.from, fresh.to, fresh.to_label, fresh.unread], [key('bob'), key('alice'), 'Callsign', true]);
        const reply = signal(hasSent ? '["work","return"]' : oscReceipt('return'));
        assert.deepEqual([reply.from, reply.to, reply.to_label],
          [key('alice'), hasSent ? key('inbox-id') : null, hasSent ? 'Inbox' : null]);
        const peer = signal(oscReceipt('peer-ping'));
        assert.deepEqual([peer.from, peer.to, peer.to_label], [key('alice'), key('opaque-target'), 'Peer']);
        const direct = signal(JSON.stringify(['work', 'direct']));
        assert.deepEqual([direct.to, direct.to_label], [key('inbox-id'), 'Inbox']);
        const actors = new Map(model.actors.map((actor) => [actor.id, actor]));
        assert.deepEqual(actors.get(key('alice')), { id: key('alice'), rail: 'local', label: 'Callsign', kind: 'agent', panel_key, hub: 'work' });
        assert.equal(actors.get(direct.toActor).kind, hasHarness ? 'human' : 'peer');
        if (hasHarness) assert.equal(fresh.fromActor, direct.toActor);
        else assert.deepEqual(actors.get(fresh.fromActor), { id: key('bob'), rail: 'remote', label: 'Bob',
          kind: 'peer', panel_key: null, hub: 'work' });
      });
    }
  });

test('SQLite retains previews for capped recipients without capping global unread',
  { skip: !hasSqlite && 'sqlite3 missing' }, async (t) => {
    const root = await fixture(t);
    const path = join(root, 'state.sqlite');
    execFileSync('sqlite3', [path, `${schema}
WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<200)
INSERT INTO local_listeners SELECT 'work',printf('extra-%03d',i),NULL,NULL,NULL,'Extra','ACTIVE','local://' FROM n;
WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<201)
INSERT INTO local_signals SELECT 'work','crowd-'||i,'extra-200','bob','Bob','Unretained','2026-02-01',
  0,'local://','RECEIVED',NULL FROM n;
`]);
    execFileSync('sqlite3', [path, `UPDATE local_signals SET created_at='2026-02-01' WHERE acknowledged_at_ms IS NOT NULL;`]);
    const collector = createCitoCollector({ citoDb: path, citoPort: 4290, fetchHealth: liveHealth });
    const observation = await collector.observe();
    assert.ok(observation.db.signals.some(({ signal_id }) => signal_id === 'fresh'));
    const model = projectCitoForPanels(observation);
    assert.equal(model.db_status, 'ok');
    assert.equal(model.unread_count, 202);
    assert.ok(model.routes.some(({ unread }) => unread === 1));
    assert.ok(!model.signals.some(({ text }) => text === 'Unretained'));
  });

test('SQLite sanitizes the full preview before clipping and still fences hub incarnations',
  { skip: !hasSqlite && 'sqlite3 missing' }, async (t) => {
    const root = await fixture(t);
    const path = join(root, 'state.sqlite');
    execFileSync('sqlite3', [path, `${schema}
UPDATE local_listeners SET hub_url=NULL WHERE listener_id='alice';
UPDATE local_signals SET hub_url=NULL,
  message=char(27)||']title='||printf('%0150d',0)||char(7)||'Ready'||char(8238)||char(10)||'for review'
  WHERE signal_id='fresh';
`]);
    const model = await createCitoCollector({ citoDb: path, citoPort: 4290, fetchHealth: liveHealth }).collect();
    assert.equal(model.db_status, 'ok');
    assert.equal(model.unread_count, 1);
    assert.deepEqual(model.signals.filter(({ unread }) => unread).map(({ text, source }) => [text, source]),
      [['Ready for review', 'sqlite']]);
  });

test('SQLite receipts correlate opaque and hub-qualified OSC IDs without inventing a route for ambiguous evidence',
  { skip: !hasSqlite && 'sqlite3 missing' }, async (t) => {
    const root = await fixture(t);
    const path = join(root, 'state.sqlite');
    execFileSync('sqlite3', [path, `${schema}
CREATE TABLE local_sent_idempotency (hub, signal_id, to_listener_id, status);
INSERT INTO local_listeners VALUES ('home','alice','alice-home','alice-session',74,'Alice at home','ACTIVE',NULL);
INSERT INTO local_sent_idempotency VALUES ('work','sig_sent1','bob','PUBLISHED'),
  ('home','sig_sent1','carol','PUBLISHED'), ('work','pending','unconfirmed','PENDING_PUBLISH'),
  ('home','fresh','carol','PUBLISHED');
INSERT INTO local_signals VALUES ('home','home-in','alice','carol','Carol','Home signal','2026-01-03',0,NULL,'RECEIVED',NULL);
UPDATE local_signals SET acknowledged_at_ms=NULL, created_at='2025-12-31' WHERE signal_id='old-205';
`]);
    const tx = (sig, to, hub) => ({ sig, to, hub, ts: '2026-01-03', preview: 'Build ready' });
    const collector = createCitoCollector({ citoDb: path, citoPort: 4290, fetchHealth: liveHealth,
      citoHostId: 'workstation', now: () => Date.UTC(2026, 0, 3) });
    const model = await collector.collect([{ ...oscPanel, focused: true, detail: { cito_tx: [
      tx('work:sig_sent1'), tx('sig_sent1', 'bob', 'work'), tx('sig_sent1'), tx('home:sig_sent1'),
      tx('fresh'), tx('fresh', 'carol', 'home'), tx('fresh', 'bob', 'work'),
      tx('pending', 'provisional', 'work'),
    ] } }]);
    const key = (hub, id) => JSON.stringify(['listener', hub, id]);
    const id = (hub, signal_id) => JSON.stringify([hub, signal_id]);
    assert.deepEqual(model.panel_bindings['["workstation","build"]'], [
      { hub: 'home', listener_id: 'alice', public_id: 'alice-home', unread_count: 1 },
      { hub: 'work', listener_id: 'alice', public_id: 'alice-public', unread_count: 2 },
    ]);
    assert.equal(model.unread_count, 3);
    const outgoing = model.signals.filter(({ direction }) => direction === 'outbound');
    assert.deepEqual(outgoing.map(({ id, hub, from, to }) => ({ id, hub, from, to })), [
      { id: id('work', 'sig_sent1'), hub: 'work', from: key('work', 'alice'), to: key('work', 'bob') },
      { id: oscReceipt('sig_sent1'), hub: null, from: null, to: null },
      { id: id('home', 'sig_sent1'), hub: 'home', from: key('home', 'alice'), to: key('home', 'carol') },
      { id: oscReceipt('fresh'), hub: null, from: null, to: null },
      { id: id('home', 'fresh'), hub: 'home', from: key('home', 'alice'), to: key('home', 'carol') },
      { id: id('work', 'pending'), hub: 'work', from: key('work', 'alice'), to: key('work', 'provisional') },
    ]);
    assert.deepEqual(outgoing[0], { id: id('work', 'sig_sent1'),
      hub: 'work', from: key('work', 'alice'), to: key('work', 'bob'),
      fromActor: key('work', 'alice'), toActor: key('work', 'bob'), from_label: 'Alice', to_label: 'Bob', from_kind: 'agent', to_kind: 'peer', direction: 'outbound', ts: Date.UTC(2026, 0, 3), unread: false,
      acknowledged: false, source: 'osc', text: 'Build ready', text_truncated: null });
    for (const { fromActor, toActor } of outgoing.filter(({ hub }) => hub === null)) {
      assert.deepEqual([fromActor, toActor], [null, null]);
    }
    assert.deepEqual(model.signals.filter((row) => row.id === id('work', 'fresh')).map(({ from, to, direction }) =>
      [from, to, direction]), [[key('work', 'bob'), key('work', 'alice'), 'inbound']]);
    assert.ok(model.routes.some((route) => route.from === key('work', 'alice') && route.to === key('work', 'bob') &&
      route.bidirectional && route.recent && route.unread === 2));
    assert.ok(!model.actors.some(({ id: actorId }) => actorId === key('work', 'unconfirmed')));
  });

test('current Cito listeners bind a qualified outbound public address and a bare inbound sender to one agent', async (t) => {
  const root = await fixture(t);
  const citoBin = join(root, 'cito');
  const peer = { hub: 'work', listener_id: 'c_1234567890abcdef', public_id: 'bob-1234567890abcdef', session_id: 'bob-session' };
  const result = { listeners: [
    { ...peer, unread_count: 88, title: 'Directory display data' },
    { ...peer, hub: 'home', session_id: 'other-session' },
    { ...peer, session_id: null },
    null,
  ] };
  await writeFile(citoBin, '#!' + process.execPath + '\nconsole.log(' + JSON.stringify(JSON.stringify(result)) + ');\n',
    { mode: 0o700 });
  const collector = createCitoCollector({ citoHub: 'work', citoBin, citoPort: 4290, citoDb: 'off',
    citoHostId: 'workstation', fetchHealth: liveHealth });
  const observation = await collector.observe();
  assert.deepEqual(observation.directory, [peer]);
  const db = {
    listeners: [{ hub: 'work', listener_id: 'alice', session_id: 'alice-session', unread_count: 1 }],
    signals: [{ hub: 'work', listener_id: 'alice', from_listener_id: peer.public_id, signal_id: 'incoming',
      ts: 100, preview: 'Review requested' }], unread: 1,
  };
  const to = 'work:' + peer.public_id;
  const sender = { ...oscPanel, detail: { cito_tx: [
    { sig: 'incoming', to, ts: 100 }, // The bound recipient already has the delivery in SQLite.
    { sig: 'work:sig_reply', to, ts: 200 },
    { sig: 'follow-up', to, ts: 300 }, // A unique panel binding can scope routing without scoping the receipt.
  ] } };
  const remote = { host_id: 'buildbox', block_id: 'review', callsign: 'Reviewer', meta: { sid: peer.session_id } };
  for (const directory of [observation.directory, undefined]) {
    const model = projectCitoForPanels({ ...observation, directory, db, db_status: 'ok' }, [remote, sender]);
    const id = JSON.stringify(['listener', 'work', directory ? peer.listener_id : peer.public_id]);
    assert.equal(model.actors.length, 2);
    assert.equal(model.actors.find((r) => r.id === id).panel_key, directory ? '["buildbox","review"]' : null);
    assert.equal(model.unread_count, 1);
    assert.equal(model.routes.length, 1);
    assert.equal(model.routes[0].bidirectional, true);
    assert.deepEqual(model.signals.map((s) => [s.id, s.direction === 'outbound' ? s.to : s.from]), [
      [oscReceipt('follow-up'), id], ['["work","sig_reply"]', id], ['["work","incoming"]', id],
    ]);
  }
});

test('qualified destinations constrain matching sent receipts without guessing a hub or crossing scopes', () => {
  const hubs = ['work', 'home'];
  const db = {
    listeners: hubs.map((hub) => ({ hub, listener_id: 'alice', session_id: 'alice-session' })),
    sent: hubs.map((hub) => ({ hub, signal_id: 'sent', to_listener_id: 'bob' })),
  };
  const tx = (sig, to, hub) => ({ sig, to, hub });
  const panel = { ...oscPanel, detail: { cito_tx: [
    tx('sent', 'work:bob'), tx('sent', 'home:bob'), tx('unknown', 'work:bob'),
    tx('conflict', 'home:bob', 'work'), tx('empty', 'work:', 'work'),
    tx('nested', 'work:work:bob', 'work'), tx('opaque', 'bad.hub:bob', 'work'),
  ] } };
  const model = projectCitoForPanels({ db }, [panel]);
  const signals = new Map(model.signals.map((s) => [s.id, s]));
  for (const hub of hubs) {
    const row = signals.get(JSON.stringify([hub, 'sent']));
    assert.equal(row.from, JSON.stringify(['listener', hub, 'alice']));
    assert.equal(row.to, JSON.stringify(['listener', hub, 'bob']));
  }
  const unknown = signals.get(oscReceipt('unknown'));
  assert.deepEqual([unknown.hub, unknown.from, unknown.to], [null, null, null]);
  assert.equal(signals.get('["work","conflict"]').to, null);
  assert.equal(signals.get('["work","empty"]').to, null);
  assert.equal(signals.get('["work","nested"]').to, '["listener","work","work:bob"]');
  assert.equal(signals.get('["work","opaque"]').to, '["listener","work","bad.hub:bob"]');
  const alone = projectCitoForPanels({}, [{ ...oscPanel, detail: { cito_tx: tx('unknown', 'work:bob') } }]);
  assert.equal(alone.signals[0].hub, null);
  assert.equal(alone.signals[0].to, '["osc-peer","workstation","work:bob"]');
});

test('conflicting public aliases remain unresolved in their own hub and SQLite destinations stay literal', () => {
  const directory = ['bob', 'carol'].map((listener_id) =>
    ({ hub: 'work', listener_id, public_id: 'shared', session_id: listener_id + '-session' }));
  const db = {
    listeners: [
      { hub: 'work', listener_id: 'alice', session_id: 'alice-session' },
      { hub: 'home', listener_id: 'alice', session_id: 'alice-session' },
      { hub: 'home', listener_id: 'bob', public_id: 'shared', session_id: 'other-session' },
    ],
    sent: [{ hub: 'work', signal_id: 'sent', to_listener_id: 'work:literal' }],
  };
  const panel = { ...oscPanel, detail: { cito_tx: [
    { sig: 'work:sig_first', to: 'work:shared' },
    { sig: 'home:sig_second', to: 'home:shared' },
    { sig: 'sent' },
  ] } };
  const model = projectCitoForPanels({ db, directory }, [panel]);
  const targets = new Map(model.signals.map((s) => [s.id, s.to]));
  assert.equal(targets.get('["work","sig_first"]'), null);
  assert.equal(targets.get('["home","sig_second"]'), '["listener","home","bob"]');
  assert.equal(targets.get('["work","sent"]'), '["listener","work","work:literal"]');
});

test('a shared public alias cannot turn a SQLite and directory pair into a self-loop', () => {
  const local = { hub: 'work', listener_id: 'alice', public_id: 'shared', session_id: 'alice-session' };
  const remote = { hub: 'work', listener_id: 'bob', public_id: 'shared', session_id: 'bob-session' };
  const db = {
    listeners: [local], unread: 2,
    signals: ['bob', 'shared'].map((from_listener_id, i) => ({
      hub: 'work', listener_id: 'alice', from_listener_id, signal_id: 'in-' + i, ts: 100 + i,
    })),
  };
  const sender = { ...oscPanel, detail: { cito_tx: [
    { sig: 'work:sig_reply', to: 'work:bob', ts: 200 },
    { sig: 'work:sig_ambiguous', to: 'work:shared', ts: 201 },
  ] } };
  const receiver = { host_id: 'buildbox', block_id: 'review', meta: { sid: remote.session_id } };
  const id = name => JSON.stringify(['listener', 'work', name]);
  for (const panels of [[sender], [sender, receiver], [receiver, sender]]) {
    const model = projectCitoForPanels({ db, directory: [remote] }, panels);
    assert.equal(model.unread_count, 2);
    assert.deepEqual(model.actors.map(a => a.id).sort(), [id('alice'), id('bob')]);
    assert.equal(model.routes.length, 1);
    const [route] = model.routes;
    assert.deepEqual([route.from, route.to].sort(), [id('alice'), id('bob')]);
    assert.equal(route.bidirectional, true);
    assert.equal(route.unread, 1);
    assert.equal(model.signals.find(s => s.ts === 101).fromActor, null);
    assert.equal(model.signals.find(s => s.ts === 201).toActor, null);
    assert.equal(model.actors.find(a => a.id === id('bob')).panel_key, panels.length > 1 ? '["buildbox","review"]' : null);
    for (const bindings of Object.values(model.panel_bindings)) assert.equal(bindings[0].public_id, null);
  }
});

test('a directory entry with only a public address can still supplement one unambiguous local listener', () => {
  const listener = { hub: 'work', listener_id: 'alice', public_id: 'alice-public' };
  const directory = [{ hub: 'work', public_id: 'alice-public', session_id: 'alice-session' }];
  const model = projectCitoForPanels({ db: { listeners: [listener] }, directory }, [oscPanel]);
  assert.equal(model.panel_bindings['["workstation","build"]'][0].listener_id, 'alice');
  assert.equal(model.panel_bindings['["workstation","build"]'][0].public_id, 'alice-public');
});

test('directory lookup is scoped, identity-only, single-flight and leaves SQLite intact on CLI failures',
  { skip: !hasSqlite && 'sqlite3 missing' }, async (t) => {
  const root = await fixture(t);
  const path = join(root, 'state.sqlite');
  const citoBin = join(root, 'cito');
  const mode = join(root, 'mode');
  const marker = join(root, 'finds');
  const peer = { hub: 'work', listener_id: 'bob', public_id: 'bob-public', session_id: 'bob-session' };
  execFileSync('sqlite3', [path, `${schema}
UPDATE local_signals SET from_listener_id='bob-public' WHERE signal_id='fresh';`]);
  await writeFile(citoBin, `#!${process.execPath}
const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(marker)}, JSON.stringify([process.argv.slice(2), process.env.CITO_DAEMON_PORT])+'\\n');
const mode = fs.readFileSync(${JSON.stringify(mode)}, 'utf8');
if (mode === 'oversized') process.stdout.write('x'.repeat(512 * 1024));
else if (mode === 'timeout') setTimeout(() => process.exit(4), 3500);
else process.stdout.write(${JSON.stringify(JSON.stringify({ peers: [
    { ...peer, unread_count: 99, title: 'Do not use CLI display evidence' },
    { ...peer, hub: 'other', session_id: 'out-of-scope' },
  ] }))});
`, { mode: 0o700 });
  await writeFile(mode, 'ok');
  let tick = 1_000;
  const options = { citoDb: path, citoPort: 4290, citoHostId: 'workstation', fetchHealth: liveHealth,
    citoBin, monotonicNow: () => tick };
  const collector = createCitoCollector({ ...options, env: { ...process.env, FLEET_CITO_HUB: 'work' } });
  const remote = { host_id: 'buildbox', block_id: 'review', pid: 74, callsign: 'Buildbox', meta: { sid: peer.session_id } };
  const other = { ...remote, block_id: 'other', meta: { sid: 'out-of-scope' } };
  const panel_key = '["buildbox","review"]';
  const project = (observation) => projectCitoForPanels(observation, [remote, other, oscPanel]);
  const read = () => collector.observe().then(project);
  await createCitoCollector(options).observe(); // No configured hub: even an available binary is not invoked.
  await assert.rejects(readFile(marker), { code: 'ENOENT' });
  const [first, concurrent] = await Promise.all([read(), read()]);
  assert.deepEqual(first, concurrent);
  assert.deepEqual(first.panel_bindings[panel_key], [{ hub: 'work', listener_id: 'bob', public_id: 'bob-public', unread_count: null }]);
  assert.equal(first.panel_bindings['["buildbox","other"]'], undefined);
  assert.equal(first.unread_count, 1);
  assert.equal(first.signals.find(({ source }) => source === 'sqlite').from, '["listener","work","bob"]');
  assert.equal(first.signals.find(({ source }) => source === 'sqlite').text, 'Ready for review');
  assert.equal(first.actors.find(({ id }) => id === '["listener","work","bob"]').label, 'Buildbox');
  const calls = async () => (await readFile(marker, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  const call = [['find', '--json', '--hub', 'work', '--limit', '50'], '4290'];
  tick += 19_999;
  assert.deepEqual((await read()).panel_bindings, first.panel_bindings);
  assert.deepEqual(await calls(), [call]);
  for (const failure of ['oversized', 'timeout', 'missing']) {
    tick += 20_000;
    await writeFile(mode, failure);
    if (failure === 'missing') await rm(citoBin);
    const start = performance.now();
    const model = await read();
    if (failure === 'timeout') assert.ok(performance.now() - start < 3_500, 'lookup must stop before the child exits');
    assert.equal(model.panel_bindings[panel_key], undefined);
    assert.deepEqual([model.db_status, model.unread_count], ['ok', 1]);
    assert.ok(model.signals.some(({ from, text }) => from === '["listener","work","bob-public"]' && text === 'Ready for review'));
  }
  assert.deepEqual(await calls(), [call, call, call]);
});

test('a Cito observation projects cleanly against each Rex generation and supplements only remote OSC peers',
  { skip: !hasSqlite && 'sqlite3 missing' }, async (t) => {
    const root = await fixture(t);
    const path = join(root, 'state.sqlite');
    execFileSync('sqlite3', [path, schema]);
    const collector = createCitoCollector({ citoDb: path, citoPort: 4290, fetchHealth: liveHealth, citoHostId: 'workstation' });
    const observation = await collector.observe();
    const localFallback = { ...oscPanel, meta: { mesh: 'alice (20)', sid: 'not-bound' }, detail: {} };
    const sharedSid = { ...oscPanel, host_id: 'remote-a', block_id: 'bound' };
    const remoteA = { ...oscPanel, host_id: 'remote-a', meta: { mesh: 'alice (5)' }, detail: {} };
    const remoteB = { ...remoteA, host_id: 'remote-b', meta: { mesh: 'alice (7)' } };
    const first = projectCitoForPanels(observation, [oscPanel]);
    assert.equal(first.unread_count, 1);
    assert.deepEqual(first.panel_bindings['["workstation","build"]'], [
      { hub: 'work', listener_id: 'alice', public_id: 'alice-public', unread_count: 1 },
    ]);

    // No database or daemon I/O should be needed to render the next Rex generation.
    await rm(path);
    const second = projectCitoForPanels(observation, [localFallback, sharedSid, remoteA, remoteB]);
    assert.deepEqual(second.panel_bindings, {
      '["workstation","build"]': oscBinding('workstation', 'build', null),
      '["remote-a","bound"]': first.panel_bindings['["workstation","build"]'],
      '["remote-a","build"]': oscBinding('remote-a', 'build', 5),
      '["remote-b","build"]': oscBinding('remote-b', 'build', 7),
    });
    assert.equal(second.unread_count, 13);
    assert.equal(second.signals.find(({ direction }) => direction === 'inbound').text, 'Ready for review');
    const noPanels = projectCitoForPanels(observation, []);
    assert.deepEqual(noPanels.panel_bindings, {});
    assert.equal(noPanels.unread_count, 1);
    assert.deepEqual(projectCitoForPanels(observation, [oscPanel]), first);
  });

test('a failed immutable SQLite read retains its original acquisition time, while a removed DB disables it',
  { skip: !hasSqlite && 'sqlite3 missing' }, async (t) => {
  const root = await fixture(t);
  const path = join(root, 'state.sqlite');
  execFileSync('sqlite3', [path, schema]);
  let nowMs = 100;
  const collector = createCitoCollector({ citoDb: path, citoPort: 4290, fetchHealth: liveHealth, now: () => nowMs });
  const first = await collector.observe();
  assert.deepEqual([first.db_status, first.db.unread, first.nowMs], ['ok', 1, 100]);
  nowMs += 100;
  await writeFile(path, 'not a SQLite database');
  assert.deepEqual(await collector.observe(), { ...first, db_status: 'stale' });
  nowMs += 100;
  await rm(path);
  const disabled = await collector.observe();
  assert.deepEqual([disabled.db_status, disabled.db, disabled.nowMs], ['disabled', undefined, 300]);
});

test('real Cito-schema SQLite retains last-good topology on a WAL race and recovers without touching source SHM',
  { skip: !hasSqlite && 'sqlite3 missing; CLI contracts verified with the mock binary' }, async (t) => {
    const root = await fixture(t);
    const path = join(root, 'state.sqlite');
    execFileSync('sqlite3', [path, schema]);
    let walChecks = 0;
    const statFile = async (name, options) => {
      const fingerprint = await stat(name, options);
      if (name === `${path}-wal` && ++walChecks === 2) fingerprint.mtimeNs += 1n;
      return fingerprint;
    };
    let now = Date.UTC(2026, 0, 3);
    const collector = createCitoCollector({ citoDb: 'auto', citoPort: 4290, stateDir: root,
      fetchHealth: async () => Response.json({ ok: true, stateDir: join(root, 'untrusted') }), tempRoot: root,
      citoHostId: 'workstation', now: () => now, statFile });
    const panels = [
      { ...oscPanel, block_id: 'remote-alice', host_id: 'buildbox', pid: 777 },
      { host_id: 'buildbox', block_id: 'pid-collision', pid: 74, meta: { mesh: 'pid-collision' } },
      { host_id: 'workstation', block_id: 'bad-sid', pid: 74, meta: { sid: 'missing', mesh: 'other' } },
      { host_id: 'workstation', block_id: 'pid-fallback', pid: 74, meta: { mesh: 'not-a-distinct-node' } },
      { host_id: 'workstation', block_id: 'truncated', pid: 74, meta: { sid_truncated: true } },
      { ...oscPanel, host_id: 'stale-remote', block_id: 'stale', stale: true,
        detail: { cito_tx: { to: 'other', sig: 'stale-hint' } } },
      { ...oscPanel, host_id: 'buildbox-copy', block_id: 'duplicate' },
    ];
    const first = await collector.collect(panels);
    assert.equal(first.db_status, 'ok');
    assert.equal(first.unread_count, 1);
    assert.equal(first.topology_counts.standby_count, 2); // The two unconnected OSC panels.
    const bob = JSON.stringify(['listener', 'work', 'bob']);
    assert.deepEqual(first.actors.find(({ id }) => id === bob),
      { id: bob, rail: 'remote', label: 'Bob', kind: 'peer', panel_key: null, hub: 'work' });
    const binding = [{ hub: 'work', listener_id: 'alice', public_id: 'alice-public', unread_count: 1 }];
    assert.deepEqual(first.panel_bindings, {
      '["buildbox","remote-alice"]': binding,
      '["buildbox","pid-collision"]': oscBinding('buildbox', 'pid-collision', 0),
      '["workstation","bad-sid"]': oscBinding('workstation', 'bad-sid', null),
    });
    const alice = JSON.stringify(['listener', 'work', 'alice']);
    assert.equal(first.actors.find(({ id }) => id === alice).panel_key, '["buildbox","remote-alice"]');
    assert.ok(!first.signals.some(({ id }) => id?.includes('stale-hint')));
    assert.deepEqual((await collector.collect([...panels].reverse())).panel_bindings, first.panel_bindings);
    assert.deepEqual(first.routes, [{ key: JSON.stringify([alice, bob]), from: bob, to: alice,
      unread: 1, bidirectional: true, recent: false, laneUnread: [1, 0], pairUnread: 0, activity: 2 }]);
    assert.equal(first.signals[0].text, 'Ready for review');
    assert.equal(first.signals[0].source, 'sqlite');
    const writer = spawn('sqlite3', ['-batch', '-bail', path], { stdio: ['pipe', 'pipe', 'inherit'] });
    const reaped = once(writer, 'close');
    const lines = createInterface({ input: writer.stdout });
    try {
      writer.stdin.write(`PRAGMA journal_mode=WAL;\nUPDATE local_signals SET message='From the WAL' WHERE signal_id='fresh';\n.print READY\n`);
      const received = [];
      for await (const line of lines) { received.push(line); if (line === 'READY') break; }
      assert.deepEqual(received, ['wal', 'READY']);
      const files = ['-wal', '-shm'].map((suffix) => path + suffix);
      const stats = async () => (await Promise.all(files.map((name) => stat(name, { bigint: true }))))
        .map(({ ino, size, mtimeNs, ctimeNs }) => ({ ino, size, mtimeNs, ctimeNs }));
      const before = await stats();
      now += 5_000;
      const stale = await collector.collect(panels);
      assert.deepEqual(stale, { ...first, db_status: 'stale', lifecycle: 'stale' });
      now += 5_000;
      const next = await collector.collect(panels);
      assert.equal(next.db_status, 'ok');
      assert.equal(next.now_ms, now);
      assert.equal(next.signals[0].text, 'From the WAL');
      assert.deepEqual(await stats(), before);
      assert.ok(!(await readdir(root)).some((name) => name.startsWith('fleet-hub-cito-')));
    } finally {
      lines.close();
      writer.stdin.end();
      assert.deepEqual(await reaped, [0, null]);
    }
  });
