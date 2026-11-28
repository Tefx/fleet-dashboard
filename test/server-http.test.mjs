import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { connect } from 'node:net';
import { hostname, networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createCitoCollector } from '../src/collectors/cito-collector.mjs';
import { buildCitoModel } from '../src/core/cito-model.mjs';
import { normalizeFleetSnapshot } from '../src/core/normalize.mjs';
import { getSpritePayload } from '../src/core/sprites.mjs';
import { createHttpServer } from '../src/server/http-server.mjs';

const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const host = { host_id: 'workstation', reachable: true, complete_inventory: true };
const panel = (block_id, fields = {}) => ({ host_id: host.host_id, block_id, ...fields });
const roster = (count, prefix, fields) => Array.from({ length: count }, (_, i) => panel(`${prefix}-${i}`, fields));

function source(initial = {}, activate = async () => {}) {
  let snapshot = normalizeFleetSnapshot({ hosts: [host], ...initial });
  let count = 0;
  const listeners = new Set();
  const changes = [];
  const wakes = [];
  function publish(fields) {
    snapshot = normalizeFleetSnapshot({ ...snapshot, seq: snapshot.seq + 1, ...fields });
    for (const listener of listeners) listener(snapshot);
  }
  return { publish, changes, wakes, collector: {
    getSnapshot: () => snapshot,
    getHealthMetrics: () => ({ collector_mode: snapshot.collector_mode, bootstrapping: snapshot.bootstrapping,
      connected_clients: count, hosts_total: 1, hosts_reachable: snapshot.summary.hosts_reachable, rex_available: true }),
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    setConnectedClients(clients) { count = clients; changes.push(clients); },
    wake() { wakes.push(snapshot.seq); return activate(publish); },
  } };
}

async function fixture(t, source, options = {}) {
  const { server, close } = createHttpServer({ rexCollector: source.collector, version, ...options });
  t.after(close);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  const start = (path, opts = {}) => request({ host: '127.0.0.1', port, path, agent: false,
    signal: AbortSignal.timeout(4_000), ...opts }).end();
  async function call(path, opts) {
    const [res] = await once(start(path, opts), 'response');
    const chunks = [];
    for await (const chunk of res) chunks.push(chunk);
    return { status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() };
  }
  async function raw(line) {
    const socket = connect({ host: '127.0.0.1', port });
    socket.setTimeout(2_000, () => socket.destroy(new Error('Raw request timed out')));
    socket.write(`${line}\r\nConnection: close\r\n\r\n`);
    const chunks = [];
    for await (const chunk of socket) chunks.push(chunk);
    return Buffer.concat(chunks).toString();
  }
  async function stream() {
    const req = start('/api/stream');
    const [res] = await once(req, 'response');
    t.after(() => req.destroy());
    return { req, res };
  }
  return { server, close, call, raw, start, stream };
}

function readFrames(res) {
  const frames = [];
  let buffer = '';
  res.setEncoding('utf8');
  res.on('data', (chunk) => {
    buffer += chunk;
    for (let end; (end = buffer.indexOf('\n\n')) >= 0;) {
      frames.push({ wire: buffer.slice(0, end), at: performance.now() });
      buffer = buffer.slice(end + 2);
    }
  });
  return frames;
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

async function until(check, timeout = 3_500) {
  const expires = performance.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    assert.ok(performance.now() < expires, 'Expected condition did not settle');
    await delay(5);
  }
}

function snapshotMessage({ wire }) {
  const match = /^id: (\d+)\nevent: snapshot\ndata: (.+)$/.exec(wire);
  assert.ok(match, 'Expected an SSE snapshot');
  const model = JSON.parse(match[2]);
  assert.equal(Number(match[1]), model.seq);
  assert.ok(Buffer.byteLength(match[2]) <= 262_144);
  return model;
}

