import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { createServer, get } from 'node:http';
import { devNull } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { hasCito } from '../web/cito-graph.mjs';

const root = new URL('../', import.meta.url);
const web = new URL('web/', root);
const loopback = '127.0.0.1';
const installNag = /\b(?:install|enable|set up)\b[^.!?<\n]{0,60}\b(?:pi-larva|larva|vectl|pi-nunc|nunc|cito)\b/i;
const playwrightModule = process.env.FLEET_PLAYWRIGHT_MODULE;
const liveHost = process.env.FLEET_SMOKE_LIVE_HOST === '1';
const panelKey = '["workstation","panel"]';
const viewports = [[1920, 1080, true], [1280, 800, false], [820, 1180, false], [390, 844, false]];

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

async function waitForHealth(base, pid, ready) {
  const deadline = performance.now() + 8_000;
  do {
    const response = await fetch(`${base}/health`, { signal: AbortSignal.timeout(300) }).catch(() => null);
    if (response?.ok) {
      const health = await response.json();
      assert.equal(health.pid, pid, 'The probe must reach the child hub, not another listener');
      if (await ready(health)) return health;
    } else await response?.body?.cancel();
    await delay(20);
  } while (performance.now() < deadline);
  assert.fail('Hub did not reach the expected collection state');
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

const cwd = '/home/alice/service';
const sysFields = { cpu_pct: 87, mem_pct: 75, mem_used_bytes: 6 * 2 ** 30, mem_total_bytes: 8 * 2 ** 30,
  load1: 4.25, cores: 4, swap_gb: 1.5, pressure: 'critical' };
const detail = { intent: 'Validate the release build',
  in_flight: [{ id: 'build', name: 'build', summary: 'Compiling the release bundle', started_at: Date.now() - 12_400 }],
  tools: [{ name: 'lint', summary: 'Check formatting', ms: 85, err: false }, { name: 'test', ms: 314, is_error: true }],
  subagents: [{ id: 'child-run.jsonl', persona: 'frontend-engineer', status: 'running', active_tool: 'build', thinking: true, age_s: 45 }],
  usage: { turns: 7, ctx_tok: 32000, win_tok: 64000, in_tok: 12000, out_tok: 2100, cache_tok: 2400 },
  git: { dirty: 2, ins: 7, del: 3, wt: true },
  cito_tx: [{ sig: 'sent-review', to: 'zoe', hub: 'work', preview: 'Build ready', ts: new Date().toISOString() }] };
const active = { id: 'v2', name: 'Delivery', status: 'active', done: 1, claimed: 1, total: 3, omitted_steps: 0,
  steps: [{ id: 'v2.1', name: 'Prepare build', status: 'done', agent: 'software-engineer', locked: false },
    { id: 'v2.2', name: 'Verify build', status: 'claimed', agent: 'frontend-engineer', locked: false },
    { id: 'v2.3', name: 'Publish build', status: 'pending', agent: 'software-engineer', locked: true, depends_on: ['v2.2'] }] };
const plan = { project: 'Service', done_phases: 1, total_phases: 2, done_steps: 2, total_steps: 4,
  rem_done_steps: 1, rem_claimed_steps: 1, rem_total_steps: 3, active,
  pipeline: [{ id: 'v1', name: 'Foundation', status: 'done', done: 1, claimed: 0, total: 1 }] };

const denseDetail = { ...detail, intent: `${'Validate the release build against the deployment checklist. '.repeat(5)}Confirm the rollback procedure.`,
  subagents: [...detail.subagents, { id: 'review-run', persona: 'software-engineer', status: 'running', active_tool: 'review' },
    { id: 'docs-run', persona: 'frontend-engineer', status: 'running', active_tool: 'document' }] };
const blocker = 'Waiting for release approval after checking build artifacts, reviewing the change log, and confirming the maintenance window.';

function rexInventory(legacyWindow, { dense = false, backgroundUrgent = false } = {}) {
  const record = (id, fields) => ({ app: 'pi', id, msg: JSON.stringify({ v: 1, ...fields }) });
  const row = { session_id: 'work', session_label: 'Build room', window_id: 'service', window_index: 2,
    program_status_ok: true, process_ok: true };
  const status = (state, title) => ({ app: 'pi', state, title, updated_at: new Date(Date.now() - 125_000).toISOString() });
  return { complete_inventory: true, panels: {
    panel: { ...row, focused: true, foreground: { cwd, pid: 74 }, records: [status(dense ? 'blocked' : 'working', 'Agent work'),
      record('pi/meta', { sid: 'alice-session', larva: true, persona: 'software-engineer', branch: 'main', model: 'Build model',
        think: 'high', ctx: 50, cache: 20, cost: 1.25, sub: dense ? 3 : 1, rem: 2, mesh: 'Alice (1)',
        ...(dense ? { blocked_kind: blocker } : {}), sys: { ...sysFields, ts: Date.now() } }),
      record('pi/detail', dense ? denseDetail : detail), record('vectl/plan', plan),
      record('pi/nunc', { count: 1, slots: [{ id: 'm1', head: 'Build notes' }] })] },
    shell: { ...row, foreground: { cwd, name: 'bash' }, records: [] },
    waiting: { ...row, window_id: 'tools', window_index: 3, foreground: { cwd: '/home/alice/tools' },
      records: [status(backgroundUrgent ? 'blocked' : 'working'),
      record('pi/meta', { persona: 'frontend-engineer', ctx: 72, sub: 1 }),
      record('pi/detail', { subagents: [{ id: 'waiting-child', persona: 'software-engineer', status: 'running', active_tool: 'lint' }] })] },
    legacy: { ...row, window_id: 'legacy', window_index: 4, window_label: legacyWindow, block_label: 'shell',
      records: [status('idle'), record('pi/detail', { tools: [{ name: 'lint', err: true }, { name: 'test', is_error: true }] }),
        record('vectl/plan', legacyWindow === 'Legacy release' ? {
          phases: [{ id: 'v3', name: 'Release', status: 'active', done_steps: 0, total_steps: 1 }],
          pipeline: [{ id: 'v1', status: 'done', done: 2, total: 3 }],
        } : { phases: [], pipeline: [{ id: 'v1', name: 'Delivery', status: 'active', done: 2, claimed: 1, total: 3 }] })] },
  } };
}

function seedCito(db) {
  // Crossing alphabetical rails (Alice–Zoe, Carol–Bob) and more than 30 envelopes.
  execFileSync('sqlite3', ['-init', devNull, '-batch', '-bail', db, `
CREATE TABLE local_listeners (hub, listener_id, public_id, session_id, endpoint_pid INTEGER, title, status, hub_url);
CREATE TABLE local_signals (hub, signal_id, listener_id, from_listener_id, from_title, message, created_at,
  activity_hidden, hub_url, state, acknowledged_at_ms);
INSERT INTO local_listeners VALUES ('work','alice','alice-public','alice-session',74,'Alice','ACTIVE',NULL),
  ('work','carol','carol-public','carol-session',75,'Carol','ACTIVE',NULL);
INSERT INTO local_signals VALUES ('work','review','alice','zoe','Zoe','Ready for review',
  strftime('%Y-%m-%dT%H:%M:%fZ','now'),0,NULL,'RECEIVED',NULL);
WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<33)
INSERT INTO local_signals SELECT 'work','build-'||i,'carol','bob','Bob','Build receipt '||i,
  strftime('%Y-%m-%dT%H:%M:%fZ','now','-'||i||' seconds'),0,NULL,'RECEIVED',1 FROM n;
`], { timeout: 2_000 });
}

async function startSmokeHub(t, { sqlite = false, live = false } = {}) {
  // A real host run keeps credential/config resolution intact. The hermetic
  // run fixtures only external producer inputs; the CLI, collectors and SSE are real.
  const scratch = await mkdtemp(fileURLToPath(new URL('.fleet-live-', root)));
  let cito;
  let hub;
  t.after(async () => {
    try {
      if (hub) assert.deepEqual(await hub.stop(), { code: 0, signal: null, stderr: '', spawnError: undefined });
    } finally {
      try { if (cito) await closeServer(cito); }
      finally { await rm(scratch, { recursive: true, force: true }); }
    }
  });
  const inventory = join(scratch, 'inventory.json');
  const updateInventory = async (name = 'Legacy workspace', options) => {
    await writeFile(`${inventory}.next`, JSON.stringify(rexInventory(name, options)));
    await rename(`${inventory}.next`, inventory);
  };
  const args = [];
  const env = { ...process.env, TMPDIR: scratch };
  if (!live) {
    await updateInventory();
    const rex = join(scratch, 'rex');
    const db = join(scratch, 'state.sqlite');
    await writeFile(rex, `#!/bin/sh
[ "$1 $2 $3" = '--autostart=false -S buildbox' ] || exit 2
case "$4" in
  events) exit 0 ;;
  --timeout) exec /bin/cat "$FLEET_SMOKE_INVENTORY" ;;
  *) exit 2 ;;
esac
`, { mode: 0o700 });
    if (sqlite) seedCito(db);
    cito = await listenLocal((_req, res) => res.writeHead(sqlite ? 200 : 503).end(sqlite ? '{"ok":true}' : ''));
    args.push('--hosts', 'workstation=buildbox', '--rex-bin', rex, '--cito-db', db,
      '--cito-port', String(cito.address().port), '--cito-host', 'workstation');
    Object.assign(env, { HOME: scratch, FLEET_SMOKE_INVENTORY: inventory });
  }
  const reservation = await listenLocal();
  const port = reservation.address().port;
  await closeServer(reservation); // The shipped CLI requires a nonzero port.
  const base = `http://${loopback}:${port}`;
  hub = launchHub(['--bind', loopback, '--port', String(port), ...args], env);
  const health = await waitForHealth(base, hub.pid, async (state) => {
    if (state.hosts_reachable !== 1 || state.bootstrapping) return false;
    if (live) return true;
    if (state.cito_db_status !== (sqlite ? 'ok' : 'absent')) return false;
    // Cito refresh is independent of Rex inventory publication.
    const response = await fetch(`${base}/api/snapshot`, { signal: AbortSignal.timeout(1_000) });
    assert.equal(response.status, 200);
    const { cito } = await response.json();
    return sqlite ? cito.panel_bindings[panelKey]?.length === 1 : cito.signals.length === 1;
  });
  assert.equal(health.ok, true);
  assert.equal(health.app, 'fleet-hub');
  assert.equal(health.version, '0.2.0');
  return { base, hub, health, updateInventory };
}

function assertInventory(snapshot) {
  assert.equal(snapshot.v, 1);
  const { complete_inventory, working, sub_wait, subagents, reminders, idle } = snapshot.summary;
  assert.deepEqual([complete_inventory, working, sub_wait, subagents, reminders, idle], [true, 2, 1, 2, 2, 1]);
  const [host] = snapshot.hosts;
  assert.deepEqual([host.host_id, host.reachable, host.load_level], ['workstation', true, 'overloaded']);
  assert.equal(host.history.length, 60);
  assert.ok(host.history.some((sample) => sample?.cpu_pct === 87 && sample.mem_pct === 75));
  assert.deepEqual({ ...host.sys, ts: null }, { ...sysFields, ts: null });
  const panel = snapshot.panels.find((row) => row.panel_key === panelKey);
  assert.deepEqual([panel.title, panel.effective_state, panel.display_state, panel.repo_name, panel.window_index, panel.cwd],
    ['Agent work', 'working', 'working', 'service', 2, cwd]);
  assert.deepEqual(panel.companions, [{ block_id: 'shell', cwd, kind: 'shell', label: 'bash' }]);
  assert.equal(panel.meta.persona, 'software-engineer');
  assert.equal(panel.callsign, 'Serpens');
  assert.deepEqual(panel.detail, { v: 1, ...detail });
  assert.deepEqual(panel.plan, { v: 1, ...plan, complete: false });
  assert.deepEqual(panel.nunc.slots, [{ id: 'm1', head: 'Build notes' }]);
  const { cito } = snapshot;
  assert.equal(cito.unread_count, 1);
  assert.deepEqual(cito.rails.local.map(({ label }) => label), ['Alice']);
  assert.deepEqual(cito.rails.remote.map(({ label }) => label), ['zoe']);
  assert.equal(cito.edges.length, 1);
  assert.equal(cito.edges[0].recent, true);
  assert.deepEqual(cito.panel_bindings, {});
  assert.deepEqual(cito.signals.map(({ from_label, to_label, unread, acknowledged, text }) =>
    [from_label, to_label, unread, acknowledged, text]), [['Alice', 'zoe', false, false, 'Build ready']]);
  assert.ok(snapshot.events.some(({ panel_key, from, to, kind, text }) => panel_key === panelKey &&
    from === null && to === 'working' && kind === 'joined' && text === 'service joined'));
}

test('shipped hub serves dense telemetry and gracefully shuts down a live SSE client', { timeout: 27_000 }, async (t) => {
  const { base, health, hub } = await startSmokeHub(t);
  const manifest = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
  assert.equal(health.version, manifest.version);
  const streamAbort = new AbortController();
  let frames;
  try {
    assert.deepEqual(health.integrations, { larva: true, vectl: true, nunc: true, cito: true });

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
    // The transport may already have been aborted or closed by SIGTERM.
    await frames?.return().catch(() => {});
  }
});

async function withPage(browser, width, height, run) {
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' });
  const errors = [];
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    page.on('pageerror', (error) => errors.push(`Page: ${error.message}`));
    page.on('console', (message) => {
      if (message.type() === 'error' || message.type() === 'warning') errors.push(`Console: ${message.text()}`);
    });
    page.on('response', (response) => {
      if (response.status() >= 400) errors.push(`HTTP ${response.status()}: ${new URL(response.url()).pathname}`);
    });
    page.on('requestfailed', (request) => {
      const reason = request.failure()?.errorText;
      // An SSE snapshot cancels the competing fetch, and closing the browser
      // cancels the long-lived SSE request. Neither is a transport failure.
      if (reason === 'net::ERR_ABORTED' && ['/api/snapshot', '/api/stream'].includes(new URL(request.url()).pathname)) return;
      errors.push(`Transport: ${new URL(request.url()).pathname}: ${reason}`);
    });
    try {
      await run(page);
      assert.doesNotMatch(await page.locator('body').innerText(), installNag);
    } catch (error) {
      if (errors.length) throw new AggregateError([error, ...errors.map((message) => new Error(message))],
        `${error.message}\nBrowser errors: ${errors.join('; ')}`);
      throw error;
    }
  } finally { await context.close(); }
  assert.deepEqual(errors, []);
}

