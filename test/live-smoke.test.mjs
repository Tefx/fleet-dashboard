import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer, get } from 'node:http';
import { register } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { hasCito } from '../web/cito-graph.mjs';

const root = new URL('../', import.meta.url);
const web = new URL('web/', root);
const loopback = '127.0.0.1';
const installNag = /\b(?:install|enable|set up)\b[^.!?<\n]{0,60}\b(?:pi-larva|larva|vectl|pi-nunc|nunc|cito)\b/i;
const absentIntegrations = { larva: false, vectl: false, nunc: false, cito: false };

async function listenLocal(handler) {
  const server = createServer(handler);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, loopback, resolve);
  });
  return server;
}

function closeServer(server) {
  return new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });
}

function launchHub(args, env) {
  const child = spawn(process.execPath, [fileURLToPath(new URL('bin/fleet-hub.mjs', root)), ...args], {
    env, stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  let spawnError;
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  child.once('error', (error) => { spawnError = error; });
  const exited = new Promise((resolve) => child.once('close', (code, signal) => {
    resolve({ code, signal, stderr, spawnError });
  }));
  return {
    pid: child.pid,
    async stop() {
      const force = setTimeout(() => child.kill('SIGKILL'), 2_000);
      try {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
        return await exited;
      } finally {
        clearTimeout(force);
      }
    },
  };
}

async function waitForHealth(base, pid) {
  const deadline = performance.now() + 4_000;
  do {
    const response = await fetch(`${base}/health`, { signal: AbortSignal.timeout(300) }).catch(() => null);
    if (response?.ok) {
      const health = await response.json();
      assert.equal(health.pid, pid, 'The probe must reach the child hub, not another listener');
      if (health.hosts_reachable === 1 && health.cito_db_status === 'absent') return health;
    } else await response?.body?.cancel();
    await delay(20);
  } while (performance.now() < deadline);
  assert.fail('Hub did not collect the Rex fixture and observe the absent Cito DB');
}

async function* sseFrames(body) {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    for (let end; (end = buffer.indexOf('\n\n')) !== -1;) {
      const frame = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      yield frame;
    }
  }
}

function assertInventory(snapshot) {
  assert.equal(snapshot.v, 1);
  assert.equal(snapshot.summary.complete_inventory, true);
  assert.equal(snapshot.summary.working, 1);
  assert.deepEqual([snapshot.summary.sub_wait, snapshot.summary.subagents, snapshot.summary.reminders], [0, 0, 0]);
  assert.deepEqual(snapshot.hosts.map(({ host_id, reachable }) => [host_id, reachable]), [['local', true]]);
  assert.deepEqual(snapshot.panels.map(({ panel_key, title, effective_state, display_state, callsign }) =>
    [panel_key, title, effective_state, display_state, callsign]), [['["local","panel"]', 'Agent work', 'working', 'working', 'Altair']]);
  assert.deepEqual(snapshot.cito.rails, { local: [], remote: [] });
  assert.equal(snapshot.cito.unread_count, 0);
  assert.ok(snapshot.events.some(({ panel_key, from, to, kind, text }) => panel_key === '["local","panel"]' &&
    from === null && to === 'working' && kind === 'joined' && text === 'Agent work joined'));
}

test('shipped hub serves the dashboard and gracefully shuts down a live SSE client', { timeout: 27_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), 'fleet-live-'));
  const streamAbort = new AbortController();
  let cito;
  let hub;
  let frames;
  try {
    const rex = join(home, 'rex');
    await writeFile(rex, `#!/bin/sh
[ "$1" = '--autostart=false' ] || exit 2
case "$2" in
  events) exit 0 ;;
  --timeout)
    printf '%s\\n' '{"complete_inventory":true,"panels":{"panel":{"program_status_ok":true,"process_ok":true,"records":[{"app":"pi","state":"working","title":"Agent work"}]}}}' ;;
  *) exit 2 ;;
esac
`, { mode: 0o700 });
    // The collector still probes Cito when SQLite reads are disabled or the
    // state file is absent. Keep that probe off the real host daemon.
    cito = await listenLocal((_req, res) => res.writeHead(503).end());
    const reservation = await listenLocal();
    const port = reservation.address().port;
    await closeServer(reservation); // The shipped CLI requires a nonzero port.
    const base = `http://${loopback}:${port}`;
    hub = launchHub(['--bind', loopback, '--port', String(port), '--rex-bin', rex,
      '--cito-port', String(cito.address().port)], { ...process.env, HOME: home, TMPDIR: home });
    const health = await waitForHealth(base, hub.pid);
    const { version } = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
    assert.equal(health.ok, true);
    assert.equal(health.app, 'fleet-hub');
    assert.equal(health.version, version);
    assert.deepEqual(health.integrations, absentIntegrations);

    const request = (path, options) => fetch(base + path, { signal: AbortSignal.timeout(4_000), ...options });
    const stream = await request('/api/stream', {
      signal: AbortSignal.any([streamAbort.signal, AbortSignal.timeout(20_000)]),
    });
    assert.equal(stream.status, 200);
    assert.match(stream.headers.get('content-type'), /^text\/event-stream\b/);
    frames = sseFrames(stream.body);
    const initial = (await frames.next()).value;
    assert.match(initial, /^id: \d+\nevent: snapshot\ndata: /);
    assertInventory(JSON.parse(initial.split('\ndata: ')[1]));

    for (const path of ['/', '/?mode=tv']) {
      const html = await request(path);
      assert.equal(html.status, 200, path);
      assert.match(html.headers.get('content-type'), /^text\/html\b/);
      const body = await html.text();
      assert.match(body, /<title>Fleet Dashboard<\/title>/);
      assert.doesNotMatch(body, installNag);
    }
    const contentTypes = { html: /^text\/html\b/, css: /^text\/css\b/, mjs: /^text\/javascript\b/ };
    const assets = (await readdir(web)).map((asset) => [`/${asset}`, new URL(asset, web)]);
    assets.push(['/api/persona.mjs', new URL('src/core/persona.mjs', root)]);
    for (const [asset, source] of assets) {
      const response = await request(asset);
      assert.equal(response.status, 200, asset);
      assert.match(response.headers.get('content-type'), contentTypes[asset.split('.').pop()], asset);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), await readFile(source), asset);
      const etag = response.headers.get('etag');
      assert.match(etag, /^"[a-f0-9]{64}"$/, asset);
      const cached = await request(asset, { headers: { 'If-None-Match': etag } });
      assert.equal(cached.status, 304, asset);
      assert.equal(cached.headers.get('etag'), etag, asset);
      assert.equal(await cached.text(), '', asset);
    }

    const spriteResponse = await request('/api/sprites');
    assert.equal(spriteResponse.status, 200);
    const sprites = await spriteResponse.json();
    assert.equal(sprites.v, 1);
    assert.deepEqual([sprites.width, sprites.height], [20, 20]);
    assert.equal(sprites.palette['.'], null);
    const colors = Object.entries(sprites.palette).filter(([key]) => key !== '.');
    assert.equal(colors.length, 28);
    for (const [, color] of colors) assert.match(color, /^#[0-9a-f]{6}$/i);
    assert.deepEqual(Object.keys(sprites.sprites).sort(),
      ['architect', 'commander', 'crab', 'detective', 'engineer', 'forgemaster']);
    const framesSeen = new Set();
    for (const poses of Object.values(sprites.sprites)) {
      assert.deepEqual(Object.keys(poses).sort(), ['blocked', 'done', 'idle', 'sleep', 'sub_wait', 'working']);
      for (const pair of Object.values(poses)) {
        assert.equal(pair.length, 2);
        for (const image of pair) {
          assert.equal(image.length, 20);
          assert.ok(image.every((row) => row.length === 20 && [...row].every((key) => Object.hasOwn(sprites.palette, key))));
          assert.ok(image.some((row) => /[^.]/.test(row)), 'A sprite must not be fully transparent');
          framesSeen.add(image.join('\n'));
        }
      }
    }
    assert.equal(framesSeen.size, 72);
    const spriteTag = spriteResponse.headers.get('etag');
    assert.match(spriteTag, /^"[a-f0-9]{64}"$/);
    assert.equal(spriteTag, `"${sprites.etag}"`);
    const cachedSprites = await request('/api/sprites', { headers: { 'If-None-Match': spriteTag } });
    assert.equal(cachedSprites.status, 304);
    assert.equal(cachedSprites.headers.get('etag'), spriteTag);
    assert.equal(await cachedSprites.text(), '');

    const snapshot = await request('/api/snapshot');
    assert.equal(snapshot.status, 200);
    assert.equal(snapshot.headers.get('cache-control'), 'no-store');
    assertInventory(await snapshot.json());
    const head = await request('/', { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
    for (const method of ['POST', 'PUT', 'DELETE']) {
      const response = await request('/api/snapshot', { method });
      assert.equal(response.status, 405, method);
      assert.equal(response.headers.get('allow'), 'GET, HEAD', method);
    }
    // Fetch may filter Host. Send the unlisted authority in a raw HTTP request.
    const status = await new Promise((resolve, reject) => {
      get(base, { headers: { Host: 'unlisted.example.com' }, signal: AbortSignal.timeout(4_000) }, (response) => {
        response.resume();
        resolve(response.statusCode);
      }).on('error', reject);
    });
    assert.equal(status, 421);

    // Observe the actual production heartbeat (15 s), not a test override.
    // Leave the iterator open while sending SIGTERM so shutdown must settle it.
    let next;
    do { next = await frames.next(); } while (!next.done && !next.value.startsWith(':'));
    assert.match(next.value, /^: heartbeat \d+$/);
    const live = await request('/health');
    assert.equal((await live.json()).connected_clients, 1);
    assert.deepEqual(await hub.stop(), { code: 0, signal: null, stderr: '', spawnError: undefined });
  } finally {
    streamAbort.abort();
    try {
      await hub?.stop();
      // The transport may already have been aborted or closed by SIGTERM.
      await frames?.return().catch(() => {});
    } finally {
      if (cito) await closeServer(cito);
      await rm(home, { recursive: true, force: true });
    }
  }
});

