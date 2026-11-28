import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { createServer, get } from 'node:http';
import { devNull, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadConfig, listenWithHandover } from '../bin/fleet-hub.mjs';
import { createCitoCollector, resolveCitoPort } from '../src/collectors/cito-collector.mjs';
import { createRexCollector, parseHostsSpec } from '../src/collectors/rex-collector.mjs';
import { createHttpServer } from '../src/server/http-server.mjs';
import { hasCito } from '../web/cito-graph.mjs';

const root = new URL('../', import.meta.url);
const web = new URL('web/', root);
const loopback = '127.0.0.1';
const installNag = /\b(?:install|enable|set up)\b[^.!?<\n]{0,60}\b(?:pi-larva|larva|vectl|pi-nunc|nunc|cito)\b/i;
const playwrightModule = process.env.FLEET_PLAYWRIGHT_MODULE;
const liveHost = process.env.FLEET_SMOKE_LIVE_HOST === '1';
const panelKey = '["workstation","panel"]';
// Nine sizes: the portrait tablet tier has two distinct widths to exercise.
const viewports = [[3840, 2160, true, 1, false, 440], [1920, 1080, true, 2, false, 200],
  [1440, 850, true, 2, false, 170], [1280, 800, false, 2, false, 200], [1210, 834, false, 2, true, 180],
  [1133, 744, false, 2, true, 156], [820, 1180, false, 2, true], [744, 1133, false, 2, true],
  [390, 844, false, 2, true]];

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
const denseCwd = '/home/alice/workspaces/engineering/release-candidates/2026/full-fleet-monitoring-v5/service';
const longCwd = [
  `${denseCwd}/background-worker-for-distributed-cloud-telemetry-ingestion`,
  `${denseCwd}/${'release-'.repeat(17)}new-candidate-build-artifact-reports`,
];
const compactTvCwd = '/home/alice/projects/fleet-dashboard';
const gitStatus = '±3 +48/−12 wt';
const longPeer = 'Release engineering peer with an intentionally long display name';
const sysFields = { cpu_pct: 87, mem_pct: 75, mem_used_bytes: 6 * 2 ** 30, mem_total_bytes: 8 * 2 ** 30,
  load1: 4.25, cores: 4, swap_gb: 1.5, pressure: 'critical' };
const detail = { intent: 'Validate the release build against the deployment checklist and confirm the rollback procedure.',
  in_flight: [{ id: 'build', name: 'build', summary: 'Compiling the release bundle', started_at: Date.now() - 12_400 }],
  tools: [{ name: 'lint', summary: 'Check formatting', ms: 85, err: false }, { name: 'test', ms: 314, is_error: true }],
  subagents: [{ id: 'child-run.jsonl', persona: 'frontend-engineer', status: 'running', active_tool: 'build', thinking: true, age_s: 45 }],
  usage: { turns: 7, ctx_tok: 32000, win_tok: 64000, in_tok: 12000, out_tok: 2100, cache_tok: 2400 },
  git: { dirty: 3, ins: 48, del: 12, wt: true },
  cito_tx: [{ sig: 'sent-review', to: 'zoe', hub: 'work', preview: 'Build ready', ts: new Date().toISOString() }] };
const active = { id: 'v2', name: 'Delivery', status: 'active', done: 1, claimed: 1, total: 3, omitted_steps: 0,
  steps: [{ id: 'v2.1', name: 'Prepare build', status: 'done', agent: 'software-engineer', locked: false },
    { id: 'v2.2', name: 'Verify build', status: 'claimed', agent: 'frontend-engineer', locked: false },
    { id: 'v2.3', name: 'Publish build', status: 'pending', agent: 'software-engineer', locked: true, depends_on: ['v2.2'] }] };
const plan = { project: 'Service', done_phases: 1, total_phases: 2, done_steps: 2, total_steps: 4,
  rem_done_steps: 1, rem_claimed_steps: 1, rem_total_steps: 3, active,
  pipeline: [{ id: 'v1', name: 'Foundation', status: 'done', done: 1, claimed: 0, total: 1 }] };
const slots = [{ id: 'm1', head: 'Build notes' }, { id: 'm2', head: 'Review checklist' }];
const blocker = 'Waiting for release approval after checking build artifacts and confirming the maintenance window.';
const denseSlots = [...slots, { id: 'm3', head: 'Rollback notes' }, { id: 'm4', head: 'Deployment checklist' }];
const densePlan = { ...plan, total_steps: 8, rem_total_steps: 7, active: { ...active, total: 7, omitted_steps: 1,
  steps: [...active.steps, ...['Review receipts', 'Prepare rollback', 'Validate deployment'].map((name, i) => ({
    id: `phase-v5-remediation-step-0${i + 1}`, name: `${name} against the complete fleet deployment checklist`,
    status: 'pending', agent: 'software-engineer', locked: false, depends_on: ['v2.1'],
  }))] } };

function rexInventory(endpoint, { rich, backgroundUrgent = false, summaryOnly = false, legacyName = 'Legacy workspace',
  panelCwd = rich ? denseCwd : cwd }) {
  const record = (id, fields) => ({ app: 'pi', id, msg: JSON.stringify({ v: 1, ...fields }) });
  const row = { session_id: 'work', session_label: 'Build room', window_id: 'service', window_index: 2,
    program_status_ok: true, process_ok: true };
  const status = (state, title) => ({ app: 'pi', state, title, updated_at: new Date(Date.now() - 125_000).toISOString() });
  const reported = summaryOnly ? { ...detail, subagents: [] } : !rich ? detail : { ...detail,
    usage: { ...detail.usage, ctx_tok: 68400, win_tok: 200000, turns: 142, in_tok: 45200, out_tok: 12400 }, subagents: [...detail.subagents,
    { id: 'review-run.jsonl', persona: 'software-engineer', status: 'running', active_tool: 'read', age_s: 35 },
    { id: 'check-run.jsonl', persona: 'frontend-engineer', status: 'running', active_tool: 'test', age_s: 30 }] };
  const panels = endpoint !== 'buildbox' ? {} : {
    panel: { ...row, focused: true, foreground: { cwd: panelCwd, pid: 74 }, records: [status(rich ? 'blocked' : 'working', 'Agent work'),
      record('pi/meta', { sid: 'alice-session', larva: true, persona: 'software-engineer', branch: 'main', model: 'Build model',
        think: 'high', ctx: rich ? 34 : 50, cache: rich ? 88 : 20, cost: rich ? 122.71 : 1.25, sub: rich ? 3 : 1, rem: 2, mesh: 'Alice (1)',
        ...(rich ? { blocked_kind: blocker } : {}), sys: { ...sysFields, ts: Date.now() } }),
      record('pi/detail', reported), record('vectl/plan', rich ? densePlan : plan),
      record('pi/nunc', { count: rich ? denseSlots.length : slots.length, slots: rich ? denseSlots : slots })] },
    shell: { ...row, foreground: { cwd: rich ? denseCwd : cwd, name: 'bash' }, records: [] },
    waiting: { ...row, window_id: 'tools', window_index: 3, foreground: { cwd: '/home/alice/tools' },
      records: [status(backgroundUrgent ? 'blocked' : 'working'), record('pi/meta', { persona: 'frontend-engineer', ctx: 72, cache: 20, sub: 1 }),
        record('pi/detail', { subagents: [{ id: 'waiting-child', persona: 'software-engineer', status: 'running', active_tool: 'lint' }] })] },
    legacy: { ...row, window_id: 'legacy', window_index: 4, window_label: legacyName, block_label: 'shell',
      records: [status('idle'), record('pi/detail', { tools: [{ name: 'lint', err: true }, { name: 'test', is_error: true }] }),
        record('vectl/plan', legacyName === 'Legacy release' ? {
          phases: [{ id: 'v3', name: 'Release', status: 'active', done_steps: 0, total_steps: 1 }],
          pipeline: [{ id: 'v1', status: 'done', done: 2, total: 3 }],
        } : { phases: [], pipeline: [{ id: 'v1', name: 'Delivery', status: 'active', done: 2, claimed: 1, total: 3 }] })] },
  };
  if (rich) {
    const states = endpoint === 'buildbox' ? ['working', 'done', 'idle', 'idle', 'idle', 'idle', 'idle'] :
      endpoint === 'runner' ? ['working', 'working', 'idle', 'idle', 'idle', 'idle'] : ['idle', 'idle', 'idle', 'idle'];
    for (const [i, state] of states.entries()) {
      const id = `agent-${i}`;
      const agentCwd = endpoint === 'buildbox' && i === 2 ? cwd : `/home/alice/${endpoint}-${i}`;
      panels[id] = { ...row, window_id: id, window_index: i + 5, foreground: { cwd: agentCwd },
        records: [status(state, `Checking ${endpoint}`), record('pi/meta', { persona: 'software-engineer', branch: 'main',
          ctx: 13 + i, last: 'Checking build artifacts', ...(i === 0 && endpoint !== 'buildbox' ? {
            sys: { ...sysFields, ts: Date.now(), cpu_pct: endpoint === 'runner' ? 29 : 63, load1: 1.1, swap_gb: 0, pressure: 'normal' },
          } : {}) })] };
    }
  }
  return { complete_inventory: true, panels };
}