test('read-only routing, strict Host validation, and token auth', async (t) => {
  const { call, raw } = await fixture(t, source(), { authToken: 'example-token',
    allowedHosts: ['buildbox.example.com'], hosts: [{ endpoint: 'https://rex.example.com:443' }] });
  for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
    const reply = await call('/health', { method });
    assert.equal(reply.status, 405);
    assert.equal(reply.headers.allow, 'GET, HEAD');
  }
  assert.match(await raw('CONNECT localhost:443 HTTP/1.1\r\nHost: localhost'), /^HTTP\/1.1 405 [^\r]+\r\nAllow: GET, HEAD\r\n/);
  for (const authority of ['', 'Host: rogue.example.com\r\n', 'Host: localhost\r\nHost: localhost\r\n',
    'Host: localhost:99999\r\n', 'Host: localhost@buildbox.example.com\r\n', 'Host: localhost/path\r\n']) {
    assert.match(await raw(`GET /health?token=example-token HTTP/1.1\r\n${authority.trimEnd()}`.trimEnd()), /^HTTP\/1.1 421 /);
  }
  const localIPs = Object.values(networkInterfaces()).flat().map(({ address, family }) => family === 'IPv6' ? `[${address}]` : address);
  for (const authority of ['localhost', hostname(), `${hostname()}.local`, '127.0.0.1', 'BUILDBOX.example.com:4790',
    'rex.example.com', ...localIPs]) {
    assert.equal((await call('/health?token=example-token', { headers: { host: authority } })).status, 200, authority);
  }
  for (const [path, headers] of [['/health', {}], ['/health?token=wrong', {}], ['/health', { authorization: 'Bearer wrong' }]]) {
    assert.equal((await call(path, { headers })).status, 401);
  }
  const headers = { authorization: 'Bearer example-token', origin: 'https://rex.example.com' };
  const authorized = await call('/health', { headers });
  assert.equal(authorized.status, 200);
  assert.equal(authorized.headers['access-control-allow-origin'], undefined);
  const head = await call('/health', { method: 'HEAD', headers });
  assert.equal(head.status, 200);
  assert.equal(head.body, '');
  assert.equal(head.headers['content-length'], authorized.headers['content-length']);
});

test('the 0.2.0 release version is reported by the shipped CLI and hub health', async (t) => {
  const { call } = await fixture(t, source());
  const hub = fileURLToPath(new URL('../bin/fleet-hub.mjs', import.meta.url));
  const { stdout, stderr } = await promisify(execFile)(process.execPath, [hub, '--version'], { timeout: 4_000 });
  assert.equal(stderr, '');
  assert.equal(stdout, '0.2.0\n');
  const reply = await call('/health');
  assert.equal(reply.status, 200);
  assert.equal(JSON.parse(reply.body).version, stdout.trim());
});

