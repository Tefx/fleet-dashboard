import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify, stripVTControlCharacters } from 'node:util';
import { createRexCollector } from '../src/collectors/rex-collector.mjs';
import { buildCitoModel } from '../src/core/cito-model.mjs';
import { normalizeFleetSnapshot } from '../src/core/normalize.mjs';
import { palette, sprites } from '../src/core/sprites.mjs';
import { applyKeyEvent, applyMouseEvent, createInitialUiState, parseStdinEvents, resolveHit, selectPanel } from '../src/tui/input.mjs';
import { clipText, groupRoster, renderCockpit, renderHalfBlockSprite, visibleWidth } from '../src/tui/render.mjs';
import { emitFleetRootOsc7501, fleetControl, jumpToPanel, openOrFocusVectlTop, reconcilePendingSplits, resolveRexBin } from '../src/tui/rex-actuate.mjs';

const run = promisify(execFile);
const cli = new URL('../bin/fleet-tui.mjs', import.meta.url).pathname;
const desktop = { cols: 112, rows: 24 };
const local = { host_id: 'local', reachable: true, complete_inventory: true };
const panel = (id, extra = {}) => ({ host_id: 'local', block_id: id, session_id: 'session:work', window_id: 'window:work',
  cwd: '/workspace/app', repo_name: 'app', state: 'working', meta: { persona: 'frontend-engineer', ctx: 29 }, ...extra });
const entries = Array.from({ length: 21 }, (_, i) => ({ id: `task-${i}`, status: 'pending', name: `Step ${i}`, depends_on: ['setup'] }));
const cito = buildCitoModel({ source: 'sqlite', unreadCount: 1, nowMs: 10, nodes: [
  { id: 'ada', rail: 'local', label: 'Ada' }, { id: 'bob', rail: 'remote', label: 'Bob' },
], sqliteSignals: [{ id: 'sig_msg', from: 'ada', to: 'bob', direction: 'outbound', preview: 'Build ready', unread: true, ts: 1 }] });
const snapshot = normalizeFleetSnapshot({ hosts: [local, { host_id: 'workstation', reachable: false }], cito,
  panels: [panel('a', { plan: { active: { id: 'build', done: 1, total: 3,
    steps: [...entries, { id: 'locked', locked: true, depends_on: ['build'] }] } },
  detail: { intent: 'Inspect the release 你好 👩🏽‍💻', subagents: [{ persona: 'reviewer', phase: 'checking', active_tool: 'read', age_s: 14 }],
    tools: entries.map(({ id }) => ({ name: 'read', summary: id })) } }),
  panel('b', { plan: { active: { id: 'build', done: 2, total: 3, steps: entries } } }), panel('c', { state: 'idle', age_sec: 901 }), panel('d', { state: 'idle', age_sec: 901, meta: { rem: 1 } }),
  panel('e', { state: 'idle', age_sec: 901, stale: true }), panel('f', { state: 'idle', age_sec: 901, meta: { mesh: 'inbox (1)' } }),
  panel('g', { state: 'blocked', message: 'Question', host_id: 'workstation' })] });

function driver(dimensions = desktop) {
  let size = dimensions, state = selectPanel(createInitialUiState(), snapshot.panels[0]);
  const render = () => renderCockpit(snapshot, state, size);
  function event(input) {
    const frame = render();
    const next = input.type === 'key' ? applyKeyEvent(state, input, frame) : applyMouseEvent(state, input, frame);
    state = next.state;
    return next.effect;
  }
  return { render, key: (key) => event({ type: 'key', key }), event,
    state: () => state, resize: (view) => { size = view; } };
}

const plain = (frame) => frame.lines.map(stripVTControlCharacters).join('\n');