function seedCito(db, tabletHandoffs) {
  // Four peers on each rail, with both unread and acknowledged routes.
  execFileSync('sqlite3', ['-init', devNull, '-batch', '-bail', db, `
CREATE TABLE local_listeners (hub, listener_id, public_id, session_id, endpoint_pid INTEGER, title, status, hub_url);
CREATE TABLE local_signals (hub, signal_id, listener_id, from_listener_id, from_title, message, created_at,
  activity_hidden, hub_url, state, acknowledged_at_ms);
INSERT INTO local_listeners VALUES ('work','alice','alice-public','alice-session',74,'Alice','ACTIVE',NULL),
  ('work','carol','carol-public','carol-session',75,'${longPeer}','ACTIVE',NULL),
  ('work','dana','dana-public','dana-session',76,'Dana','ACTIVE',NULL),
  ('work','eli','eli-public','eli-session',77,'Eli','ACTIVE',NULL);
INSERT INTO local_signals VALUES ('work','review','alice','zoe','Zoe','Ready for review',
  strftime('%Y-%m-%dT%H:%M:%fZ','now'),0,NULL,'RECEIVED',NULL),
  ('work','deploy','dana','fred','Fred','Deployment ready',strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 seconds'),0,NULL,'RECEIVED',NULL),
  ('work','review-notes','dana','zoe','Zoe','Review notes',strftime('%Y-%m-%dT%H:%M:%fZ','now','-3 seconds'),0,NULL,'RECEIVED',NULL),
  ('work','format','eli','graham','Graham','Formatting verified',strftime('%Y-%m-%dT%H:%M:%fZ','now','-2 seconds'),0,NULL,'RECEIVED',1);
WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<33)
INSERT INTO local_signals SELECT 'work','build-'||i,'carol','bob','Bob','Build receipt '||i,
  strftime('%Y-%m-%dT%H:%M:%fZ','now','-'||i||' seconds'),0,NULL,'RECEIVED',1 FROM n;
${tabletHandoffs ? `
UPDATE local_signals SET acknowledged_at_ms = 1;
INSERT INTO local_listeners VALUES ('work','ivy','ivy-public','ivy-session',78,'Ivy','ACTIVE',NULL),
  ('work','jules','jules-public','jules-session',79,'Jules','ACTIVE',NULL);
INSERT INTO local_signals VALUES
  ('work','handoff-1','carol','alice','Alice','Build handoff',strftime('%Y-%m-%dT%H:%M:%fZ','now'),0,NULL,'RECEIVED',NULL),
  ('work','handoff-2','dana','alice','Alice','Review handoff',strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 seconds'),0,NULL,'RECEIVED',NULL),
  ('work','handoff-3','dana','carol','Carol','Test handoff',strftime('%Y-%m-%dT%H:%M:%fZ','now','-2 seconds'),0,NULL,'RECEIVED',NULL),
  ('work','handoff-4','eli','alice','Alice','Release handoff',strftime('%Y-%m-%dT%H:%M:%fZ','now','-3 seconds'),0,NULL,'RECEIVED',NULL),
  ('work','remote-1','ivy','lee','Lee','Checked build',strftime('%Y-%m-%dT%H:%M:%fZ','now'),0,NULL,'RECEIVED',1),
  ('work','remote-2','jules','mina','Mina','Checked release',strftime('%Y-%m-%dT%H:%M:%fZ','now'),0,NULL,'RECEIVED',1);
` : ''}
`], { timeout: 2_000 });
}

// The public HTTP server and real collectors share a kernel-assigned port. The
// CLI's flag parser rejects port 0; do not release a reservation and race to bind.
async function withHub({ rich = false, live = false, tabletHandoffs = false } = {}, run) {
  const scratch = await mkdtemp(join(tmpdir(), 'fleet-live-'));
  let cito;
  let hub;
  let rexCollector;
  try {
    const { version } = await loadConfig(['--version']);
    const endpoints = rich ? ['buildbox', 'runner', 'archive'] : ['buildbox'];
    const updateInventory = (options) => Promise.all(endpoints.map(async (endpoint) => {
      const path = join(scratch, endpoint);
      await writeFile(`${path}.next`, JSON.stringify(rexInventory(endpoint, { rich, ...options })));
      await rename(`${path}.next`, path);
    }));
    let config;
    if (live) config = { ...await loadConfig([]), bind: loopback, port: 0 };
    else {
      await updateInventory();
      const rexBin = join(scratch, 'rex');
      const citoDb = join(scratch, 'state.sqlite');
      await writeFile(rexBin, `#!/bin/sh
[ "$1 $2" = '--autostart=false -S' ] || exit 2
case "$3" in buildbox|runner|archive) ;; *) exit 2 ;; esac
case "$4" in
  events) exit 0 ;;
  --timeout) exec /bin/cat "$FLEET_SMOKE_INVENTORY/$3" ;;
  *) exit 2 ;;
esac
`, { mode: 0o700 });
      if (rich) seedCito(citoDb, tabletHandoffs);
      cito = createServer((_req, res) => res.writeHead(rich ? 200 : 503).end(rich ? '{"ok":true}' : ''));
      await listenWithHandover(cito, { bind: loopback, port: 0 });
      const hosts = parseHostsSpec(['workstation=buildbox', ...(rich ? ['runner=runner', 'archive=archive'] : [])].join(','));
      config = { bind: loopback, port: 0, hosts, rexBin, citoDb, citoPort: cito.address().port, citoHost: 'workstation',
        pollMs: rich ? 400 : undefined, env: { ...process.env, HOME: scratch, TMPDIR: scratch, FLEET_SMOKE_INVENTORY: scratch } };
    }
    rexCollector = createRexCollector(config);
    const citoPort = await resolveCitoPort(config);
    assert.notEqual(citoPort, 4790, 'Smoke collection must not contact the default fleet hub');
    const citoCollector = createCitoCollector({ ...config, citoPort, citoHostId: config.citoHost });
    hub = createHttpServer({ ...config, rexCollector, citoCollector, version });
    await listenWithHandover(hub.server, config);
    await rexCollector.start();
    const base = `http://${loopback}:${hub.server.address().port}`;
    const request = (path, options) => fetch(base + path, { signal: AbortSignal.timeout(4_000), ...options });
    const health = await (await request('/health')).json();
    assert.deepEqual([health.ok, health.app, health.pid, health.version], [true, 'fleet-hub', process.pid, '0.3.0']);
    return await run({ base, health, request, updateInventory, close: hub.close });
  } finally {
    try { await Promise.all([hub?.close(), rexCollector?.stop()]); }
    finally {
      try {
        if (cito) await new Promise((resolve) => { cito.close(resolve); cito.closeAllConnections(); });
      } finally { await rm(scratch, { recursive: true, force: true }); }
    }
  }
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
  assert.deepEqual(panel.nunc.slots, slots);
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

test('fleet hub serves dense telemetry and settles a live SSE client on shutdown', { timeout: 27_000 }, () =>
  withHub({}, async ({ base, health, request, close }) => {
    const manifest = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
    assert.equal(health.version, manifest.version);
    assert.deepEqual(health.integrations, { larva: true, vectl: true, nunc: true, cito: true });
    const streamAbort = new AbortController();
    let frames;
    try {
      const stream = await request('/api/stream', { signal: AbortSignal.any([streamAbort.signal, AbortSignal.timeout(20_000)]) });
      assert.equal(stream.status, 200);
      assert.match(stream.headers.get('content-type'), /^text\/event-stream\b/);
      frames = sseFrames(stream.body);
      let initial;
      do { initial = (await frames.next()).value; }
      while (initial?.includes('event: snapshot') && !JSON.parse(initial.split('\ndata: ')[1]).cito.signals.length);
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

      const spritesResponse = await request('/api/sprites');
      assert.equal(spritesResponse.status, 200);
      const sprites = await spritesResponse.json();
      assert.deepEqual([sprites.v, sprites.width, sprites.height, sprites.palette['.']], [1, 20, 20, null]);
      const colors = Object.entries(sprites.palette).filter(([key]) => key !== '.');
      assert.equal(colors.length, 28);
      for (const [, color] of colors) assert.match(color, /^#[0-9a-f]{6}$/i);
      assert.deepEqual(Object.keys(sprites.sprites).sort(), ['architect', 'commander', 'crab', 'detective', 'engineer', 'forgemaster']);
      const seen = new Set();
      for (const poses of Object.values(sprites.sprites)) {
        assert.deepEqual(Object.keys(poses).sort(), ['blocked', 'done', 'idle', 'sleep', 'sub_wait', 'working']);
        for (const pair of Object.values(poses)) {
          assert.equal(pair.length, 2);
          for (const image of pair) {
            assert.equal(image.length, 20);
            assert.ok(image.every((row) => row.length === 20 && [...row].every((key) => Object.hasOwn(sprites.palette, key))));
            assert.ok(image.some((row) => /[^.]/.test(row)));
            seen.add(image.join('\n'));
          }
        }
      }
      assert.equal(seen.size, 72);
      const spriteTag = spritesResponse.headers.get('etag');
      assert.match(spriteTag, /^"[a-f0-9]{64}"$/);
      assert.equal(spriteTag, `"${sprites.etag}"`);
      const cached = await request('/api/sprites', { headers: { 'If-None-Match': spriteTag } });
      assert.equal(cached.status, 304);
      assert.equal(cached.headers.get('etag'), spriteTag);
      assert.equal(await cached.text(), '');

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
      let next;
      do { next = await frames.next(); } while (!next.done && !next.value.startsWith(':'));
      assert.match(next.value, /^: heartbeat \d+$/);
      assert.equal((await (await request('/health')).json()).connected_clients, 1);
      await close();
      // Undici versions differ on whether a locally destroyed stream ends or resets.
      try { for await (const _frame of frames) { /* Drain queued frames before EOF. */ } }
      catch (error) { assert.match(error.message, /terminated/i); }
    } finally {
      streamAbort.abort();
      await frames?.return().catch(() => {});
    }
  }));

async function withPage(browser, [width, height, , deviceScaleFactor, hasTouch], run) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor, hasTouch, reducedMotion: 'reduce' });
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
      // An SSE snapshot cancels the competing fetch; pause/close can cancel SSE.
      if (reason === 'net::ERR_ABORTED' && ['/api/snapshot', '/api/stream'].includes(new URL(request.url()).pathname)) return;
      errors.push(`Transport: ${new URL(request.url()).pathname}: ${reason}`);
    });
    try {
      await run(page);
      assert.doesNotMatch(await page.locator('body').innerText(), installNag);
    } catch (error) {
      if (errors.length) throw new AggregateError([error], `${error.message}\nBrowser errors: ${errors.join('; ')}`);
      throw error;
    }
  } finally { await context.close(); }
  assert.deepEqual(errors, []);
}

