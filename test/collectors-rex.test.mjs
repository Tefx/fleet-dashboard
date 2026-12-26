import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import configureBridge from '../extensions/rex-status-bridge.mjs';
import { projectCitoForPanels } from '../src/collectors/cito-collector.mjs';
import { createHostSysSampler } from '../src/collectors/host-sys.mjs';
import { createRexCollector, discoverRexServers, parseHostsSpec, validateHostSpec } from '../src/collectors/rex-collector.mjs';

const scopedEnv = ['REX_SESSION', 'REX_WINDOW', 'REX_BLOCK', 'REX_SERVER', 'REX_CLIENT'];
const status = (state, sys) => [{ app: 'pi', state, updated_at: '2026-01-01T00:00:00Z' },
  { id: 'pi/meta', app: 'pi', msg: JSON.stringify({ v: 1, persona: 'engineer', sys }) }];
const row = (state, extra = {}) => ({ session_label: 'work', block_label: 'shell',
  program_status_ok: true, process_ok: true, records: status(state), ...extra });
const frame = (panels, enumeration_complete = true) => ({ enumeration_complete, panels });
const run = promisify(execFile);
async function exited(pid) {
  // Orphans can be zombies until their adopter reaps them. They hold no descriptors.
  try { return /^Z/.test((await run('ps', ['-o', 'stat=', '-p', String(pid)])).stdout.trim()); }
  catch (error) { if (error.code === 1 && !error.stdout.trim()) return true; throw error; }
}
const focus = { type: 'session_event', payload: { event: { type: 'active_window_changed' } } };
const processChange = { type: 'session_event', payload: { event: { type: 'block_event', payload: {
  creator_name: 'com.superlogical.terminal', name: 'process_changed' } } } };