test('dashboard renders legacy Rex snapshots and updates a renamed window', async (t) => {
  // Load the real web module graph; route the hub's one absolute module URL
  // to its shipped source. Supply only the DOM and EventSource boundaries.
  const app = new URL('app.mjs', web).href;
  const persona = new URL('src/core/persona.mjs', root).href;
  register(`data:text/javascript,${encodeURIComponent(`export function resolve(specifier, context, next) {
    if (context.parentURL === ${JSON.stringify(app)} && specifier === '/api/persona.mjs') {
      return next(${JSON.stringify(persona)}, context);
    }
    return next(specifier, context);
  }`)}`, import.meta.url);
  class Node {
    children = [];
    dataset = {};
    classList = { contains: () => false, toggle() {} };
    text = '';
    get textContent() { return this.text + this.children.map((child) => child.textContent).join(''); }
    set textContent(value) { this.text = value; this.children.length = 0; }
    append(...children) { this.children.push(...children.flatMap((child) => child.fragment ? child.children : [child])); }
    contains(node) { return this.children.some((child) => child === node || child.contains(node)); }
    insertBefore(child, sibling) { this.children.splice(sibling ? this.children.indexOf(sibling) : this.children.length, 0, child); }
    setAttribute() {}
    getBoundingClientRect() { return { width: 0, height: 0 }; }
  }
  const elements = new Map();
  function get(id) {
    if (!elements.has(id)) elements.set(id, new Node());
    return elements.get(id);
  }
  const buttons = ['inspect', 'plan', 'hosts'].map((view) => Object.assign(new Node(), { dataset: { view } }));
  get('views').querySelectorAll = () => buttons;
  get('filter').value = 'all';
  const document = { documentElement: new Node(), getElementById: get, createElement: () => new Node(),
    createDocumentFragment: () => Object.assign(new Node(), { fragment: true }),
    createTextNode: (text) => Object.assign(new Node(), { text }),
    addEventListener(type, handler) { this[type] = handler; } };
  let send;
  const globals = { document, window: { matchMedia: () => ({ matches: true, addEventListener() {} }), addEventListener() {} },
    EventSource: class {
      addEventListener(type, handler) {
        if (type === 'snapshot') send = (frame) => handler({ data: JSON.stringify(frame) });
      }
      close() {}
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key]);
  }
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
  t.mock.method(globalThis, 'setInterval', () => {});
  try {
    await (await import(app)).ready;
    const panel = { panel_key: '["workstation","shell"]', host_id: 'workstation', effective_state: 'working', title: null,
      block_label: 'shell', window_label: 'Fleet Dashboard', session_label: 'Orchestration',
      meta: { persona: 'vectl-orchestrator' }, detail: { tools: [{ name: 'build', err: true }, { name: 'lint', is_error: true }] },
      plan: { phases: [], pipeline: [{ id: 'v1', name: 'Delivery', status: 'active', done: 2, claimed: 1, total: 3 }] } };
    const snapshot = { v: 1, panels: [panel, { ...panel, panel_key: 'peer', session_label: 'Fleet Dashboard',
      meta: { persona: 'engineer' } }], summary: { complete_inventory: true },
      hosts: [{ host_id: 'workstation', reachable: true, complete_inventory: true, sys: null, eco: true, history: [null] }] };
    send(snapshot);
    const [card, peer] = get('cards').children;
    assert.equal(card.children[0].textContent, 'Fleet Dashboard');
    assert.equal(card.children[1].textContent, 'workstation · Orchestration · vectl-orchestrator');
    assert.equal(peer.children[1].textContent, 'workstation');
    assert.equal(get('detail').children[0].textContent, 'Fleet Dashboard');
    assert.match(get('detail').textContent, /build \(error\).*lint \(error\)/);

    panel.window_label = 'Fleet Release';
    send(snapshot);
    assert.equal(card.children[0].textContent, 'Fleet Release');
    assert.equal(get('detail').children[0].textContent, 'Fleet Release');
    buttons[1].onclick();
    assert.match(get('plan').textContent, /v1 · active · 2\/3 steps/);
    panel.plan.phases = [{ id: 'v2', status: 'active', done_steps: 0, total_steps: 1 }];
    send(snapshot);
    assert.match(get('plan').textContent, /v2 · active · 0\/1 steps/);
    assert.doesNotMatch(get('plan').textContent, /v1 · active/);
    buttons[2].onclick();
    assert.match(get('hosts').textContent, /workstationeco/);
  } finally {
    document.hidden = true;
    document.visibilitychange?.();
  }
});