async function openDashboard(page, base, tv) {
  assert.equal((await page.goto(base + (tv ? '/?mode=tv' : '/'))).status(), 200);
  await page.locator('#connection').filter({ hasText: /^(Live|Stale inventory)$/ }).waitFor();
}

async function assertLayout(page, [width, , tv, , touch, dockFloor], surface) {
  const result = await page.evaluate(({ dockFloor, tv, touch, surface }) => {
    const root = document.documentElement;
    const hasBox = (el) => el.getClientRects().length > 0;
    const box = (el) => el.getBoundingClientRect();
    const all = (selector) => [...document.querySelectorAll(selector)].filter(hasBox);
    const one = (selector) => all(selector)[0];
    const issues = [];
    const check = (condition, message) => { if (!condition) issues.push(message); };
    const within = (small, large) => small.left >= large.left - 1 && small.right <= large.right + 1 &&
      small.top >= large.top - 1 && small.bottom <= large.bottom + 1;
    const onScreen = (node) => {
      if (!node || !hasBox(node)) return false;
      const rect = box(node);
      if (rect.top < -1 || rect.bottom > innerHeight + 1 || rect.left < -1 || rect.right > innerWidth + 1) return false;
      for (let parent = node.parentElement; parent; parent = parent.parentElement) {
        const style = getComputedStyle(parent);
        if (/(auto|hidden|scroll|clip)/.test(style.overflowY)) {
          const clip = box(parent);
          if (rect.top < clip.top - 1 || rect.bottom > clip.bottom + 1) return false;
        }
      }
      return true;
    };
    const phoneStage = surface === 'stage' && innerWidth < 744;
    const rows = all('.agent-row');
    const rects = all('.masthead,#urgent,.group-divider,.agent-row,#host-strip,#pagination,#workbench,#cito').flatMap((el) => {
      const rect = box(el);
      // Desktop roster rows beneath its scrolling window are not painted over the strip.
      const roster = el.closest('#roster');
      const clip = !tv && innerWidth >= 1024 && roster ? box(roster) : rect;
      const top = Math.max(rect.top, clip.top), bottom = Math.min(rect.bottom, clip.bottom);
      return top < bottom ? [[el.id || el.className, { left: rect.left, right: rect.right, top, bottom }]] : [];
    });
    check(root.scrollWidth <= root.clientWidth, 'horizontal page overflow');
    if (innerWidth >= 1024) {
      check(root.scrollHeight <= root.clientHeight, 'vertical page overflow');
      check(box(one('.masthead')).height <= (innerWidth >= 2560 ? 92 : 48), 'masthead too tall');
    }
    for (const [i, [name, a]] of rects.entries()) for (const [other, b] of rects.slice(i + 1)) {
      check(a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5 || a.right <= b.left + 0.5 || b.right <= a.left + 0.5,
        `${name} overlaps ${other}`);
    }
    for (const row of rows) {
      for (const child of row.querySelectorAll('span,canvas')) {
        check(box(child).bottom <= box(row).bottom + 1 && box(child).top >= box(row).top - 1, `child outside row: ${child.className}`);
      }
      const sprites = row.querySelectorAll('canvas');
      if (row.dataset.idle === 'true') check(sprites.length === 0 && !row.querySelector('.row-metrics,.row-headline'), 'idle row contains active widgets');
      else {
        const dim = parseFloat(getComputedStyle(row).getPropertyValue('--sprite'));
        check(sprites.length === 1 && dim % 20 === 0 && sprites[0].width === dim && sprites[0].height === dim &&
          box(sprites[0]).width === dim && box(sprites[0]).height === dim, 'non-integer or crushed sprite');
      }
      if (tv) check(within(box(row), box(one('#roster'))), 'TV row clipped');
      if (phoneStage) for (const el of row.querySelectorAll('.row-vitals > span')) {
        check(el.scrollWidth <= el.clientWidth && within(box(el), box(row)), `phone Stage vital clipped: ${el.textContent}`);
      }
    }
    if (tv) check(rows.length >= (innerHeight > 920 ? 12 : 10) && rows.length <= 18 && rows.some((row) => row.dataset.idle === 'true'),
      `unexpected TV page density: ${rows.length}`);
    if (rows.length && innerWidth >= 744) for (const col of ['repo', 'role', 'host']) {
      const active = one(`.agent-row[data-idle="false"] .${col}-col`);
      const idle = one(`.agent-row[data-idle="true"] .${col}-col`);
      check(active && idle && Math.abs(box(active).left - box(idle).left) <= 1, `${col} tracks drift between active and idle`);
    }
    const landscapeTablet = surface === 'inspect' && !tv && (innerWidth === 1133 || innerWidth === 1210);
    if (phoneStage || landscapeTablet) for (const idle of [false, true]) {
      const row = rows.find((el) => el.dataset.idle === String(idle) && el.querySelector('.repo-col').textContent.includes('service:main'));
      check(row, `missing ${idle ? 'idle' : 'active'} service row`);
      if (!row) continue;
      const cols = ['repo', 'host', 'role'].map((col) => row.querySelector(`.${col}-col`));
      for (const [col, text] of cols.map((el, i) => [el, ['service:main', 'workstation', 'sw-eng · Serpens'][i]])) {
        check(col.textContent.includes(text) && col.scrollWidth <= col.clientWidth,
          `clipped ${idle ? 'idle' : 'active'} ${col.textContent}: ${col.scrollWidth}/${col.clientWidth}px`);
      }
      const [repo, host, role] = cols.map(box);
      if (phoneStage) {
        check(repo.right <= host.left && role.top >= Math.max(repo.bottom, host.bottom), 'phone identity lines overlap');
        if (!idle) check([...row.querySelectorAll('.row-vitals > span')].some((el) => el.textContent === '$122.71'),
          'fixture is missing dense Stage cost');
      }
    }
    const cito = one('#cito');
    if (dockFloor || surface === 'cito') {
      check(cito && box(cito).height >= (dockFloor || 100), `crushed Cito dock: ${cito && box(cito).height}`);
      const topology = one('#cito svg.topology');
      check(topology && box(topology).height >= (innerWidth >= 2560 ? 220 : 100), `crushed topology: ${topology && box(topology).height}`);
      if (dockFloor) check(onScreen(topology) && within(box(topology), box(cito)), 'topology clipped');
      if (tv) for (const signal of all('#cito .signal')) check(onScreen(signal), 'TV signal clipped');
      if (topology) {
        const graphWidth = topology.viewBox.baseVal.width;
        check(graphWidth === Math.max(360, Math.min(760, Math.round(box(cito).width))), `Cito width does not track the dock: ${graphWidth}`);
        for (const text of all('#cito svg text')) {
          const projectedSize = parseFloat(getComputedStyle(text).fontSize) * text.getScreenCTM().a;
          const floor = tv && innerHeight >= 1080 ? (innerWidth >= 2560 ? 24 : 16) : 12;
          check(projectedSize >= floor && within(box(text), box(topology)),
            `small or clipped Cito label: ${text.textContent} (${projectedSize.toFixed(2)}px; floor ${floor}px)`);
        }
      }
    }
    const sparklines = all('#host-strip canvas.sparkline');
    if (surface === 'stage' || dockFloor) {
      check(sparklines.length === (innerWidth >= 1024 && !tv && innerHeight <= 780 ? 2 : 3), 'wrong number of inline hosts');
      for (const spark of sparklines) {
        const rect = box(spark);
        const expected = innerWidth >= 2560 ? [220, 40] : innerWidth < 744 ? [96, 20] :
          innerWidth >= 1024 && !tv && innerHeight <= 780 ? [100, 20] : [110, 22];
        check(rect.width === expected[0] && rect.height === expected[1] && onScreen(spark), 'crushed/clipped host sparkline');
      }
    }
    if (tv || (surface === 'stage' && innerWidth < 744)) {
      const workstation = all('#host-strip .host-row').find((row) => row.querySelector('.host-name').title === 'workstation');
      const readings = workstation.querySelector('.host-readings');
      const expected = tv ? [/\(6\/8G\)/] : [/sw1\.5G/, /critical/];
      for (const pattern of expected) {
        const reading = [...readings.children].find((span) => pattern.test(span.textContent));
        check(reading && onScreen(reading) && within(box(reading), box(readings)) &&
          (tv || box(reading).bottom <= box(one('#views')).top), `clipped or missing host reading: ${pattern}`);
      }
      const count = (text) => Number(text.match(/⚡(\d+)/)?.[1]);
      const working = all('#host-strip .host-counts').reduce((sum, el) => sum + count(el.textContent), 0);
      check(working > 0 && working === count(one('#fleet-counts [data-counter="working"]').textContent), 'host and fleet working counts disagree');
      check(one('.agent-row[data-state="sub_wait"]'), 'fixture is missing a sub-wait panel');
    }
    if (surface === 'inspect') {
      const cost = one('.vital-cost');
      check(cost && cost.textContent === '$122.71' && cost.scrollWidth <= cost.clientWidth && onScreen(cost), 'cost clipped or missing');
      check(all('.subagents tbody tr').some((el) => box(el).height >= 18 && onScreen(el)), 'no visible subagent row');
      check(!one('#detail canvas'), 'duplicate detail sprite');
      const memory = all('#inspect h4').find((el) => el.textContent.startsWith('Nunc memory'));
      const pulse = all('#inspect h4').find((el) => el.textContent === 'Fleet Pulse');
      check(memory && pulse && (!tv || (onScreen(memory) && onScreen(pulse) && all('.pulse li').some(onScreen))), 'Nunc or Fleet Pulse not visible');
      if (tv) {
        const [ctx, turns] = all('.vitals-strip dd');
        check(turns?.textContent === '142 · 45.2k / 88% / 12.4k', 'fixture is missing dense usage');
        check(ctx?.textContent === '68.4k / 200.0k · 34%', 'fixture is missing dense context usage');
        if (innerWidth === 1440 && innerHeight === 850) {
          const values = all('.vitals-strip dd');
          const line = ctx && box(ctx);
          check(line && values.length === 4 && values.every((el) => Math.abs(box(el).top - line.top) <= 1 &&
            box(el).height <= line.height + 1 && el.scrollWidth <= el.clientWidth) && line.height <= 18,
          `compact TV vitals do not fit on one row: ${values.map((el) => `${el.scrollWidth}/${el.clientWidth}px`).join(', ')}`);
        }
        for (const reading of [ctx, turns]) {
          check(reading && onScreen(reading) && reading.scrollWidth <= reading.clientWidth,
            `TV vital clipped: ${reading?.textContent} (${reading?.scrollWidth}/${reading?.clientWidth}px)`);
        }
        const pulseRows = all('.pulse li');
        check(pulseRows.length === (innerHeight <= 920 ? 4 : 5) && pulseRows.every(onScreen),
          `TV Pulse rows clipped: ${pulseRows.filter(onScreen).length}/${pulseRows.length} fit`);
        const plan = all('#inspect h4').find((el) => el.textContent.startsWith('Plan'));
        check(onScreen(plan) && all('#inspect .dag li').every(onScreen), 'TV Plan is clipped');
        check(onScreen(one('.trail h4')) && all('.trail li').every(onScreen), 'TV tool trail is clipped');
        const longStep = all('.spotlight-plan .dag li').find((row) => row.querySelector('strong').title === 'phase-v5-remediation-step-01');
        const badge = longStep?.querySelector('.step-agent');
        const name = longStep?.querySelector('.step-title');
        check(badge?.textContent.endsWith('sw-eng') && badge.getClientRects().length === 1 && badge.clientWidth >= badge.scrollWidth &&
          within(box(badge), box(longStep)) && name?.title.endsWith('against the complete fleet deployment checklist') &&
          box(longStep).height < box(badge).height * 1.6, 'TV DAG step or persona did not fit on one painted line');
      }
    }
    if (touch || innerWidth < 1024) {
      for (const control of all('#views button,.masthead select,#pause,#host-strip button,.cito-expand,#plan button')) {
        check(box(control).width >= 44 && box(control).height >= 44, `tiny touch target: ${control.id || control.textContent}`);
      }
      if (innerWidth < 1024) check(getComputedStyle(one('#views')).position === 'fixed' && box(one('#views')).bottom === innerHeight, 'portrait tab bar not fixed');
    }
    const fontFloor = tv && innerHeight >= 1080 ? (innerWidth >= 2560 ? 24 : 16) : 0;
    if (fontFloor) for (const node of all('body *')) {
      if (!Array.from(node.childNodes).some((child) => child.nodeType === Node.TEXT_NODE && child.textContent.trim()) || !onScreen(node)) continue;
      check(parseFloat(getComputedStyle(node).fontSize) >= fontFloor, `small TV text: ${node.textContent}`);
      if (node.matches('svg text')) check(box(node).height >= fontFloor, `scaled SVG text too small: ${node.textContent} (${box(node).height})`);
    }
    return issues;
  }, { dockFloor, tv, touch, surface });
  assert.deepEqual(result, [], `${width}px ${surface}: ${result.join('; ')}`);
}