async function openDashboard(page, base, tv) {
  assert.equal((await page.goto(base + (tv ? '/?mode=tv' : '/'))).status(), 200);
  await page.getByRole('status').filter({ hasText: /^(Live|Stale inventory)$/ }).waitFor();
}

async function assertLayout(page, width, tv) {
  const size = await page.locator('body').evaluate((body) => {
    const style = (selector) => getComputedStyle(body.querySelector(selector));
    const tracks = (selector) => style(selector).gridTemplateColumns.split(' ').length;
    const nav = body.querySelector('#views');
    return { workspace: tracks('.workspace'), roster: tracks('#cards'), position: style('#views').position,
      navBottom: nav.getBoundingClientRect().bottom, horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
      smallTargets: [...body.querySelectorAll('button, select')].filter((el) => el.getClientRects().length > 0)
        .filter((el) => { const { width, height } = el.getBoundingClientRect(); return width < 44 || height < 44; })
        .map((el) => el.id || el.textContent) };
  });
  assert.equal(size.workspace, width < 1024 ? 1 : 2);
  assert.equal(size.roster, width < 744 ? 1 : 2);
  assert.equal(size.horizontalOverflow, false);
  assert.deepEqual(size.smallTargets, []);
  if (!tv && width < 1024) {
    assert.equal(size.position, 'fixed');
    assert.equal(size.navBottom, page.viewportSize().height);
  }
  if (tv) {
    // Exercise the real dim palette without a ten-minute wait or patching timers.
    const check = await page.locator('html').evaluate((root) => {
      root.classList.add('gallery-dim');
      try {
        const focus = document.querySelector('#pause');
        focus.focus();
        const style = getComputedStyle(root);
        const luminance = (token) => {
          const rgb = style.getPropertyValue(token).trim().slice(1).match(/../g).map((hex) => parseInt(hex, 16) / 255);
          return rgb.map((s, i) => [0.2126, 0.7152, 0.0722][i] * (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4))
            .reduce((sum, term) => sum + term, 0);
        };
        const contrast = {};
        for (const fg of ['--text', '--muted', '--accent', '--warning', '--danger', '--good', '--cpu', '--ram']) {
          for (const bg of ['--ground', '--surface', '--urgent-surface']) {
            const a = luminance(fg), b = luminance(bg);
            contrast[`${fg} on ${bg}`] = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
          }
        }
        return { contrast, ring: getComputedStyle(focus).outlineWidth, opacity: style.opacity };
      } finally { root.classList.remove('gallery-dim'); }
    });
    for (const [pair, ratio] of Object.entries(check.contrast)) assert.ok(ratio >= 4.5, `${pair}: ${ratio}:1`);
    assert.equal(check.ring, '3px');
    assert.equal(check.opacity, '1');
  }
}