test('canonical TrueColor half-blocks preserve cell width and palette', () => {
  const frame = renderHalfBlockSprite(sprites.commander.working[0]);
  assert.equal(frame.length, 5);
  assert.deepEqual(frame.map(visibleWidth), [10, 10, 10, 10, 10]);
  assert.match(frame.join(''), /[▀▄]/);
  assert.doesNotMatch(frame.join(''), /\x1b_G/);
  const colors = new Set(Object.values(palette).filter(Boolean).map((value) => value.slice(1).toLowerCase()));
  for (const [, , r, g, b] of frame.join('').matchAll(/\x1b\[(38|48);2;(\d+);(\d+);(\d+)m/g)) {
    assert.ok(colors.has([r, g, b].map((n) => Number(n).toString(16).padStart(2, '0')).join('')));
  }
  assert.equal(visibleWidth('A表👩🏽‍💻🇬🇧e\u0301'), 8);
  assert.equal(clipText('表👩🏽‍💻🇬🇧', 5), '表👩🏽‍💻…');
  assert.equal(clipText('\x1b]7501;x\x07\u202ehello', 5), ' hel…');
});

test('responsive renderer reflows at both thresholds and Zen preserves tab, selection and scroll', () => {
  const d = driver();
  assert.equal(d.render().layout.splitCol, 63);
  assert.match(plain(d.render()), /● STAGE.*○ WORKBENCH · Inspect/);
  d.key('down');
  const selected = d.state().selected;
  d.key('d'); d.key('2'); d.key('pagedown');
  const scroll = d.state().scroll.plan;
  assert.ok(scroll > 0);
  assert.match(plain(d.render()), /● WORKBENCH · Plan/);
  d.key('z');
  assert.equal(d.render().layout.dual, false);
  assert.equal(d.render().layout.surface, 'workbench');
  assert.match(plain(d.render()), /● WORKBENCH · Plan · ZEN/);
  d.key('esc');
  for (const dimensions of [{ cols: 111, rows: 24 }, { cols: 112, rows: 23 }, { cols: 40, rows: 18 }, desktop]) {
    d.resize(dimensions);
    const frame = d.render();
    assert.equal(frame.layout.dual, dimensions === desktop);
    assert.equal(d.state().selected, selected);
    assert.equal(d.state().tab, 'plan');
    assert.equal(d.state().scroll.plan, scroll);
    assert.ok(frame.lines.every((line) => visibleWidth(line) <= dimensions.cols));
    assert.ok(frame.regions.every(({ end, row }) => end <= dimensions.cols && row <= dimensions.rows));
  }
});

test('SGR and VT parser admits complete actions and preserves fragmented prefixes', () => {
  const text = Buffer.from('jk\x1b[A\x1bOB\x1b[C\x1b[D\x1b[5~\x1b[6~\t\r\x03\x1b');
  const { events, rest } = parseStdinEvents(text);
  assert.deepEqual(events.map((event) => event.key), ['j', 'k', 'up', 'down', 'right', 'left', 'pageup', 'pagedown', 'tab', 'enter', 'ctrl+c']);
  assert.equal(rest, '\x1b');
  assert.deepEqual(parseStdinEvents(rest, { flushEsc: true }).events, [{ type: 'key', key: 'esc' }]);
  const first = parseStdinEvents('\x1b[<65;6');
  assert.deepEqual(first.events, []);
  const second = parseStdinEvents(`${first.rest}3;7M\x1b[<64;62;7M\x1b[<0;7;2M\x1b[<0;7;2m\x1b[<32;7;2M`);
  assert.deepEqual(second.events, [{ type: 'wheel', delta: 1, col: 63, row: 7 }, { type: 'wheel', delta: -1, col: 62, row: 7 },
    { type: 'click', col: 7, row: 2 }]);
});

test('pointer routing is spatial at divider and wheels never steal focus', () => {
  const d = driver();
  const split = d.render().layout.splitCol;
  const wheel = (col, delta) => d.event({ type: 'wheel', row: 8, col, delta });
  const selected = d.state().selected;
  wheel(split, 1);
  assert.equal(d.state().focus, 'stage');
  assert.equal(d.state().selected, selected);
  assert.equal(d.state().scroll.inspect, 1);
  d.key('d'); d.key('2');
  for (let i = 1; i <= 4; i++) { wheel(split + 1, 1); assert.equal(d.state().scroll.plan, i); }
  wheel(split - 1, 1);
  assert.notEqual(d.state().selected, selected);
  assert.equal(d.state().tab, 'plan');
  assert.equal(d.state().focus, 'workbench');
  assert.deepEqual(d.state().scroll, {});
  const tab = d.render().regions.find(({ type, value }) => type === 'tab' && value === 'cito');
  assert.equal(resolveHit([tab], tab.row + 1, tab.end + 1, 1), tab);
  assert.equal(resolveHit([tab], tab.row + 2, tab.end + 1, 1), null);
  d.event({ type: 'click', row: tab.row, col: tab.col });
  assert.equal(d.state().tab, 'cito');
  const button = d.render().regions.find(({ type }) => type === 'open');
  assert.equal(d.event({ type: 'click', row: button.row, col: button.col }).type, 'jump');
});

test('keyboard dispatch, shortcuts, filters and Escape ladder', () => {
  const d = driver();
  const orig = d.state().selected;
  d.key('j'); assert.notEqual(d.state().selected, orig);
  d.key('k'); assert.equal(d.state().selected, orig);
  assert.equal(d.key('enter').type, 'jump');
  const second = d.render().visible[1];
  assert.equal(d.key('2').panel, second);
  assert.equal(d.state().selected, second.panel_key);
  assert.equal(d.key('9'), null);
  d.key('right'); assert.equal(d.state().tab, 'inspect');
  d.key('tab'); assert.equal(d.state().tab, 'plan');
  d.key(']'); assert.equal(d.state().tab, 'cito');
  d.key('['); assert.equal(d.state().tab, 'plan');
  d.key('3'); assert.equal(d.state().tab, 'cito');
  d.key('1'); assert.equal(d.state().tab, 'inspect');
  d.key('2'); assert.equal(d.state().tab, 'plan');
  assert.equal(d.state().locked, true);
  d.key('l'); assert.equal(d.state().locked, false);
  d.key('c'); assert.equal(d.state().tab, 'cito');
  d.key('c'); assert.equal(d.state().tab, 'plan');
  d.key('z'); assert.equal(d.state().zen, 'workbench');
  assert.equal(d.key('esc'), null); assert.equal(d.state().zen, null);
  assert.equal(d.key('esc'), null); assert.equal(d.state().focus, 'stage');
  assert.equal(d.key('esc').type, 'return');
  d.key('z'); d.key('z'); assert.equal(d.state().zen, null);
  d.key('d'); d.key('left'); assert.equal(d.state().focus, 'stage');
  assert.equal(d.state().grouping, 'persona');
  for (const mode of ['mission', 'attention', 'host', 'persona']) { d.key('s'); assert.equal(d.state().grouping, mode); }
  for (const host of ['local', 'workstation', null]) { d.key('h'); assert.equal(d.state().host, host); }
  d.key('a'); assert.equal(d.state().shells, true);
  for (const [key, type] of [['r', 'refresh'], ['v', 'vectl'], ['w', 'window'], ['q', 'return'], ['ctrl+c', 'exit']]) assert.equal(d.key(key).type, type);
  d.resize({ cols: 78, rows: 24 }); d.key('d');
  assert.equal(d.key('esc'), null); assert.equal(d.render().layout.surface, 'stage');
  assert.equal(d.key('esc').type, 'return');
});

test('workbench and stage show canonical plan, Cito, and idle exceptions', () => {
  const ui = selectPanel(createInitialUiState(), snapshot.panels[0]);
  const size = { cols: 156, rows: 85 };
  const groups = groupRoster(snapshot, ui);
  assert.deepEqual(groups.find(({ compact }) => compact).panels.map(({ block_id }) => block_id), ['c']);
  const inspect = renderCockpit(snapshot, ui, size);
  assert.match(plain(inspect), /CTX 29%/);
  assert.match(plain(inspect), /reviewer · checking · read · 14s/);
  assert.match(plain(inspect), /Cito · 1 unread · 1 route/);
  assert.match(plain(inspect), /CPU .*RAM .*Load1/);
  const plan = (locked) => plain(renderCockpit(snapshot, { ...ui, tab: 'plan', locked }, size));
  assert.match(plan(false), /Current build.*1\/3 done/);
  assert.match(plan(false), /task-20.*Pending.*\n.*After setup/);
  assert.match(plan(false), /1 locked · l Show/);
  assert.doesNotMatch(plan(false), /locked\s+Locked/);
  assert.match(plan(true), /locked\s+Locked.*\n.*After build/);
  assert.doesNotMatch(plan(true), /NUNC MEMORY/);
  assert.match(plan(true), /FLEET PULSE/);
  const mesh = plain(renderCockpit(snapshot, { ...ui, tab: 'cito' }, size));
  assert.match(mesh, /Ada → Bob · 1 unread/);
  assert.match(mesh, /TELEGRAPH LEDGER/);
  assert.match(mesh, /Ada → Bob: Build ready/);
  const orchestrated = normalizeFleetSnapshot({ panels: [panel('orch', { meta: { persona: 'orchestrator', ctx: 50 },
    plan: { done_phases: 1, total_phases: 4, active: { id: 'phase-2', done: 2, total: 5 } } })] });
  const screen = plain(renderCockpit(orchestrated, ui, size));
  assert.match(screen, /phase-2 2\/5/);
  assert.doesNotMatch(screen.split('\n').map((line) => line.split('│')[0]).join('\n'), /CTX 50%/);
});

test('root OSC uses normalized display state rather than raw state or kind', () => {
  const { panels } = normalizeFleetSnapshot({ panels: [panel('a', { state: 'idle', kind: 'question' }),
    panel('b', { state: 'idle', meta: { sub: 1 } }), panel('c', { state: 'blocked', kind: 'permission' })] });
  assert.deepEqual(panels.map((item) => item.display_state), ['idle', 'sub_wait', 'blocked']);
  assert.match(emitFleetRootOsc7501(panels.slice(0, 1)), /^\x1b\]7501;state=idle:app=rex-fleet:.*\x1b\\$/);
  assert.match(emitFleetRootOsc7501(panels.slice(0, 2)), /state=working:/);
  assert.match(emitFleetRootOsc7501(panels), /state=blocked:/);
  for (const display_state of ['error', 'unattended', 'rem_wait']) assert.match(emitFleetRootOsc7501([{ display_state }]),
    display_state === 'rem_wait' ? /state=working:/ : /state=blocked:/);
});