const tab = (page, name) => page.locator('#views').getByRole('button', { name, exact: true });

async function assertRoster(page, tv) {
  const row = page.locator('.agent-row').filter({ hasText: '[#2] service:main' });
  const sprite = row.locator('canvas');
  await page.waitForFunction(() => {
    const canvas = document.querySelector('.agent-row[data-state="blocked"] canvas');
    return canvas && canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
      .some((value, i) => i % 4 === 3 && value > 0);
  });
  // The initial Cito count can precede binding by one collector publication.
  await row.locator('.row-vitals .unread').filter({ hasText: '●1' }).waitFor({ state: 'attached' });
  assert.equal(await sprite.count(), 1);
  assert.match(await row.locator('.role-col').innerText(), /sw-eng · Serpens/);
  assert.match(await row.locator('.host-col').innerText(), /workstation/);
  assert.match(await row.locator('.row-headline').innerText(), /Waiting for release approval/);
  assert.match(await row.locator('.row-state').innerText(), /Blocked \d+m/);
  assert.deepEqual(await row.locator('.meter > span').evaluateAll((segments) => segments.map((el) => [el.className, el.style.width])),
    [['complete', '25%'], ['claimed', '12.5%']]);
  assert.deepEqual(await row.locator('.row-vitals > span').allTextContents(), ['sub 3', 'rem 2', '●1', '$122.71']);
  assert.equal(await page.locator('.agent-row[data-state="sub_wait"] .row-vitals .low-cache').innerText(), 'cache 20%');
  assert.equal(await row.locator('.row-progress').innerText(), '2/8');
  assert.equal(await row.locator('.row-progress .meter').evaluate((el) => el.getBoundingClientRect().width),
    page.viewportSize().width >= 2560 ? 96 : 48);
  if (!tv) await row.click();
}

