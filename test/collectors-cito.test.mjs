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
import { createCitoCollector, createCitoProjection, projectCitoForPanels, resolveCitoPort } from '../src/collectors/cito-collector.mjs';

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
    assert.equal(model.rails.local[0].label, 'alice');
    assert.equal(model.rails.remote[0].label, 'Peer');
    assert.equal(model.summary_lines[0].id, oscReceipt('sent-1'));
    assert.deepEqual(model.panel_bindings, { '["workstation","build"]': oscBinding('workstation', 'build', 3) });
    assert.equal(model.summary_lines[0].from, model.panel_bindings['["workstation","build"]'][0].listener_id);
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
    assert.deepEqual(model.rails.local[0], { id: oscId(panel.host_id, block_id), rail: 'local', label,
      kind: 'agent', panel_key, hub: null });
    assert.deepEqual(model.rails.remote[0], { id: JSON.stringify(['osc-peer', panel.host_id, to]), rail: 'remote',
      label: 'Peer', kind: 'peer', panel_key: null, hub: null });
    assert.equal(model.signals[0].from_label, label);
    assert.equal(model.signals[0].to_label, 'Peer');
    assert.match(model.actors.find(({ kind }) => kind === 'peer').label, /^◇ peer · #[a-f0-9]{4}$/);
  }
});

test('hubless receipt IDs are independent per panel and survive unambiguous SQLite correlation',
  { skip: !hasSqlite && 'sqlite3 missing' }, async (t) => {
    const path = join(await fixture(t), 'state.sqlite');
    const collector = createCitoCollector({ citoDb: path, citoPort: 4290, fetchHealth: liveHealth, citoHostId: 'workstation' });
    const send = (panel, to, sig) => ({ ...panel, detail: { cito_tx: [{ to, sig }] } });
    const sender = send(oscPanel, 'bob', 'work:fresh');
    const other = send({ ...oscPanel, block_id: 'other', meta: {} }, 'carol', 'work:fresh');
    const osc = await collector.collect([sender, sender, other]);
    // Distinct panels can independently report the same raw spelling.
    assert.equal(osc.signals.length, 2);
    assert.notEqual(osc.signals[0].id, osc.signals[1].id);
    assert.ok(osc.signals.every(({ fromActor, toActor }) => fromActor && toActor));
    execFileSync('sqlite3', [path, schema]);
    const sqlite = await collector.collect([sender]);
    const matching = sqlite.signals.filter(({ id }) => id === '["work","fresh"]');
    assert.equal(matching.length, 1);
    assert.equal(matching[0].source, 'sqlite');
    assert.deepEqual(matching[0].receipt_aliases, [oscReceipt('work:fresh')]);
    assert.equal(matching[0].unread, true);
    assert.ok(!sqlite.signals.some(({ source }) => source === 'osc'));
    const withoutHint = await collector.collect([{ ...sender, detail: {} }]);
    assert.deepEqual(withoutHint.signals.find(({ id }) => id === matching[0].id), matching[0]);
  });

test('SQLite-first correlation survives OSC-only fallback, isolates other panels and expires when both sources drop it',
  { skip: !hasSqlite && 'sqlite3 missing' }, async (t) => {
    const path = join(await fixture(t), 'state.sqlite');
    try {
      const seed = () => execFileSync('sqlite3', [path, schema]);
      seed();
      const collector = createCitoCollector({ citoDb: path, citoPort: 4290, fetchHealth: liveHealth, citoHostId: 'workstation' });
      const sqliteId = '["work","fresh"]';
      const sender = { ...oscPanel, detail: { cito_tx: [{ sig: 'fresh', to: 'bob', ts: '2026-01-02' }] } };
      const other = { ...sender, block_id: 'other', pid: 75, meta: {} };
      const senderId = oscReceipt('fresh');
      const otherId = oscReceipt('fresh', 'other');
      const receipts = (model) => model.signals.filter(({ id }) => [sqliteId, senderId, otherId].includes(id))
        .map(({ id, receipt_aliases, source }) => [id, receipt_aliases, source]);
      assert.deepEqual(receipts(await collector.collect()), [[sqliteId, undefined, 'sqlite']]);
      assert.deepEqual(receipts(await collector.collect([other])),
        [[sqliteId, undefined, 'sqlite'], [otherId, undefined, 'osc']]);
      assert.deepEqual(receipts(await collector.collect([other, sender])),
        [[sqliteId, [senderId], 'sqlite'], [otherId, undefined, 'osc']]);
      assert.deepEqual(receipts(await collector.collect([other])),
        [[sqliteId, [senderId], 'sqlite'], [otherId, undefined, 'osc']]);
      await rm(path);
      const fallback = await collector.collect([sender, other]);
      assert.equal(fallback.source, 'osc_only');
      assert.deepEqual(receipts(fallback), [[senderId, [sqliteId], 'osc'], [otherId, undefined, 'osc']]);
      assert.deepEqual(receipts(await collector.collect([sender])), [[senderId, [sqliteId], 'osc']]);
      seed();
      assert.deepEqual(receipts(await collector.collect([sender])), [[sqliteId, [senderId], 'sqlite']]);
      await rm(path);
      assert.deepEqual(receipts(await collector.collect([other])), [[otherId, undefined, 'osc']]);
      assert.deepEqual(receipts(await collector.collect([sender])), [[senderId, undefined, 'osc']]);
    } finally {
      await rm(path, { force: true });
    }
  });

