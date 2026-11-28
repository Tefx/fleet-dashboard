import assert from 'node:assert/strict';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createHostSysSampler } from '../src/collectors/host-sys.mjs';
import { createRexCollector, parseHostsSpec, validateHostSpec } from '../src/collectors/rex-collector.mjs';

const scopedEnv = ['REX_SESSION', 'REX_WINDOW', 'REX_BLOCK', 'REX_SERVER', 'REX_CLIENT'];
const status = (state, sys) => [{ app: 'pi', state, updated_at: '2026-01-01T00:00:00Z' },
  { id: 'pi/meta', app: 'pi', msg: JSON.stringify({ v: 1, persona: 'engineer', sys }) }];
const row = (state, extra = {}) => ({ session_label: 'work', block_label: 'shell',
  program_status_ok: true, process_ok: true, records: status(state), ...extra });
const frame = (panels, complete_inventory = true) => ({ complete_inventory, panels });
const focus = { type: 'session_event', payload: { event: { type: 'active_window_changed' } } };
const processChange = { type: 'session_event', payload: { event: { type: 'block_event', payload: {
  creator_name: 'com.superlogical.terminal', name: 'process_changed' } } } };

async function mockRex(t) {
  const root = await mkdtemp(join(tmpdir(), 'fleet-rex-test-'));
  const exe = join(root, 'rex');
  const ledger = join(root, 'ledger');
  const fixture = join(root, 'fixture.json');
  const feed = join(root, 'events.json');
  const env = { ...process.env, LEDGER: ledger, FIXTURE: fixture, FEED: feed, KEEP: 'keep',
    ...Object.fromEntries(scopedEnv.map((key) => [key, 'must-not-pass'])) };
  await writeFile(ledger, '');
  await writeFile(feed, '[]');
  await writeFile(fixture, JSON.stringify(frame({ shell: row('working') })));
  await writeFile(exe, `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const kind = args.includes('events') ? 'events' : 'poll';
function log(tag, rest={}) {
  fs.appendFileSync(process.env.LEDGER, JSON.stringify({kind, tag, pid:process.pid, ...rest})+'\\n');
}
if (kind === 'events') {
  fs.watchFile(process.env.FEED, { interval: 10 }, () => {
    let events;
    try { events = JSON.parse(fs.readFileSync(process.env.FEED, 'utf8')); } catch { return; }
    log('emit', { count: events.length });
    process.stdout.write(events.map((event) => JSON.stringify(event)+'\\n').join(''));
  });
  process.on('SIGTERM', () => { log('term'); process.exit(0); });
} else {
  const data = JSON.parse(fs.readFileSync(process.env.FIXTURE, 'utf8'));
  if (data.hang) {
    process.on('SIGTERM', () => log('term'));
    setInterval(() => {}, 1_000);
  } else if (data.oneLocalSucceeds) {
    // Local aliases have identical CLI args. Whichever poll claims the fixture
    // succeeds; its sibling waits until the test has observed a pending sample.
    try {
      fs.closeSync(fs.openSync(process.env.FIXTURE + '.claim', 'wx'));
      process.stdout.write(JSON.stringify(data));
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const gate = process.env.FIXTURE + '.release';
      const failWhenReleased = () => {
        if (!fs.existsSync(gate)) return;
        fs.unwatchFile(gate, failWhenReleased);
        process.exitCode = 1;
      };
      fs.watchFile(gate, { interval: 10 }, failWhenReleased);
      failWhenReleased();
    }
  } else {
    setTimeout(() => process.stdout.write(JSON.stringify(data)), data.delay ?? 0);
  }
}
const evalAt = args.indexOf('-e');
log('start', { args: args.slice(0, evalAt === -1 ? args.length : evalAt + 1),
  lua: evalAt === -1 ? undefined : args[evalAt + 1],
  scoped: ${JSON.stringify(scopedEnv)}.filter((key) => key in process.env), preserve: process.env.KEEP });
`, { mode: 0o700 });
  const read = async () => (await readFile(ledger, 'utf8')).split('\n').filter(Boolean).map(JSON.parse);
  const collectors = [];
  t.after(async () => {
    try {
      await Promise.all(collectors.map((c) => c.stop()));
      for (const { pid, tag } of await read()) {
        if (tag === 'start') assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
      }
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  return { read, async feed(events) {
    const next = `${feed}.next`;
    await writeFile(next, JSON.stringify(events));
    await rename(next, feed);
  },
    releaseFailedPoll: () => writeFile(`${fixture}.release`, ''),
    set: (data) => writeFile(fixture, JSON.stringify(data)), make(options) {
      const collector = createRexCollector({ rexBin: exe, env, pollMs: 60_000,
        hostSysSampler: { sample: (ts) => ({ ts, cpu_pct: 25, mem_pct: 40 }), resetBaseline() {} }, ...options });
      collectors.push(collector);
      return collector;
    } };
}

async function until(observe) {
  const end = performance.now() + 2_500;
  do {
    const result = await observe();
    if (result) return result;
    await delay(8);
  } while (performance.now() < end);
  assert.fail('Timed out waiting for mock observation');
}

function nextSnapshot(collector, match) {
  return until(() => {
    const snapshot = collector.getSnapshot();
    return match(snapshot) && snapshot;
  });
}

async function refresh(mock, collector, data) {
  const { seq } = collector.getSnapshot();
  await mock.set(data);
  await mock.feed([processChange]);
  return nextSnapshot(collector, (s) => s.seq > seq);
}

test('Rex hosts accept explicit passive endpoints and labels; reject implicit remote starts', () => {
  assert.deepEqual(parseHostsSpec(), [{ host_id: 'local', endpoint: 'local' }]);
  assert.deepEqual(parseHostsSpec('desk=unix:///run/user/rex.sock,remote=https://rex.example.com:443,lab=buildbox'), [
    { host_id: 'desk', endpoint: 'unix:///run/user/rex.sock' },
    { host_id: 'remote', endpoint: 'https://rex.example.com:443' }, { host_id: 'lab', endpoint: 'buildbox' },
  ]);
  for (const endpoint of ['ssh://alice@workstation', 'http://rex.example.com', 'workstation:2222',
    '-S', 'unix://host/run/rex', 'https:///rex.example.com', 'https://alice@rex.example.com', 'https://x/#token', '']) {
    assert.equal(validateHostSpec(endpoint), false, endpoint);
    assert.throws(() => parseHostsSpec(`desk=${endpoint}`), /Invalid/);
  }
  assert.equal(validateHostSpec('Build Box'), true);
  assert.throws(() => parseHostsSpec('desk=local,desk=buildbox'), /duplicate/);
  assert.throws(() => createRexCollector({ hosts: [{ host_id: 'desk', endpoint: 'local,other=buildbox' }] }), /Invalid/);
});

test('Rex panels derive repo and window data and claim only matching companions in their own window', async (t) => {
  const mock = await mockRex(t);
  const fleet = { session_id: 'work', window_id: 'fleet', window_index: 2, window_label: 'Work area' };
  const solo = { ...fleet, window_id: 'solo', window_index: 3, window_label: 'Scratch' };
  const repo = '/home/alice/projects/service/';
  const otherRepo = '/home/alice/projects/web';
  const companion = (window, extra = {}) => row('idle', { ...window, records: [], ...extra });
  await mock.set(frame({
    // Companion candidates can arrive before their owners.
    plan: companion(fleet, { foreground: { script_name: 'vectl', cwd: repo } }),
    titled: companion(fleet, { title: 'vectl top — web', foreground: { cwd: otherRepo } }),
    shell: companion(fleet, { foreground: { name: 'bash', cwd: repo } }),
    otherWindow: companion({ ...fleet, window_id: 'another-window', window_index: 4 }, { foreground: { cwd: repo } }),
    otherSession: companion({ ...fleet, session_id: 'other' }, { foreground: { cwd: repo } }),
    unmatched: companion(fleet, { foreground: { cwd: '/home/alice' } }),
    ambiguous: companion(fleet),
    hud: companion(fleet, { block_label: 'rex-pi-hud-stage', foreground: { cwd: repo } }),
    silentPi: companion(fleet, { foreground: { argv0: 'pi', cwd: repo } }),
    primary: row('working', { ...fleet, pi_ancestor: { cwd: repo, pid: 101, script_name: 'pi' },
      foreground: { cwd: '/tmp', pid: 102 } }),
    peer: row('idle', { ...fleet, foreground: { cwd: otherRepo, pid: 103 } }),
    scratch: row('idle', { ...solo, foreground: { argv0: 'pi', pid: 104 }, pi_ancestor: { cwd: repo } }),
    soloShell: companion(solo, { block_label: 'Terminal', records: {} }),
    noCwdPlan: companion(solo, { title: 'vectl top' }),
  }));
  const collector = mock.make();
  await collector.start();
  const { panels } = collector.getSnapshot();
  assert.deepEqual(panels.map(({ block_id, cwd, repo_name, window_index, pid }) =>
    ({ block_id, cwd, repo_name, window_index, pid })), [
    { block_id: 'primary', cwd: repo, repo_name: 'service', window_index: 2, pid: 101 },
    { block_id: 'peer', cwd: otherRepo, repo_name: 'web', window_index: 2, pid: 103 },
    { block_id: 'scratch', cwd: '', repo_name: 'Scratch', window_index: 3, pid: 104 },
  ]);
  assert.deepEqual(panels.map(({ companions }) => companions), [
    [{ block_id: 'plan', cwd: repo, kind: 'vectl-top', label: 'vectl top' },
      { block_id: 'shell', cwd: repo, kind: 'shell', label: 'bash' }],
    [{ block_id: 'titled', cwd: otherRepo, kind: 'vectl-top', label: 'vectl top' }],
    [{ block_id: 'soloShell', cwd: '', kind: 'shell', label: 'Terminal' }],
  ]);
});

test('Rex process transport strips scope; HUD exclusion and partial polls preserve prior panels and transitions', async (t) => {
  const mock = await mockRex(t);
  const window = { session_id: 'work', window_id: 'main', window_index: 2 };
  const cwd = '/home/alice/service';
  const original = frame({ shell: row('working', { ...window, foreground: { cwd } }), second: row('idle'),
    companion: row('idle', { ...window, records: [], foreground: { cwd, name: 'bash' } }),
    hud: row('working', { session_label: '🐾 Fleet' }),
    mobile: row('working', { session_label: '🐾 Fleet · Mobile alice' }),
    helper: row('working', { block_label: 'rex-pi-hud-work' }) });
  await mock.set(original);
  const collector = mock.make({ hosts: parseHostsSpec('work=https://rex.example.com'), statusMs: 25 });
  await collector.start();
  const first = collector.getSnapshot();
  assert.deepEqual(first.panels.map((p) => p.block_id), ['shell', 'second']);
  assert.equal(first.stale, false);
  const stream = await until(async () => (await mock.read()).find(({ kind, tag }) => kind === 'events' && tag === 'start'));
  const poll = (await mock.read()).find(({ kind, tag }) => kind === 'poll' && tag === 'start');
  assert.deepEqual(poll.args, ['--autostart=false', '-S', 'https://rex.example.com', '--timeout', '4s', 'do', '--json', '-e']);
  assert.deepEqual(stream.args, ['--autostart=false', '-S', 'https://rex.example.com', 'events', '--all', '--json']);
  for (const call of [poll, stream]) {
    assert.deepEqual(call.scoped, []);
    assert.equal(call.preserve, 'keep');
  }

  for (const [program_status_ok, process_ok] of [[false, true], [true, false]]) {
    const seq = collector.getSnapshot().seq;
    await mock.set(frame({ shell: row('error', { ...window, window_index: 4, foreground: { cwd: '/tmp' },
      program_status_ok, process_ok }) }));
    await mock.feed([processChange]);
    const partial = await nextSnapshot(collector, (s) => s.seq > seq);
    assert.equal(partial.stale, true);
    assert.equal(partial.summary.complete_inventory, false);
    assert.deepEqual(partial.panels.map((p) => [p.block_id, p.state, p.stale]),
      [['shell', 'working', true], ['second', 'idle', true]]);
    const [retained] = partial.panels;
    assert.deepEqual([retained.program_status_ok, retained.process_ok], [program_status_ok, process_ok]);
    assert.deepEqual([retained.cwd, retained.repo_name, retained.window_index, retained.companions],
      [cwd, 'service', 4, [{ block_id: 'companion', kind: 'shell', label: 'bash', cwd, stale: true }]]);
    assert.deepEqual(partial.events, first.events);
  }
  const seq = collector.getSnapshot().seq;
  await mock.set(frame({ shell: row('blocked') }));
  await mock.feed([processChange]);
  const recovered = await nextSnapshot(collector, (s) => s.seq > seq);
  assert.equal(recovered.stale, false);
  assert.deepEqual(recovered.events.slice(-2).map(({ from, to }) => [from, to]), [['working', 'blocked'], ['idle', null]]);
});

test('Rex retains unconfirmed companions without marking clean owners or unrelated windows stale', async (t) => {
  const mock = await mockRex(t);
  const main = { session_id: 'work', window_id: 'main', foreground: { cwd: '/home/alice/service' } };
  const other = { ...main, session_id: 'other' };
  const companion = row('idle', { ...main, records: [] });
  const stable = row('idle', { ...other, records: [] });
  const owners = { agent: row('working', main), peer: row('idle', other) };
  const full = frame({ ...owners, companion, stable });
  const expected = { block_id: 'companion', cwd: main.foreground.cwd, kind: 'shell', label: 'shell' };
  const collector = mock.make({ statusMs: 10 });
  await mock.set(full);
  await collector.start();
  const first = collector.getSnapshot();
  assert.deepEqual(first.panels.map((panel) => panel.companions), [[expected], [{ ...expected, block_id: 'stable' }]]);
  await until(async () => (await mock.read()).some(({ kind, tag }) => kind === 'events' && tag === 'start'));

  const poll = (data) => refresh(mock, collector, data);
  for (const input of ['program_status_ok', 'process_ok']) {
    const failedCompanion = { ...companion, [input]: false };
    const partial = await poll(frame({ ...owners, companion: failedCompanion }));
    const [agent, peer] = partial.panels;
    assert.equal(partial.summary.complete_inventory, false, input);
    assert.equal(agent.stale, false, input);
    assert.deepEqual(agent.companions, [{ ...expected, stale: true }], input);
    assert.equal(peer.stale, false, input);
    assert.deepEqual(peer.companions, [], input);

    const moved = await poll(frame({ ...owners, agent: row('working', other), companion: failedCompanion,
      stable: { ...stable, [input]: false } }));
    assert.equal(moved.panels[0].session_id, other.session_id, input);
    assert.equal(moved.panels[0].stale, false, input);
    assert.deepEqual(moved.panels[0].companions, [], input);
    await poll(full);
  }

  const unknown = await poll(frame({ ...owners, companion, unknown: row('idle', { process_ok: false }) }));
  assert.equal(unknown.summary.complete_inventory, false);
  assert.deepEqual(unknown.panels[0].companions, [expected]);
  assert.deepEqual(unknown.panels[1].companions, [{ ...expected, block_id: 'stable', stale: true }]);

  const gap = await poll(frame({ agent: owners.agent }, false));
  assert.equal(gap.summary.complete_inventory, false);
  assert.deepEqual(gap.panels.map((panel) => panel.stale), [false, true]);
  assert.deepEqual(gap.panels.map((panel) => panel.companions), [
    [{ ...expected, stale: true }], [{ ...expected, block_id: 'stable', stale: true }],
  ]);

  const complete = await poll(frame(owners));
  assert.equal(complete.summary.complete_inventory, true);
  assert.deepEqual(complete.panels.map((panel) => panel.companions), [[], []]);
});

test('failed Rex rows use current window membership for both owners and companions', async (t) => {
  const mock = await mockRex(t);
  const cwd = '/home/alice/service';
  const a = { session_id: 'work', window_id: 'a', window_label: 'Original', window_index: 2, focused: true };
  const b = { session_id: 'work', window_id: 'b' };
  const failed = { program_status_ok: false, process_ok: false };
  const agent = row('working', { ...a, foreground: { cwd, pid: 101 } });
  const companion = row('idle', { ...a, records: [], foreground: { cwd } });
  const full = frame({ agent, companion });
  await mock.set(full);
  const collector = mock.make({ statusMs: 10 });
  await collector.start();
  assert.deepEqual(collector.getSnapshot().panels[0].companions.map((c) => c.block_id), ['companion']);
  await until(async () => (await mock.read()).some(({ kind, tag }) => kind === 'events' && tag === 'start'));

  for (const completeInventory of [true, false]) {
    const partial = await refresh(mock, collector, frame({ agent, companion: { ...companion, ...b, ...failed },
      anotherFailure: row('idle', { ...a, ...failed }) }, completeInventory));
    assert.equal(partial.summary.complete_inventory, false);
    assert.deepEqual(partial.panels.map((p) => [p.block_id, p.window_id, p.stale, p.companions]), [['agent', 'a', false, []]]);
    await refresh(mock, collector, full);
  }

  const movedAgent = row('error', { ...b, ...failed, foreground: { cwd: '/tmp', pid: 202 } });
  const moved = await refresh(mock, collector, frame({ agent: movedAgent, companion }));
  const [owner] = moved.panels;
  assert.deepEqual([owner.window_id, owner.window_label, owner.window_index, owner.focused], ['b', undefined, null, false]);
  assert.deepEqual([owner.cwd, owner.repo_name, owner.pid, owner.state, owner.stale], [cwd, 'service', 101, 'working', true]);
  assert.deepEqual(owner.companions, []);

  // Give the moved owner the same cwd and enumerate it first. It neither
  // shadows the live owner nor carries its previously attached shell across.
  await refresh(mock, collector, full);
  const matched = await refresh(mock, collector, frame({ agent: movedAgent,
    live: row('idle', { ...b, foreground: { cwd } }), companion: { ...companion, ...b } }));
  assert.deepEqual(matched.panels.map((p) => [p.block_id, p.stale, p.companions.map((c) => c.block_id)]),
    [['agent', true, []], ['live', false, ['companion']]]);

  await refresh(mock, collector, full);
  const inPlaceFailure = { agent: { ...agent, ...failed }, companion };
  const kept = await refresh(mock, collector, frame(inPlaceFailure));
  assert.deepEqual(kept.panels[0].companions, [{ block_id: 'companion', cwd, kind: 'shell', label: 'shell' }]);
  const preferred = await refresh(mock, collector, frame({ ...inPlaceFailure, live: row('idle', { ...a, foreground: { cwd } }) }));
  assert.deepEqual(preferred.panels.map((p) => [p.block_id, p.companions.map((c) => c.block_id)]),
    [['agent', []], ['live', ['companion']]]);
});

test('partial Rex polls emit confirmed agent exits and do not replay HUD rows', async (t) => {
  const mock = await mockRex(t);
  const layout = { session_id: 'work', window_id: 'main', foreground: { cwd: '/home/alice/service' } };
  const owner = row('working', layout);
  const exits = row('working', layout);
  const hudOwner = row('idle', { ...layout, session_id: 'dock', foreground: { cwd: '/home/alice/hud' } });
  const hudCompanion = row('idle', { ...layout, records: [] });
  await mock.set(frame({ owner, exits, hudOwner, dockPeer: hudOwner, moved: hudOwner, hudCompanion }));
  const collector = mock.make({ statusMs: 10 });
  await collector.start();
  const first = collector.getSnapshot();
  assert.deepEqual(first.panels.map((p) => p.block_id), ['owner', 'exits', 'hudOwner', 'dockPeer', 'moved']);
  assert.deepEqual(first.panels[0].companions.map((c) => c.block_id), ['hudCompanion']);
  await until(async () => (await mock.read()).some(({ kind, tag }) => kind === 'events' && tag === 'start'));

  const partial = await refresh(mock, collector, frame({ owner, exits: { ...exits, records: [] },
    moved: { ...hudOwner, session_id: 'new-work', process_ok: false },
    hudOwner: { ...hudOwner, session_label: '🐾 Fleet' },
    hudCompanion: { ...hudCompanion, block_label: 'rex-pi-hud-service' } }, false));
  assert.equal(partial.summary.complete_inventory, false);
  assert.deepEqual(partial.panels.map((p) => [p.block_id, p.session_id, p.stale]),
    [['owner', 'work', false], ['moved', 'new-work', true]]);
  assert.deepEqual(partial.panels[0].companions, [{ block_id: 'exits', cwd: layout.foreground.cwd, kind: 'shell', label: 'shell' }]);
  assert.deepEqual(partial.events.slice(first.events.length).map(({ kind, panel_key, from, to }) => [kind, panel_key, from, to]),
    first.panels.slice(1, 4).map(({ panel_key, state }) => ['left', panel_key, state, null]));
});

test('Lua HUD exclusions settle omitted blocks and sessions without treating unknown inventory as empty', async (t) => {
  const mock = await mockRex(t);
  const cwd = '/home/alice/service';
  const main = { session_id: 'work', window_id: 'main', foreground: { cwd } };
  const unknown = { ...main, session_id: 'unknown' };
  const owner = row('working', main);
  const original = frame({ owner,
    sessionOwner: row('working', { ...main, session_id: 'dock' }),
    blockOwner: row('working', { ...main, window_id: 'side' }),
    hudCompanion: row('idle', { ...main, records: [] }),
    unknownOwner: row('idle', unknown),
    unknownCompanion: row('idle', { ...unknown, records: [] }),
  });
  await mock.set({ ...original, excluded_sessions: {}, excluded_blocks: [] });
  const collector = mock.make({ statusMs: 10 });
  await collector.start();
  const first = collector.getSnapshot();
  assert.equal(first.summary.complete_inventory, true);
  assert.deepEqual(first.panels.map((p) => [p.block_id, p.companions.map((c) => c.block_id)]), [
    ['owner', ['hudCompanion']], ['sessionOwner', []], ['blockOwner', []], ['unknownOwner', ['unknownCompanion']],
  ]);
  await until(async () => (await mock.read()).some(({ kind, tag }) => kind === 'events' && tag === 'start'));

  // A missing attach (unknown inventory) and an unrelated failed terminal RPC
  // are not evidence of exclusion. Only the reported IDs are confirmed absent.
  for (const [excluded_sessions, excluded_blocks] of [
    [{ dock: true, unknown: false }, { blockOwner: true, hudCompanion: true, unknownCompanion: 1 }],
    [['dock', null, ''], ['blockOwner', 'hudCompanion', 1, '']],
  ]) {
    const before = collector.getSnapshot();
    const partial = await refresh(mock, collector, {
      ...frame({ owner, failed: row('idle', { session_id: 'work', window_id: 'other', process_ok: false }) }, false),
      excluded_sessions, excluded_blocks,
    });
    assert.equal(partial.summary.complete_inventory, false);
    assert.equal(partial.summary.hosts_reachable, 1);
    assert.deepEqual(partial.panels.map((p) => [p.block_id, p.stale, p.companions]), [
      ['owner', false, []],
      ['unknownOwner', true, [{ block_id: 'unknownCompanion', cwd, kind: 'shell', label: 'shell', stale: true }]],
    ]);
    assert.deepEqual(partial.events.slice(before.events.length).map(({ kind, panel_key, from, to }) => [kind, panel_key, from, to]),
      ['sessionOwner', 'blockOwner'].map((id) => ['left', first.panels.find((p) => p.block_id === id).panel_key, 'working', null]));
    await refresh(mock, collector, original);
  }

  for (const metadata of [{ excluded_sessions: null }, { excluded_blocks: 'blockOwner' }]) {
    const before = collector.getSnapshot();
    const rejected = await refresh(mock, collector, { ...frame({}), ...metadata });
    assert.equal(rejected.summary.hosts_reachable, 0);
    assert.deepEqual(rejected.events, before.events);
    assert.deepEqual(rejected.panels.map((p) => [p.block_id, p.stale]), before.panels.map((p) => [p.block_id, true]));
  }

  // Inspect the exact -e argument. The mock returns wire fixtures rather than executing Lua.
  const { lua } = (await mock.read()).find(({ kind, tag }) => kind === 'poll' && tag === 'start');
  assert.match(lua, /local out = \{[^\n]*excluded_sessions = \{\}[^\n]*excluded_blocks = \{\}/);
  assert.match(lua, /local mobile = "🐾 Fleet · Mobile "/);
  const sessionArm = lua.match(/if label == "🐾 Fleet" or string\.sub\(label, 1, #mobile\) == mobile then([\s\S]*?)\belse\s+local att = observe\("session\.attach"/)?.[1];
  const blockArm = lua.match(/if block\.creator_name == terminal and string\.sub\(block\.label or "", 1, #"rex-pi-hud"\) == "rex-pi-hud" then([\s\S]*?)\belseif block\.creator_name == terminal then/)?.[1];
  assert.match(sessionArm, /out\.excluded_sessions\[session\.session_id\] = true/);
  assert.match(blockArm, /out\.excluded_blocks\[block\.block_id\] = true/);
  assert.doesNotMatch(sessionArm + blockArm, /\b(?:observe|rex\.call)\s*\(/);
  for (const rpc of ['session.attach', '.program_status', '.process', '.title']) {
    const afterExclusion = lua.indexOf(rpc) > lua.indexOf(rpc === 'session.attach' ? sessionArm : blockArm);
    assert.ok(afterExclusion, `${rpc} follows its HUD exclusion branch`);
  }
});

test('default 100ms focus and 220ms process debounce coalesce event bursts', async (t) => {
  const mock = await mockRex(t);
  const collector = mock.make();
  // Observe the requested delays at the timer boundary, not in child startup
  // timestamps. Real timers, event pipes, polls and cancellations still run.
  const scheduled = [];
  const schedule = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (callback, ms, ...args) => {
    if (ms < 1_000) scheduled.push(ms);
    return schedule(callback, ms, ...args);
  });
  await collector.start();
  await until(async () => (await mock.read()).some(({ kind, tag }) => kind === 'events' && tag === 'start'));
  const polls = async () => (await mock.read()).filter(({ kind, tag }) => kind === 'poll' && tag === 'start');
  for (const [index, event, debounce] of [[0, focus, 100], [1, processChange, 220]]) {
    const prev = collector.getSnapshot().seq;
    scheduled.length = 0;
    await mock.feed([event, event, event]);
    await nextSnapshot(collector, (s) => s.seq > prev);
    assert.deepEqual([...new Set(scheduled)], [debounce]);
    // All burst timers precede the snapshot and this guard; allow any duplicate
    // refresh to surface before admitting the next burst.
    await delay(debounce);
    assert.equal((await polls()).length, index + 2);
  }
  assert.deepEqual((await mock.read()).filter(({ tag }) => tag === 'emit').map(({ count }) => count), [3, 3]);
});

test('a pending event debounce cannot suppress the periodic inventory refresh', async (t) => {
  const mock = await mockRex(t);
  const collector = mock.make({ pollMs: 300, statusMs: 5_000 });
  await collector.start();
  await until(async () => (await mock.read()).some(({ kind, tag }) => kind === 'events' && tag === 'start'));
  await mock.set(frame({ shell: row('blocked') }));
  await mock.feed([processChange]);
  await until(async () => (await mock.read()).some(({ tag }) => tag === 'emit'));
  await nextSnapshot(collector, (s) => s.panels[0]?.state === 'blocked');
});

test('default hard deadline kills a SIGTERM-resistant poll and preserves a valid offline gap', { timeout: 8_000 }, async (t) => {
  const mock = await mockRex(t);
  await mock.set({ hang: true });
  const collector = mock.make();
  const start = performance.now();
  await collector.start();
  const elapsed = performance.now() - start;
  assert.ok(elapsed >= 4_850 && elapsed < 6_500, `hard deadline ${elapsed}ms`);
  const log = await mock.read();
  const poll = log.find(({ kind, tag }) => kind === 'poll' && tag === 'start');
  assert.ok(log.some(({ pid, tag }) => pid === poll.pid && tag === 'term'));
  assert.throws(() => process.kill(poll.pid, 0), { code: 'ESRCH' });
  assert.deepEqual(collector.getHealthMetrics(), { collector_mode: 'active', bootstrapping: false, connected_clients: 0,
    hosts_reachable: 0, hosts_total: 1, rex_available: true });
  assert.equal(collector.getSnapshot().hosts[0].history.at(-1), null);
});

test('idle sleep reaps the event stream, records a gap, resets CPU, and wakes single-flight past the wait budget', async (t) => {
  const mock = await mockRex(t);
  let now = 15_050;
  let resets = 0;
  const collector = mock.make({ idleMs: 175, wakeMs: 30, clock: () => now, hostSysSampler: {
    sample: (ts) => ({ ts, cpu_pct: resets ? null : 25, mem_pct: 50 }), resetBaseline() { resets++; },
  } });
  collector.setConnectedClients(1);
  await collector.start();
  assert.equal(collector.getSnapshot().hosts[0].history.at(-1).cpu_pct, 25);
  const stream = await until(async () => (await mock.read()).find(({ kind, tag }) => kind === 'events' && tag === 'start'));
  ++now;
  collector.setConnectedClients(0);
  const sleep = await nextSnapshot(collector, ({ collector_mode }) => collector_mode === 'idle_sleep');
  assert.equal(sleep.hosts[0].history.at(-1), null);
  assert.equal(sleep.stale, true);
  assert.equal(resets, 1);
  await until(async () => (await mock.read()).some(({ tag, pid }) => tag === 'term' && pid === stream.pid));
  await mock.set({ ...frame({ shell: row('done') }), delay: 95 });
  now = 30_000;
  const waking = collector.wake();
  assert.strictEqual(collector.wake(), waking);
  collector.setConnectedClients(1);
  assert.equal((await waking).collector_mode, 'idle_sleep');
  const refreshed = await nextSnapshot(collector, (s) => s.collector_mode === 'active' && s.seq > sleep.seq);
  assert.equal(refreshed.hosts[0].history.at(-2), null);
  assert.deepEqual(refreshed.hosts[0].history.at(-1), { cpu_pct: null, mem_pct: 50, ts: 30_000 });
  assert.equal((await mock.read()).filter(({ kind, tag }) => kind === 'poll' && tag === 'start').length, 2);
});

test('Rex awaits asynchronous local telemetry and keeps collecting when sampling fails', async (t) => {
  const mock = await mockRex(t);
  let now = 15_010;
  let reject = false;
  const calls = [];
  const collector = mock.make({ clock: () => now, statusMs: 10, hostSysSampler: {
    async sampleAsync(ts) {
      calls.push(ts);
      await delay(0);
      if (reject) throw new Error('Telemetry unavailable');
      return { ts, cpu_pct: 62, mem_pct: 45 };
    },
    resetBaseline() {},
  } });
  await collector.start();
  const before = collector.getSnapshot();
  const sample = { ts: now, cpu_pct: 62, mem_pct: 45 };
  assert.deepEqual(calls, [now]);
  assert.deepEqual(before.hosts[0].sys, sample);
  assert.deepEqual(before.hosts[0].history.at(-1), sample);
  await until(async () => (await mock.read()).some(({ kind, tag }) => kind === 'events' && tag === 'start'));

  reject = true;
  now += 20;
  await mock.set(frame({ shell: row('blocked') }));
  await mock.feed([processChange]);
  const after = await nextSnapshot(collector, (s) => s.seq > before.seq);
  assert.deepEqual(calls, [sample.ts, now]);
  assert.equal(after.panels[0].state, 'blocked');
  assert.equal(after.hosts[0].sys, null);

  now += 20;
  await mock.set(frame({ shell: row('idle', { records: status('idle', { eco: true }) }) }));
  await mock.feed([processChange]);
  const eco = await nextSnapshot(collector, (s) => s.seq > after.seq);
  assert.equal(eco.hosts[0].eco, true);
  assert.deepEqual(calls, [sample.ts, now - 20]);
});

test('a failed local alias cannot cancel a sibling sample, but idle and stop reset the shared sampler', async (t) => {
  const mock = await mockRex(t);
  await mock.set({ ...frame({ shell: row('working') }), oneLocalSucceeds: true });
  let now = 14_990;
  const ttlMs = 2_000;
  const probes = [];
  const vmStat = 'Mach Virtual Memory Statistics: (page size of 4096 bytes)\n' +
    'Pages active: 2.\nPages wired down: 1.\nPages occupied by compressor: 1.\n';
  const hostSysSampler = createHostSysSampler({ platform: 'darwin', ttlMs, clock: () => now,
    readCpus: () => [{ times: { user: now, nice: 0, sys: 0, idle: now, irq: 0 } }],
    readLoad: () => [1, 0.5, 0.25], readTotalMemory: () => 8 * 4096,
    readSysctl: () => '1\ntotal = 1024.00M  used = 0.00M  free = 1024.00M',
    readVmStat: (signal) => new Promise((resolve) => { probes.push({ signal, finish: () => resolve(vmStat) }); }),
  });
  const collector = mock.make({ hosts: parseHostsSpec('a=local,b=local'), clock: () => now, idleMs: 20,
    statusMs: 10, hostSysSampler });
  collector.setConnectedClients(1);
  try {
    const activation = collector.start();
    const initial = await until(() => probes[0]);
    const { seq } = collector.getSnapshot();
    await mock.releaseFailedPoll();
    // The failed poll publishes first while the healthy alias awaits vm_stat.
    const partial = await nextSnapshot(collector, (s) => s.seq > seq);
    assert.equal(partial.summary.hosts_reachable, 0);
    assert.equal(initial.signal.aborted, false);
    initial.finish();
    await activation;
    const snapshot = collector.getSnapshot();
    assert.equal(snapshot.summary.hosts_reachable, 1);
    const online = snapshot.hosts.find((host) => host.reachable);
    const offline = snapshot.hosts.find((host) => !host.reachable);
    const point = { ts: now, cpu_pct: null, mem_pct: 50 };
    assert.deepEqual(online.sys, { ...point, mem_used_bytes: 4 * 4096, mem_total_bytes: 8 * 4096,
      load1: 1, load_avg: [1, 0.5, 0.25], cores: 1, pressure: 'normal', swap_gb: 0 });
    assert.deepEqual(online.history.at(-1), point);
    assert.equal(offline.sys, null);
    assert.equal(offline.history.at(-1), null);

    collector.setConnectedClients(0);
    const sleep = await nextSnapshot(collector, (s) => s.collector_mode === 'idle_sleep');
    assert.ok(sleep.hosts.every((host) => host.sys === null && host.history.at(-1) === null));

    await mock.set(frame({ shell: row('working') }));
    now += 10; // Cross the history slot boundary, but remain inside the sampler TTL.
    collector.setConnectedClients(1);
    const wake = collector.start();
    const baseline = await until(() => probes[1]);
    baseline.finish();
    await wake;
    assert.equal(probes.length, 2);
    const woken = collector.getSnapshot();
    assert.equal(woken.summary.hosts_reachable, 2);
    for (const host of woken.hosts) {
      assert.deepEqual(host.sys, { ...online.sys, ts: now });
      assert.deepEqual(host.history.slice(-2), [null, { ...point, ts: now }]);
    }
    await until(async () => (await mock.read()).filter(({ kind, tag }) => kind === 'events' && tag === 'start').length === 4);

    now += ttlMs;
    await mock.feed([processChange]);
    (await until(() => probes[2])).finish();
    const sampled = await nextSnapshot(collector, (s) => s.seq >= woken.seq + 2);
    assert.equal(probes.length, 3);
    assert.ok(sampled.hosts.every((host) => host.sys?.cpu_pct === 50 && host.history.at(-1)?.cpu_pct === 50));

    now += ttlMs;
    await mock.feed([processChange]);
    const pending = await until(() => probes[3]);
    assert.equal(pending.signal.aborted, false);
    const stopped = collector.stop();
    const stoppedSnapshot = collector.getSnapshot();
    assert.equal(pending.signal.aborted, true);
    pending.finish();
    await stopped;
    assert.equal(stoppedSnapshot.collector_mode, 'stopped');
    assert.ok(stoppedSnapshot.hosts.every((host) => host.sys === null && host.history.at(-1) === null));
    assert.strictEqual(collector.getSnapshot(), stoppedSnapshot);
  } finally {
    for (const probe of probes) probe.finish();
  }
});

test('Rex does not commit a pending telemetry poll after stop', async (t) => {
  const mock = await mockRex(t);
  let finish;
  const collector = mock.make({ hostSysSampler: {
    sampleAsync: (ts) => new Promise((resolve) => {
      finish = () => resolve({ ts, cpu_pct: 23, mem_pct: 34 });
    }),
    resetBaseline() {},
  } });
  const activation = collector.start();
  await until(() => finish);
  const stopped = collector.stop();
  const snapshot = collector.getSnapshot();
  finish();
  await Promise.all([activation, stopped]);
  assert.equal(snapshot.collector_mode, 'stopped');
  assert.deepEqual(snapshot.panels, []);
  assert.strictEqual(collector.getSnapshot(), snapshot);
});

test('Rex histories isolate configured hosts, use remote OSC telemetry, and mark eco gaps', async (t) => {
  const mock = await mockRex(t);
  let now = 15_010;
  await mock.set(frame({ shell: row('working', { records: status('working', { ts: now, cpu: 56, ram_pct: 61 }) }) }));
  const collector = mock.make({ hosts: parseHostsSpec('work=local,build=buildbox'), clock: () => now, statusMs: 15 });
  await collector.start();
  const before = collector.getSnapshot();
  assert.deepEqual(before.hosts.map((host) => host.history.at(-1)?.cpu_pct), [25, 56]);
  assert.equal(new Set(before.panels.map((p) => p.panel_key)).size, 2);
  await until(async () => (await mock.read()).filter(({ kind, tag }) => kind === 'events' && tag === 'start').length === 2);
  now += 20;
  await mock.set(frame({ shell: row('idle', { records: status('idle', { eco: true }) }) }));
  await mock.feed([processChange]);
  const after = await nextSnapshot(collector, (s) => s.seq >= before.seq + 2);
  assert.deepEqual(after.hosts.map((host) => host.history.at(-1)), [null, null]);
  assert.deepEqual(after.hosts.map((host) => host.eco), [true, true]);
});

test('Rex maps remote wall-clock samples across sleep and skew without duplicating history', async (t) => {
  const mock = await mockRex(t);
  const epoch = 1_800_000_000_000;
  let now = epoch + 14_990;
  let wallMs = epoch + 65_000;
  const rawTs = wallMs + 10_000;
  const legacy = { ts: rawTs, cpu: 56, ram_pct: 61, ram_used_gb: 9.7, ram_total_gb: 16,
    load1: 1.5, load_avg: [1.5, 1.25, 1], cores: 8, swap_gb: 0.4, pressure: 'warn' };
  const withSys = (sys, state = 'working') => row(state, { records: status(state, sys) });
  await mock.set(frame({ shell: withSys(legacy) }));
  const collector = mock.make({ hosts: parseHostsSpec('build=buildbox'), clock: () => now, wallClock: () => wallMs,
    statusMs: 15 });
  collector.setConnectedClients(1);
  await collector.start();
  const host = () => collector.getSnapshot().hosts[0];
  const first = { ts: now, cpu_pct: 56, mem_pct: 61 };
  const expected = { ...first, mem_used_bytes: 10_415_295_693, mem_total_bytes: 17_179_869_184,
    load1: 1.5, load_avg: [1.5, 1.25, 1], cores: 8, swap_gb: 0.4, pressure: 'warn' };
  assert.deepEqual(host().sys, expected);
  assert.deepEqual(host().history.at(-1), first);
  await until(async () => (await mock.read()).some(({ kind, tag }) => kind === 'events' && tag === 'start'));
  async function poll(panels) {
    const { seq } = collector.getSnapshot();
    await mock.set(frame(panels));
    await mock.feed([processChange]);
    return (await nextSnapshot(collector, (s) => s.seq > seq)).hosts[0];
  }

  now += 20;
  wallMs += 20;
  const repeated = await poll({ shell: withSys(legacy) });
  assert.deepEqual(repeated.sys, expected);
  assert.deepEqual(repeated.history.slice(-2), [first, null]);

  // A newer remote timestamp can map behind the previous point if the wall
  // clock advanced while the monotonic clock barely moved. It still advances.
  wallMs += 12_000;
  const advanced = await poll({ shell: withSys({ ...legacy, ts: rawTs + 1_000,
    cpu_pct: null, mem_pct: 40, mem_used_bytes: 1024, mem_total_bytes: 2560 }) });
  assert.ok(advanced.sys.ts > first.ts && advanced.sys.ts <= now);
  assert.deepEqual(advanced.sys, { ...expected, ts: advanced.sys.ts,
    cpu_pct: null, mem_pct: 40, mem_used_bytes: 1024, mem_total_bytes: 2560 });

  now += 15_000;
  wallMs += 15_000;
  const mono = { ts: now, cpu_pct: 20, mem_pct: 30 };
  assert.deepEqual((await poll({ native: withSys(mono), ahead: withSys({ ...legacy, ts: wallMs + 15_001 }),
    expired: withSys({ ...legacy, ts: wallMs - 45_001 }),
    invalidMemory: withSys({ ...legacy, ts: now + 1, ram_used_gb: 17 }) })).sys, mono);

  const sampledIdle = await poll({ shell: withSys(mono, 'idle') });
  assert.deepEqual(sampledIdle.sys, mono);
  assert.equal(sampledIdle.eco, false);

  // No telemetry while working, or while an idle panel has active subagents,
  // is missing data, not an eco gap. A genuinely idle fleet hides the slot.
  const working = await poll({ shell: withSys({ ...legacy, ts: wallMs + 15_001 }) });
  assert.equal(working.sys, null);
  assert.equal(working.eco, false);
  assert.deepEqual(working.history.at(-1), mono);
  const records = status('idle');
  records[1].msg = JSON.stringify({ v: 1, sub: 1 });
  assert.equal((await poll({ shell: row('idle', { records }) })).eco, false);
  const done = status('done');
  done[0].updated_at = new Date(wallMs).toISOString();
  const idle = await poll({ shell: withSys({ ...legacy, ts: wallMs - 45_001 }, 'idle'), peer: row('done', { records: done }) });
  assert.equal(idle.sys, null);
  assert.equal(idle.eco, true);
  assert.equal(idle.history.at(-1), null);
});