async function assertInspectPath(page, path, { pinned = false } = {}) {
  const reading = page.locator('#detail .git-cwd');
  const title = `${gitStatus} · ${path}`;
  await page.waitForFunction((value) => document.querySelector('#detail .git-cwd')?.title === value, title);
  const leaf = path.split('/').pop();
  const tail = leaf.length > 24 ? `${leaf.slice(0, 11)}…${leaf.slice(-11)}` : leaf;
  assert.equal(await reading.locator('.cwd-tail').textContent(), `/…/${tail}`);
  await reading.scrollIntoViewIfNeeded();
  const geometry = await reading.evaluate((node, suffix) => {
    const status = node.querySelector('.git-status');
    const tail = node.querySelector('.cwd-tail');
    const bounds = (el) => el.getBoundingClientRect();
    const [git, cwd, detail, workbench] = [status, tail, node.closest('#detail'), node.closest('#workbench')].map(bounds);
    const text = tail.firstElementChild.firstChild;
    const range = document.createRange();
    range.setStart(text, text.length - suffix.length);
    range.setEnd(text, text.length);
    const leaf = range.getBoundingClientRect();
    // The RTL overflow ellipsis takes one glyph at the start of the painted suffix.
    const ellipsisIndex = text.data.indexOf('…');
    range.setStart(text, ellipsisIndex);
    range.setEnd(text, ellipsisIndex + 1);
    const ellipsisWidth = range.getBoundingClientRect().width;
    const visible = (rect) => rect.left >= cwd.left - 1 && rect.right <= cwd.right + 1 && rect.width > 0;
    return { status: status.textContent, width: git.width, unclipped: status.scrollWidth <= status.clientWidth,
      twoLines: cwd.top >= git.bottom, singlePathLine: cwd.height > 0 && cwd.height <= git.height + 1,
      leafVisible: visible(leaf), fullTailVisible: visible(bounds(tail.firstElementChild)),
      suffixWithEllipsis: leaf.left >= cwd.left + ellipsisWidth - 1 && leaf.right <= cwd.right + 1,
      leafLeft: leaf.left, cwdLeft: cwd.left, leafWidth: leaf.width, cwdWidth: cwd.width, ellipsisWidth,
      contained: git.left >= detail.left - 1 && cwd.right <= detail.right + 1 &&
        git.top >= Math.max(0, workbench.top, detail.top) - 1 && cwd.bottom <= Math.min(innerHeight, workbench.bottom, detail.bottom) + 1 };
  }, leaf.slice(-11));
  assert.ok(geometry.width > 0 && geometry.unclipped && geometry.singlePathLine && geometry.contained && geometry.leafVisible,
    `${path}: ${JSON.stringify(geometry)}`);
  assert.equal(geometry.status, gitStatus);
  const { width } = page.viewportSize();
  if (width < 1024) assert.equal(geometry.twoLines, true);
  if (await page.locator('.tv .wall:not(.pinned)').count()) assert.equal(geometry.twoLines, false);
  if (path === compactTvCwd) assert.ok(geometry.suffixWithEllipsis, `${path}: ${JSON.stringify(geometry)}`);
  if (width === 1133 || width === 1210) {
    assert.ok(!geometry.twoLines && geometry.fullTailVisible, `${width}px: ${JSON.stringify(geometry)}`);
  }
  if (pinned || width < 1024) {
    const memory = page.getByRole('heading', { name: /^Nunc memory/ });
    for (const target of [memory, page.locator('#pulse h4'), page.locator('#pulse li').nth(4)]) {
      const visible = await target.evaluate((node) => {
        node.scrollIntoView({ block: 'center' });
        const box = node.getBoundingClientRect();
        const workbench = node.closest('#workbench').getBoundingClientRect();
        const tabs = document.querySelector('#views').getBoundingClientRect();
        const timeline = node.parentElement.matches('.pulse') ? node.parentElement.getBoundingClientRect() : workbench;
        return box.top >= Math.max(0, workbench.top, timeline.top) - 1 &&
          box.bottom <= Math.min(innerHeight, workbench.bottom, timeline.bottom, tabs.height ? tabs.top : innerHeight) + 1;
      });
      assert.ok(visible, `${await target.textContent()} clipped after scrolling`);
    }
  }
}

