import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, open, readFile, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { connect } from 'node:net';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createGunzip, gunzipSync } from 'node:zlib';
import { createCitoCollector } from '../src/collectors/cito-collector.mjs';
import { normalizeFleetSnapshot } from '../src/core/normalize.mjs';
import { getSpritePayload } from '../src/core/sprites.mjs';
import { createHttpServer } from '../src/server/http-server.mjs';
import { applyDelta } from '../web/feed.mjs';

const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const host = { host_id: 'workstation', reachable: true, complete_inventory: true };
const panel = (block_id, fields = {}) => ({ host_id: host.host_id, block_id, ...fields });
const roster = (count, prefix, fields) => Array.from({ length: count }, (_, i) => panel(`${prefix}-${i}`, fields));

function source(initial = {}, activate = async () => {}) {
  let snapshot = normalizeFleetSnapshot({ hosts: [host], ...initial });
  let mode = snapshot.collector_mode;
  let count = 0;
  const listeners = new Set();
  const changes = [];
  const wakes = [];
  function publish(fields) {
    snapshot = normalizeFleetSnapshot({ ...snapshot, collector_mode: mode, seq: snapshot.seq + 1, ...fields });
    mode = snapshot.collector_mode;
    for (const listener of listeners) listener(snapshot);
  }
  return { publish, changes, wakes, collector: {
    getSnapshot: () => snapshot,
    getHealthMetrics: () => ({ collector_mode: mode, bootstrapping: snapshot.bootstrapping,
      connected_clients: count, hosts_total: 1, hosts_reachable: snapshot.summary.hosts_reachable, rex_available: true }),
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    setConnectedClients(clients) { count = clients; changes.push(clients); },
    wake() { wakes.push(snapshot.seq); return activate(publish, (nextMode) => { mode = nextMode; }); },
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
  async function call(path, opts, encoding = 'utf8') {
    const [res] = await once(start(path, opts), 'response');
    const chunks = [];
    for await (const chunk of res) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    return { status: res.statusCode, headers: res.headers, body: encoding ? body.toString(encoding) : body };
  }
  async function raw(line) {
    const socket = connect({ host: '127.0.0.1', port });
    socket.setTimeout(2_000, () => socket.destroy(new Error('Raw request timed out')));
    socket.write(`${line}\r\nConnection: close\r\n\r\n`);
    const chunks = [];
    for await (const chunk of socket) chunks.push(chunk);
    return Buffer.concat(chunks).toString();
  }
  async function stream(opts, path = '/api/stream') {
    const req = start(path, opts);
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
  for (const authority of ['localhost', hostname(), `${hostname()}.local`, '127.0.0.1', 'BUILDBOX.example.com:8443',
    'rex.example.com']) {
    assert.equal((await call('/health?token=example-token', { headers: { host: authority } })).status, 200, authority);
  }
  for (const [path, headers] of [['/health', {}], ['/health?token=wrong', {}],
    ['/health', { authorization: 'Bearer wrong' }], ['/health?token=example-token&token=wrong', {}],
    ['/health?token=example-token&%74oken=example-token', {}],
    ['/health?token=wrong', { authorization: 'Bearer example-token' }],
    ['/health?token=example-token', { authorization: 'Bearer example-token' }]]) {
    const denied = await call(path, { headers });
    assert.equal(denied.status, 401);
    assert.equal(denied.headers['www-authenticate'], 'Bearer realm="fleet-hub"');
    assert.equal(denied.body, '');
  }
  for (const duplicate of ['Bearer wrong', 'Bearer example-token']) {
    const denied = await raw(`GET /health HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer example-token\r\nAuthorization: ${duplicate}`);
    assert.match(denied, /^HTTP\/1\.1 401 /);
    assert.match(denied, /\r\nWWW-Authenticate: Bearer realm="fleet-hub"\r\n/i);
  }
  for (const path of ['/', '/index.html', '/classic.html', '/api/plan-history.mjs', '/fleet.mjs',
    '/desktop-workshop.mjs', '/desktop-workshop.css', '/wall.css', '/health', '/styles.css',
    '/api/persona.mjs', '/api/sprites', '/api/snapshot', '/api/stream']) {
    for (const method of ['GET', 'HEAD']) {
      const denied = await call(path, { method, headers: { origin: 'https://evil.example' } });
      assert.equal(denied.status, 401, `${method} ${path}`);
      assert.equal(denied.headers['www-authenticate'], 'Bearer realm="fleet-hub"', `${method} ${path}`);
      assert.equal(denied.headers['access-control-allow-origin'], undefined, `${method} ${path}`);
    }
  }
  const document = await call('/?token=do-not-reflect');
  assert.equal(document.status, 401);
  assert.equal(document.headers['cache-control'], 'no-store');
  assert.match(document.headers['content-type'], /^text\/html\b/);
  assert.match(document.body, /Access denied/);
  assert.doesNotMatch(document.body, /do-not-reflect|example-token|<script/i);
  const deniedHead = await call('/', { method: 'HEAD' });
  assert.equal(deniedHead.status, 401);
  assert.equal(deniedHead.headers['content-length'], document.headers['content-length']);
  assert.equal(deniedHead.body, '');
  const headers = { authorization: 'Bearer example-token', origin: 'https://rex.example.com' };
  const authorized = await call('/health', { headers });
  assert.equal(authorized.status, 200);
  assert.equal(authorized.headers['access-control-allow-origin'], undefined);
  const head = await call('/health', { method: 'HEAD', headers });
  assert.equal(head.status, 200);
  assert.equal(head.body, '');
  assert.equal(head.headers['content-length'], authorized.headers['content-length']);
});

for (const [bind, bindAuthority] of [['0.0.0.0', '0.0.0.0'], ['::', '[::]']]) {
  test(`wildcard bind ${bind} refreshes DHCP Host admission at the five-second TTL`, async (t) => {
    let time = 100;
    let reads = 0;
    let addresses = [{ address: '192.0.2.10' }, { address: '2001:0db8:0:0:0:0:0:10' }];
    const { call } = await fixture(t, source(), { bind, now: () => time,
      getNetworkInterfaces: () => { reads++; return { lan: addresses }; },
      allowedHosts: ['buildbox.example.com'], hosts: [{ endpoint: 'https://rex.example.com:443' }] });
    const status = async (host) => (await call('/health', { headers: { host } })).status;
    const fixed = ['localhost', hostname(), `${hostname()}.local`, bindAuthority, 'buildbox.example.com', 'rex.example.com'];
    const old = ['192.0.2.10', '[2001:db8::10]:8443'];
    const next = ['192.0.2.20', '[2001:db8::20]:8443'];
    for (const host of [...fixed, ...old]) assert.equal(await status(host), 200, host);
    assert.equal(reads, 1);

    addresses = [{ address: '192.0.2.20' }, { address: '2001:0db8:0:0:0:0:0:20' }];
    time = 5_099;
    for (const host of old) assert.equal(await status(host), 200, host);
    for (const host of next) assert.equal(await status(host), 421, host);
    assert.equal(reads, 1);

    time = 5_100;
    for (const host of [...next, ...fixed]) assert.equal(await status(host), 200, host);
    for (const host of [...old, 'evil.example']) assert.equal(await status(host), 421, host);
    assert.equal(reads, 2);
  });
}

test('specific binds keep a static Host allowlist', async (t) => {
  let time = 0;
  let reads = 0;
  let address = '192.0.2.10';
  const { call } = await fixture(t, source(), { bind: '127.0.0.1', now: () => time, hostRefreshMs: 10,
    getNetworkInterfaces: () => { reads++; return { lan: [{ address }] }; } });
  const status = async (host) => (await call('/health', { headers: { host } })).status;
  assert.equal(await status(address), 200);
  time = 10_000;
  address = '192.0.2.20';
  assert.equal(await status(address), 421);
  assert.equal(await status('192.0.2.10'), 200);
  assert.equal(reads, 1);
});

test('the package version is reported by the shipped CLI and hub health', async (t) => {
  const { call } = await fixture(t, source());
  const hub = fileURLToPath(new URL('../bin/fleet-hub.mjs', import.meta.url));
  const { stdout, stderr } = await promisify(execFile)(process.execPath, [hub, '--version'], { timeout: 4_000 });
  assert.equal(stderr, '');
  assert.equal(stdout, `${version}\n`);
  const reply = await call('/health');
  assert.equal(reply.status, 200);
  assert.equal(JSON.parse(reply.body).version, stdout.trim());
});

test('closed static routes and content ETags; sprites enforce their own cache policy', async (t) => {
  const webDir = await mkdtemp(join(tmpdir(), 'fleet-web-'));
  t.after(() => rm(webDir, { recursive: true, force: true }));
  const { call } = await fixture(t, source(), { webDir });
  const assets = ['index.html', 'styles.css', 'app.mjs', 'focus-controller.mjs', 'canvas-widgets.mjs',
    'cito-graph.mjs', 'markdown-inline.mjs', 'icons.mjs'];
  for (const file of [...assets, 'private.txt']) await writeFile(join(webDir, file), file === 'index.html' ? 'fleet' : file);
  const first = await call('/');
  assert.equal(first.status, 200);
  assert.equal(first.body, 'fleet');
  assert.match(first.headers.etag, /^"[a-f\d]{64}"$/);
  for (const file of assets) {
    const route = `/${file}`;
    const asset = await call(route);
    assert.equal(asset.status, 200, route);
    assert.equal(asset.body, file === 'index.html' ? 'fleet' : file);
    const type = { html: 'text/html', css: 'text/css', mjs: 'text/javascript' }[file.split('.').pop()];
    assert.equal(asset.headers['content-type'], `${type}; charset=utf-8`);
    const reply = await call(route, { headers: { 'if-none-match': `"other", W/${asset.headers.etag}` } });
    assert.equal(reply.status, 304, route);
    assert.equal(reply.headers.etag, asset.headers.etag);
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
  assert.equal(sprites.headers.etag, `"${payload.etag}"`);
  assert.equal(sprites.headers['cache-control'], 'public, max-age=86400, must-revalidate');
  const unchanged = await call('/api/sprites', { headers: { 'if-none-match': sprites.headers.etag } });
  assert.equal(unchanged.status, 304);
  assert.equal(unchanged.body, '');
  assert.equal(unchanged.headers['cache-control'], sprites.headers['cache-control']);
});

test('stable artwork validates HEAD and conditional GET without rereading a payload', async (t) => {
  const webDir = await mkdtemp(join(tmpdir(), 'fleet-web-'));
  t.after(() => rm(webDir, { recursive: true, force: true }));
  const { call } = await fixture(t, source(), { webDir, authToken: 'example-token' });
  const name = join(webDir, 'frame-day.webp');
  const route = '/frame-day.webp?token=example-token';
  const stamp = new Date('2022-01-01T00:00:00Z');
  await writeFile(name, 'first');
  await utimes(name, stamp, stamp);
  const handle = await open(name);
  const { ino, ctimeNs } = await handle.stat({ bigint: true });
  await handle.close();
  const reads = t.mock.method(Object.getPrototypeOf(handle), 'readFile');
  await delay(120);
  const first = await call(route);
  const headers = { 'if-none-match': `"other", W/${first.headers.etag}` };
  assert.equal(first.body, 'first');
  assert.equal(first.headers['content-type'], 'image/webp');
  const head = await call(route, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.deepEqual(head.headers, { ...first.headers, date: head.headers.date });
  for (const method of ['GET', 'HEAD']) {
    assert.equal((await call('/frame-day.webp', { method, headers })).status, 401);
    const cached = await call(route + '&theme=light', { method, headers });
    assert.equal(cached.status, 304);
    assert.equal(cached.headers['cache-control'], 'private, no-cache');
    assert.equal(cached.headers.etag, first.headers.etag);
    assert.equal(cached.body, '');
  }
  if (process.platform !== 'win32' && ino && ctimeNs % 1_000_000n) {
    assert.equal(reads.mock.callCount(), 1);
  }
  // Preserve size and mtime through both an in-place edit and an atomic replacement.
  await writeFile(name, 'other');
  await utimes(name, stamp, stamp);
  const updated = await call(route, { headers });
  assert.equal(updated.status, 200);
  assert.equal(updated.body, 'other');
  assert.notEqual(updated.headers.etag, first.headers.etag);
  await writeFile(name + '.new', 'third');
  await utimes(name + '.new', stamp, stamp);
  await rename(name + '.new', name);
  const replaced = await call(route, { method: 'HEAD', headers: { 'if-none-match': updated.headers.etag } });
  assert.equal(replaced.status, 200);
  assert.notEqual(replaced.headers.etag, first.headers.etag);
  assert.notEqual(replaced.headers.etag, updated.headers.etag);
  assert.equal((await call(route)).headers.etag, replaced.headers.etag);
  await rm(name);
  assert.equal((await call(route, { headers })).status, 404);
});

test('app icons serve exact PNG and ICO bytes with cache validators and token gating', async (t) => {
  const { call: publicCall } = await fixture(t, source());
  const token = 'fixture+token';
  const { call: privateCall } = await fixture(t, source(), { authToken: token });
  for (const name of ['apple-touch-icon.png', 'favicon.png', 'favicon.ico', 'app-icon-192.png', 'app-icon-512.png']) {
    const type = name.endsWith('.ico') ? 'image/x-icon' : 'image/png';
    const route = `/${name}`;
    const expected = await readFile(new URL(`../web/${name}`, import.meta.url));
    const publicIcon = await publicCall(route, {}, null);
    assert.equal(publicIcon.status, 200, name);
    assert.equal(publicIcon.headers['content-type'], type);
    assert.equal(publicIcon.headers['cache-control'], 'no-cache');
    assert.deepEqual(publicIcon.body, expected);
    const { etag } = publicIcon.headers;
    assert.match(etag, /^"[a-f\d]{64}"$/);
    const headers = { 'if-none-match': etag };
    const publicCached = await publicCall(route, { headers });
    assert.deepEqual([publicCached.status, publicCached.headers.etag, publicCached.body], [304, etag, '']);
    const authorized = `${route}?${new URLSearchParams({ token })}`;
    const icon = await privateCall(authorized, {}, null);
    assert.equal(icon.status, 200);
    assert.equal(icon.headers['content-type'], type);
    assert.equal(icon.headers['cache-control'], 'private, no-cache');
    assert.equal(icon.headers.etag, etag);
    assert.deepEqual(icon.body, expected);
    for (const method of ['GET', 'HEAD']) {
      const denied = await privateCall(route, { method, headers });
      assert.equal(denied.status, 401);
      assert.equal(denied.headers.etag, undefined);
      assert.equal(denied.body, '');
      const cached = await privateCall(authorized, { method, headers });
      assert.equal(cached.status, 304);
      assert.equal(cached.headers.etag, etag);
      assert.equal(cached.headers['cache-control'], 'private, no-cache');
      assert.equal(cached.body, '');
    }
  }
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

test('health reads cached observations without waking idle; snapshots delegate wake and project OSC immediately', async (t) => {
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
    detail: { v: 1, intent: 'Verify the release', cito_tx: [{ sig: 'work:sig_1', to: 'buildbox', ts: now }],
      subagents: [{ id: 'child-1', persona: 'executor', status: 'running', thinking: true, age_s: 15 }],
      tools: [{ name: 'read', summary: 'Read release notes', ms: 85, err: false }],
      usage: { turns: 7, ctx_tok: 1_200, win_tok: 16_000, in_tok: 1100, out_tok: 100, cache_tok: 600 } } });
  const telemetry = source({ collector_mode: 'active', bootstrapping: true }, async (publish, setMode) => {
    setMode('active');
    await gate.promise;
    publish({ bootstrapping: false, stale: true, generated_at_ms: now,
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
  telemetry.publish({ collector_mode: 'idle_sleep' });
  assert.deepEqual(await health(), { ok: true, app: 'fleet-hub', pid: process.pid, version,
    collector_mode: 'idle_sleep', bootstrapping: true, connected_clients: 0, max_clients: 16, hosts_reachable: 1,
    hosts_total: 1, rex_available: true, cito_lifecycle: 'running', cito_db_status: 'disabled',
    integrations: { larva: false, vectl: false, nunc: false, cito: true } });
  assert.equal(telemetry.wakes.length, 0);
  assert.equal(collectCount, 1);
  const one = call('/api/snapshot');
  const two = call('/api/snapshot?fresh');
  // Both HTTP requests must reach the collector before its activation completes.
  await until(() => telemetry.wakes.length === 2);
  try {
    assert.equal((await health()).bootstrapping, true);
    assert.equal(collectCount, 2, 'wake refreshes Cito before Rex finishes publishing');
  } finally { gate.resolve(); }
  const replies = await Promise.all([one, two]);
  assert.deepEqual(telemetry.wakes, [1, 1]);
  assert.equal(collectCount, 2, 'Rex publication does not start a second wake refresh');
  for (const reply of replies) {
    const snapshot = JSON.parse(reply.body);
    assert.equal(reply.status, 200);
    assert.equal(reply.headers['cache-control'], 'no-store');
    assert.equal(snapshot.v, 1);
    assert.equal(snapshot.bootstrapping, false);
    assert.equal(snapshot.stale, true);
    assert.deepEqual(snapshot.hosts, [{ ...host, sys, history, load_level: 'elevated', active_agents: 1 }]);
    const { working, sub_wait, idle, subagents, reminders } = snapshot.summary;
    assert.deepEqual({ working, sub_wait, idle, subagents, reminders }, { working: 1, sub_wait: 1, idle: 1, subagents: 2, reminders: 1 });
    assert.deepEqual(snapshot.panels[0], { ...alice, panel_key: '["workstation","alice"]',
      callsign: 'Altair I', effective_state: 'working', display_state: 'sub_wait' });
    assert.equal(snapshot.panels[1].callsign, 'Altair II');
  }
  assert.deepEqual((await health()).integrations, { larva: true, vectl: true, nunc: true, cito: true });

  const { cito } = JSON.parse(replies[0].body);
  const aliceKey = '["workstation","alice"]';
  const from = '["osc","workstation","alice"]';
  const to = '["listener","work","buildbox"]';
  // Opaque actor IDs need not share the raw address encoding. Check exact wire
  // membership and the join between the canonical route, ledger and actor rows.
  const [peer, agent] = cito.actors;
  assert.notEqual(peer.id, agent.id);
  assert.match(peer.label, /^◇ peer · #[a-f0-9]{4}$/);
  const { fromActor, toActor } = cito.signals[0];
  assert.deepEqual([fromActor, toActor], [agent.id, peer.id]);
  assert.deepEqual(cito, {
    lifecycle: 'running', db_status: 'disabled', source: 'osc_only', citoAvailable: true, unread_count: 2,
    now_ms: now,
    actors: [{ id: peer.id, rail: 'remote', hub: 'work', kind: 'peer', label: peer.label, panel_key: null },
      { id: agent.id, rail: 'local', hub: null, kind: 'agent', label: 'Altair I', panel_key: '["workstation","alice"]' }],
    routes: [{ key: JSON.stringify([peer.id, agent.id].sort()), from: agent.id, to: peer.id, unread: 0,
      bidirectional: false, recent: true, laneUnread: [0, 0], pairUnread: 0, activity: 1 }],
    topology_counts: { standby_count: 0, omitted_active_routes: 0 },
    panel_bindings: { [aliceKey]: [{ hub: null, listener_id: from, public_id: null, unread_count: 2 }] },
    signals: [{ id: '["work","sig_1"]', hub: 'work', from, to, fromActor, toActor, from_label: 'Altair I', to_label: 'Peer', from_kind: 'agent', to_kind: 'peer',
      direction: 'outbound', ts: now, unread: false, acknowledged: false, source: 'osc', text: '', text_truncated: null }],
  });
});

for (const mode of [{}, { collector_mode: null }]) {
  test(`Cito refreshes when collector mode is ${mode.collector_mode === null ? 'null' : 'omitted'}`, async (t) => {
    const { collector } = source();
    const { collector_mode: _snapshotMode, ...snapshot } = collector.getSnapshot();
    const { collector_mode: _healthMode, ...metrics } = collector.getHealthMetrics();
    const telemetry = { collector: { ...collector,
      getSnapshot: () => ({ ...snapshot, ...mode }),
      getHealthMetrics: () => ({ ...metrics, ...mode }),
    } };
    const citoCollector = createCitoCollector({ citoPort: 4290, citoDb: 'off',
      fetchHealth: async () => Response.json({ ok: true }),
    });
    const { call } = await fixture(t, telemetry, { citoCollector });
    const health = JSON.parse((await call('/health')).body);
    assert.equal(health.cito_lifecycle, 'running');
  });
}

test('Cito polling stops in idle sleep, refreshes on wake, then resumes periodic updates', async (t) => {
  const telemetry = source({ collector_mode: 'idle_sleep' });
  const interval = 80;
  let reads = 0;
  const citoCollector = createCitoCollector({ citoPort: 4290, citoDb: 'off', fetchHealth: async () => {
    reads++;
    return Response.json({ ok: true });
  } });
  const { call } = await fixture(t, telemetry, { citoCollector, citoPollMs: interval });
  const health = async () => JSON.parse((await call('/health')).body);
  await delay(interval * 2);
  assert.equal((await health()).cito_lifecycle, 'unloaded');
  assert.equal(reads, 0);
  telemetry.publish({ collector_mode: 'active' });
  await new Promise(setImmediate);
  assert.equal(reads, 1, 'wake must not wait for the next interval');
  await until(() => reads >= 2);
  telemetry.publish({ collector_mode: 'idle_sleep' });
  const before = reads;
  await delay(interval * 2);
  assert.equal((await health()).cito_lifecycle, 'running');
  assert.equal(reads, before);
  telemetry.publish({ collector_mode: 'active' });
  await new Promise(setImmediate);
  assert.equal(reads, before + 1);
});

for (const scenario of ['GET wake', 'active GET wake', 'published activation', 'idle sleep', 'unpublished idle sleep', 'close']) {
  test(`Cito settles a pending wake after ${scenario} without overlapping observations`, async (t) => {
    let setLiveMode;
    const telemetry = source({ collector_mode: 'active' }, async (_publish, setMode) => {
      setLiveMode = setMode;
      setMode('active');
    });
    const first = deferred();
    const followUp = deferred();
    const events = [];
    let reads = 0;
    const citoCollector = { async observe() {
      const read = ++reads;
      events.push(`start ${read}`);
      await (read === 1 ? first : followUp).promise;
      events.push(`finish ${read}`);
      return { daemon: true, db_status: 'disabled' };
    } };
    const { call, close } = await fixture(t, telemetry, { citoCollector, citoPollMs: 60_000 });
    try {
      assert.deepEqual(events, ['start 1']);
      if (scenario !== 'active GET wake') telemetry.publish({ collector_mode: 'idle_sleep' });
      if (scenario === 'published activation') {
        telemetry.publish({ collector_mode: 'active' });
      } else {
        assert.equal((await call('/api/snapshot')).status, 200);
        assert.equal((await call('/api/snapshot?again')).status, 200);
      }
      assert.deepEqual(events, ['start 1'], 'wake never starts a concurrent observation');

      if (scenario === 'idle sleep') telemetry.publish({ collector_mode: 'idle_sleep' });
      if (scenario === 'unpublished idle sleep') {
        telemetry.publish({ collector_mode: 'active' });
        setLiveMode('idle_sleep');
      }
      const closing = scenario === 'close' ? close() : undefined;
      first.resolve();
      // Promise continuations drain before this checkpoint, with the periodic poll still idle.
      await new Promise(setImmediate);
      await closing;
      const suppressed = scenario.endsWith('idle sleep') || scenario === 'close';
      assert.deepEqual(events, suppressed ? ['start 1', 'finish 1'] : ['start 1', 'finish 1', 'start 2']);
      if (!suppressed) {
        followUp.resolve();
        await new Promise(setImmediate);
        assert.deepEqual(events, ['start 1', 'finish 1', 'start 2', 'finish 2'], 'pending wakes coalesce');
      }
    } finally {
      first.resolve();
      followUp.resolve();
      await close();
    }
  });
}

test('Cito refresh publishes collector-owned stale topology and rebinds it to each Rex generation', async (t) => {
  const listener = { hub: 'local', listener_id: 'alice', public_id: 'alice', session_id: 'session-alice', unread_count: 2 };
  const good = { daemon: true, db_status: 'ok', hostId: host.host_id, nowMs: 123, db: { listeners: [listener], unread: 2 } };
  const reread = deferred();
  t.after(() => reread.resolve());
  let reads = 0;
  const citoCollector = { async observe() {
    if (++reads === 1) return good;
    await reread.promise;
    return { ...good, db_status: 'stale' };
  } };
  const boundPanel = (id) => panel(id, { meta: { sid: listener.session_id } });
  const telemetry = source({ panels: [boundPanel('old')] });
  const { call, stream } = await fixture(t, telemetry, { citoCollector, citoPollMs: 25 });
  const health = async () => JSON.parse((await call('/health')).body);
  await until(async () => (await health()).cito_db_status === 'ok' && reads >= 2);
  const initial = JSON.parse((await call('/api/snapshot')).body);
  assert.deepEqual(Object.keys(initial.cito.panel_bindings), ['["workstation","old"]']);

  // A Rex generation changes while the DB read is in flight. Even the first
  // published frame of the new generation must not bind the removed panel.
  telemetry.publish({ panels: [boundPanel('new')] });
  const frames = readFrames((await stream()).res);
  const before = snapshotMessage((await until(() => frames.length && frames))[0]);
  const key = '["workstation","new"]';
  assert.deepEqual(before.panels.map(({ panel_key }) => panel_key), [key]);
  assert.deepEqual(Object.keys(before.cito.panel_bindings), [key]);
  assert.equal(before.cito.db_status, 'ok');
  assert.ok(before.snapshot_rev > initial.snapshot_rev);

  reread.resolve();
  const after = snapshotMessage((await until(() => frames.length > 1 && frames))[1]);
  assert.equal(after.seq, before.seq);
  assert.ok(Number.isSafeInteger(after.snapshot_rev) && after.snapshot_rev > before.snapshot_rev);
  assert.deepEqual(after.cito, { ...before.cito, db_status: 'stale', lifecycle: 'stale' });
  assert.equal((await health()).cito_db_status, 'stale');
});

for (const rejected of [false, true]) {
  test(`HTTP does not resurrect previous DB state after ${rejected ? 'a rejected' : 'a degraded'} observation`, async (t) => {
    const reread = deferred();
    t.after(reread.resolve);
    let reads = 0;
    const citoCollector = { async observe() {
      if (++reads === 1) return { daemon: true, db_status: 'ok', hostId: host.host_id, nowMs: 123, db: { unread: 7 } };
      await reread.promise;
      if (rejected) throw new Error('Cito observation failed');
      return { daemon: true, db_status: 'degraded', hostId: host.host_id, nowMs: 456 };
    } };
    const telemetry = source({ panels: [panel('remote', { host_id: 'buildbox', meta: { mesh: 'remote (2)' },
      detail: { cito_tx: [{ sig: 'work:sig_1', to: 'alice' }] } })] });
    const { call } = await fixture(t, telemetry, { citoCollector, citoPollMs: 25 });
    const health = async () => JSON.parse((await call('/health')).body);
    await until(async () => (await health()).cito_db_status === 'ok' && reads >= 2);
    const snapshot = async () => JSON.parse((await call('/api/snapshot')).body).cito;
    const before = await snapshot();
    assert.deepEqual([before.source, before.unread_count, before.now_ms], ['sqlite', 9, 123]);
    assert.deepEqual(before.signals.map(({ id }) => id), ['["work","sig_1"]']);
    reread.resolve();
    await until(async () => (await health()).cito_lifecycle === 'degraded');
    const after = await snapshot();
    assert.deepEqual([after.source, after.db_status, after.unread_count, after.now_ms],
      ['osc_only', 'degraded', 2, rejected ? undefined : 456]);
    assert.deepEqual(after.signals, before.signals);
  });
}

test('snapshot HEAD does not wake Rex; GET serves the state available after collector wake', async (t) => {
  const telemetry = source({ collector_mode: 'idle_sleep', bootstrapping: true });
  const { call } = await fixture(t, telemetry);
  const head = await call('/api/snapshot', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.body, '');
  assert.deepEqual(telemetry.wakes, []);
  const get = await call('/api/snapshot', { headers: { origin: 'https://evil.example' } });
  assert.equal(get.status, 200);
  assert.equal(get.headers['access-control-allow-origin'], undefined);
  assert.equal(JSON.parse(get.body).bootstrapping, true);
  assert.deepEqual(telemetry.wakes, [0]);
  telemetry.publish({ collector_mode: 'active', bootstrapping: false });
  assert.equal(JSON.parse((await call('/api/snapshot')).body).bootstrapping, false);
});

test('maxClients accepts both endpoints of 1..64 and rejects out-of-range or non-integer values', async (t) => {
  const { collector } = source();
  for (const maxClients of [0, 65, 1.5, '16', NaN]) {
    assert.throws(() => createHttpServer({ rexCollector: collector, version, maxClients }), RangeError);
  }
  const { call } = await fixture(t, source(), { maxClients: 64 });
  assert.equal(JSON.parse((await call('/health')).body).max_clients, 64);
});

test('telemetry negotiates gzip, including HEAD, wildcard and explicit quality weights', async (t) => {
  const telemetry = source({ panels: busyRoster });
  const { call } = await fixture(t, telemetry);
  const raw = await call('/api/snapshot', {}, null);
  assert.equal(raw.headers.vary, 'Accept-Encoding');
  assert.equal(raw.headers['content-encoding'], undefined);
  const get = await call('/api/snapshot', { headers: { 'accept-encoding': 'br, GZIP' } }, null);
  assert.equal(get.headers['content-encoding'], 'gzip');
  assert.equal(Number(get.headers['content-length']), get.body.length);
  assert.deepEqual(gunzipSync(get.body), raw.body);
  assert.ok(get.body.length < raw.body.length);
  const before = telemetry.wakes.length;
  for (const [accept, expected] of [
    ['gzip', 'gzip'], ['br, *;q=0.8', 'gzip'], ['gzip;q=0.7, identity;q=0.1', 'gzip'],
    ['gzip;q=0, *', undefined], ['br', undefined], ['gzip;q=0.5, identity;q=1', undefined],
  ]) {
    for (const path of ['/api/snapshot', '/api/stream']) {
      const head = await call(path, { method: 'HEAD', headers: { 'accept-encoding': accept } });
      assert.equal(head.status, 200);
      assert.equal(head.headers.vary, 'Accept-Encoding');
      assert.equal(head.headers['content-encoding'], expected);
      if (path === '/api/snapshot') {
        assert.equal(Number(head.headers['content-length']), expected ? get.body.length : raw.body.length);
      }
      assert.equal(head.body, '');
    }
  }
  for (const path of ['/api/snapshot', '/api/stream']) {
    const refused = await call(path, { headers: { 'accept-encoding': 'br, *;q=0' } });
    assert.equal(refused.status, 406);
    assert.equal(refused.headers.vary, 'Accept-Encoding');
  }
  assert.equal(telemetry.wakes.length, before);
  assert.deepEqual(telemetry.changes, []);
});

test('gzip streams flush snapshots and heartbeats while the connection stays open', async (t) => {
  const telemetry = source({ panels: busyRoster });
  const { stream } = await fixture(t, telemetry, { heartbeatMs: 40 });
  const { req, res } = await stream({ headers: { 'accept-encoding': 'gzip' } });
  assert.equal(res.headers['content-encoding'], 'gzip');
  assert.equal(res.headers.vary, 'Accept-Encoding');
  const decoder = createGunzip();
  t.after(() => decoder.destroy());
  const frames = readFrames(res.pipe(decoder));
  const snapshots = () => frames.filter(({ wire }) => wire.startsWith('id:'));
  await until(() => snapshots().length === 1);
  assert.equal(snapshotMessage(snapshots()[0]).panels.length, busyRoster.length);
  telemetry.publish({ panels: [panel('newest')] });
  await until(() => frames.some(({ wire }) => wire.startsWith(': heartbeat ')));
  await until(() => snapshots().length === 2);
  assert.equal(snapshotMessage(snapshots()[1]).panels[0].block_id, 'newest');
  req.destroy();
  await until(() => telemetry.changes.at(-1) === 0);
});

test('a backpressured compressed stream releases its slot at the stall deadline', async (t) => {
  // Distinct payloads keep the compressed frame larger than the socket buffer.
  const panels = roster(100, 'working', { state: 'working' }).map((p) => ({
    ...p, detail: { preview: randomBytes(1_200).toString('base64') },
  }));
  const telemetry = source({ panels });
  const { server, start } = await fixture(t, telemetry, { maxClients: 1, stallMs: 80, heartbeatMs: 10 });
  let writing;
  server.prependOnceListener('request', (_req, res) => {
    writing = res;
    res.socket.cork();
  });
  const request = start('/api/stream', { headers: { 'accept-encoding': 'gzip' } });
  const failed = once(request, 'error');
  await until(() => writing?.writableNeedDrain);
  telemetry.publish({ panels: [panel('newest')] });
  assert.equal((await failed)[0].code, 'ECONNRESET');
  await until(() => telemetry.changes.at(-1) === 0);
  assert.deepEqual(telemetry.changes, [1, 0]);
});

test('SSE reserves before wake, HEAD only checks capacity, and updates coalesce at 1 Hz', async (t) => {
  const gate = deferred();
  const telemetry = source({ collector_mode: 'idle_sleep' }, () => gate.promise);
  const { call, stream } = await fixture(t, telemetry, { maxClients: 1, heartbeatMs: 30 });
  assert.equal((await call('/api/stream', { method: 'HEAD' })).status, 200);
  assert.deepEqual(telemetry.changes, []);
  assert.deepEqual(telemetry.wakes, []);
  const opening = stream({ headers: { origin: 'https://evil.example' } });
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
  assert.equal(res.headers['access-control-allow-origin'], undefined);
  const frames = readFrames(res);
  const snapshots = () => frames.filter(({ wire }) => wire.startsWith('id:'));
  await until(() => snapshots().length === 1);
  const first = snapshotMessage(snapshots()[0]);
  assert.equal(first.seq, 0);
  assert.ok(Number.isSafeInteger(first.snapshot_rev));
  assert.equal(first.omitted_sections, undefined);
  telemetry.publish({ panels: [panel('earlier')] });
  telemetry.publish({ panels: [panel('newest')] });
  await until(() => frames.some(({ wire }) => /^: heartbeat \d+$/.test(wire)));
  assert.equal(snapshots().length, 1);
  await until(() => snapshots().length === 2);
  const latest = snapshotMessage(snapshots()[1]);
  assert.equal(latest.panels[0].block_id, 'newest');
  assert.ok(latest.snapshot_rev > first.snapshot_rev);
  // Arrival timestamps include transport scheduling noise; the send spacing is 1000 ms.
  assert.ok(snapshots()[1].at - snapshots()[0].at >= 975);
  req.destroy();
  await until(() => telemetry.changes.at(-1) === 0);
  assert.equal((await call('/api/stream', { method: 'HEAD' })).status, 200);
});

test('compact SSE reconstructs the legacy frame from each viewer’s last delivered revision', async (t) => {
  const panels = roster(30, 'editor', { state: 'working', message: 'Review release notes' });
  const telemetry = source({ panels });
  const { stream } = await fixture(t, telemetry, { authToken: 'example-token' });
  const route = '/api/stream?token=example-token&format=delta-v1';
  const firstFrame = async (path, opts) => {
    const { res } = await stream(opts, path);
    const frames = readFrames(res);
    const initial = snapshotMessage(await until(() => frames[0]));
    return { frames, initial };
  };
  const legacy = await firstFrame('/api/stream?token=example-token');
  const early = await firstFrame(route);
  telemetry.publish({ panels: panels.map((p, i) => i === 3 ? { ...p, message: 'Check output' } : p) });
  const late = await firstFrame(route);
  telemetry.publish({ panels: panels.map((p, i) => i === 3 ? { ...p, message: 'Build complete', detail: { v: 1 } } : p) });
  const full = await until(() => legacy.frames[1] && snapshotMessage(legacy.frames[1]));
  assert.ok(late.initial.snapshot_rev > early.initial.snapshot_rev);
  for (const { frames, initial } of [early, late]) {
    const { wire } = await until(() => frames[1]);
    const match = /^id: (\d+)\nevent: delta\ndata: (.+)$/.exec(wire);
    assert.ok(match);
    const delta = JSON.parse(match[2]);
    assert.equal(Number(match[1]), full.seq);
    assert.equal(delta.base_rev, initial.snapshot_rev);
    assert.deepEqual(applyDelta(initial, delta), full);
    assert.ok(Buffer.byteLength(wire) < Buffer.byteLength(legacy.frames[1].wire) / 4);
  }
  const reconnect = await firstFrame(route, { headers: { 'last-event-id': String(early.initial.seq) } });
  assert.deepEqual(reconnect.initial, full);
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
  assert.deepEqual(first.omitted_sections, ['detail']);
  assert.ok(first.panels.slice(2).every(({ detail, detail_omitted }) => detail === undefined && detail_omitted));
  assert.deepEqual(first.panels[1].detail, urgent.detail);
  const busy = roster(155, 'busy', { state: 'working', nunc: { v: 1, large: 'x'.repeat(1_700) } });
  telemetry.publish({ panels: [focus, urgent, ...idle, ...busy],
    events: [{ panel_key: '["workstation","urgent"]', ts: 1, from: 'idle', to: 'blocked' }] });
  const second = snapshotMessage((await until(() => frames.length > 1 && frames))[1]);
  assert.equal(second.frame_truncated, true);
  assert.deepEqual(second.omitted_sections, ['detail', 'events', 'nunc']);
  assert.equal(second.panels[1].detail_omitted, true);
  assert.ok(second.panels.slice(2 + idle.length).every(({ nunc }) => nunc === undefined));
  assert.deepEqual(second.events, []);
  assert.deepEqual(second.panels[0].detail, focus.detail);
  assert.deepEqual(second.panels[0].nunc, focus.nunc);
  const full = JSON.parse((await call('/api/snapshot')).body);
  assert.equal(full.frame_truncated, false);
  assert.equal(full.omitted_sections, undefined);
  assert.equal(full.snapshot_rev, second.snapshot_rev);
  assert.equal(full.panels[2].detail.preview.length, 850);
  assert.equal(full.panels[2 + idle.length].nunc.large.length, 1_700);
  assert.equal(full.events.length, 1);
});

test('SSE marks an oversized base inventory incomplete rather than violating the frame cap', async (t) => {
  const key = '["workstation","working-0"]';
  const telemetry = source({ panels: roster(180, 'working', { state: 'working', message: 'x'.repeat(1_600),
    meta: { sid: 'session-alice' } }) });
  const citoCollector = { observe: async () => ({ daemon: true, db_status: 'ok', nowMs: 345, db: { unread: 2,
    listeners: [{ hub: 'local', session_id: 'session-alice', listener_id: 'alice', public_id: 'alice', unread_count: 2 }] } }) };
  const { stream, call } = await fixture(t, telemetry, { citoCollector });
  await until(async () => JSON.parse((await call('/health')).body).cito_db_status === 'ok');
  const frames = readFrames((await stream()).res);
  const model = snapshotMessage((await until(() => frames.length && frames))[0]);
  assert.equal(model.frame_truncated, true);
  assert.deepEqual(model.omitted_sections, ['inventory', 'cito']);
  assert.equal(model.summary.complete_inventory, false);
  assert.equal(model.summary.working, 180);
  assert.equal(model.cito.unread_count, 2);
  assert.equal(model.cito.lifecycle, 'running');
  assert.equal(model.cito.now_ms, 345);
  assert.deepEqual(model.cito.panel_bindings, {});
  const full = JSON.parse((await call('/api/snapshot')).body);
  assert.deepEqual(full.cito.panel_bindings[key], [{ hub: 'local', listener_id: 'alice', public_id: 'alice', unread_count: 2 }]);
  assert.equal(full.snapshot_rev, model.snapshot_rev);
});

const busyRoster = roster(100, 'working', { state: 'working', detail: { v: 1, preview: 'x'.repeat(1_600) } });

test('the stream size cap includes the unattached shell inventory', async (t) => {
  const telemetry = source();
  const initial = telemetry.collector.getSnapshot();
  const shells = roster(200, 'shell', { kind: 'shell', cwd: '/workspace/' + 'x'.repeat(1400) });
  telemetry.collector.getSnapshot = () => ({ ...initial, shells });
  const { call, stream } = await fixture(t, telemetry);
  const frames = readFrames((await stream(undefined, '/api/stream?format=delta-v1')).res);
  const snapshot = snapshotMessage(await until(() => frames[0]));
  assert.deepEqual(snapshot.shells, []);
  assert.ok(snapshot.omitted_sections.includes('inventory'));
  assert.equal(snapshot.summary.complete_inventory, false);
  assert.deepEqual(JSON.parse((await call('/api/snapshot')).body).shells, shells);
});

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

test('Hub serves observed phase completion to a newly connected client without dating existing history', async t => {
  const panels = status => [panel('editor', { session_id: 'a', cwd: '/repo', plan: { project: 'Service',
    active: status === 'done' ? null : { id: 'v2', name: 'Delivery', status },
    phases: [{ id: 'v1', status: 'done' }, { id: 'v2', status, done_steps: 2, total_steps: 2 }] } })];
  const collector = source({ generated_at_ms: 1000, panels: panels('in_progress') });
  const { call } = await fixture(t, collector);
  collector.publish({ generated_at_ms: 2000, panels: panels('done') });
  collector.publish({ generated_at_ms: 5000, panels: panels('done') });
  const current = async () => JSON.parse((await call('/api/snapshot')).body).panels[0].plan;
  assert.deepEqual((await current()).recent_phases, [{ id: 'v2', name: 'Delivery', ts: 2000, done: 2, total: 2 }]);
  collector.publish({ generated_at_ms: 903000, panels: panels('done') });
  assert.equal((await current()).recent_phases, undefined);
});

test('archive query is a protected read that leaves idle collection asleep', async t => {
  const model = source();
  const calls = [];
  const { call } = await fixture(t, model, { authToken: 'example-token', historyQuery: async args => {
    calls.push({ ...args });
    if (args.host === 'missing') throw new RangeError('Unknown host');
    if (args.host === 'offline') throw new Error('Internal storage path');
    return { samples: [] };
  } });
  const uri = '/api/host-history?view=samples&metrics=cpu_temp_c,fan_rpm&start_ms=0&end_ms=1000&host=workstation';
  assert.equal((await call(uri)).status, 401);
  const token = '&token=example-token';
  assert.equal((await call(uri + token, { method: 'POST' })).status, 405);
  assert.equal((await call(uri + token + '&start_ms=100')).status, 400);
  assert.equal((await call('/api/host-history?start_ms=1e2' + token)).status, 400);
  assert.equal((await call(uri + token)).status, 200);
  assert.deepEqual(calls, [{ view: 'samples', metrics: ['cpu_temp_c','fan_rpm'], start_ms: 0, end_ms: 1000, host: 'workstation' }]);
  assert.equal((await call(uri + token, { method: 'HEAD' })).body, '');
  assert.equal((await call('/api/host-history?host=missing' + token)).status, 404);
  const offline = await call('/api/host-history?host=offline' + token);
  assert.equal(offline.status, 503);
  assert.doesNotMatch(offline.body, /Internal storage path/);
  assert.equal(model.wakes.length, 0);
});

test('event clients use the same access checks without acquiring a dashboard viewer or waking its snapshot', async t => {
  const src = source({});
  const called = [];
  const eventService = { status: () => ({ ready: true }), observe() {},
    stream(req, res) { called.push(req.method); res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(); } };
  const { call } = await fixture(t, src, { eventService, authToken: 'exampleread' });
  const headers = { Authorization: 'Bearer exampleread' };
  assert.equal((await call('/api/events/stream')).status, 401);
  assert.equal((await call('/api/events/stream', { method: 'POST', headers })).status, 405);
  assert.equal((await call('/api/events/stream', { headers })).status, 200);
  assert.equal((await call('/api/events/stream', { method: 'HEAD', headers })).status, 200);
  assert.equal(JSON.parse((await call('/health', { headers })).body).events.ready, true);
  assert.deepEqual(called, ['GET', 'HEAD']);
  assert.deepEqual(src.wakes, []);
  assert.deepEqual(src.changes, []);
});