async function mockRex(t, { wrapper = null, inheritPipes = true, orphan = wrapper === 'poll' } = {}) {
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
if (kind === ${JSON.stringify(wrapper)}) {
  const { spawn } = require('node:child_process');
  const descendant = spawn(process.execPath, ['-e', \`
    const fs = require('node:fs');
    function log(tag) {
      fs.appendFileSync(process.env.LEDGER, JSON.stringify({kind: \${JSON.stringify(kind)}, tag, pid: process.pid})+'\\\\n');
    }
    process.on('SIGTERM', () => log('descendant-term'));
    setInterval(() => {}, 1_000);
    log('descendant');
    process.send('ready');
  \`], { stdio: ['ignore', 'ignore', ${JSON.stringify(inheritPipes ? 'inherit' : 'ignore')}, 'ipc'] });
  descendant.once('message', () => {
    descendant.disconnect();
    descendant.unref();
    if (kind === 'poll') fs.writeSync(1, fs.readFileSync(process.env.FIXTURE));
    if (!${orphan}) setInterval(() => {}, 1_000);
  });
} else if (kind === 'events') {
  fs.watchFile(process.env.FEED, { interval: 10 }, () => {
    let events;
    try { events = JSON.parse(fs.readFileSync(process.env.FEED, 'utf8')); } catch { return; }
    log('emit', { count: events.length });
    process.stdout.write(events.map((event) => JSON.stringify(event)+'\\n').join(''));
  });
  process.on('SIGTERM', () => { log('term'); process.exit(0); });
} else {
  const data = JSON.parse(fs.readFileSync(process.env.FIXTURE, 'utf8'));
  function whenReleased(suffix, callback) {
    const gate = process.env.FIXTURE + suffix;
    const check = () => {
      if (!fs.existsSync(gate)) return;
      fs.unwatchFile(gate, check);
      callback();
    };
    fs.watchFile(gate, { interval: 10 }, check);
    check();
  }
  if (data.holdRemote && args.includes('-S')) {
    whenReleased('.remote', () => process.stdout.write(JSON.stringify(data)));
  } else if (data.oneLocalSucceeds) {
    // Local aliases have identical CLI args. Whichever poll claims the fixture
    // succeeds; its sibling waits until the test has observed a pending sample.
    try {
      fs.closeSync(fs.openSync(process.env.FIXTURE + '.claim', 'wx'));
      process.stdout.write(JSON.stringify(data));
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      whenReleased('.release', () => { process.exitCode = 1; });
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
      // If the assertion failed under a teardown regression, first release any inherited pipe.
      for (const { pid, tag } of await read()) {
        if (tag === 'descendant' && !(await exited(pid))) {
          try { process.kill(pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
          await until(() => exited(pid));
        }
      }
      await Promise.all(collectors.map((c) => c.stop()));
      for (const { pid, tag } of await read()) {
        if (tag === 'start') assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
      }
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  return { root, read, async feed(events) {
    const next = `${feed}.next`;
    await writeFile(next, JSON.stringify(events));
    await rename(next, feed);
  },
    releaseFailedPoll: () => writeFile(`${fixture}.release`, ''),
    releaseRemotePoll: () => writeFile(`${fixture}.remote`, ''),
    set: (data) => writeFile(fixture, JSON.stringify(data)), make(options) {
      const collector = createRexCollector({ rexBin: exe, env, pollMs: 60_000,
        hostSysSampler: { sample: (ts) => ({ ts, cpu_pct: 25, mem_pct: 40 }), resetBaseline() {} }, ...options });
      collectors.push(collector);
      return collector;
    } };
}

async function until(observe) {
  const end = performance.now() + 5_000;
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

test('Rex discovery is passive and unscoped and admits only valid host labels', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'fleet-rex-discovery-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const rexBin = join(root, 'rex');
  const env = { REX_SERVER: 'must-not-pass', REX_FLEET_TEST_SCOPE: 'must-not-pass', FLEET_TEST_KEEP: 'keep' };
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  Object.assign(process.env, env);
  const script = (source) => writeFile(rexBin, `#!${process.execPath}\n${source}`, { mode: 0o700 });
  await script(`
const assert = require('node:assert/strict');
assert.deepEqual(process.argv.slice(2), ['--autostart=false', '--timeout', '4s', 'do', '--json', '-e', 'return rex.servers() or {}']);
assert.deepEqual(Object.keys(process.env).filter((key) => key.startsWith('REX_')), []);
assert.equal(process.env.FLEET_TEST_KEEP, 'keep');
process.stdout.write(JSON.stringify(['Build Box', 'workstation', 'workstation:2222', '-S', null, {}, '']));
`);
  assert.deepEqual(await discoverRexServers({ rexBin }), ['Build Box', 'workstation']);
  for (const response of ['{}', 'invalid-json']) {
    await script(`process.stdout.write(${JSON.stringify(response)});`);
    assert.deepEqual(await discoverRexServers({ rexBin }), []);
  }
  await script('process.stdout.write(\'["workstation"]\'); process.exitCode = 1;');
  assert.deepEqual(await discoverRexServers({ rexBin }), []);
  await script('process.stdout.write(\'["workstation"]\'); setInterval(() => {}, 100);');
  assert.deepEqual(await discoverRexServers({ rexBin, timeoutMs: 150 }), []);
  assert.deepEqual(await discoverRexServers({ rexBin: join(root, 'missing') }), []);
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
    assert.deepEqual(partial.panels.map((p) => [p.block_id, p.state, p.stale]), [['shell', 'working', true]]);
    const [retained] = partial.panels;
    assert.deepEqual([retained.program_status_ok, retained.process_ok], [program_status_ok, process_ok]);
    assert.deepEqual([retained.cwd, retained.repo_name, retained.window_index, retained.companions], [cwd, 'service', 4, []]);
    assert.deepEqual(partial.events.slice(first.events.length).map(({ kind, panel_key, from, to }) =>
      [kind, JSON.parse(panel_key)[1], from, to]), [['left', 'second', 'idle', null], ['left', 'companion', 'idle', null]]);
  }
  const seq = collector.getSnapshot().seq;
  await mock.set(frame({ shell: row('blocked') }));
  await mock.feed([processChange]);
  const recovered = await nextSnapshot(collector, (s) => s.seq > seq);
  assert.equal(recovered.stale, false);
  assert.deepEqual(recovered.events.slice(first.events.length).map(({ kind }) => kind), ['left', 'left', 'blocked']);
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
  for (const input of ['program_status_ok', 'process_ok', 'title_ok']) {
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
  assert.deepEqual(unknown.panels[1].companions, []);
  await poll(full);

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

test('a stale Rex layout move does not rebind the admitted session progress baseline', async (t) => {
  const mock = await mockRex(t);
  const observation = (session_id, done_steps, sub) => row('working', { session_id, window_id: 'main', records: [
    status('working')[0], { id: 'pi/meta', msg: JSON.stringify({ v: 1, sub }) },
    { id: 'vectl/plan', msg: JSON.stringify({ v: 1, project: 'Build', done_steps }) },
  ] });
  const original = observation('old', 1, 1);
  await mock.set(frame({ agent: original }));
  const collector = mock.make({ statusMs: 10 });
  await collector.start();
  const { events } = collector.getSnapshot();
  await until(async () => (await mock.read()).some(({ kind, tag }) => kind === 'events' && tag === 'start'));
  const poll = (agent) => refresh(mock, collector, frame({ agent }));
  const moved = await poll({ ...original, session_id: 'new', process_ok: false });
  assert.equal(moved.panels[0].session_id, 'new');
  assert.equal(moved.panels[0].stale, true);
  assert.equal(moved.panels[0].plan.done_steps, 1);
  assert.deepEqual((await poll(observation('new', 3, 2))).events, events);
  const fresh = await poll(observation('new', 4, 3));
  assert.deepEqual(fresh.events.slice(events.length).map(({ kind }) => kind), ['vectl_progress', 'subagents_spawned']);
});

test('an unobserved plan sibling retains its admitted baseline until inventory settles', async (t) => {
  const mock = await mockRex(t);
  const observe = (done_steps, cwd = '/work/build') => row('working', { session_id: 'work', window_id: 'build',
    foreground: { cwd }, records: [...status('working'),
      { id: 'vectl/plan', msg: JSON.stringify({ v: 1, project: 'Build', done_steps }) }] });
  const peer = observe(3);
  await mock.set(frame({ peer, agent: observe(1) }));
  const collector = mock.make({ statusMs: 10 });
  await collector.start();
  const baseline = collector.getSnapshot().events;
  await until(async () => (await mock.read()).some(({ kind, tag }) => kind === 'events' && tag === 'start'));
  const partial = await refresh(mock, collector, frame({ agent: observe(3) }, false));
  assert.equal(partial.panels.find((p) => p.block_id === 'peer').stale, true);
  assert.deepEqual(partial.events, baseline);
  const advanced = await refresh(mock, collector, frame({ agent: observe(4), peer: { ...peer, process_ok: false } }));
  assert.deepEqual(advanced.events.slice(baseline.length).map(({ kind, action }) => [kind, action]),
    [['vectl_progress', 'completed +1 Vectl step']]);
  const moved = await refresh(mock, collector, frame({ agent: observe(9, '/scratch/build'), peer }));
  assert.deepEqual(moved.events, advanced.events);
});

test('partial Rex polls emit confirmed agent exits and do not replay HUD rows', async (t) => {
  const mock = await mockRex(t);
  const layout = { session_id: 'work', window_id: 'main', foreground: { cwd: '/home/alice/service' } };
  const owner = row('working', layout);
  const exits = row('working', layout);
  const hudOwner = row('idle', { ...layout, session_id: 'dock', foreground: { cwd: '/home/alice/hud' } });
  const hudCompanion = row('idle', { ...layout, records: [] });
  const btw = row('working', { ...layout, window_id: 'side' });
  await mock.set(frame({ owner, exits, hudOwner, dockPeer: hudOwner, moved: hudOwner, hudCompanion, btw }));
  const collector = mock.make({ statusMs: 10 });
  await collector.start();
  const first = collector.getSnapshot();
  assert.deepEqual(first.panels.map((p) => p.block_id), ['owner', 'exits', 'hudOwner', 'dockPeer', 'moved', 'btw']);
  assert.deepEqual(first.panels[0].companions.map((c) => c.block_id), ['hudCompanion']);
  await until(async () => (await mock.read()).some(({ kind, tag }) => kind === 'events' && tag === 'start'));

  const stale = await refresh(mock, collector, frame({ owner, exits, hudOwner, dockPeer: hudOwner, moved: hudOwner, hudCompanion }, false));
  assert.equal(stale.panels.find(({ block_id }) => block_id === 'btw')?.stale, true);
  const partial = await refresh(mock, collector, frame({ owner, exits: { ...exits, records: [] },
    moved: { ...hudOwner, session_id: 'new-work', process_ok: false },
    hudOwner: { ...hudOwner, session_label: '🐾 Fleet' },
    hudCompanion: { ...hudCompanion, block_label: 'rex-pi-hud-service' },
    btw: { ...btw, block_label: 'rex-pi-btw', process_ok: false } }, false));
  assert.equal(partial.summary.complete_inventory, false);
  assert.deepEqual(partial.panels.map((p) => [p.block_id, p.session_id, p.stale]),
    [['owner', 'work', false], ['moved', 'new-work', true]]);
  assert.deepEqual(partial.panels[0].companions, [{ block_id: 'exits', cwd: layout.foreground.cwd, kind: 'shell', label: 'shell' }]);
  const departed = first.panels.filter(({ block_id }) => !['owner', 'moved'].includes(block_id));
  assert.deepEqual(partial.events.slice(first.events.length).map(({ kind, panel_key, from, to }) => [kind, panel_key, from, to]),
    [...departed.map(({ panel_key, state }) => ['left', panel_key, state, null]),
      ['left', JSON.stringify(['local', 'hudCompanion']), 'idle', null]]);
});

test('live Rex enumeration recognizes a valid windowless view and preserves failed reads', {
  skip: !process.env.FLEET_TEST_REX_BIN && 'Set FLEET_TEST_REX_BIN to run the Rex Lua fixture',
}, async t => {
  const mock = await mockRex(t);
  await mock.make().start();
  const { lua } = (await mock.read()).find(row => row.kind === 'poll' && row.tag === 'start');
  const harness = `
local function complete(attach)
  local rex = {call=function(method)
    if method == "session.list" then return {sessions={{session_id="work"}}} end
    if method == "session.attach" then return attach end
    error("Unexpected observation")
  end}
  local function observe_fleet()
${lua}
  end
  return observe_fleet().enumeration_complete
end
return {
  omitted=complete({view={session_id="work", revision=1}}),
  empty=complete({view={session_id="work", revision=0, windows={}}}),
  wrong_session=complete({view={session_id="other", revision=1}}),
  missing_active=complete({view={session_id="work", revision=1, active_window_id="missing"}}),
  mismatched_active=complete({view={active_window_id="missing", windows={{window_id="w", layers={}}}}}),
  missing_revision=complete({view={session_id="work"}}),
  partial=complete({view={session_id="work", revision=2, windows={{window_id="w"}}}}),
  missing_view=complete({}), failed=complete(nil)
}
`;
  const { stdout } = await run(process.env.FLEET_TEST_REX_BIN, ['--autostart=false', 'do', '--json', '-e', harness]);
  assert.deepEqual(JSON.parse(stdout), { omitted: true, empty: true, wrong_session: false, missing_active: false, mismatched_active: false,
    missing_revision: false, partial: false, missing_view: false, failed: false });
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
      ['sessionOwner', 'blockOwner', ...(before.panels[0].companions.length ? ['hudCompanion'] : [])].map((id) =>
        ['left', JSON.stringify(['local', id]), id === 'hudCompanion' ? 'idle' : 'working', null]));
    await refresh(mock, collector, original);
  }

  for (const metadata of [{ excluded_sessions: null }, { excluded_blocks: 'blockOwner' }]) {
    const before = collector.getSnapshot();
    const rejected = await refresh(mock, collector, { ...frame({}), ...metadata });
    assert.equal(rejected.summary.hosts_reachable, 0);
    assert.deepEqual(rejected.events, before.events);
    assert.deepEqual(rejected.panels.map((p) => [p.block_id, p.stale]), before.panels.map((p) => [p.block_id, true]));
  }

  const empty = await refresh(mock, collector, { ...frame({}), excluded_sessions: {}, excluded_blocks: {} });
  assert.equal(empty.summary.hosts_reachable, 1);
  assert.equal(empty.summary.complete_inventory, true);
  assert.deepEqual(empty.panels, []);

  // Inspect the exact -e argument. The mock returns wire fixtures rather than executing Lua.
  const { lua } = (await mock.read()).find(({ kind, tag }) => kind === 'poll' && tag === 'start');
  assert.match(lua, /local out = \{[^\n]*excluded_sessions = \{\}[^\n]*excluded_blocks = \{\}/);
  assert.match(lua, /local mobile = "🐾 Fleet · Mobile "/);
  const sessionArm = lua.match(/if label == "🐾 Fleet" or string\.sub\(label, 1, #mobile\) == mobile then([\s\S]*?)\belse\s+local att = observe\("session\.attach"/)?.[1];
  const blockArm = lua.match(/if block\.creator_name == terminal and\s+\(string\.sub\(block\.label or "", 1, #"rex-pi-hud"\) == "rex-pi-hud" or block\.label == "rex-pi-btw"\) then([\s\S]*?)\belseif block\.creator_name == terminal then/)?.[1];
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

for (const inheritPipes of [true, false]) {
  test(`poll reaps the exited wrapper group with ${inheritPipes ? 'inherited stderr at deadline' : 'redirected pipes after clean close'}`,
    { timeout: 8_000 }, async (t) => {
      const mock = await mockRex(t, { wrapper: 'poll', inheritPipes });
      const collector = mock.make({ hardKillMs: 2_600 });
      await collector.start();
      const descendant = (await mock.read()).find(({ tag }) => tag === 'descendant');
      assert.ok(descendant, 'Poll descendant must start before reaping');
      await until(() => exited(descendant.pid));
      const log = await mock.read();
      const poll = log.find(({ kind, tag }) => kind === 'poll' && tag === 'start');
      assert.ok(log.some(({ pid, tag }) => pid === descendant.pid && tag === 'descendant-term'));
      assert.throws(() => process.kill(poll.pid, 0), { code: 'ESRCH' });
      assert.equal(collector.getHealthMetrics().hosts_reachable, inheritPipes ? 0 : 1);
      assert.equal(collector.getSnapshot().panels[0]?.state, inheritPipes ? undefined : 'working');
      const watcher = log.find(({ kind, tag }) => kind === 'events' && tag === 'start');
      assert.ok(watcher && !await exited(watcher.pid), 'Reaping a poll must not kill the independent event group');
    });
}

for (const mode of ['stopped', 'idle_sleep']) {
  test(`${mode} reaps a resistant event wrapper and descendant`, { timeout: 6_000 }, async (t) => {
    const mock = await mockRex(t, { wrapper: 'events' });
    const collector = mock.make({ hardKillMs: 300, idleMs: 10 });
    collector.setConnectedClients(1);
    await collector.start();
    const descendant = await until(async () => (await mock.read()).find(({ tag }) => tag === 'descendant'));
    if (mode === 'stopped') await collector.stop();
    else {
      collector.setConnectedClients(0);
      await nextSnapshot(collector, (snapshot) => snapshot.collector_mode === mode);
    }
    const leader = (await mock.read()).find(({ kind, tag }) => kind === 'events' && tag === 'start');
    await until(async () => await exited(leader.pid) && await exited(descendant.pid));
    assert.ok((await mock.read()).some(({ tag, pid }) => tag === 'descendant-term' && pid === descendant.pid));
  });
}

for (const mode of ['stopped', 'idle_sleep']) for (const inheritPipes of [true, false]) {
  test(`${mode} drains a reparented event descendant with ${inheritPipes ? 'inherited stderr' : 'redirected pipes'}`,
    { timeout: 6_000 }, async (t) => {
      const mock = await mockRex(t, { wrapper: 'events', orphan: true, inheritPipes });
      const collector = mock.make({ hardKillMs: 800, idleMs: 10 });
      collector.setConnectedClients(1);
      await collector.start();
      const { leader, descendant } = await until(async () => {
        const log = await mock.read();
        const leader = log.find(({ kind, tag }) => kind === 'events' && tag === 'start');
        const descendant = log.find(({ tag }) => tag === 'descendant');
        if (!leader || !descendant || !await exited(leader.pid)) return null;
        return { leader, descendant };
      });
      const { stdout } = await run('ps', ['-o', 'ppid=', '-o', 'pgid=', '-o', 'stat=', '-p', String(descendant.pid)]);
      const [parent, group, state] = stdout.trim().split(/\s+/);
      assert.notEqual(Number(parent), leader.pid);
      assert.equal(Number(group), leader.pid);
      // Runnable and sleeping are both live; ps can catch the child between timer ticks.
      assert.match(state, /^[RS]/);
      if (mode === 'stopped') await collector.stop();
      else {
        collector.setConnectedClients(0);
        await nextSnapshot(collector, (snapshot) => snapshot.collector_mode === mode);
      }
      await until(() => exited(descendant.pid));
      assert.ok((await mock.read()).some(({ tag, pid }) => tag === 'descendant-term' && pid === descendant.pid));
    });
}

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
  const waking = collector.wake(15);
  assert.strictEqual(collector.wake(500), waking);
  collector.setConnectedClients(1);
  assert.equal((await waking).collector_mode, 'idle_sleep');
  const refreshed = await nextSnapshot(collector, (s) => s.collector_mode === 'active' && s.seq > sleep.seq);
  assert.equal(refreshed.hosts[0].history.at(-2), null);
  assert.deepEqual(refreshed.hosts[0].history.at(-1), { cpu_pct: null, mem_pct: 50, ts: 30_000 });
  assert.equal((await mock.read()).filter(({ kind, tag }) => kind === 'poll' && tag === 'start').length, 2);
});

test('the first host back from sleep or stop cannot publish another host as live, and late samples preserve event order', async (t) => {
  const mock = await mockRex(t);
  let now = 15_010;
  let holdLocal = false;
  let sample;
  const collector = mock.make({ hosts: parseHostsSpec('work=local,build=buildbox'), clock: () => now, idleMs: 20,
    hostSysSampler: {
      async sampleAsync(ts) {
        if (holdLocal) await new Promise((resolve) => { sample = resolve; });
        return { ts, cpu_pct: 25, mem_pct: 40 };
      },
      resetBaseline() {},
    } });
  const fixture = (state, holdRemote = false) => ({ holdRemote, ...frame({ shell: row(state, {
    records: status(state, { ts: now, cpu_pct: 55, mem_pct: 60 }),
  }) }) });
  await mock.set(fixture('working'));
  collector.setConnectedClients(1);
  await collector.start();
  assert.ok(collector.getSnapshot().hosts.every((host) => host.complete_inventory && host.sys));
  collector.setConnectedClients(0);
  try {
    for (const [mode, state] of [['idle_sleep', 'blocked'], ['stopped', 'error']]) {
      if (mode === 'stopped') await collector.stop();
      const sleeping = await nextSnapshot(collector, (snapshot) => snapshot.collector_mode === mode);
      holdLocal = true;
      sample = undefined;
      const localTs = now += 100;
      await mock.set(fixture(state, mode === 'idle_sleep'));
      collector.setConnectedClients(1);
      const activation = collector.start();
      await until(() => sample);
      if (mode === 'idle_sleep') {
        now += 50;
        await mock.releaseRemotePoll();
      }
      const remoteTs = now;
      const partial = await nextSnapshot(collector, (s) => s.seq > sleeping.seq);
      const local = partial.hosts.find((host) => host.host_id === 'work');
      const remote = partial.hosts.find((host) => host.host_id === 'build');
      assert.equal(partial.hosts[0].host_id, 'build');
      assert.equal(local.complete_inventory, false);
      assert.equal(local.sys, null);
      assert.equal(partial.panels.find((p) => p.host_id === 'work').stale, true);
      assert.equal(remote.complete_inventory, true);
      assert.equal(partial.panels.find((p) => p.host_id === 'build').stale, false);
      assert.equal(partial.stale, true);
      sample();
      await activation;
      const awake = collector.getSnapshot();
      assert.equal(awake.stale, false);
      assert.ok(awake.panels.every((p) => !p.stale && p.state === state));
      assert.deepEqual(awake.events.slice(-2).map(({ ts, to }) => [ts, to]), [[localTs, state], [remoteTs, state]]);
    }
  } finally { sample?.(); }
});

test('stopping settles a pending wake without waiting for its deadline or reusing it after restart', async (t) => {
  const mock = await mockRex(t);
  const collector = mock.make({ idleMs: 20 });
  await collector.start();
  await nextSnapshot(collector, ({ collector_mode }) => collector_mode === 'idle_sleep');
  await mock.set({ ...frame({ shell: row('done') }), delay: 90 });
  const pending = collector.wake(1_000);
  assert.strictEqual(pending, collector.wake(1));
  const stopped = collector.stop();
  assert.equal((await pending).collector_mode, 'stopped');
  await stopped;
  collector.setConnectedClients(1);
  const start = collector.start();
  const current = collector.wake(5_000);
  assert.notStrictEqual(current, pending);
  assert.strictEqual(current, collector.wake(1));
  assert.equal((await current).collector_mode, 'active');
  assert.equal((await current).panels[0].state, 'done');
  await start;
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
  const hostSysSampler = createHostSysSampler({ platform: 'darwin', ttlMs, clock: () => now, readSensors: null,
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

test('a remote host with no Rex sessions publishes its own sensors and stable measurement timestamp', async (t) => {
  const mock = await mockRex(t);
  let wall = 1_000_000;
  let mono = 2_000_000;
  const packet = { ...frame({}), host_sample: { sys: { ts: wall, mem_pct: 50, cpu_temp_c: 42, fan_rpm: 0 } } };
  await mock.set(packet);
  const collector = mock.make({ hosts: parseHostsSpec('server=remote'), clock: () => mono, wallClock: () => wall });
  await collector.start();
  const before = collector.getSnapshot();
  assert.equal(before.panels.length, 0);
  assert.equal(before.hosts[0].sys.ts, mono);
  assert.equal(before.hosts[0].sys.cpu_temp_c, 42);
  assert.equal(before.hosts[0].sys.fan_rpm, 0);
  wall += 1000;
  mono += 1001;
  await collector.refresh();
  assert.equal(collector.getSnapshot().hosts[0].sys.ts, before.hosts[0].sys.ts);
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

test('a viewer can read local Eco sensors while utilization history and remote hosts stay idle', async (t) => {
  const mock = await mockRex(t);
  const now = 60_010;
  const reading = { ts: now, cpu_pct: null, mem_pct: null, cpu_temp_c: 51.5, fan_rpm: 0 };
  const resets = [];
  let sensorCalls = 0;
  let cpuCalls = 0;
  const sampler = {
    sampleSensors() { sensorCalls++; return reading; },
    sampleAsync() { cpuCalls++; return { ts: now, cpu_pct: 20, mem_pct: 42 }; },
    resetBaseline(options) { resets.push(options?.keepSensors === true); },
  };
  await mock.set(frame({ shell: row('idle', { records: status('idle', { eco: true }) }) }));
  const collector = mock.make({ hosts: parseHostsSpec('desk=local,build=buildbox'), hostSysSampler: sampler, clock: () => now });
  await collector.start();
  assert.equal(sensorCalls, 0);
  collector.setConnectedClients(1);
  await collector.refresh();
  const hosts = collector.getSnapshot().hosts;
  const local = hosts.find(h => h.host_id === 'desk');
  assert.deepEqual(local.sys, reading);
  assert.equal(local.load_level, 'eco');
  assert.ok(local.history.every(slot => slot === null));
  assert.equal(hosts.find(h => h.host_id === 'build').sys, null);
  assert.ok(resets.at(-1));
  assert.equal(sensorCalls, 1);

  collector.setConnectedClients(0);
  await collector.refresh();
  assert.equal(collector.getSnapshot().hosts.find(h => h.host_id === 'desk').sys, null);
  assert.equal(sensorCalls, 1);
  assert.equal(cpuCalls, 0);
  assert.equal(resets.at(-1), false);
});

test('remote Eco sensors stay visible without replacing active utilization or adding idle history', async (t) => {
  const mock = await mockRex(t);
  let now = 100_000;
  const idle = row('idle', { records: status('idle', { ts: now, eco: true, cpu_pct: 90, cpu_temp_c: 53, fan_rpm: 0 }) });
  const sensors = { cpu_temp_c: 53, fan_rpm: 0 };
  const activeSys = { ts: now - 5_000, cpu_pct: 32, mem_pct: 47 };
  const working = row('working', { records: status('working', activeSys) });
  await mock.set(frame({ idle, working }));
  const collector = mock.make({ hosts: parseHostsSpec('build=buildbox'), clock: () => now, wallClock: () => now });
  await collector.start();
  const host = () => collector.getSnapshot().hosts[0];
  assert.equal(host().eco, false);
  assert.deepEqual(host().sys, { ...activeSys, ...sensors });
  await mock.set(frame({ idle }));
  await collector.refresh();
  assert.equal(host().eco, true);
  assert.equal(host().history.at(-1), null);
  assert.deepEqual(host().sys, { ts: now, eco: true, cpu_pct: null, mem_pct: null, ...sensors });
  now += 45_001;
  await collector.refresh();
  assert.equal(host().eco, true);
  assert.equal(host().sys, null);
});

test('incomplete Rex inventory cannot turn a fresh idle subset into a host-wide eco gap', async (t) => {
  const mock = await mockRex(t);
  const now = 15_010;
  const sys = { ts: now, cpu_pct: 60, mem_pct: 45 };
  const active = row('working', { records: status('working', sys) });
  const explicit = row('idle', { records: status('idle', { eco: true }) });
  const collector = mock.make({ hosts: parseHostsSpec('build=buildbox'), clock: () => now, statusMs: 10 });
  await mock.set(frame({ active, idle: explicit }));
  await collector.start();
  const baseline = collector.getSnapshot().hosts[0].history;
  assert.deepEqual(baseline.at(-1), sys);
  await until(async () => (await mock.read()).some(({ kind, tag }) => kind === 'events' && tag === 'start'));
  const failed = { ...active, process_ok: false };
  for (const fixture of [frame({ idle: explicit, active: failed }), frame({ idle: row('idle'), active: failed }),
    frame({ idle: explicit }, false)]) {
    const { hosts: [host], panels } = await refresh(mock, collector, fixture);
    assert.equal(host.complete_inventory, false);
    assert.equal(host.eco, false);
    assert.deepEqual(host.history, baseline);
    assert.equal(panels.find(({ block_id }) => block_id === 'active').stale, true);
  }
  const { hosts: [host] } = await refresh(mock, collector, frame({ idle: explicit }));
  assert.equal(host.complete_inventory, true);
  assert.equal(host.eco, true);
  assert.equal(host.history.at(-1), null);
});

test('bridge OSC output reaches the collector with joins, plan, memory, and activity intact', async (t) => {
  const mock = await mockRex(t);
  const now = Date.UTC(2026, 0, 1);
  const planFixture = join(mock.root, 'producer-plan.yml');
  await writeFile(planFixture, `project: Build
phases:
  - id: build
    name: Build fixtures
    status: in_progress
    steps:
      - id: test
        status: claimed
`);
  const handlers = new Map();
  const osc = [];
  const branch = [{ type: 'custom', customType: 'nunc.memory', data: { nunc: { slots: [{ id: 'slot', text: '# Note' }] } } }];
  const statuses = new Map([['larva-persona', 'Larva: orchestrator'], ['cito', 'Cito · workstation (3)'], ['nunc', '1']]);
  const ctx = { hasUI: true, mode: 'tui', cwd: mock.root,
    sessionManager: { getBranch: () => branch, getSessionId: () => 'session-alice', getSessionName: () => 'Build' },
    ui: { setFooter: (factory) => factory?.({ terminal: { write: (raw) => osc.push(raw) } }, {}, {
      getExtensionStatuses: () => statuses, getGitBranch: () => 'work',
    }) },
  };
  const runtime = { readiness: 'ready', activePersona: { id: 'orchestrator' }, subagents: { inFlightTotal: 1,
    activeRuns: [{ taskId: 'child-1', personaId: 'auditor', status: 'running', phase: 'tool_running', startedAtMs: now - 2_000,
      updatedAtMs: now - 1_000, toolCallCount: 2, model: 'example/test-model', thinking: 'medium', activeTool: 'read', liveThinking: false }],
  } };
  configureBridge({ on: (name, handler) => handlers.set(name, handler), events: { emit(_name, { reply }) { reply(runtime); } } }, {
    wallClock: () => now, monotonicClock: () => 0,
    createSampler: () => ({ sample: (ts) => ({ ts, cpu_pct: 40, mem_pct: 50, cpu_temp_c: 48.5, fan_rpm: 0 }), resetBaseline() {} }),
    runGit: async () => { throw new Error('No Git telemetry in this fixture'); },
    scheduleInterval: () => null, cancelInterval() {},
  });
  const emit = (name, event = {}) => handlers.get(name)(event, ctx);
  t.after(() => emit('session_shutdown'));
  const previousOverride = process.env.VECTL_PLAN_PATH;
  process.env.VECTL_PLAN_PATH = planFixture;
  try { await emit('session_start'); }
  finally {
    if (previousOverride === undefined) delete process.env.VECTL_PLAN_PATH;
    else process.env.VECTL_PLAN_PATH = previousOverride;
  }
  emit('before_agent_start', { prompt: '📖 Read TOKEN="fixture-secret"' });
  emit('agent_start');
  emit('message_end', { message: { role: 'assistant', content: '📖 Ready' } });
  emit('tool_execution_start', { toolCallId: 'tool-1', toolName: '🔎 larva_subagent_wait' });
  const live = new Map();
  for (const raw of osc) {
    assert.ok(raw.startsWith('\x1b]7501;') && raw.endsWith('\x1b\\'));
    const record = Object.fromEntries(raw.slice('\x1b]7501;'.length, -2).split(':').map((part) => {
      const split = part.indexOf('=');
      assert.ok(split > 0);
      return [part.slice(0, split), part.slice(split + 1)];
    }));
    for (const field of ['title', 'msg']) {
      if (field in record) record[field] = Buffer.from(record[field], 'base64').toString('utf8');
    }
    const id = record.id ?? '';
    if (record.state === 'clear') live.delete(id);
    else live.set(id, record);
  }
  assert.deepEqual([...live.keys()].sort(), ['', 'pi/detail', 'pi/meta', 'pi/nunc', 'vectl/plan']);
  await mock.set(frame({ shell: row('working', { records: [...live.values()] }) }));
  const collector = mock.make({ clock: () => now, wallClock: () => now + 750, statusMs: 10 });
  await collector.start();
  const { panels: [panel], display_summary } = collector.getSnapshot();
  assert.equal(panel.message, 'Build');
  assert.equal(panel.display_state, 'sub_wait');
  assert.equal(display_summary.sub_wait, 1);
  assert.equal(panel.meta.sys.cpu_temp_c, 48.5);
  assert.equal(panel.meta.sys.fan_rpm, 0);
  assert.deepEqual([panel.meta.sid, panel.meta.mesh, panel.meta.tool, panel.meta.last],
    ['session-alice', 'workstation (3)', 'larva_subagent_wait', 'Ready']);
  assert.equal(panel.detail.intent, '📖 Read [redacted]');
  assert.deepEqual(panel.detail.subagents, [{ id: 'child-1', persona: 'auditor', status: 'running', phase: 'tool_running',
    started_at: now - 2_000, updated_at: now - 1_000, tool_call_count: 2, model: 'example/test-model',
    thinking_level: 'medium', active_tool: 'read', thinking: false, age_s: 2 }]);
  assert.deepEqual(panel.detail.in_flight.map(({ id, elapsed_ms }) => [id, elapsed_ms]), [['tool-1', 750]]);
  assert.deepEqual(panel.nunc.slots, [{ id: 'slot', head: '# Note' }]);
  assert.deepEqual([panel.plan.project, panel.plan.complete, panel.plan.active.steps[0].id], ['Build', false, 'test']);

  // Native Pi owns the root on modern terminals; Rex can deliver it independently of the bridge.
  const malformed = (id, payload) => ({ id, msg: JSON.stringify({ v: 1, unexpected: 'fixture-extra', ...payload }) });
  const records = [
    { app: 'pi', state: 'blocked', title: '📖 \x1b[31mTOKEN="fixture-secret"\x1b[0m', msg: '🐚 Open https://alice:fixture-secret@example.com' },
    malformed('pi/meta', { mesh: { value: 'fixture-extra' }, persona: 'orchestrator', sys: { ts: now, extra: 'fixture-extra' },
      tool: '📖 read', last: '📖 Reading checklist.md', nunc: '📖 Keep note' }),
    malformed('pi/detail', { intent: '📖 Keep décor', tools: [{ name: '📖 read', summary: '📖 TOKEN=fixture-secret', args: 'fixture-extra' }],
      in_flight: [{ name: '📖 read', summary: '📖 Reading checklist.md', started_at: now, elapsed_ms: 9_999 }],
      subagents: [{ persona: 'engineer', active_tool: '📖 read', extra: 'fixture-extra' }],
      cito_tx: [{ to: 'alice', preview: '📖 TOKEN=fixture-secret', extra: 'fixture-extra' }],
      git: { branch: 'TOKEN=fixture-secret', extra: 'fixture-extra' }, usage: { turns: 2, extra: 'fixture-extra' } }),
    malformed('vectl/plan', { total_phases: 1, done_phases: 0, rem_total_steps: 1, rem_done_steps: 1,
      phases: [{ id: 'build', extra: 'fixture-extra' }], pipeline: [{ id: 'build', extra: 'fixture-extra' }],
      parallel_count: 2, parallel: [{ id: 'check', name: 'Check', status: 'in_progress', done: 1, total: 2, claimed: 1,
        steps: [{ name: 'fixture-extra' }], extra: 'fixture-extra' }],
      last_phase: { id: 'build', extra: 'fixture-extra' }, active: { id: 'build', extra: 'fixture-extra',
        steps: [{ id: 'test', name: '📖 TOKEN=fixture-secret', extra: 'fixture-extra' }] } }),
    malformed('pi/nunc', { slots: [{ id: 'slot', head: '📖 TOKEN=fixture-secret', extra: 'fixture-extra' }] }),
  ];
  await until(async () => (await mock.read()).some(({ kind, tag }) => kind === 'events' && tag === 'start'));
  const native = await refresh(mock, collector, frame({ shell: row('blocked', { records }) }));
  const [admitted] = native.panels;
  assert.deepEqual([admitted.title, admitted.message], ['📖 [redacted]', '🐚 Open [redacted URL]']);
  assert.equal(native.events.find(({ kind }) => kind === 'blocked').reason, admitted.message);
  assert.deepEqual(admitted.meta, { v: 1, persona: 'orchestrator', sys: { ts: now },
    tool: 'read', last: 'Reading checklist.md', nunc: '📖 Keep note' });
  assert.deepEqual(admitted.detail, { v: 1, intent: '📖 Keep décor', tools: [{ name: 'read', summary: '[redacted]' }],
    in_flight: [{ name: 'read', summary: 'Reading checklist.md', started_at: now, elapsed_ms: 750 }],
    subagents: [{ persona: 'engineer', active_tool: 'read' }],
    cito_tx: [{ to: 'alice', preview: '📖 [redacted]' }], git: { branch: '[redacted]' }, usage: { turns: 2 } });
  assert.deepEqual(admitted.plan, { v: 1, complete: false, total_phases: 1, done_phases: 0, rem_total_steps: 1,
    rem_done_steps: 1, phases: [{ id: 'build' }], pipeline: [{ id: 'build' }], last_phase: { id: 'build' },
    parallel_count: 2, parallel: [{ id: 'check', name: 'Check', status: 'in_progress', done: 1, total: 2, claimed: 1 }],
    active: { id: 'build', steps: [{ id: 'test', name: '📖 [redacted]' }] } });
  assert.deepEqual(admitted.nunc, { v: 1, slots: [{ id: 'slot', head: '📖 [redacted]' }] });
  assert.doesNotMatch(JSON.stringify(native), /fixture-secret|fixture-extra/);
});

test('optional OSC records are admitted independently and in-flight times use the collector wall clock', async (t) => {
  const mock = await mockRex(t);
  let wallMs = 1_800_000_010_000;
  const last_phase = { id: 'earlier', name: 'Preparation', done: 2, total: 2 };
  const plan = { active: { id: 'phase', steps: [{ id: 'step', depends_on: ['earlier'] }] }, last_phase };
  const detail = { in_flight: [{ name: 'tool', started_at: new Date(wallMs - 750).toISOString(), elapsed_ms: 999 },
    { name: 'later', started_at: wallMs + 500 }, { name: 'legacy' }] };
  const nunc = { slots: [{ id: 'slot', head: 'note' }] };
  const osc = (payloads = [detail, nunc, plan]) => row('working', { records: [...status('working'),
    ...['pi/detail', 'pi/nunc', 'vectl/plan'].map((id, i) => ({ id, msg: JSON.stringify(
      Array.isArray(payloads[i]) ? payloads[i] : { v: 1, ...payloads[i] }) }))] });
  await mock.set(frame({ shell: osc() }));
  const collector = mock.make({ clock: () => 5_000, wallClock: () => wallMs, statusMs: 10 });
  await collector.start();
  const [fresh] = collector.getSnapshot().panels;
  assert.deepEqual(fresh.detail.in_flight.map(({ elapsed_ms }) => elapsed_ms), [750, 0, null]);
  assert.deepEqual(fresh.plan.active, plan.active);
  assert.deepEqual(fresh.plan.last_phase, last_phase);
  assert.deepEqual(fresh.nunc.slots, nunc.slots);
  await until(async () => (await mock.read()).some(({ kind, tag }) => kind === 'events' && tag === 'start'));
  wallMs += 10_000;
  const { panels: [retained] } = await refresh(mock, collector, frame({ shell: { ...osc(), process_ok: false } }));
  assert.deepEqual(retained.detail, fresh.detail);
  const cases = [
    ['plan', [detail, nunc, { active: { steps: [{ depends_on: 'not-an-array' }] } }]],
    ['plan', [detail, nunc, { active: { steps: [{ depends_on: ['earlier', 42] }] } }]],
    ['plan', [detail, nunc, { active: { steps: [{ depends_on: null }] } }]],
    ['plan', [detail, nunc, { active: [] }]],
    ['plan', [detail, nunc, { ...plan, parallel: [{ id: 'check', claimed: 'invalid' }] }]],
    ['plan', [detail, nunc, { ...plan, parallel_count: -1 }]],
    ['plan', [detail, nunc, { ...plan, last_phase: [] }]],
    ['plan', [detail, nunc, { ...plan, last_phase: { ...last_phase, id: 42 } }]],
    ['plan', [detail, nunc, { ...plan, last_phase: { ...last_phase, total: '2' } }]],
    ['detail', [{ intent: [] }, nunc, plan]],
    ['nunc', [detail, { slots: [{ head: {} }] }, plan]],
    ['detail', [[], nunc, plan]],
  ];
  for (const [invalid, payloads] of cases) {
    const { panels: [panel], summary } = await refresh(mock, collector, frame({ shell: osc(payloads) }));
    assert.equal(summary.complete_inventory, true);
    assert.equal(panel.state, 'working');
    for (const key of ['detail', 'nunc', 'plan']) assert.equal(panel[key] === null, key === invalid, key);
    if (panel.detail) assert.equal(panel.detail.in_flight[0].elapsed_ms, 10_750);
  }
});

test('pi/detail filters invalid nested fields without dropping valid records and sibling entries', async (t) => {
  const mock = await mockRex(t);
  const git = { dirty: 2, ins: 3, del: 1, wt: false, branch: 'work' };
  const usage = { turns: 1, ctx_tok: 12, win_tok: 100, in_tok: 7, out_tok: 5, cache_tok: 3,
    input: 7, cacheRead: 3, cacheWrite: 2, output: 5, ctx: 12, win: 100, cost: 0.01 };
  const tool = { name: 'read', err: true, is_error: false };
  const hints = [{ to: 'buildbox', ts: 1_800_000_000_000 }, { to: 'workstation', ts: '2026-01-01T00:00:00Z' }];
  const plan = { v: 1, project: 'Build', complete: false };
  const records = (detail) => [...status('working'), { id: 'vectl/plan', msg: JSON.stringify(plan) },
    { id: 'pi/detail', msg: JSON.stringify(detail) }];
  const detail = { v: 1, intent: 'Build fixtures', git, usage, tools: [tool], cito_tx: hints };
  const offsetTime = '2024-02-29T02:30:00.125+02:30';
  const offsetMs = Date.UTC(2024, 1, 29, 0, 0, 0, 125);
  const wallMs = hints[0].ts + 500;
  const started = [{ name: 'read' }, { name: 'numeric', started_at: hints[0].ts }, { name: 'iso', started_at: offsetTime }];
  const in_flight = started.map((tool, i) => ({ ...tool, elapsed_ms: [null, 500, wallMs - offsetMs][i] }));
  const invalidTimes = ['January 1, 2026', '2026-02-30T00:00:00Z', '2026-01-01T24:00:00Z'];
  const mixedHints = [...hints, { to: 'leap-day', ts: offsetTime }];
  const subagents = [{ id: 'agent', active_tool: 'read' }];
  const collector = mock.make({ wallClock: () => wallMs });
  await mock.set(frame({ valid: row('working', { records: records(detail) }),
    mixed: row('working', { records: records({ ...detail, git: { ...git, wt: 'false' },
      tools: [{ name: 'bad-err', err: 'true' }, tool, { name: 'bad-alias', is_error: 'true' }],
      in_flight: [null, ...started, { name: 'bad-time', started_at: [] },
        ...invalidTimes.map((started_at, i) => ({ name: `bad-time-${i}`, started_at }))],
      subagents: [{ active_tool: {} }, ...subagents],
      cito_tx: [{ to: 'bad-array', ts: ['2026-01-01'] }, ...mixedHints, { to: 'bad-date', ts: 'invalid' },
        ...invalidTimes.map((ts, i) => ({ to: `bad-date-${i}`, ts }))] }) }),
    invalidUsage: row('working', { records: records({ ...detail, usage: { ...usage, win_tok: '100' },
      cito_tx: { to: 'legacy-invalid', ts: [1] } }) }),
    legacy: row('working', { records: records({ ...detail, cito_tx: hints[0] }) }),
  }));
  await collector.start();
  const { summary, panels } = collector.getSnapshot();
  assert.equal(summary.complete_inventory, true);
  const { git: _git, ...withoutGit } = detail;
  const { usage: _usage, cito_tx: _hints, ...withoutUsageOrHints } = detail;
  assert.deepEqual(panels.map(({ state, detail, plan }) => ({ state, detail, plan })), [
    detail, { ...withoutGit, in_flight, subagents, cito_tx: mixedHints }, withoutUsageOrHints, { ...detail, cito_tx: hints[0] },
  ].map((detail) => ({ state: 'working', detail, plan })));
  const mixed = panels.find(({ block_id }) => block_id === 'mixed');
  const { signals } = projectCitoForPanels({ nowMs: wallMs }, [mixed]);
  assert.deepEqual(signals.map(({ to_label, ts, source }) => [to_label, ts, source]), [
    ['Peer', hints[0].ts, 'osc'], ['Peer', Date.UTC(2026, 0, 1), 'osc'], ['Peer', offsetMs, 'osc'],
  ]);
});

test('Rex admits fractional ISO times in in-flight tools and Cito hints without losing sibling data', async (t) => {
  const mock = await mockRex(t);
  const baseMs = Date.UTC(2026, 0, 1);
  const wallMs = baseMs + 1_000;
  const cases = [
    ['nano', '2026-01-01T00:00:00.987654321Z', 987],
    ['micro', '2025-12-31T00:01:00.456789-23:59', 456],
    ['centi', '2026-01-01T23:59:00.23+23:59', 230],
    ['deci', '2026-01-01T00:00:00.1Z', 100],
  ];
  const invalidTimes = ['January 1, 2026', '2026-02-30T00:00:00.1Z', '2026-01-01T00:00:00.Z',
    '2026-01-01T24:00:00.1Z', '2026-01-01T00:60:00.1Z', '2026-01-01T00:00:60.1Z',
    '2026-01-01T00:00:00.1+24:00', '2026-01-01T00:00:00.1-00:60'];
  const tools = cases.map(([name, started_at]) => ({ name, started_at }));
  const hints = cases.map(([to, ts]) => ({ to, ts }));
  const legacy = { to: 'legacy', ts: '2026-01-01T00:00:00Z' };
  const plan = { v: 1, project: 'Service', complete: false };
  const records = (detail) => [...status('working'), { id: 'vectl/plan', msg: JSON.stringify(plan) },
    { id: 'pi/detail', msg: JSON.stringify({ v: 1, ...detail }) }];
  await mock.set(frame({ mixed: row('working', { records: records({
    in_flight: [...invalidTimes.map((started_at) => ({ name: 'invalid', started_at })), ...tools],
    cito_tx: [...invalidTimes.map((ts) => ({ to: 'invalid', ts })), ...hints],
  }) }), sibling: row('working', { records: records({ cito_tx: legacy }) }) }));
  const collector = mock.make({ wallClock: () => wallMs });
  await collector.start();

  const { summary, panels } = collector.getSnapshot();
  assert.equal(summary.complete_inventory, true);
  assert.deepEqual(panels.map(({ block_id, plan }) => [block_id, plan]), [['mixed', plan], ['sibling', plan]]);
  assert.deepEqual(panels[0].detail.in_flight, tools.map((tool, i) => ({ ...tool, elapsed_ms: 1_000 - cases[i][2] })));
  assert.deepEqual(panels[0].detail.cito_tx, hints);
  assert.deepEqual(panels[1].detail.cito_tx, legacy);
  const { signals } = projectCitoForPanels({ nowMs: wallMs }, panels);
  assert.deepEqual(signals.map(({ to_label, ts, source }) => [to_label, ts, source]), [
    ...cases.map(([, , ms]) => ['Peer', baseMs + ms, 'osc']), ['Peer', baseMs, 'osc'],
  ]);
});

test('remote telemetry falls back to the surviving observation rather than the vanished producer clock', async (t) => {
  const mock = await mockRex(t);
  let now = 100_000;
  let wallMs = 200_000;
  const older = { ts: 195_000, cpu_pct: 35, mem_pct: 40, cpu_temp_c: 52.4, fan_rpm: 0 };
  const newer = { ts: 198_000, cpu_pct: 85, mem_pct: 42 };
  const withSys = (sys) => row('working', { records: status('working', sys) });
  const survivor = withSys(older);
  await mock.set(frame({ survivor }));
  const collector = mock.make({ hosts: parseHostsSpec('build=buildbox'), clock: () => now, wallClock: () => wallMs,
    statusMs: 10 });
  await collector.start();
  const original = { ...older, ts: 95_000 };
  assert.deepEqual(collector.getSnapshot().hosts[0].sys, original);
  await until(async () => (await mock.read()).some(({ kind, tag }) => kind === 'events' && tag === 'start'));
  const host = async (panels) => (await refresh(mock, collector, frame(panels))).hosts[0];
  assert.deepEqual((await host({ survivor, vanished: withSys(newer) })).sys,
    { ...newer, ts: 98_000, cpu_temp_c: 52.4, fan_rpm: 0 });
  now += 1_000;
  wallMs += 2_000;
  assert.deepEqual((await host({ survivor })).sys, original);
  const sameRawTime = { ...older, cpu_pct: 50 };
  assert.deepEqual((await host({ replacement: withSys(sameRawTime) })).sys, { ...sameRawTime, ts: 94_000 });
  const malformed = { ...newer, fan_rpm: -1, gpu_temp_c: 'unavailable' };
  assert.deepEqual((await host({ replacement: withSys(malformed) })).sys, { ...newer, ts: 97_000 });
});

test('remote telemetry ranks only clocks whose ages fit their own bounds', async (t) => {
  const mock = await mockRex(t);
  const ts = 1_800_000_000_000;
  const sample = { ts, cpu_pct: 25, mem_pct: 40 };
  let now = ts - 5_001;
  let wallMs = ts - 15_000;
  const inventory = (id) => frame({ [id]: row('working', { records: status('working', sample) }) });
  await mock.set(inventory('wall'));
  const collector = mock.make({ hosts: parseHostsSpec('build=buildbox'), clock: () => now, wallClock: () => wallMs, statusMs: 10 });
  await collector.start();
  assert.deepEqual(collector.getSnapshot().hosts[0].sys, { ...sample, ts: now });
  await until(async () => (await mock.read()).some(({ kind, tag }) => kind === 'events' && tag === 'start'));

  const sys = async (id) => (await refresh(mock, collector, inventory(id))).hosts[0].sys;
  wallMs = ts - 15_001;
  assert.equal(await sys('outside'), null);
  now = ts - 5_000;
  assert.deepEqual(await sys('mono'), sample);
  now = ts + 45_001;
  wallMs = ts + 45_000;
  assert.deepEqual(await sys('past-wall'), { ...sample, ts: ts + 1 });
  wallMs++;
  assert.equal(await sys('expired'), null);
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
  const detailOnly = [...status('idle'), { id: 'pi/detail', msg: JSON.stringify({ v: 1, subagents: [{ id: 'child' }] }) }];
  const waiting = await poll({ shell: row('idle', { records: detailOnly }) });
  assert.equal(waiting.eco, false);
  const done = status('done');
  done[0].updated_at = new Date(wallMs).toISOString();
  const idle = await poll({ shell: withSys({ ...legacy, ts: wallMs - 45_001 }, 'idle'), peer: row('done', { records: done }) });
  assert.equal(idle.sys, null);
  assert.equal(idle.eco, true);
  assert.equal(idle.history.at(-1), null);
});

test('background monitoring keeps Rex active with zero display clients and identifies completed host probes', async t => {
  const mock = await mockRex(t);
  const collector = mock.make({ monitorRex: true, probeReachability: true, idleMs: 100, pollMs: 150 });
  const probes = [];
  collector.subscribe((_, probe) => { if (probe) probes.push(probe); });
  await collector.start();
  await until(() => probes.length >= 2);
  assert.ok(probes.every(p => p.host_id === 'local' && p.reachable && Number.isSafeInteger(p.observed_at_ms)));
  assert.equal(collector.getHealthMetrics().collector_mode, 'active');
  assert.equal(collector.getHealthMetrics().connected_clients, 0);
  await mock.set({ invalid: true });
  await collector.refresh();
  assert.equal(probes.at(-1).reachable, null);
});