async function assertCito(page, full) {
  const topology = page.locator('#cito svg.topology');
  await topology.locator('.edge.unread.focused').waitFor({ state: 'attached' });
  assert.equal(await topology.locator('.rail').count(), 2);
  assert.equal(await topology.locator('.peer').count(), 8);
  assert.equal(await topology.locator('.edge.unread.focused').count(), 1);
  const badges = topology.locator('.edge-unread-badge rect');
  assert.equal(await badges.count(), 3);
  await assertBadgeSeparation(badges);
  assert.match(await topology.locator('.edge-unread-badge text').first().textContent(), /^●\d+$/);
  const signals = page.locator('#cito .signal');
  assert.equal(await signals.count(), full ? 30 : page.viewportSize().height <= 780 ? 1 : 2);
  assert.match((await signals.allTextContents()).join('\n'), /Zoe ╌●▶ Alice · Unread · .+ · Ready for review/i);
}

async function assertBadgeSeparation(badges) {
  assert.equal(await badges.evaluateAll((nodes) => {
    const boxes = nodes.map((node) => node.getBoundingClientRect());
    return boxes.every((a, i) => boxes.slice(i + 1).every((b) =>
      a.right < b.left || b.right < a.left || a.bottom < b.top || b.bottom < a.top));
  }), true, 'unread badges overlap');
}

async function assertDim(page, screenshot) {
  const check = await page.locator('html').evaluate((root) => {
    root.classList.add('gallery-dim');
    const focus = document.querySelector('#pause');
    focus.focus();
    const style = getComputedStyle(root);
    const luminance = (token) => style.getPropertyValue(token).trim().slice(1).match(/../g).map((hex, i) => {
      const s = parseInt(hex, 16) / 255;
      return [0.2126, 0.7152, 0.0722][i] * (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4);
    }).reduce((sum, term) => sum + term, 0);
    const contrast = [];
    for (const fg of ['--text', '--muted', '--accent', '--warning', '--danger', '--good', '--cpu', '--ram']) {
      for (const bg of ['--ground', '--surface', '--urgent-surface']) {
        const a = luminance(fg), b = luminance(bg);
        contrast.push((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05));
      }
    }
    return { contrast, ring: getComputedStyle(focus).outlineWidth, opacity: style.opacity };
  });
  try {
    assert.ok(check.contrast.every((ratio) => ratio >= 4.5));
    assert.equal(check.ring, '3px');
    assert.equal(check.opacity, '1');
    await screenshot('dim');
  } finally { await page.locator('html').evaluate((root) => root.classList.remove('gallery-dim')); }
}

async function withChromium(run) {
  const { chromium } = await import(pathToFileURL(playwrightModule).href);
  const browser = await chromium.launch({ headless: true });
  try { await run(browser); }
  finally { await browser.close(); }
}