test('Cito visibility follows content or stale/degraded status, not service availability', () => {
  const empty = { citoAvailable: true, lifecycle: 'running', db_status: 'fresh',
    rails: { local: [], remote: [] }, edges: [], summary_lines: [], unread_count: 0 };
  assert.equal(hasCito(null), false);
  assert.equal(hasCito(undefined), false);
  assert.equal(hasCito({ ...empty, citoAvailable: false, lifecycle: 'unloaded', db_status: 'absent' }), false);
  assert.equal(hasCito({ ...empty, db_status: 'absent', source: 'osc_only' }), false);
  assert.equal(hasCito(empty), false);
  for (const delta of [
    { rails: { ...empty.rails, local: [{ id: 'alice' }] } },
    { rails: { ...empty.rails, remote: [{ id: 'bob' }] } },
    { edges: [{ from: 'alice', to: 'bob' }] },
    { summary_lines: [{ from: 'alice', to: 'bob', direction: 'outbound' }] },
    { unread_count: 1 }, { lifecycle: 'degraded' }, { db_status: 'degraded' },
    { lifecycle: 'stale' }, { db_status: 'stale' },
  ]) assert.equal(hasCito({ ...empty, citoAvailable: false, ...delta }), true, JSON.stringify(delta));
});

test('Docker image copies only runtime files and runs the hub without npm installs or root', async () => {
  const dockerfile = (await readFile(new URL('Dockerfile', root), 'utf8')).replace(/\\\r?\n\s*/g, ' ');
  assert.deepEqual(dockerfile.match(/^FROM .+$/gm), ['FROM node:22-bookworm-slim']);
  assert.match(dockerfile, /^RUN apt-get update\s+&& apt-get install\b[^\n]*\bsqlite3\b[^\n]*\bca-certificates\b[^\n]*&& rm -rf \/var\/lib\/apt\/lists\/\*$/m);
  assert.deepEqual(new Set(dockerfile.match(/^COPY .+$/gm)), new Set([
    'COPY package.json ./', 'COPY bin/ ./bin/', 'COPY src/ ./src/', 'COPY web/ ./web/', 'COPY extensions/ ./extensions/',
  ]));
  assert.deepEqual(dockerfile.match(/^USER .+$/gm), ['USER node']);
  assert.match(dockerfile, /^EXPOSE 4790\/tcp$/m);
  assert.match(dockerfile, /^ENTRYPOINT \["node", "bin\/fleet-hub\.mjs"\]$/m);
  assert.doesNotMatch(dockerfile, /\bnpm\s+(?:install|i|ci)\b|\bdocker[ -]compose\b/i);
  const patterns = new Set((await readFile(new URL('.dockerignore', root), 'utf8')).trim().split(/\r?\n/));
  for (const ignored of ['.git', '.vectl', 'node_modules', 'coverage', 'dist', 'tmp', '*.log', '.DS_Store', '.env*']) {
    assert.ok(patterns.has(ignored) || patterns.has(`**/${ignored}`), `.dockerignore must exclude ${ignored}`);
  }
});
