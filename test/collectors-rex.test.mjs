import assert from 'node:assert/strict';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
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
  } else {
    setTimeout(() => process.stdout.write(JSON.stringify(data)), data.delay ?? 0);
  }
}
log('start', { args: args.slice(0, args.indexOf('-e') === -1 ? args.length : args.indexOf('-e') + 1),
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

test('Rex process transport strips scope; HUD exclusion and partial polls preserve prior panels and transitions', async (t) => {
  const mock = await mockRex(t);
  const original = frame({ shell: row('working'), second: row('idle'), hud: row('working', { session_label: '🐾 Fleet' }),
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
    await mock.set(frame({ shell: row('error', { program_status_ok, process_ok }) }));
    await mock.feed([processChange]);
    const partial = await nextSnapshot(collector, (s) => s.seq > seq);
    assert.equal(partial.stale, true);
    assert.equal(partial.summary.complete_inventory, false);
    assert.deepEqual(partial.panels.map((p) => [p.block_id, p.state, p.stale]),
      [['shell', 'working', true], ['second', 'idle', true]]);
    assert.deepEqual([partial.panels[0].program_status_ok, partial.panels[0].process_ok], [program_status_ok, process_ok]);
    assert.deepEqual(partial.events, first.events);
  }
  const seq = collector.getSnapshot().seq;
  await mock.set(frame({ shell: row('blocked') }));
  await mock.feed([processChange]);
  const recovered = await nextSnapshot(collector, (s) => s.seq > seq);
  assert.equal(recovered.stale, false);
  assert.deepEqual(recovered.events.slice(-2).map(({ from, to }) => [from, to]), [['working', 'blocked'], ['idle', null]]);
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
  const legacy = { ts: rawTs, cpu: 56, ram_pct: 61 };
  const withSys = (sys, state = 'working') => row(state, { records: status(state, sys) });
  await mock.set(frame({ shell: withSys(legacy) }));
  const collector = mock.make({ hosts: parseHostsSpec('build=buildbox'), clock: () => now, wallClock: () => wallMs,
    statusMs: 15 });
  collector.setConnectedClients(1);
  await collector.start();
  const host = () => collector.getSnapshot().hosts[0];
  const first = { ts: now, cpu_pct: 56, mem_pct: 61 };
  assert.deepEqual(host().sys, first);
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
  assert.deepEqual(repeated.sys, first);
  assert.deepEqual(repeated.history.slice(-2), [first, null]);

  // A newer remote timestamp can map behind the previous point if the wall
  // clock advanced while the monotonic clock barely moved. It still advances.
  wallMs += 12_000;
  const advanced = await poll({ shell: withSys({ ts: rawTs + 1_000, cpu_pct: 30, mem_pct: 40 }) });
  assert.ok(advanced.sys.ts > first.ts && advanced.sys.ts <= now);
  assert.equal(advanced.sys.cpu_pct, 30);

  now += 15_000;
  wallMs += 15_000;
  const mono = { ts: now, cpu_pct: 20, mem_pct: 30 };
  assert.deepEqual((await poll({ native: withSys(mono), ahead: withSys({ ...legacy, ts: wallMs + 15_001 }),
    expired: withSys({ ...legacy, ts: wallMs - 45_001 }) })).sys, mono);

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