async function assertRoster(page, tv) {
  const card = page.locator('.card').filter({ hasText: '[#2] service:main' });
  const sprite = card.locator('.card-sprite');
  await sprite.waitFor();
  const size = tv ? 60 : 40;
  assert.deepEqual(await sprite.evaluate((canvas) => {
    const { width, height } = canvas.getBoundingClientRect();
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    return [canvas.width, canvas.height, width, height, pixels.some((value, i) => i % 4 === 3 && value > 0)];
  }), [size, size, size, size, true]);
  assert.match(await card.locator('.card-role').innerText(), /🎧 sw-eng · Serpens/);
  assert.match(await card.locator('.card-host').innerText(), /workstation · Build room/);
  assert.equal(await card.locator('.card-headline').innerText(), 'Compiling the release bundle');
  assert.match(await card.locator('.state-pill').innerText(), /^Work 2m$/);
  assert.equal(await card.locator('.card-progress').innerText(), 'Plan 2/4');
  assert.deepEqual(await card.locator('.meter > span').evaluateAll((segments) => segments.map((el) => [el.className, el.style.width])),
    [['complete', '50%'], ['claimed', '25%']]);
  assert.deepEqual(await card.locator('.card-metrics > .pill:not(.state-pill)').allTextContents(),
    ['sub 1', 'rem 2', 'unread 1', '$1.25', 'Cache 20%', 'Nunc']);
  const waiting = page.locator('.card[data-state="sub_wait"]');
  assert.equal(await waiting.locator('.card-progress').innerText(), 'CTX 72%');
  assert.equal(await waiting.locator('.meter .claimed').evaluate((el) => el.style.width), '72%');
  assert.equal(await waiting.locator('.card-headline').innerText(), 'software-engineer · lint');
  if (tv) {
    const lounge = page.locator('.card[data-lounge="true"]');
    assert.equal(await lounge.count(), 1);
    assert.match(await lounge.innerText(), /Idle Lounge/);
    assert.equal(await lounge.locator('canvas').isVisible(), false);
    assert.equal(await page.locator('.card').count(), 3);
  }
  await card.click(); // Select the same panel interactively and pin it on TV.
}