test('closed static routes and content ETags; sprites enforce their own cache policy', async (t) => {
  const webDir = await mkdtemp(join(tmpdir(), 'fleet-web-'));
  t.after(() => rm(webDir, { recursive: true, force: true }));
  const { call } = await fixture(t, source(), { webDir });
  for (const file of ['index.html', 'styles.css', 'app.mjs', 'focus-controller.mjs', 'canvas-widgets.mjs',
    'cito-graph.mjs', 'private.txt']) await writeFile(join(webDir, file), 'fleet');
  const first = await call('/');
  assert.equal(first.status, 200);
  assert.equal(first.body, 'fleet');
  assert.match(first.headers.etag, /^"[a-f\d]{64}"$/);
  for (const route of ['/index.html', '/styles.css', '/app.mjs', '/focus-controller.mjs', '/canvas-widgets.mjs', '/cito-graph.mjs']) {
    const reply = await call(route, { headers: { 'if-none-match': `"other", W/${first.headers.etag}` } });
    assert.equal(reply.status, 304, route);
    assert.equal(reply.headers.etag, first.headers.etag);
    assert.equal(reply.body, '');
  }
  await writeFile(join(webDir, 'index.html'), 'different');
  const changed = await call('/', { headers: { 'if-none-match': first.headers.etag } });
  assert.equal(changed.status, 200);
  assert.equal(changed.body, 'different');
  assert.notEqual(changed.headers.etag, first.headers.etag);
  await rm(join(webDir, 'app.mjs'));
  for (const route of ['/app.mjs', '/private.txt', '/../index.html', '/%2e%2e/index.html', '/x/../index.html', '//index.html']) {
    assert.equal((await call(route)).status, 404, route);
  }
  assert.equal((await call('/favicon.ico')).status, 204);
  const sprites = await call('/api/sprites');
  assert.equal(sprites.status, 200);
  const payload = JSON.parse(sprites.body);
  assert.deepEqual(payload, getSpritePayload());
  assert.deepEqual([payload.v, payload.width, payload.height], [1, 20, 20]);
  assert.equal(payload.palette['.'], null);
  assert.equal(Object.keys(payload.palette).length - 1, 28);
  const archetypes = Object.keys(payload.sprites).sort();
  assert.deepEqual(archetypes, ['architect', 'commander', 'crab', 'detective', 'engineer', 'forgemaster']);
  let frameCount = 0;
  for (const poses of Object.values(payload.sprites)) {
    assert.deepEqual(Object.keys(poses).sort(), ['blocked', 'done', 'idle', 'sleep', 'sub_wait', 'working']);
    for (const frames of Object.values(poses)) {
      assert.equal(frames.length, 2);
      frameCount += frames.length;
    }
  }
  assert.equal(frameCount, 72);
  assert.equal(sprites.headers.etag, `"${payload.etag}"`);
  assert.equal(sprites.headers['cache-control'], 'public, max-age=86400, must-revalidate');
  const unchanged = await call('/api/sprites', { headers: { 'if-none-match': sprites.headers.etag } });
  assert.equal(unchanged.status, 304);
  assert.equal(unchanged.body, '');
  assert.equal(unchanged.headers['cache-control'], sprites.headers['cache-control']);
});

test('persona module uses canonical bytes independent of webDir and respects auth and ETags', async (t) => {
  const webDir = await mkdtemp(join(tmpdir(), 'fleet-web-'));
  t.after(() => rm(webDir, { recursive: true, force: true }));
  await writeFile(join(webDir, 'persona.mjs'), 'not the canonical module');
  const { call } = await fixture(t, source(), { webDir, authToken: 'example-token' });
  const route = '/api/persona.mjs';
  const authorized = `${route}?token=example-token`;
  const reply = await call(authorized);
  assert.equal(reply.status, 200);
  assert.equal(reply.body, await readFile(new URL('../src/core/persona.mjs', import.meta.url), 'utf8'));
  assert.equal(reply.headers['content-type'], 'text/javascript; charset=utf-8');
  assert.equal(reply.headers['cache-control'], 'private, no-cache');
  const { etag } = reply.headers;
  assert.match(etag, /^"[a-f\d]{64}"$/);
  const validators = { 'if-none-match': etag };
  for (const method of ['GET', 'HEAD']) {
    assert.equal((await call(route, { method, headers: validators })).status, 401);
    const cached = await call(authorized, { method, headers: validators });
    assert.equal(cached.status, 304);
    assert.equal(cached.headers.etag, etag);
    assert.equal(cached.body, '');
  }
  const head = await call(route, { method: 'HEAD', headers: { authorization: 'Bearer example-token' } });
  assert.equal(head.status, 200);
  assert.deepEqual(head.headers, { ...reply.headers, date: head.headers.date });
  assert.equal(head.body, '');
  assert.equal((await call('/api/normalize.mjs?token=example-token')).status, 404);
});