test('Chromium renders the rich fleet fixture across every wallboard and web breakpoint', {
  skip: !playwrightModule, timeout: 100_000,
}, (t) => withHub({ rich: true }, ({ base, request, updateInventory }) => withChromium(async (browser) => {
  const screenshots = await mkdtemp(join(tmpdir(), 'fleet-png-'));
  try {
    for (const viewport of viewports) {
      const [width, height, tv] = viewport;
      await t.test(`${width}x${height}${tv ? ' TV' : ''}`, () => withPage(browser, viewport, async (page) => {
        const screenshot = (surface) => page.screenshot({ path: join(screenshots, `${width}x${height}-${surface}.png`), scale: 'css' });
        await openDashboard(page, base, tv);
        await page.locator('[data-counter="unread_count"]').filter({ hasText: '⇄3' }).waitFor();
        const snapshot = await (await request('/api/snapshot')).json();
        assert.ok(snapshot.hosts.length >= 2 && snapshot.hosts.every((host) => host.history.length === 60 && host.history.some(Boolean)));
        assert.ok(snapshot.panels.filter((panel) => panel.display_state !== 'idle').length >= 6 && snapshot.summary.idle >= 10);
        assert.ok(snapshot.events.length >= 10 && snapshot.cito.rails.local.length + snapshot.cito.rails.remote.length >= 8);
        if (width < 1024) {
          if (width < 744) await page.locator('.agent-row[data-state="blocked"] .row-vitals .unread').waitFor();
          await screenshot('stage');
          await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
          await assertLayout(page, viewport, 'stage');
          if (width < 744) await screenshot('stage-hosts');
          await page.evaluate(() => window.scrollTo(0, 0));
        }
        await assertRoster(page, tv);
        assert.equal(await page.locator('.subagents tbody tr').count(), tv && height <= 920 ? 2 : 3);
        assert.match(await page.locator('.subagents tbody').innerText(), /build · Thinking[\s\S]*read/);
        assert.match(await page.locator('#detail').innerText(), /Build notes/);
        assert.match(await page.locator('.tool-time').last().innerText(), /^(?:85|314)ms$/);
        if (tv || width >= 1024) await assertCito(page, false);
        if (!tv) await page.locator('.subagents tbody tr').first().scrollIntoViewIfNeeded();
        await assertLayout(page, viewport, 'inspect');
        if (!tv && width >= 1024) {
          // The collector sends at most six peers per rail; exercise the larger
          // input against the production widget in its actual measured dock.
          const model = snapshot.cito;
          for (const [rail, labels] of [['local', ['Ivy', 'Jules', 'Kai']], ['remote', ['Lee', 'Mina', 'Nora']]]) {
            assert.equal(model.rails[rail].length, 4);
            model.rails[rail].push(...labels.map((label) => ({ id: label, label })));
          }
          await page.evaluate(async ({ model, panelKey, compact }) => {
            const { renderCito } = await import('/cito-graph.mjs');
            const dock = document.querySelector('#cito');
            renderCito(dock, model, false, true, { full: false, tv: false, width: dock.getBoundingClientRect().width,
              compact, selectedPanelKey: panelKey, onExpand: () => document.querySelector('#views [data-view="cito"]').click() });
          }, { model, panelKey, compact: height <= 780 });
          assert.equal(await page.locator('#cito .peer').count(), 8);
          assert.equal(await page.locator('#cito .quiet-overflow').textContent(), '[+6 quiet]');
          assert.ok(await page.locator('#cito svg').evaluate((svg) => svg.viewBox.baseVal.height <= 156));
          await assertLayout(page, viewport, 'inspect'); // Checks projectedSize >= 12 on every SVG label.
        }
        await screenshot('inspect');
        if (tv || width <= 1240) {
          await assertInspectPath(page, denseCwd);
          try {
            for (const panelCwd of width === 1440 ? [...longCwd, compactTvCwd] : longCwd) {
              await updateInventory({ panelCwd });
              await assertInspectPath(page, panelCwd);
              if (tv) await assertLayout(page, viewport, 'inspect');
              await page.locator('#detail .git-cwd').scrollIntoViewIfNeeded();
              await screenshot(`inspect-cwd-${panelCwd.split('/').pop().length}`);
            }
          } finally { await updateInventory({ panelCwd: denseCwd }); }
          await assertInspectPath(page, denseCwd);
        }
        if (tv) {
          assert.equal(await page.locator('#focus-mode').innerText(), 'Needs attention');
          assert.equal(await page.locator('.dag li').count(), height <= 920 ? 3 : 4);
          await assertDim(page, screenshot);
        } else {
          await tab(page, 'Plan').click();
          assert.equal(await page.locator('.dag li').count(), 5);
          await page.getByRole('button', { name: 'Show locked (1)' }).click();
          assert.match(await page.locator('.dag li').filter({ hasText: 'Publish build' }).innerText(), /Locked.*Publish build.*v2\.2/s);
          assert.match(await page.locator('.pulse [data-selected="true"]').first().innerText(), /service joined/);
          if (width >= 1024) await page.locator('.cito-expand').click();
          else await tab(page, 'Cito').click();
          await assertCito(page, true);
          assert.equal(await page.locator('.right.view-cito > #workbench').isVisible(), false);
          if (width < 1024) await assertLayout(page, viewport, 'cito');
          else assert.equal(await page.locator('#cito').evaluate((dock) => Math.abs(dock.getBoundingClientRect().bottom -
            dock.parentElement.getBoundingClientRect().bottom) <= 1), true);
          await screenshot('cito');
          if (width === 1133) await page.getByRole('button', { name: '+1 hosts →' }).click();
          else await tab(page, 'Hosts').click();
          assert.equal(await page.locator('.right.view-hosts .host canvas:not(.sparkline)').count(), 3);
          assert.equal(await page.locator('#cito').isVisible(), false);
          const workstation = page.locator('#hosts .host').filter({ has: page.getByRole('heading', { name: 'workstation', exact: true }) });
          assert.match(await workstation.innerText(), /CPU 87%.*RAM 75%/s);
          assert.deepEqual(await workstation.locator('canvas').evaluate((canvas) => {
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
          }), [true, true]);
        }
      }));
    }
    await t.test('TV paging, pinned non-stealing alert, and summary-only subagents', () =>
      withPage(browser, viewports[1], async (page) => {
        await openDashboard(page, base, true);
        assert.match(await page.locator('#page').innerText(), /^Page 1\/2/);
        await page.locator('#next').click();
        assert.match(await page.locator('#page').innerText(), /^Page 2\/2/);
        assert.equal(await page.locator('.agent-row[data-idle="false"]').count(), 0);
        await page.locator('#previous').click();
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('#focus-mode').innerText(), 'Needs attention');
        await page.locator('.agent-row[data-state="blocked"]').click();
        await updateInventory({ backgroundUrgent: true, summaryOnly: true });
        await page.locator('#urgent').getByText('1 other panel needs attention').waitFor();
        await page.locator('.subagents tbody').getByText('3 active subagent runs in flight').waitFor();
        assert.match(await page.locator('#detail > h3').innerText(), /service:main/);
        assert.equal(await page.locator('#focus-mode').innerText(), 'Pinned');
        await assertInspectPath(page, denseCwd, { pinned: true });
        try {
          for (const panelCwd of longCwd) {
            await updateInventory({ backgroundUrgent: true, summaryOnly: true, panelCwd });
            await assertInspectPath(page, panelCwd, { pinned: true });
            assert.equal(await page.locator('#focus-mode').innerText(), 'Pinned');
          }
        } finally { await updateInventory({ backgroundUrgent: true, summaryOnly: true }); }
        await assertInspectPath(page, denseCwd, { pinned: true });
        await page.locator('#workbench').evaluate((node) => { node.scrollTop = 0; });
        await page.locator('#workbench').focus();
        await page.keyboard.press('ArrowDown');
        assert.equal(await page.locator('#workbench').evaluate((node) => node.scrollTop), 72);
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('#urgent').isVisible(), false);
        await page.setViewportSize({ width: 1440, height: 850 });
        await page.waitForFunction(() => document.querySelector('.agent-row canvas')?.width === 40);
      }));
    for (const viewport of viewports.filter(([, , tv]) => tv)) {
      await t.test(`TV orbiter stays inside ${viewport[0]}x${viewport[1]}`, () => withPage(browser, viewport, async (page) => {
        const time = Date.now();
        await page.clock.install({ time });
        await page.clock.pauseAt(time + 1_000);
        await openDashboard(page, base, true);
        for (const [elapsed, shift] of [[0, [0, 0]], [180_100, [2, -2]], [180_000, [-2, 2]]]) {
          if (elapsed) await page.clock.fastForward(elapsed);
          const actual = await page.locator('#wall').evaluate((wall) => {
            const root = document.documentElement;
            const transform = new DOMMatrix(getComputedStyle(wall).transform);
            return [root.scrollWidth <= root.clientWidth, root.scrollHeight <= root.clientHeight, transform.e, transform.f];
          });
          assert.deepEqual(actual, [true, true, ...shift]);
        }
      }));
    }
    await t.test('compact split-screen Cito refits long labels each time the dock reopens', () =>
      withPage(browser, [1133, 610, ...viewports[5].slice(2)], async (page) => {
        await openDashboard(page, base, false);
        const svg = page.locator('#cito svg.topology');
        const peer = svg.locator('g').filter({ has: page.locator('title', { hasText: longPeer }) }).locator('text');
        await peer.waitFor({ state: 'attached' });
        assert.equal(await svg.isVisible(), false);
        for (const height of [744, 610, 744, 610]) {
          await page.setViewportSize({ width: 1133, height });
          await svg.waitFor({ state: height === 744 ? 'visible' : 'hidden' });
          if (height === 744) await page.waitForFunction((name) => Array.from(document.querySelectorAll('#cito svg g')).some((node) => {
            const text = node.querySelector('text');
            return node.querySelector('title')?.textContent === name && text.textContent.endsWith('…') &&
              text.getComputedTextLength() > 0 && text.getComputedTextLength() <= 248;
          }), longPeer);
        }
        await page.locator('.cito-expand').click();
        await assertCito(page, true);
        assert.equal(await page.locator('#cito.collapsed').count(), 0);
        const before = await svg.evaluate((node) => node.viewBox.baseVal.width);
        await page.setViewportSize({ width: 1210, height: 610 });
        await page.waitForFunction((previous) => {
          const dock = document.querySelector('#cito');
          const width = dock.querySelector('svg').viewBox.baseVal.width;
          return width !== previous && width === Math.round(dock.getBoundingClientRect().width);
        }, before);
      }));
    await t.test('portrait filters and the selected legacy panel survive an SSE inventory update', () =>
      withPage(browser, viewports[8], async (page) => {
        await openDashboard(page, base, false);
        await page.locator('#host-filter').selectOption({ label: 'workstation' });
        assert.deepEqual(await page.locator('#host-filter option').allTextContents(), ['All hosts', 'archive', 'runner', 'workstation']);
        await page.locator('.agent-row').filter({ hasText: 'Legacy workspace' }).click();
        assert.match(await page.locator('#detail').innerText(), /lint \(error\)[\s\S]*test \(error\)/);
        await tab(page, 'Plan').click();
        assert.match(await page.locator('#plan').innerText(), /v1 · active · 2\/3 steps/);
        await updateInventory({ legacyName: 'Legacy release' });
        await page.locator('#plan').getByText(/v3 · active · 0\/1 steps/).waitFor();
        await page.locator('#pause').click();
        assert.equal(await page.locator('#connection').innerText(), 'Paused');
        await page.locator('#pause').click();
        await page.locator('#connection').filter({ hasText: /^Live$/ }).waitFor();
        assert.doesNotMatch(await page.locator('#plan').innerText(), /v1 · (active|done)/);
        await tab(page, 'Stage').click();
        assert.equal(await page.locator('#host-filter').inputValue(), 'host:workstation');
        assert.match(await page.locator('.agent-row[aria-pressed="true"] .repo-col').innerText(), /Legacy release/);
      }));
  } finally { await rm(screenshots, { recursive: true, force: true }); }
})));