async function assertWorkbench(page, tv) {
  assert.deepEqual(await page.locator('.vitals dt').allTextContents(), ['CTX', 'Turns · In / Cache / Out', 'Cost', 'Git / cwd']);
  assert.deepEqual(await page.locator('.vitals dd').allTextContents(),
    ['32.0k / 64.0k · 50%', '7 · 12.0k / 20% / 2.1k', '$1.25', '2 files · +7/−3 · wt · /home/alice/service']);
  assert.match(await page.locator('.hero-tags').innerText(), /Serpens.*software-engineer[\s\S]*Build model • high[\s\S]*Build room#2[\s\S]*bash/);
  await page.getByRole('table').getByRole('cell', { name: 'build · Thinking' }).waitFor();
  assert.deepEqual(await page.locator('.subagents tbody td').allTextContents(),
    ['🟩 frontend-engineer', 'child-run', 'build · Thinking', '45s']);
  assert.match(await page.locator('.tool-trail').innerText(), /build \(running\)[\s\S]*lint[\s\S]*85ms[\s\S]*test \(error\)/);
  assert.match(await page.locator('#detail').innerText(), /Cito bindings[\s\S]*work · alice-public · 1 unread/);
  if (tv) return; // TV has a compact spotlight plan, not the Plan tab.
  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  const toggle = page.getByRole('button', { name: 'Show locked (1)' });
  const dag = page.locator('.dag li');
  assert.equal(await dag.count(), 2);
  await toggle.click();
  assert.equal(await dag.count(), 3);
  assert.match(await dag.last().innerText(), /Locked[\s\S]*v2\.3[\s\S]*sw-eng[\s\S]*Publish build[\s\S]*Depends on v2\.2/);
  await page.getByRole('button', { name: 'Hide locked (1)' }).click();
  assert.equal(await dag.count(), 2);
  await page.getByRole('heading', { name: 'Fleet Pulse' }).waitFor();
  assert.match(await page.locator('.pulse [data-selected="true"]').innerText(), /service joined/);
  assert.match(await page.locator('#plan').innerText(), /Build notes/);
}

async function assertCitoAndHosts(page, tv) {
  if (!tv) await page.getByRole('button', { name: 'Cito', exact: true }).click();
  await page.locator('svg.topology').waitFor();
  assert.equal(await page.locator('svg.topology .rail').count(), 2);
  const positions = await page.locator('svg.topology .peer').evaluateAll((nodes) => Object.fromEntries(nodes.map((el) =>
    [el.parentElement.querySelector('title').textContent, Number(el.getAttribute('cx'))])));
  // An alphabetical ordering on both rails would cross these two edges.
  assert.equal(Object.keys(positions).length, 4);
  assert.ok((positions.Alice - positions.Carol) * (positions.Zoe - positions.Bob) > 0, JSON.stringify(positions));
  assert.match(await page.locator('svg.topology .edge.unread.focused').getAttribute('d'), /^M .+ C /);
  assert.equal(await page.locator('.edge-unread-badge text').textContent(), '1');
  const signals = page.locator('#cito .signal');
  assert.equal(await signals.count(), tv ? 2 : 30);
  assert.match((await signals.allTextContents()).join('\n'), /Zoe → alice · Unread · .+ · Ready for review/i);
  if (tv) {
    assert.equal(await signals.evaluateAll((lines) => lines.every((el) =>
      el.getBoundingClientRect().bottom <= el.closest('#cito').getBoundingClientRect().bottom)), true, 'TV signal lines are not clipped');
  } else await page.getByRole('button', { name: 'Hosts', exact: true }).click();
  await page.getByRole('heading', { name: 'Hosts · 15m' }).waitFor();
  assert.equal(await page.locator('.host .load-level').innerText(), 'OVER');
  assert.deepEqual(await page.locator('.host-readings span').allTextContents(),
    ['CPU 87%', 'RAM 75% (6.0/8.0 GB)', 'Load1 4.25', 'Swap 1.5 GB', 'Pressure critical']);
  assert.match(await page.locator('.host').innerText(), /Blocked 0 · Working 2 · Idle 1/);
  assert.deepEqual(await page.getByRole('img', { name: /CPU and RAM over 15 minutes/ }).evaluate((canvas) => {
    const colors = ['--cpu', '--ram'].map((token) => getComputedStyle(canvas).getPropertyValue(token).trim().slice(1)
      .match(/../g).map((hex) => parseInt(hex, 16)));
    const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    const seen = new Set();
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] === 255) colors.forEach(([r, g, b], index) => {
        if (data[i] === r && data[i + 1] === g && data[i + 2] === b) seen.add(index);
      });
    }
    return colors.map((_color, index) => seen.has(index));
  }), [true, true], 'Host canvas must paint both telemetry series, not just the axis');
}