test('health distinguishes ordinary bridge metadata from actual optional integrations', async (t) => {
  const ordinary = panel('alice', { meta: { v: 1, persona: 'engineer', larva: false, sub: 0, mesh: '' },
    detail: { v: 1, subagents: [], cito_tx: [] } });
  const telemetry = source({ collector_mode: 'idle_sleep', panels: [ordinary] });
  const { call } = await fixture(t, telemetry);
  const check = async (larva, cito = false) => {
    const reply = await call('/health');
    assert.equal(reply.status, 200);
    const health = JSON.parse(reply.body);
    assert.equal(health.collector_mode, 'idle_sleep');
    assert.deepEqual(health.integrations, { larva, vectl: false, nunc: false, cito });
  };
  await check(false);
  telemetry.publish({ panels: [{ ...ordinary, meta: { ...ordinary.meta, larva: true } }] });
  await check(true);
  telemetry.publish({ panels: [{ ...ordinary, meta: { persona: 'vectl-orchestrator' },
    detail: { cito_tx: [{ to: 'bob', sig: 'signal-1' }] } }] });
  await check(true, true);
  telemetry.publish({ panels: [{ ...ordinary, detail: { subagents: [{ persona: 'executor' }] } }] });
  await check(true);
  telemetry.publish({ panels: [ordinary] });
  await check(false);
  assert.deepEqual(telemetry.wakes, []);
});