test('cross-panel SQLite receipt correlation checks sender ownership and destination before claiming an alias',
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
        .map(({ id, receipt_aliases, source, provisional_id }) => [id, [source, receipt_aliases, provisional_id]]));
      const inbound = raw === 'fresh';
      const sqlite = [key, ['sqlite', undefined, undefined]];
      const independent = [otherId, ['osc', undefined, undefined]];
      const provisional = [senderId, ['osc', [key], true]];
      const correlated = inbound ? [key, ['sqlite', [senderId], undefined]] : provisional;
      for (const senderFirst of [false, true]) {
        const project = createCitoProjection();
        project(data);
        const firstPanels = senderFirst ? [sender] : boundBeforeReporting ?
          [other, { ...sender, detail: {} }] : [other];
        assert.deepEqual(relevant(project(data, firstPanels)),
          new Map(senderFirst ? [correlated] : inbound ? [sqlite, independent] : [independent]), label);
        const panels = senderFirst ? [sender, other] : [other, sender];
        assert.deepEqual(relevant(project(data, panels)), new Map([correlated, independent]), label);
        assert.deepEqual(relevant(project(fallback, panels)),
          new Map([provisional, independent]), `${label}: OSC-only fallback`);
      }
    }

    // The receiver may report the sender, but two eligible panel-scoped IDs cannot share an alias.
    const sender = report('fresh', 'bob', 'alice-public', 'bob-session');
    const receiver = report('fresh', 'build', 'bob-public', 'alice-session');
    const key = '["work","fresh"]';
    for (const [first, second] of [[sender, receiver], [receiver, sender]]) {
      const project = createCitoProjection();
      assert.deepEqual(project(observation, [first]).signals.find(({ id }) => id === key).receipt_aliases,
        [oscReceipt('fresh', first.block_id)]);
      const both = project(observation, [first, second]);
      assert.equal(both.signals.find(({ id }) => id === key).receipt_aliases, undefined);
      assert.deepEqual(new Set(both.signals.filter(({ source }) => source === 'osc').map(({ id }) => id)),
        new Set([oscReceipt('fresh', 'build'), oscReceipt('fresh', 'bob')]));
      assert.ok(project(fallback, [first, second]).signals.every(({ receipt_aliases }) => receipt_aliases === undefined));
    }
  });