test('Chromium keeps four SQLite local handoffs readable in both landscape tablet docks', {
  skip: !playwrightModule, timeout: 30_000,
}, () => withHub({ rich: true, tabletHandoffs: true }, ({ base, request }) => withChromium(async (browser) => {
  const screenshots = await mkdtemp(join(tmpdir(), 'fleet-png-'));
  try {
    for (const viewport of viewports.filter(([width]) => width === 1210 || width === 1133)) {
      await withPage(browser, viewport, async (page) => {
        await openDashboard(page, base, false);
        await page.locator('[data-counter="unread_count"]').filter({ hasText: '⇄4' }).waitFor();
        const { cito } = await (await request('/api/snapshot')).json();
        assert.equal(cito.source, 'sqlite');
        assert.deepEqual([cito.rails.local.length, cito.rails.remote.length], [6, 6]);
        const local = new Set(cito.rails.local.map(({ id }) => id));
        const unread = cito.edges.filter((edge) => edge.unread);
        assert.equal(unread.length, 4);
        assert.ok(unread.every(({ from, to }) => local.has(from) && local.has(to)));

        const topology = page.locator('#cito svg.topology');
        await topology.locator('.edge-unread-badge').nth(3).waitFor({ state: 'visible' });
        const badges = topology.locator('.edge-unread-badge rect');
        assert.equal(await badges.count(), 4);
        const { height, labels } = await topology.evaluate((svg) => ({ height: svg.viewBox.baseVal.height,
          labels: [...svg.querySelectorAll('text')].map((text) => ({ text: text.textContent,
            projectedSize: parseFloat(getComputedStyle(text).fontSize) * text.getScreenCTM().a })) }));
        assert.ok(height <= 156, `${viewport[0]}px dock viewBox grew to ${height}px`);
        for (const { text, projectedSize } of labels) assert.ok(projectedSize >= 12, `${text}: ${projectedSize}px`);
        await assertBadgeSeparation(badges);
        await page.screenshot({ path: join(screenshots, `${viewport[0]}x${viewport[1]}-handoffs.png`), scale: 'css' });
      });
    }
  } finally { await rm(screenshots, { recursive: true, force: true }); }
})));

test('Chromium visits the real local fleet on an isolated listener', {
  skip: !liveHost && 'Set FLEET_SMOKE_LIVE_HOST=1 for passive local collection', timeout: 90_000,
}, () => {
  assert.ok(playwrightModule, 'Set FLEET_PLAYWRIGHT_MODULE for live-host Chromium verification');
  return withHub({ live: true }, ({ base, health }) => withChromium(async (browser) => {
    assert.ok(health.hosts_reachable > 0);
    for (const viewport of viewports) await withPage(browser, viewport, async (page) => {
      await openDashboard(page, base, viewport[2]);
      assert.ok(await page.locator('.agent-row').count() > 0, 'Real Rex must supply agent panels');
      if (!viewport[2]) for (const view of ['Plan', 'Cito', 'Hosts', 'Inspect']) {
        await tab(page, view).click();
        await page.getByRole('region', { name: view, exact: true }).waitFor();
      }
      assert.ok(await page.locator('#cito .signal').count() <= (viewport[2] ? 2 : 30));
    });
  }));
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
  assert.match(dockerfile, /^USER node$/m);
  assert.match(dockerfile, /^EXPOSE 4790\/tcp$/m);
  assert.match(dockerfile, /^ENTRYPOINT \["node", "bin\/fleet-hub\.mjs"\]$/m);
  assert.doesNotMatch(dockerfile, /\bnpm\s+(?:install|i|ci)\b|\bdocker[ -]compose\b/i);
  const patterns = new Set((await readFile(new URL('.dockerignore', root), 'utf8')).trim().split(/\r?\n/));
  for (const ignored of ['.git', '.vectl', 'node_modules', 'coverage', 'dist', 'tmp', '*.log', '.DS_Store', '.env*']) {
    assert.ok(patterns.has(ignored) || patterns.has(`**/${ignored}`), `.dockerignore must exclude ${ignored}`);
  }
});