async function assertAutomaticSpotlight(page) {
  const hero = page.locator('#hero');
  await hero.getByRole('heading', { name: 'Plan · v2 · 1/3' }).waitFor();
  const geometry = await hero.evaluate((hero) => {
    const clip = hero.getBoundingClientRect();
    const inside = (node) => {
      const rect = node.getBoundingClientRect();
      return rect.height > 0 && rect.top >= clip.top && rect.bottom <= clip.bottom;
    };
    const headings = [...hero.querySelectorAll('h4')];
    const sections = Object.fromEntries(['Plan · v2 · 1/3', 'Task intent', 'Recent tool trail', 'Live subagents · 3', 'Cito bindings']
      .map((text) => [text, inside(headings.find((node) => node.textContent === text).closest('section'))]));
    return { sections, height: hero.clientHeight, content: hero.scrollHeight, overflow: getComputedStyle(hero).overflowY };
  });
  assert.equal(geometry.overflow, 'hidden');
  assert.ok(Object.values(geometry.sections).every(Boolean) && geometry.content <= geometry.height, JSON.stringify(geometry));
  assert.deepEqual(await hero.locator('.meter > span').evaluateAll((segments) => segments.map((el) => el.className)),
    ['complete', 'claimed']);
}

// Set FLEET_PLAYWRIGHT_MODULE to a provisioned Playwright package's index.mjs.
// The fixture case also needs sqlite3. Neither is a package/runtime dependency.
test('Chromium renders the dense hub fixture at all four viewports', { skip: !playwrightModule, timeout: 90_000 }, async (t) => {
  const { base, updateInventory } = await startSmokeHub(t, { sqlite: true });
  const { chromium } = await import(pathToFileURL(playwrightModule).href);
  const browser = await chromium.launch({ headless: true });
  try {
    for (const [width, height, tv] of viewports) {
      await t.test(`${width}x${height}${tv ? ' TV' : ''}`, () => withPage(browser, width, height, async (page) => {
        await openDashboard(page, base, tv);
        assert.doesNotMatch(await page.locator('body').innerText(), installNag);
        // Cito can publish separately from the first Rex snapshot.
        await page.locator('.card-metrics .unread').getByText('unread 1').waitFor();
        await assertLayout(page, width, tv);
        await assertRoster(page, tv);
        await assertWorkbench(page, tv);
        await assertCitoAndHosts(page, tv);
        if (width === 390) {
          await page.locator('.card').filter({ hasText: 'Legacy workspace' }).click();
          assert.equal(await page.locator('#detail h3').innerText(), 'Legacy workspace');
          assert.match(await page.locator('#detail').innerText(), /lint \(error\)[\s\S]*test \(error\)/);
          await page.getByRole('button', { name: 'Plan', exact: true }).click();
          assert.match(await page.locator('#plan').innerText(), /v1 · active · 2\/3 steps/);
          await updateInventory('Legacy release');
          await page.locator('#plan').getByText(/v3 · active · 0\/1 steps/).waitFor();
          assert.doesNotMatch(await page.locator('#plan').innerText(), /v1 · (active|done)/);
          assert.match(await page.locator('.card[aria-pressed="true"] .card-name').innerText(), /Legacy release/);
          await page.getByRole('button', { name: 'Inspect', exact: true }).click();
          assert.equal(await page.locator('#detail h3').innerText(), 'Legacy release');
        }
      }));
    }
    await updateInventory('Legacy release', { dense: true });
    await t.test('automatic TV Spotlight fits dense blocked telemetry before pinning', () =>
      withPage(browser, 1920, 1080, async (page) => {
        await openDashboard(page, base, true);
        const hero = page.locator('#hero');
        await hero.locator('.callout').getByText(/Waiting for release approval/).waitFor();
        assert.equal(await page.locator('#focus-mode').textContent(), 'Needs attention');
        assert.match(await hero.locator('.tool-trail').innerText(), /build \(running\)[\s\S]*lint/);
        assert.match(await hero.locator('#detail').innerText(), /Cito bindings[\s\S]*work · alice-public · 1 unread/);
        assert.equal(await hero.getByText('+1 omitted', { exact: true }).count(), 4);
        await assertAutomaticSpotlight(page);
        for (const [width, height] of [[1920, 820], [1280, 800]]) {
          await page.setViewportSize({ width, height });
          await assertAutomaticSpotlight(page);
        }

        await page.locator('.card').filter({ hasText: '[#2] service:main' }).click();
        await updateInventory('Legacy release', { dense: true, backgroundUrgent: true });
        await page.locator('#urgent').getByText('1 other panel needs attention').waitFor();
        assert.equal(await page.locator('#focus-mode').textContent(), 'Pinned');
        assert.ok((await hero.textContent()).includes(denseDetail.intent));
        assert.match(await hero.locator('#detail').innerText(), /Cito bindings[\s\S]*work · alice-public · 1 unread/);
        assert.deepEqual(await hero.locator('.subagents tbody td:nth-child(2)').allTextContents(), ['child-run', 'review-run', 'docs-run']);
        assert.deepEqual(await hero.locator('.tool-trail li > span:first-child').allTextContents(), ['build (running)', 'lint', 'test (error)']);
        const steps = hero.locator('.dag li');
        assert.deepEqual(await steps.locator('strong').allTextContents(), active.steps.map(({ id }) => id));
        const last = steps.getByText('Publish build');
        await last.scrollIntoViewIfNeeded();
        assert.equal(await last.evaluate((node) => {
          const hero = node.closest('#hero');
          const item = node.getBoundingClientRect();
          const clip = hero.getBoundingClientRect();
          return getComputedStyle(hero).overflowY === 'auto' && hero.scrollTop > 0 && item.top >= clip.top && item.bottom <= clip.bottom;
        }), true);
        await page.keyboard.press('Escape');
        await assertAutomaticSpotlight(page);
      }));
  } finally { await browser.close(); }
});