test('a retained OSC alias cannot claim a different delivery’s canonical SQLite ID',
  { skip: !hasSqlite && 'sqlite3 missing' }, async (t) => {
    const root = await fixture(t);
    for (const sqliteFirst of [false, true]) {
      const path = join(root, `${sqliteFirst}.sqlite`);
      const panels = [{ ...oscPanel, detail: { cito_tx: { hub: 'work', sig: 'work:fresh', to: 'bob' } } }];
      const key = '["work","fresh"]';
      const reusedId = '["work","work:fresh"]';
      const collector = createCitoCollector({ citoDb: path, citoPort: 4290, fetchHealth: liveHealth, citoHostId: 'workstation' });
      if (!sqliteFirst) assert.equal((await collector.collect(panels)).signals[0].id, reusedId);
      execFileSync('sqlite3', [path, schema]);
      if (sqliteFirst) assert.equal((await collector.collect()).signals[0].id, key);
      const correlated = (await collector.collect(panels)).signals[0];
      assert.deepEqual([correlated.id, correlated.receipt_aliases], [key, [reusedId]]);
      assert.ok(!Object.hasOwn(correlated, 'provisional_id'));
      await rm(path);
      const [fallback] = (await collector.collect(panels)).signals;
      assert.deepEqual([fallback.source, fallback.id, fallback.receipt_aliases, fallback.provisional_id],
        ['osc', reusedId, [key], true]);
      execFileSync('sqlite3', [path, `${schema} INSERT INTO local_signals VALUES
        ('work','work:fresh','alice','bob','Bob','Distinct delivery','2026-01-03',0,'local://','RECEIVED',NULL);`]);
      const { signals } = await collector.collect(panels);
      const deliveries = signals.filter(({ id }) => id === key || id === reusedId)
        .map(({ id, text, receipt_aliases }) => [id, text, receipt_aliases]);
      assert.deepEqual(deliveries, [[reusedId, 'Distinct delivery', undefined], [key, 'Ready for review', undefined]]);
    }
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
        const reply = signal(oscReceipt('return'));
        assert.deepEqual([reply.from, reply.to, reply.to_label, reply.receipt_aliases],
          [key('alice'), hasSent ? key('inbox-id') : null, hasSent ? 'Inbox' : null,
            hasSent ? ['["work","return"]'] : undefined]);
        const peer = signal(oscReceipt('peer-ping'));
        assert.deepEqual([peer.from, peer.to, peer.to_label], [key('alice'), key('opaque-target'), 'Peer']);
        const direct = signal(JSON.stringify(['work', 'direct']));
        assert.deepEqual([direct.to, direct.to_label], [key('inbox-id'), 'Inbox']);
        const nodes = new Map([...model.rails.local, ...model.rails.remote].map((node) => [node.id, node]));
        assert.deepEqual(nodes.get(key('alice')), { id: key('alice'), rail: 'local', label: 'Callsign', kind: 'agent', panel_key, hub: 'work' });
        assert.equal(nodes.get(key('inbox-id')).kind, hasHarness ? 'human' : 'peer');
        assert.deepEqual(nodes.get(key('bob')), { id: key('bob'), rail: 'remote', label: 'Bob',
          kind: hasHarness ? 'human' : 'peer', panel_key: null, hub: 'work' });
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
    assert.deepEqual(model.summary_lines.map(({ text, source }) => [text, source]), [['Ready for review', 'sqlite']]);
  });