test('health reads cached observations without waking idle; snapshot merges latest Cito and shares wake', async (t) => {
  const gate = deferred();
  const now = 1_700_000_000_000;
  const sys = { ts: now, cpu_pct: 31, mem_pct: 75, mem_used_bytes: 12 * 1024 ** 3,
    mem_total_bytes: 16 * 1024 ** 3, load1: 1.5, cores: 8, swap_gb: 0.25, pressure: 'warn' };
  const history = [...Array(59).fill(null), { ts: now, cpu_pct: sys.cpu_pct, mem_pct: sys.mem_pct }];
  const alice = panel('alice', { state: 'working', repo_name: 'alice', cwd: '/workspace/alice', window_index: 3,
    companions: [{ block_id: 'shell', kind: 'shell', label: 'shell', cwd: '/workspace/alice' }],
    meta: { v: 1, persona: 'engineer', sid: 'session-alice', sub: 2, rem: 1, branch: 'main',
      tool: 'larva_subagent_wait', mesh: 'alice (2)', sys },
    plan: { v: 1, project: 'alice', done_steps: 2, total_steps: 4, active: { id: 'v2', name: 'Delivery',
      status: 'active', done: 0, claimed: 1, total: 2, omitted_steps: 0, steps: [
        { id: 'v2.2', name: 'Review', status: 'pending', agent: 'auditor', locked: true, depends_on: ['v2.1'] },
      ] } }, nunc: { v: 1 },
    detail: { v: 1, intent: 'Verify the release', cito_tx: [{ sig: 'signal-1', to: 'buildbox', ts: now }],
      subagents: [{ id: 'child-1', persona: 'executor', status: 'running', thinking: true, age_s: 15 }],
      tools: [{ name: 'read', summary: 'Read release notes', ms: 85, err: false }],
      usage: { turns: 7, ctx_tok: 1_200, win_tok: 16_000, in_tok: 1100, out_tok: 100, cache_tok: 600 } } });
  const telemetry = source({ collector_mode: 'idle_sleep', bootstrapping: true }, async (publish) => {
    await gate.promise;
    publish({ collector_mode: 'active', bootstrapping: false, stale: true, generated_at_ms: now,
      hosts: [{ ...host, sys, history }],
      panels: [alice, panel('peer', { state: 'idle', repo_name: 'alice', meta: { v: 1, persona: 'engineer' } })] });
  });
  let collectCount = 0;
  const citoCollector = createCitoCollector({ citoPort: 4290, citoDb: 'off', citoHostId: host.host_id,
    now: () => now, fetchHealth: async () => {
    collectCount++;
    return Response.json({ ok: true });
  } });
  const { call } = await fixture(t, telemetry, { citoCollector });
  const health = async () => JSON.parse((await call('/health')).body);
  await until(async () => (await health()).cito_lifecycle === 'running');
  assert.deepEqual(await health(), { ok: true, app: 'fleet-hub', pid: process.pid, version,
    collector_mode: 'idle_sleep', bootstrapping: true, connected_clients: 0, max_clients: 16, hosts_reachable: 1,
    hosts_total: 1, rex_available: true, cito_lifecycle: 'running', cito_db_status: 'off',
    integrations: { larva: false, vectl: false, nunc: false, cito: true } });
  assert.equal(telemetry.wakes.length, 0);
  assert.equal(collectCount, 1);
  const one = call('/api/snapshot');
  const two = call('/api/snapshot?fresh');
  // Observe the pending wake over the wire before allowing activation to finish.
  await until(() => telemetry.wakes.length === 1);
  assert.equal((await health()).bootstrapping, true);
  gate.resolve();
  const replies = await Promise.all([one, two]);
  assert.equal(telemetry.wakes.length, 1);
  for (const reply of replies) {
    const snapshot = JSON.parse(reply.body);
    assert.equal(reply.status, 200);
    assert.equal(reply.headers['cache-control'], 'no-store');
    assert.equal(snapshot.v, 1);
    assert.equal(snapshot.bootstrapping, false);
    assert.equal(snapshot.stale, true);
    assert.deepEqual(snapshot.hosts, [{ ...host, sys, history, load_level: 'elevated' }]);
    const { working, sub_wait, idle, subagents, reminders } = snapshot.summary;
    assert.deepEqual({ working, sub_wait, idle, subagents, reminders }, { working: 1, sub_wait: 1, idle: 1, subagents: 2, reminders: 1 });
    assert.deepEqual(snapshot.panels[0], { ...alice, panel_key: '["workstation","alice"]',
      callsign: 'Altair I', effective_state: 'working', display_state: 'sub_wait' });
    assert.equal(snapshot.panels[1].callsign, 'Altair II');
  }
  assert.deepEqual((await health()).integrations, { larva: true, vectl: true, nunc: true, cito: true });

  // Observe the independent Cito refresh once it incorporates the new OSC receipts.
  const cito = await until(async () => {
    const { cito } = JSON.parse((await call('/api/snapshot')).body);
    return cito.signals.length === 1 && cito;
  });
  const from = '["osc","workstation","alice"]';
  const to = '["osc-peer","workstation","buildbox"]';
  assert.deepEqual(cito, {
    lifecycle: 'running', db_status: 'off', source: 'disabled', citoAvailable: true, unread_count: 2,
    rails: { local: [{ id: from, label: 'alice', rail: 'local' }], remote: [{ id: to, label: 'buildbox', rail: 'remote' }] },
    edges: [{ from, to, unread: false, unread_count: 0, bidirectional: false, recent: true }],
    summary_lines: [{ id: 'signal-1', from, to, direction: 'outbound', source: 'osc', text: '' }],
    panel_bindings: {},
    signals: [{ id: 'signal-1', hub: null, from, to, from_label: 'alice', to_label: 'buildbox',
      direction: 'outbound', ts: now, unread: false, acknowledged: false, source: 'osc', text: '' }],
  });
});

test('a timed out wake preserves cold-start state and does not abort collection', async (t) => {
  const gate = deferred();
  const telemetry = source({ collector_mode: 'idle_sleep', bootstrapping: true, stale: false }, async (publish) => {
    await gate.promise;
    publish({ collector_mode: 'active', bootstrapping: false, stale: false });
  });
  const { call } = await fixture(t, telemetry, { wakeMs: 30 });
  const startup = JSON.parse((await call('/api/snapshot')).body);
  assert.equal(startup.collector_mode, 'idle_sleep');
  assert.equal(startup.bootstrapping, true);
  assert.equal(startup.stale, false);
  assert.equal(telemetry.wakes.length, 1);
  gate.resolve();
  await until(async () => !JSON.parse((await call('/health')).body).bootstrapping);
  const ready = JSON.parse((await call('/api/snapshot', { method: 'GET' })).body);
  assert.equal(ready.collector_mode, 'active');
  assert.equal(ready.bootstrapping, false);
});