// Use the installed Rex and passive Cito discovery, with no routed responses,
// collector fixtures, or app overrides. Run only against an authorized host.
test('Chromium visits the real local fleet at all four viewports', {
  skip: !liveHost && 'Set FLEET_SMOKE_LIVE_HOST=1 for passive local collection', timeout: 90_000,
}, async (t) => {
  assert.ok(playwrightModule, 'Set FLEET_PLAYWRIGHT_MODULE for live-host Chromium verification');
  const { base, health } = await startSmokeHub(t, { live: true });
  const { chromium } = await import(pathToFileURL(playwrightModule).href);
  const browser = await chromium.launch({ headless: true });
  try {
    t.diagnostic(`Cito: ${health.cito_lifecycle}/${health.cito_db_status}`);
    for (const [width, height, tv] of viewports) {
      await t.test(`${width}x${height}${tv ? ' TV' : ''}`, () => withPage(browser, width, height, async (page) => {
        await openDashboard(page, base, tv);
        await assertLayout(page, width, tv);
        if (!tv) for (const view of ['Plan', 'Cito', 'Hosts', 'Inspect']) {
          await page.getByRole('button', { name: view, exact: true }).click();
          await page.getByRole('region', { name: view, exact: true }).waitFor();
        }
        const readouts = await page.evaluate(() => ({ cards: document.querySelectorAll('.card').length,
          vitals: document.querySelectorAll('.vitals dd').length, subagents: document.querySelectorAll('.subagents tbody tr').length,
          locked: !document.querySelector('[aria-controls="plan-steps"]').hidden,
          cito: document.querySelectorAll('svg.topology').length, signals: document.querySelectorAll('#cito .signal').length,
          hosts: document.querySelectorAll('.host canvas').length }));
        t.diagnostic(`${width}x${height}: ${JSON.stringify(readouts)}`);
        assert.ok(readouts.cards > 0, 'Real Rex must supply agent panels');
        assert.equal(readouts.vitals, 4);
        assert.equal(readouts.hosts, 1);
        assert.ok(readouts.signals <= (tv ? 2 : 30));
      }));
    }
  } finally { await browser.close(); }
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