test('SQLite receipts correlate opaque and hub-qualified OSC IDs without inventing a route for ambiguous evidence',
  { skip: !hasSqlite && 'sqlite3 missing' }, async (t) => {
    const root = await fixture(t);
    const path = join(root, 'state.sqlite');
    execFileSync('sqlite3', [path, `${schema}
CREATE TABLE local_sent_idempotency (hub, signal_id, to_listener_id, status);
INSERT INTO local_listeners VALUES ('home','alice','alice-home','alice-session',74,'Alice at home','ACTIVE',NULL);
INSERT INTO local_sent_idempotency VALUES ('work','sent:1','bob','PUBLISHED'),
  ('home','sent:1','carol','PUBLISHED'), ('work','pending','unconfirmed','PENDING_PUBLISH'),
  ('home','fresh','carol','PUBLISHED');
INSERT INTO local_signals VALUES ('home','home-in','alice','carol','Carol','Home signal','2026-01-03',0,NULL,'RECEIVED',NULL);
UPDATE local_signals SET acknowledged_at_ms=NULL, created_at='2025-12-31' WHERE signal_id='old-205';
`]);
    const tx = (sig, to, hub) => ({ sig, to, hub, ts: '2026-01-03', preview: 'Build ready' });
    const collector = createCitoCollector({ citoDb: path, citoPort: 4290, fetchHealth: liveHealth,
      citoHostId: 'workstation', now: () => Date.UTC(2026, 0, 3) });
    const model = await collector.collect([{ ...oscPanel, focused: true, detail: { cito_tx: [
      tx('work:sent:1'), tx('sent:1', 'bob', 'work'), tx('sent:1'), tx('home:sent:1'),
      tx('work:fresh'), tx('fresh'), tx('fresh', 'carol', 'home'), tx('fresh', 'bob', 'work'),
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
      { id: id('work', 'sent:1'), hub: 'work', from: key('work', 'alice'), to: key('work', 'bob') },
      { id: oscReceipt('sent:1'), hub: null, from: null, to: null },
      { id: id('home', 'sent:1'), hub: 'home', from: key('home', 'alice'), to: key('home', 'carol') },
      { id: oscReceipt('fresh'), hub: null, from: null, to: null },
      { id: id('home', 'fresh'), hub: 'home', from: key('home', 'alice'), to: key('home', 'carol') },
      { id: id('work', 'pending'), hub: 'work', from: key('work', 'alice'), to: key('work', 'provisional') },
    ]);
    assert.deepEqual(outgoing[0], { id: id('work', 'sent:1'), receipt_aliases: [oscReceipt('work:sent:1')],
      hub: 'work', from: key('work', 'alice'), to: key('work', 'bob'),
      fromActor: key('work', 'alice'), toActor: key('work', 'bob'), from_label: 'Alice', to_label: 'Bob', from_kind: 'agent', to_kind: 'peer', direction: 'outbound', ts: Date.UTC(2026, 0, 3), unread: false,
      acknowledged: false, source: 'osc', text: 'Build ready' });
    for (const { fromActor, toActor } of outgoing.filter(({ hub }) => hub === null)) {
      assert.deepEqual([fromActor, toActor], [null, null]);
    }
    assert.deepEqual(model.signals.filter((row) => row.id === id('work', 'fresh')).map(({ from, to, direction }) =>
      [from, to, direction]), [[key('work', 'bob'), key('work', 'alice'), 'inbound']]);
    assert.ok(model.edges.some((edge) => edge.from === key('work', 'alice') && edge.to === key('work', 'bob') &&
      edge.bidirectional && edge.recent && edge.unread_count === 2));
    assert.ok(!model.rails.remote.some(({ label }) => label === 'reported-peer' || label === 'unconfirmed'));

    // Both rows agree on the destination. The literal spelling, not target filtering, resolves the receipt.
    execFileSync('sqlite3', [path, `INSERT INTO local_sent_idempotency VALUES ('work','work:sent:1','bob','PUBLISHED');`]);
    const literal = await createCitoCollector({ citoDb: path, citoPort: 4290, fetchHealth: liveHealth,
      citoHostId: 'workstation' }).collect([{ ...oscPanel, detail: { cito_tx: [tx('work:sent:1', 'bob')] } }]);
    assert.deepEqual(literal.signals.filter(({ source }) => source === 'osc').map(({ id, receipt_aliases, provisional_id, to }) =>
      [id, receipt_aliases, provisional_id, to]),
    [[oscReceipt('work:sent:1'), [id('work', 'work:sent:1')], true, key('work', 'bob')]]);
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
  assert.equal(first.rails.remote.find(({ id }) => id === '["listener","work","bob"]').label, 'Buildbox');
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
    assert.deepEqual(first.rails.local.map(({ label }) => label), ['Alice', 'other']);
    const bob = JSON.stringify(['listener', 'work', 'bob']);
    assert.deepEqual(first.rails.remote.find(({ id }) => id === bob),
      { id: bob, rail: 'remote', label: 'Bob', kind: 'peer', panel_key: null, hub: 'work' });
    const binding = [{ hub: 'work', listener_id: 'alice', public_id: 'alice-public', unread_count: 1 }];
    assert.deepEqual(first.panel_bindings, {
      '["buildbox","remote-alice"]': binding,
      '["buildbox","pid-collision"]': oscBinding('buildbox', 'pid-collision', 0),
      '["workstation","bad-sid"]': oscBinding('workstation', 'bad-sid', null),
    });
    assert.equal(first.rails.local[0].panel_key, '["buildbox","remote-alice"]');
    assert.ok(!first.signals.some(({ id }) => id === 'stale-hint'));
    assert.deepEqual((await collector.collect([...panels].reverse())).panel_bindings, first.panel_bindings);
    assert.deepEqual(first.edges, [{ from: bob, to: JSON.stringify(['listener', 'work', 'alice']),
      unread: true, unread_count: 1, bidirectional: true, recent: false }]);
    assert.equal(first.summary_lines[0].text, 'Ready for review');
    assert.equal(first.summary_lines[0].source, 'sqlite');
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
      assert.equal(next.summary_lines[0].text, 'From the WAL');
      assert.deepEqual(await stats(), before);
      assert.ok(!(await readdir(root)).some((name) => name.startsWith('fleet-hub-cito-')));
    } finally {
      lines.close();
      writer.stdin.end();
      assert.deepEqual(await reaped, [0, null]);
    }
  });