test('SSE reserves before wake, HEAD only checks capacity, and updates coalesce at 1 Hz', async (t) => {
  const gate = deferred();
  const telemetry = source({ collector_mode: 'idle_sleep' }, () => gate.promise);
  const { call, stream } = await fixture(t, telemetry, { maxClients: 1, heartbeatMs: 30 });
  assert.equal((await call('/api/stream', { method: 'HEAD' })).status, 200);
  assert.deepEqual(telemetry.changes, []);
  assert.deepEqual(telemetry.wakes, []);
  const opening = stream();
  await until(() => telemetry.wakes.length === 1);
  assert.deepEqual(telemetry.changes, [1]);
  for (const method of ['HEAD', 'GET']) {
    const denied = await call('/api/stream', { method });
    assert.equal(denied.status, 503);
    assert.equal(denied.headers['retry-after'], '5');
  }
  gate.resolve();
  const { req, res } = await opening;
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['content-type'], 'text/event-stream');
  const frames = readFrames(res);
  const snapshots = () => frames.filter(({ wire }) => wire.startsWith('id:'));
  await until(() => snapshots().length === 1);
  assert.equal(snapshotMessage(snapshots()[0]).seq, 0);
  telemetry.publish({ panels: [panel('earlier')] });
  telemetry.publish({ panels: [panel('newest')] });
  await until(() => frames.some(({ wire }) => /^: heartbeat \d+$/.test(wire)));
  assert.equal(snapshots().length, 1);
  await until(() => snapshots().length === 2);
  assert.equal(snapshotMessage(snapshots()[1]).panels[0].block_id, 'newest');
  // Arrival timestamps include transport scheduling noise; the send spacing is 1000 ms.
  assert.ok(snapshots()[1].at - snapshots()[0].at >= 975);
  req.destroy();
  await until(() => telemetry.changes.at(-1) === 0);
  assert.equal((await call('/api/stream', { method: 'HEAD' })).status, 200);
});

test('SSE sheds idle details first, then non-focused optional fields, without changing snapshot storage', async (t) => {
  // Each OSC detail fits the producer's 1800-byte limit; together they overflow the frame.
  const idle = roster(155, 'idle', { detail: { v: 1, preview: 'é'.repeat(850) } });
  const focus = panel('focus', { focused: true, state: 'working', detail: { preview: 'keep' }, nunc: { keep: true } });
  const urgent = panel('urgent', { state: 'blocked', detail: { preview: 'keep at first' } });
  const telemetry = source({ panels: [focus, urgent, ...idle] });
  const { stream, call } = await fixture(t, telemetry);
  const frames = readFrames((await stream()).res);
  const first = snapshotMessage((await until(() => frames.length && frames))[0]);
  assert.equal(first.frame_truncated, true);
  assert.ok(first.panels.slice(2).every(({ detail, detail_omitted }) => detail === undefined && detail_omitted));
  assert.deepEqual(first.panels[1].detail, urgent.detail);
  const busy = roster(155, 'busy', { state: 'working', nunc: { v: 1, large: 'x'.repeat(1_700) } });
  telemetry.publish({ panels: [focus, urgent, ...idle, ...busy],
    events: [{ panel_key: '["workstation","urgent"]', ts: 1, from: 'idle', to: 'blocked' }] });
  const second = snapshotMessage((await until(() => frames.length > 1 && frames))[1]);
  assert.equal(second.frame_truncated, true);
  assert.equal(second.panels[1].detail_omitted, true);
  assert.ok(second.panels.slice(2 + idle.length).every(({ nunc }) => nunc === undefined));
  assert.deepEqual(second.events, []);
  assert.deepEqual(second.panels[0].detail, focus.detail);
  assert.deepEqual(second.panels[0].nunc, focus.nunc);
  const full = JSON.parse((await call('/api/snapshot')).body);
  assert.equal(full.frame_truncated, false);
  assert.equal(full.panels[2].detail.preview.length, 850);
  assert.equal(full.panels[2 + idle.length].nunc.large.length, 1_700);
  assert.equal(full.events.length, 1);
});