async function fakeRex(t) {
  const dir = await mkdtemp(join(tmpdir(), 'fleet-tui-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const rexBin = join(dir, 'rex fixture'), log = join(dir, 'args.jsonl'), mode = join(dir, 'mode');
  await writeFile(mode, 'new');
  await writeFile(rexBin, `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require('node:fs');
const args = process.argv.slice(2), lua = args[args.indexOf('-e') + 1] || '';
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
if (args.includes('events')) setInterval(() => {}, 1000);
else if (lua.includes('rex.servers()')) console.log(JSON.stringify(['local', 'build box', 'ssh://invalid']));
else if (lua.includes('enumeration_complete')) console.log(JSON.stringify({ enumeration_complete: true, panels: {
  'block:fixture': { session_id: 'session:fixture', window_id: 'window:fixture', window_label: 'app',
    foreground: {cwd: '/workspace/app', argv0: 'pi'}, program_status_ok: true, process_ok: true,
    records: [{ app: 'pi', state: 'working', title: 'Fixture agent' }] }
} }));
else if (lua.includes('session.new_split')) console.log(JSON.stringify({ block_id: 'block:new', window_id: 'window:work', existing: readFileSync(${JSON.stringify(mode)}, 'utf8') === 'existing' }));
else if (lua.includes('if a.minimize')) console.log(JSON.stringify({ client_id: 'client:studio', client_label: 'studio' }));
else console.log('{}');
`);
  await chmod(rexBin, 0o755);
  return { rexBin, mode, dir, calls: async () => (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse) };
}

const luaArgs = (args) => JSON.parse(args[args.indexOf('--args') + 1]);
const script = (args) => args[args.indexOf('-e') + 1];

test('Rex jump uses only authorized endpoint, attached view, matching client, and local HUD minimization', async (t) => {
  const { rexBin, calls } = await fakeRex(t);
  const viewer = { session_id: 'session:viewer', block_id: 'block:viewer' };
  const target = panel('block:"\nerror()', { host_id: 'untrusted label' });
  assert.equal(resolveRexBin(rexBin), rexBin);
  assert.throws(() => resolveRexBin(`${rexBin}.missing`), /not an executable/);
  await assert.rejects(jumpToPanel({ rexBin, endpoint: 'ssh://invalid', isLocal: false, panel: target, viewer }), /No authorized/);
  await jumpToPanel({ rexBin, endpoint: 'workstation', isLocal: false, panel: target, viewer });
  const [identity, jump, minimize] = await calls();
  assert.equal(identity.includes('-S'), false);
  assert.equal(jump[jump.indexOf('-S') + 1], 'workstation');
  assert.equal(jump.includes(target.host_id), false);
  assert.equal(script(jump).includes(target.block_id), false);
  assert.deepEqual(luaArgs(jump), { session_id: target.session_id, block_id: target.block_id, client_id: 'client:studio', client_label: 'studio' });
  assert.match(script(jump), /session\.attach/);
  assert.match(script(jump), /session\.focus_block/);
  assert.match(script(jump), /client\.perform.*session\.select/);
  assert.match(script(jump), /locate\(view\(a\.session_id\), a\.block_id\)/);
  assert.equal(minimize.includes('-S'), false);
  assert.deepEqual(luaArgs(minimize), { ...viewer, minimize: true });
  assert.match(script(minimize), /session\.set_layer_state/);
  assert.match(script(minimize), /layer\.kind == "floating"/);
  assert.match(script(minimize), /target\.resolve/);
  await fleetControl({ rexBin, mode: 'window', viewer });
  const control = (await calls()).at(-1);
  assert.deepEqual(control.slice(3), ['do', '--json', 'fleet_control', 'mode=window', 'client_id=client:studio', '-s', viewer.session_id, '-b', viewer.block_id]);
  await fleetControl({ rexBin, mode: 'return', viewer: { block_id: viewer.block_id } });
  assert.deepEqual((await calls()).at(-1).slice(3), ['do', '--json', 'fleet_control', 'mode=return', 'client_id=client:studio', '-b', viewer.block_id]);
});

test('Vectl Lua checks live workspace, creates one background split and reconciles pending by identity', async (t) => {
  const { rexBin, mode, calls } = await fakeRex(t);
  const pendingByTarget = new Map();
  const target = panel('a', { cwd: '/workspace/quote"' });
  const config = { rexBin, endpoint: 'local', isLocal: true, panel: target, pendingByTarget };
  const opening = openOrFocusVectlTop(config);
  assert.deepEqual(await openOrFocusVectlTop(config), { pending: true });
  assert.equal((await opening).block_id, 'block:new');
  assert.deepEqual(await openOrFocusVectlTop(config), { pending: true });
  const [create] = await calls();
  assert.equal((await calls()).length, 1);
  assert.match(script(create), /\.process/);
  assert.match(script(create), /fg\.cwd == a\.cwd/);
  assert.match(script(create), /session\.new_split.*anchor_id = a\.block_id/);
  assert.match(script(create), /focus = false.*idempotency_key/);
  assert.match(script(create), /command = \{"uvx", "vectl", "top"\}/);
  assert.equal(luaArgs(create).cwd, target.cwd);
  const companion = { block_id: 'block:new', cwd: target.cwd, kind: 'vectl-top' };
  const observed = { ...target, companions: [companion] };
  reconcilePendingSplits(pendingByTarget, [{ ...observed, stale: true }, { ...observed, host_id: 'workstation' }]);
  assert.equal(pendingByTarget.size, 1);
  reconcilePendingSplits(pendingByTarget, [observed]);
  assert.equal(pendingByTarget.size, 0);
  await writeFile(mode, 'existing');
  assert.equal((await openOrFocusVectlTop({ ...config, panels: [observed] })).existing, true);
  const [, existing, jump] = await calls();
  assert.deepEqual(luaArgs(existing).known, { 'block:new': true });
  assert.equal(luaArgs(jump).block_id, 'block:new');
  await writeFile(mode, 'new');
  await openOrFocusVectlTop(config);
  reconcilePendingSplits(pendingByTarget, [], Infinity);
  assert.equal(pendingByTarget.size, 0);
});

test('direct viewer prevents idle sleep and requests a poll without restarting the event stream', async (t) => {
  const { rexBin, calls } = await fakeRex(t);
  const rex = createRexCollector({ rexBin, idleMs: 0, pollMs: 60_000, hostSysSampler: { sample() {}, resetBaseline() {} } });
  rex.setConnectedClients(1);
  try {
    await rex.start();
    assert.equal(rex.getHealthMetrics().collector_mode, 'active');
    const seq = rex.getSnapshot().seq;
    await rex.refresh();
    assert.equal(rex.getSnapshot().seq, seq + 1);
  } finally { await rex.stop(); }
  const observed = await calls();
  assert.equal(observed.filter((argv) => argv.includes('events')).length, 1);
  assert.equal(observed.filter((argv) => argv.includes('-e')).length, 2);
});

test('CLI help/version and direct one-shot JSON (no TTY framing)', async (t) => {
  const { rexBin, calls, dir } = await fakeRex(t);
  const serve = createServer((socket) => socket.destroy()).listen(0, '127.0.0.1');
  await once(serve, 'listening');
  t.after(() => new Promise((done) => serve.close(done)));
  const names = join(dir, 'names.json');
  await writeFile(names, JSON.stringify({ 'block:fixture': 'Custom' }));
  const pkgVersion = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version;
  assert.equal((await run(process.execPath, [cli, '--version'])).stdout.trim(), pkgVersion);
  assert.match((await run(process.execPath, [cli, '-h'])).stdout, /Usage: fleet-tui.*\n[\s\S]*--once/);
  const { stdout } = await run(process.execPath, [cli, '--once', '--json', '--names', names, '--rex-bin', rexBin,
    '--cito-db', 'off', '--cito-port', String(serve.address().port)], { timeout: 10_000 });
  const data = JSON.parse(stdout);
  assert.deepEqual(data.hosts.map((host) => host.host_id), ['local', 'host-build-box']);
  assert.equal(data.collector_mode, 'active');
  assert.equal(data.panels[0].callsign, 'Custom');
  assert.equal(data.panels[0].display_state, 'working');
  assert.equal(data.cito.db_status, 'disabled');
  assert.doesNotMatch(stdout, /\x1b/);
  const observed = await calls();
  assert.ok(observed.some((argv) => argv.includes('events')));
  assert.ok(observed.some((argv) => argv.includes('-S') && argv.includes('build box')));
  assert.ok(!observed.some((argv) => argv.includes('ssh://invalid')));
});

test('Kitty sprites, 4-line intent cap, compact usage, repo disambiguation, hangar context, and CSI 16t', async () => {
  const { buildKittyPlacePayload, buildKittyTransmitPayload, encodeKittySpriteRgbaZlib, getKittySpriteSpec } =
    await import('../src/tui/kitty.mjs');
  const longIntent = Array.from({ length: 40 }, (_, i) => `Directive segment ${i} with **markdown** and \`code\`.`).join(' ');
  const rich = normalizeFleetSnapshot({
    hosts: [
      { host_id: 'local', reachable: true, complete_inventory: true, sys: { cpu_pct: 17, mem_pct: 70, load1: 2.4, ts: 10 } },
      { host_id: 'remote-a', reachable: true, complete_inventory: true, sys: { cpu_pct: 42, mem_pct: 55, load1: 4.1, ts: 10 } },
    ],
    generated_at_ms: 10,
    panels: [
      panel('dup-1', { repo_name: 'agent', window_label: 'Harness', age_sec: 48, meta: { persona: 'forgemaster', ctx: 25, cache: 93, cost: 642.52 },
        detail: { intent: longIntent, usage: { turns: 3836, in_tok: 175955101, out_tok: 4940567, cache_tok: 2300000000, ctx_tok: 250000, win_tok: 1000000 },
          tools: [{ name: 'edit', summary: 'render.mjs', ms: 180 }] } }),
      panel('dup-2', { repo_name: 'agent', window_label: 'RexDashboard', age_sec: 120, meta: { persona: 'forgemaster', ctx: 18 } }),
      panel('hangar-1', { host_id: 'remote-a', repo_name: 'cito', state: 'idle', age_sec: 3600, meta: { persona: 'vectl-orchestrator', ctx: 29 } }),
    ],
  });
  rich.shells = [{ host_id: 'local', block_id: 'sh-1', panel_key: '["local","sh-1"]', repo_name: 'agent', window_label: 'zsh', kind: 'shell', state: 'idle', effective_state: 'idle', display_state: 'idle', companions: [] }];

  const ui = { ...selectPanel(createInitialUiState(), rich.panels[0]), shells: true, tick: 1 };
  const frame = renderCockpit(rich, ui, { cols: 140, rows: 32 }, '', { useKitty: true });
  const text = plain(frame);
  assert.match(text, /agent\/Harness/);
  assert.match(text, /agent\/RexDashboard/);
  assert.match(text, /\$642\.52/);
  assert.match(text, /In 176M/);
  assert.match(text, /Out 4\.94M/);
  assert.match(text, /RECENT TOOL TRAIL/);
  assert.match(text, /GIT & USAGE/);
  assert.match(text, /cito.*remote-a/);
  assert.match(text, /STANDALONE SHELLS/);
  assert.equal(frame.kittyPlacements.length, 2);
  const spec0 = getKittySpriteSpec(rich.panels[0], 0);
  const spec1 = getKittySpriteSpec(rich.panels[0], 1);
  assert.notEqual(spec0.frameIdx, spec1.frameIdx);
  const enc = encodeKittySpriteRgbaZlib(spec0.grid, 7, 10, 20);
  assert.match(buildKittyTransmitPayload(100, enc), /^\x1b_Gi=100,a=t,f=32,o=z/);
  assert.match(buildKittyPlacePayload(100, 4, 1, 12, 5), /^\x1b\[4;1H\x1b_Ga=p,i=100,c=12,r=5,C=1,q=2\x1b\\$/);
  const parsed = parseStdinEvents('\x1b[6;20;10tj');
  assert.deepEqual(parsed.events, [{ type: 'cell_size', cellW: 10, cellH: 20 }, { type: 'key', key: 'j' }]);
});

test('dual-column layout keeps continuous divider, column-scoped docks, 1-row footer, and zero orphan headers', () => {
  const frame = renderCockpit(snapshot, selectPanel(createInitialUiState(), snapshot.panels[0]), { cols: 140, rows: 34 });
  const rows = frame.lines.map(stripVTControlCharacters);
  assert.equal(rows.length, 34);
  // Continuous vertical divider at exact display column splitCol - 1 on every single row.
  for (const row of rows) {
    const idx = row.indexOf('│');
    assert.ok(idx > 0);
    assert.equal(visibleWidth(row.slice(0, idx)), frame.layout.splitCol - 1);
  }
  const left = rows.map((r) => r.slice(0, r.indexOf('│'))).join('\n');
  const right = rows.map((r) => r.slice(r.indexOf('│') + 1)).join('\n');
  assert.match(left, /── Host Telemetry/);
  assert.doesNotMatch(right, /── Host Telemetry/);
  assert.match(right, /── ◈ Cito · 1 unread · 1 route.*\[c:Expand\]/);
  assert.match(right, /Local\s+Remote/);
  assert.doesNotMatch(left, /── ◈ Cito/);
  // Never leave an orphan group heading immediately above Host Telemetry.
  const leftLines = rows.map((r) => r.slice(0, r.indexOf('│')).trimEnd());
  const hostIdx = leftLines.findIndex((line) => line.includes('── Host Telemetry'));
  assert.ok(hostIdx > 0);
  assert.doesNotMatch(leftLines[hostIdx - 1], /^── /);
});