test('SSE marks an oversized base inventory incomplete rather than violating the frame cap', async (t) => {
  const key = '["workstation","working-0"]';
  const cito = buildCitoModel({ lifecycle: 'running', db_status: 'ok', source: 'sqlite', unreadCount: 2,
    panelBindings: { [key]: [{ hub: 'workstation', listener_id: 'alice', public_id: 'alice', unread_count: 2 }] } });
  const telemetry = source({ cito, panels: roster(180, 'working', { state: 'working', message: 'x'.repeat(1_600) }) });
  const { stream, call } = await fixture(t, telemetry);
  const frames = readFrames((await stream()).res);
  const model = snapshotMessage((await until(() => frames.length && frames))[0]);
  assert.equal(model.frame_truncated, true);
  assert.equal(model.summary.complete_inventory, false);
  assert.equal(model.summary.working, 180);
  assert.equal(model.cito.unread_count, 2);
  assert.equal(model.cito.lifecycle, 'running');
  assert.deepEqual(model.cito.panel_bindings, {});
  const full = JSON.parse((await call('/api/snapshot')).body);
  assert.deepEqual(full.cito, cito);
});

const busyRoster = roster(100, 'working', { state: 'working', detail: { v: 1, preview: 'x'.repeat(1_600) } });

test('drain resumes writes with only the latest pending snapshot', async (t) => {
  const telemetry = source({ panels: busyRoster });
  const { server, stream } = await fixture(t, telemetry, { stallMs: 800 });
  let writing;
  server.prependOnceListener('request', (_req, res) => {
    writing = res;
    res.socket.cork();
  });
  const opening = stream();
  await until(() => writing?.writableNeedDrain);
  telemetry.publish({ panels: [panel('earlier')] });
  telemetry.publish({ panels: [panel('newest')] });
  writing.socket.uncork();
  const frames = readFrames((await opening).res);
  await until(() => frames.length === 2);
  assert.deepEqual(frames.map((frame) => snapshotMessage(frame).panels[0].block_id), ['working-0', 'newest']);
});

test('an undrained HTTP response is destroyed and its SSE slot becomes available', async (t) => {
  const telemetry = source({ panels: busyRoster });
  const { server, call, start } = await fixture(t, telemetry, { maxClients: 1, stallMs: 80, heartbeatMs: 10 });
  // Cork the real transport until the timeout. This creates deterministic kernel-facing
  // backpressure without replacing write(), the response, or the drain implementation.
  let writing;
  let drained = false;
  server.prependListener('request', (req, res) => {
    if (req.method !== 'GET' || req.url !== '/api/stream') return;
    writing = res;
    res.socket.cork();
    res.on('drain', () => { drained = true; });
  });
  const request = start('/api/stream');
  const failed = once(request, 'error');
  await until(() => writing?.writableNeedDrain);
  assert.equal((await call('/api/stream', { method: 'HEAD' })).status, 503);
  const [error] = await failed;
  assert.equal(error.code, 'ECONNRESET');
  await until(() => telemetry.changes.at(-1) === 0);
  assert.equal(drained, false);
  assert.deepEqual(telemetry.changes, [1, 0]);
  assert.equal((await call('/api/stream', { method: 'HEAD' })).status, 200);
});
