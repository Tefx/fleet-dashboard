import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import configure, { summarizeToolCall } from '../extensions/rex-status-bridge.mjs';
import { projectCitoForPanels } from '../src/collectors/cito-collector.mjs';
import { createHostSysSampler } from '../src/collectors/host-sys.mjs';
import { decodeMesh } from '../src/core/cito-model.mjs';
import { validHostSys } from '../src/core/host-sys.mjs';
import { personaIcon } from '../src/core/persona.mjs';
import { phaseHorizon } from '../src/core/plan-history.mjs';

const START = '\x1b]7501;';
const STOP = '\x1b\\';

function decode(raw) {
  assert.ok(raw.startsWith(START) && raw.endsWith(STOP), 'OSC 7501 must have ESC/ST framing');
  assert.ok(Buffer.byteLength(raw, 'utf8') <= 1800, 'complete OSC frame fits the byte limit');
  const fields = Object.fromEntries(raw.slice(START.length, -STOP.length).split(':').map((pair) => {
    const i = pair.indexOf('=');
    assert.ok(i > 0);
    return [pair.slice(0, i), pair.slice(i + 1)];
  }));
  fields.id ??= '';
  for (const key of ['title', 'msg']) {
    if (fields[key] === undefined) continue;
    const data = Buffer.from(fields[key], 'base64');
    assert.equal(data.toString('base64'), fields[key]);
    fields[key] = new TextDecoder('utf-8', { fatal: true }).decode(data);
  }
  if (fields.id && fields.state !== 'clear') {
    fields.payload = JSON.parse(fields.msg);
    assert.equal(fields.payload.v, 1);
  }
  return fields;
}

const EPOCH = 1_700_000_000_000;
const flush = () => new Promise(setImmediate);

async function harness(t, { nativeRoot = false, plan = '', branch = [], entries = branch, gitBranch = 'work', statuses = [], mode = 'tui',
  name = 'Build ready', sid = 'session-alice', model = { id: 'test-model', provider: 'example' }, thinkingLevel = 'medium',
  getContextUsage = () => ({ percent: 20 }), options = {}, prepare, relativeCwd = 'src', events } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'fleet-bridge-'));
  const cwd = join(root, relativeCwd);
  const planPath = join(root, 'plan.yaml');
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(cwd, { recursive: true });
  if (prepare) await prepare(root);
  else await writeFile(join(root, '.git'), 'gitdir: example\n');
  if (plan) await writeFile(planPath, plan);
  let now = 0;
  let interval;
  const timeouts = new Map();
  const records = [];
  const rawFrames = [];
  t.after(() => rawFrames.forEach(decode));
  const live = new Map();
  const frameListeners = new Set();
  const handlers = new Map();
  const statusMap = new Map(statuses);
  const terminal = {
    write(raw) {
      rawFrames.push(raw);
      const record = decode(raw);
      records.push(record);
      if (record.state === 'clear') live.delete(record.id);
      else live.set(record.id, record);
      frameListeners.forEach((listener) => listener(record));
    },
    ...(nativeRoot ? { setProgramStatus() { assert.fail('The bridge must leave the native reporter alone'); } } : {}),
  };
  const nativeFooter = { render: () => ['native model and usage', ...statusMap.values()] };
  let footer = nativeFooter;
  const ctx = {
    mode, hasUI: mode === 'tui', cwd,
    model, thinkingLevel,
    getContextUsage,
    sessionManager: { getBranch: () => branch, getLeafId: () => branch.at(-1)?.id ?? null,
      getEntries: () => entries, getEntryCount: () => entries.length, getSessionId: () => sid, getSessionName: () => name },
    ui: { setFooter(factory) {
      footer = factory ? factory({ terminal }, {}, { getExtensionStatuses: () => statusMap, getGitBranch: () => gitBranch }) : nativeFooter;
    } },
  };
  configure({ events, on(event, handler) { assert.ok(!handlers.has(event)); handlers.set(event, handler); } }, {
    wallClock: () => EPOCH + now, monotonicClock: () => now,
    scheduleInterval(callback, ms) { assert.equal(ms, 5_000); return (interval = callback); },
    cancelInterval(callback) { if (interval === callback) interval = undefined; },
    scheduleTimeout(callback, ms) { timeouts.set(callback, now + ms); return callback; },
    cancelTimeout(callback) { timeouts.delete(callback); },
    runGit: async () => { throw new Error('Not a Git repository'); },
    createSampler: () => createHostSysSampler({ platform: 'darwin', clock: () => EPOCH + now,
      readSensors: () => ({ cpu_temp_c: 48.5, gpu_temp_c: 44, battery_temp_c: 29, fan_rpm: 0 }),
      readCpus: () => [{ times: { user: now, nice: 0, sys: 0, idle: now, irq: 0 } }],
      readVmStat: () => 'Mach Virtual Memory Statistics: (page size of 4096 bytes)\nPages active: 2.\nPages wired down: 1.\nPages occupied by compressor: 1.',
      readSysctl: () => '2\ntotal = 2048M used = 1024M free = 1024M\n',
      readTotalMemory: () => 32768, readLoad: () => [0.5, 1, 1.5],
    }), ...options,
  });
  const emit = (event, data = {}) => handlers.get(event)({ type: event, ...data }, ctx);
  t.after(() => emit('session_shutdown'));
  const started = emit('session_start');
  assert.equal(footer, nativeFooter, 'native footer is in place before session_start yields');
  await started;
  const nextFrame = (id) => new Promise((resolve) => {
    const listener = (record) => {
      if (record.id !== id) return;
      frameListeners.delete(listener);
      resolve(record);
    };
    frameListeners.add(listener);
  });
  return { root, planPath, records, live, statusMap, emit, nextFrame, setSid: (value) => { sid = value; },
    pulse: () => interval?.(), pendingTimers: () => timeouts.size + Number(Boolean(interval)),
    renderFooter: () => footer.render(80),
    advance(ms) {
      now += ms;
      for (const [callback, due] of timeouts) if (now >= due) { timeouts.delete(callback); callback(); }
    },
    payload: (id) => live.get(id)?.payload };
}

test('Node loads the Pi TypeScript entrypoint and registers the standalone bridge handlers', {
  skip: !process.features?.typescript && 'Node loader does not support TypeScript',
}, async () => {
  const wrapper = await import('../extensions/rex-status-bridge.ts');
  const events = (extension) => {
    const handlers = new Map();
    extension({ on: (name, handler) => handlers.set(name, handler) });
    assert.ok(handlers.has('session_start') && handlers.has('session_shutdown'));
    assert.ok([...handlers.values()].every((handler) => typeof handler === 'function'));
    return [...handlers.keys()];
  };
  assert.deepEqual(events(wrapper.default), events(configure));
  assert.equal(wrapper.summarizeToolCall, summarizeToolCall);
  assert.equal(wrapper.summarizeToolCall('read', { path: '/example/notes.md' }), 'Reading notes.md');
});

test('absent integrations preserve root lifecycle and shared host sampling; shutdown clears active IDs once', async (t) => {
  const h = await harness(t);
  const current = () => h.payload('pi/meta');
  assert.deepEqual([...h.live.keys()], ['', 'pi/meta', 'pi/detail']);
  assert.equal(h.live.get('').app, 'pi');
  assert.equal(h.live.get('').state, 'idle');
  assert.equal(current().persona, 'engineer');
  assert.equal(current().larva, false);
  assert.equal(current().sub, 0);
  assert.equal(current().mesh, '');
  assert.deepEqual(h.payload('pi/detail').subagents, []);
  assert.deepEqual(h.payload('pi/detail').cito_tx, []);
  assert.equal(current().sys.eco, true);
  assert.ok(validHostSys(current().sys));
  h.emit('agent_start');
  assert.equal(h.live.get('').state, 'working');
  assert.ok(validHostSys(current().sys));
  assert.equal(current().sys.cpu_pct, null);
  assert.equal(current().sys.eco, undefined);
  h.emit('ui_prompt_start', { title: 'password dialog-secret' });
  assert.equal(h.live.get('').state, 'blocked');
  assert.equal(h.live.get('').msg, 'Waiting for input');
  h.emit('ui_prompt_end');
  assert.equal(h.live.get('').state, 'working');
  h.emit('message_end', { message: { role: 'assistant', stopReason: 'error', errorMessage: 'provider-secret' } });
  h.emit('agent_settled', { aborted: false });
  assert.equal(h.live.get('').state, 'error');
  assert.equal(h.live.get('').msg, 'Agent run failed');
  assert.equal(current().sys.eco, true);
  h.emit('agent_start');
  assert.equal(current().sys.cpu_pct, null, 'wake starts a new CPU delta baseline');
  h.emit('agent_settled', { aborted: false });
  assert.equal(h.live.get('').state, 'done');
  const end = h.records.length;
  h.emit('session_shutdown');
  h.emit('session_shutdown');
  h.emit('agent_start');
  assert.equal(h.live.size, 0);
  assert.deepEqual(h.records.slice(end), ['', 'pi/meta', 'pi/detail'].map((id) => ({ id, state: 'clear' })));
  assert.doesNotMatch(JSON.stringify(h.records), /provider-secret|dialog-secret/);
});

test('hosts with dedicated telemetry still publish session status without a Pi sensor probe', async (t) => {
  const h = await harness(t, { options: { createSampler: () => null } });
  await h.emit('agent_start');
  await h.pulse();
  assert.equal(h.live.get('').state, 'working');
  assert.equal(h.payload('pi/meta').sys, null);
});

test('delayed native host sampling leaves Pi events and pulses live, then publishes sys without another trigger', async (t) => {
  const reads = [];
  const h = await harness(t, { options: { createSampler: () => createHostSysSampler({
    platform: 'darwin', readSensors: null, readCpus: () => [], readLoad: () => [0, 0, 0], readTotalMemory: () => 32768,
    readSysctl: () => '2',
    readVmStat: (signal) => new Promise((resolve) => { reads.push({ signal, resolve }); }),
  }) } });
  const meta = () => h.payload('pi/meta');
  const vmStat = 'Mach Virtual Memory Statistics: (page size of 4096 bytes)\nPages active: 2.\nPages wired down: 1.\nPages occupied by compressor: 1.';
  await h.emit('agent_start');
  await h.emit('tool_execution_start', { toolCallId: 'read-1', toolName: 'read' });
  assert.equal(h.live.get('').state, 'working');
  assert.equal(meta().tool, 'read');
  assert.equal(meta().sys, null);
  h.statusMap.set('reminders', '2 reminders');
  await h.pulse();
  assert.equal(meta().rem, 2);
  assert.equal(meta().sys, null);
  assert.equal(reads.length, 1);

  reads[0].resolve(vmStat);
  await flush();
  assert.ok(validHostSys(meta().sys));
  assert.equal(meta().sys.mem_pct, 50);
  assert.equal(meta().sys.pressure, 'warn');
  assert.equal(meta().sys.ts, EPOCH);

  h.advance(5_000);
  await h.pulse();
  assert.equal(reads.length, 2);
  assert.equal(meta().sys.ts, EPOCH, 'keep the previous sample during a refresh');
  h.emit('session_shutdown');
  assert.ok(reads[1].signal.aborted);
  const afterShutdown = h.records.length;
  reads[1].resolve(vmStat);
  await flush();
  assert.equal(h.records.length, afterShutdown);
  assert.equal(h.live.size, 0);
});

test('Eco reports fresh hardware observations without per-pulse OSC traffic or utilization probes', async (t) => {
  let sensorReads = 0;
  let cpuReads = 0;
  const h = await harness(t, { options: { createSampler: () => createHostSysSampler({
    platform: 'darwin', readCpus() { cpuReads++; return []; },
    readSensors() { sensorReads++; return { cpu_temp_c: 41 + sensorReads, fan_rpm: 0 }; },
  }) } });
  const sys = () => h.payload('pi/meta').sys;
  assert.deepEqual(sys(), { ts: EPOCH, cpu_pct: null, mem_pct: null, eco: true, cpu_temp_c: 42, fan_rpm: 0 });
  await flush();
  await h.pulse();
  const frames = () => h.records.filter(frame => frame.id === 'pi/meta').length;
  const before = frames();
  for (let i = 0; i < 5; i++) { h.advance(5_000); await h.pulse(); }
  assert.equal(frames(), before);
  h.advance(5_000);
  await h.pulse();
  assert.equal(sys().ts, EPOCH + 30_000);
  assert.equal(sys().cpu_temp_c, 43);
  assert.equal(frames(), before + 1);
  assert.equal(sensorReads, 2);
  assert.equal(cpuReads, 0);
});

test('late sampler completion cannot overwrite a new wake cycle or republish after shutdown', async (t) => {
  const probes = [];
  const h = await harness(t, { options: { createSampler: () => ({
    sampleAsync: () => new Promise((resolve) => { probes.push(resolve); }),
    resetBaseline() {}, // Model a reader that cannot cancel pending I/O.
  }) } });
  const meta = () => h.payload('pi/meta');
  h.emit('agent_start');
  h.emit('agent_settled', { aborted: false });
  assert.equal(meta().sys.eco, true);
  h.emit('agent_start');
  assert.equal(probes.length, 2);
  probes[0]({ ts: EPOCH, cpu_pct: 10, mem_pct: 10 });
  await flush();
  assert.equal(meta().sys, null);
  probes[1]({ ts: EPOCH + 1, cpu_pct: 20, mem_pct: 20 });
  await flush();
  assert.equal(meta().sys.mem_pct, 20);

  await h.pulse();
  assert.equal(probes.length, 3);
  h.emit('session_shutdown');
  const afterShutdown = h.records.length;
  probes[2]({ ts: EPOCH + 2, cpu_pct: 30, mem_pct: 30 });
  await flush();
  assert.equal(h.records.length, afterShutdown);
  assert.equal(h.live.size, 0);
});

const PLAN = `version: 1
project: 'Build pipeline' # tracked
phases: # generated
- id: v0
  name: Foundation
  status: completed
  steps:
  - id: v0.1
    status: skipped
- id: v1
  name: 'Deploy to
    buildbox'
  status: in_progress
  steps:
  - id: v1.1
    status: 'done' # accepted
  - id: v1.2
    name: Build binaries
    agent: software-engineer
    claimed_by: executor
    description: |
      - id: ignored
        status: done
    status: claimed
    depends_on:
    - v0.1
  - id: v1.3
    name: Run checks
    status: pending
    depends_on: ['v1.2', "v1.1"] # waiting on v1.2
`;

test('Larva presence does not depend on the displayed persona', async (t) => {
  const branch = [];
  const h = await harness(t, { branch, statuses: [['larva-persona', '🎭 engineer']] });
  const seen = () => {
    const { persona, larva } = h.payload('pi/meta');
    return [persona, larva];
  };
  assert.deepEqual(seen(), ['engineer', true]);
  h.statusMap.clear();
  h.emit('session_info_changed');
  assert.deepEqual(seen(), ['engineer', false]);
  branch.push({ type: 'custom', customType: 'larva-active-persona-commit', data: { persona_id: 'engineer' } });
  h.emit('session_info_changed');
  assert.deepEqual(seen(), ['engineer', true]);
});

test('counts numeric active, awaiting and stalled segments without counting text or markers alone', async (t) => {
  const h = await harness(t);
  for (const [badge, expected] of [
    ['🤖 3 · 12 ❓ · 2 🛑', 17], ['🤖 4 ?', 4], ['🤖 2 🛑 · 5', 7],
    ['subagents: 2 · 1 ❔ · 6 🛑', 9], ['🤖 ? · 1 🛑 · updated 12s ago', 1],
  ]) {
    h.statusMap.set('larva-subagents', `\x1b[33m${badge}\x1b[0m`);
    await h.pulse();
    assert.equal(h.payload('pi/meta').sub, expected, badge);
    assert.equal(h.payload('pi/meta').sys.eco, undefined);
  }
  h.statusMap.delete('larva-subagents');
  await h.pulse();
  assert.equal(h.payload('pi/meta').sub, 0);
  assert.equal(h.payload('pi/meta').sys.eco, true);
});

test('Larva runtime replies own readiness, lease and counts; summary pushes and pulses refresh detailed runs', async (t) => {
  const bus = new EventEmitter();
  const events = { emit: bus.emit.bind(bus), on(name, handler) {
    bus.on(name, handler);
    return () => bus.off(name, handler);
  } };
  const change = 'larva:runtime-state-changed:v1';
  const signals = process.listeners('SIGCONT');
  const run = { taskId: 'child-1', personaId: 'auditor', status: 'running', phase: 'tool_running',
    startedAtMs: EPOCH - 2_000, updatedAtMs: EPOCH - 1_000, toolCallCount: 0,
    model: '\x1b[32mexample/test-model\x1b[0m', thinking: 'medium', activeTool: 'read', liveThinking: false };
  let runtime = { readiness: 'initializing' };
  let reads = 0;
  const query = 'larva:get-runtime-state:v1';
  const replyToQuery = ({ includeActiveRuns, reply }) => {
    assert.equal(includeActiveRuns, true);
    reads++;
    reply(runtime);
  };
  bus.on(query, replyToQuery);
  const h = await harness(t, { events, statuses: [['larva-persona', 'Larva: stale'], ['larva-subagents', '🤖 9']] });
  await flush(); // Settle the initial Git refresh before counting queries from pushes.
  const meta = () => h.payload('pi/meta');
  const rows = () => h.payload('pi/detail').subagents;
  const observed = () => [meta().persona, meta().sub, rows()];
  assert.deepEqual(observed(), ['none', 0, []]);
  assert.equal(meta().sys.eco, true);
  assert.equal(bus.listenerCount(change), 1);
  assert.equal(process.listenerCount('SIGCONT'), signals.length + 1);

  runtime = { readiness: 'ready', activePersona: { id: 'auditor' }, lease: { originPersonaId: 'orchestrator' },
    subagents: { inFlightTotal: 3, activeRuns: [] } };
  const beforePush = reads;
  bus.emit(change, { readiness: 'ready' });
  bus.emit(change, { readiness: 'ready' });
  await flush();
  assert.equal(reads, beforePush + 1, 'a burst of summary pushes requests one detailed snapshot');
  assert.deepEqual(observed(), ['orchestrator->auditor', 3, []]);
  assert.equal(meta().sys.eco, undefined);

  runtime.readiness = 'reloading';
  runtime.subagents.activeRuns = [run];
  await h.pulse();
  const projected = { id: 'child-1', persona: 'auditor', status: 'running', phase: 'tool_running',
    started_at: EPOCH - 2_000, updated_at: EPOCH - 1_000, tool_call_count: 0, model: 'example/test-model',
    thinking_level: 'medium', active_tool: 'read', thinking: false, age_s: 2 };
  assert.deepEqual(observed(), ['orchestrator->auditor', 3, [projected]]);
  run.toolCallCount++;
  await h.pulse();
  assert.deepEqual(rows(), [{ ...projected, tool_call_count: 1 }]);

  runtime = { readiness: 'stopped' };
  bus.emit(change);
  await flush();
  assert.deepEqual(observed(), ['none', 0, []]);
  bus.off(query, replyToQuery);
  await h.pulse();
  assert.deepEqual(observed(), ['stale', 9, []]);

  // Replacing the start context and shutting down both release the old handlers.
  const oldSignal = process.listeners('SIGCONT').at(-1);
  bus.emit(change);
  await h.emit('session_start');
  assert.equal(bus.listenerCount(change), 1);
  assert.equal(process.listenerCount('SIGCONT'), signals.length + 1);
  assert.ok(!process.listeners('SIGCONT').includes(oldSignal));
  bus.emit(change);
  h.emit('session_shutdown');
  const end = h.records.length;
  await flush();
  assert.equal(h.records.length, end);
  assert.equal(bus.listenerCount(change), 0);
  assert.deepEqual(process.listeners('SIGCONT'), signals);
});

test('SIGCONT replays all live OSC records without a payload change', async (t) => {
  const h = await harness(t, { plan: PLAN });
  const live = [...h.live.values()];
  const end = h.records.length;
  h.emit('session_info_changed');
  assert.equal(h.records.length, end, 'ordinary publish deduplicates unchanged payloads');
  process.emit('SIGCONT');
  assert.deepEqual(h.records.slice(end), live);
});

test('observes all four optional integrations, then clears stale optional projections', async (t) => {
  const branch = [{ type: 'custom', customType: 'nunc.memory', data: { nunc: { slots: [
    { id: 's1', text: '## Test evidence\r\n\r\n  Authorization: Digest synthetic-slot-secret\r\nKeep receipt' },
    { id: 's2', text: 'Keep test evidence\nNo heading here' },
  ] } } }];
  const h = await harness(t, { plan: PLAN, branch, statuses: [
    ['larva', '\x1b[33m🎭 orchestrator\x1b[0m'], ['larva-subagents', '🤖 1 · 2 🛑'], ['reminders', '⏰ 1'],
    ['cito', '\x1b[32mCito · workstation (3)\x1b[0m'], ['nunc', '🧠 1'],
  ] });
  assert.deepEqual([...h.live.keys()], ['', 'pi/meta', 'pi/detail', 'pi/nunc', 'vectl/plan']);
  const meta = h.payload('pi/meta');
  assert.equal(meta.sid, 'session-alice');
  assert.equal(meta.persona, 'orchestrator');
  assert.equal(meta.larva, true);
  assert.equal(meta.sub, 3);
  assert.equal(meta.rem, 1);
  assert.equal(h.live.get('pi/meta').title, `${personaIcon('orchestrator')} orchestrator`);
  assert.equal(meta.mesh, 'workstation (3)');
  assert.deepEqual(decodeMesh(meta.mesh), { v: 1, label: 'workstation', unread_count: 3 });
  assert.deepEqual(h.payload('pi/nunc').slots, [
    { id: 's1', head: '## Test evidence · [redacted] Keep receipt' }, { id: 's2', head: 'Keep test evidence No heading here' },
  ]);
  assert.deepEqual(h.payload('vectl/plan'), {
    v: 1, project: 'Build pipeline', total_phases: 2, done_phases: 1, complete: false, more_phases: 0, parallel_count: 0,
    total_steps: 4, done_steps: 2, rem_total_steps: 3, rem_done_steps: 1, rem_claimed_steps: 1,
    pipeline: [{ id: 'v1', name: 'Deploy to buildbox', status: 'in_progress', done: 1, claimed: 1, total: 3 }],
    phases: [{ id: 'v0', status: 'done', total_steps: 1, done_steps: 1 }, { id: 'v1', status: 'in_progress', total_steps: 3, done_steps: 1 }],
    active: { id: 'v1', name: 'Deploy to buildbox', status: 'in_progress', done: 1, claimed: 1, total: 3, omitted_steps: 0,
      steps: [{ id: 'v1.2', name: 'Build binaries', status: 'claimed', agent: 'executor', locked: false, depends_on: ['v0.1'] },
        { id: 'v1.3', name: 'Run checks', status: 'pending', locked: true, depends_on: ['v1.2', 'v1.1'] }] },
    last_phase: { id: 'v1', name: 'Deploy to buildbox', done: 1, total: 3 }, omitted: 0,
  });
  assert.equal(h.live.get('vectl/plan').progress, '33');
  h.emit('tool_execution_start', { toolCallId: 'a', toolName: 'larva_subagent', args: { persona_id: 'executor' } });
  h.emit('tool_execution_end', { toolCallId: 'a', toolName: 'larva_subagent', isError: false,
    result: { details: { status: 'accepted', task_id: 'child-run', run_epoch: 'epoch-1' } } });
  assert.deepEqual(h.payload('pi/detail').subagents, [{ id: 'child-run', persona: 'executor', status: 'accepted', age_s: 0 }]);
  h.emit('message_end', { message: { role: 'custom', customType: 'larva-subagent-result',
    details: { task_id: 'child-run', run_epoch: 'epoch-1' } } });
  assert.deepEqual(h.payload('pi/detail').subagents, []);
  h.emit('tool_execution_start', { toolCallId: 'b', toolName: 'mcp__local__cito_send' });
  h.emit('tool_execution_end', { toolCallId: 'b', toolName: 'mcp__local__cito_send', isError: false,
    result: { structuredContent: { ok: true, signal_id: 'sent-1', to: 'bob' } } });
  assert.deepEqual(h.payload('pi/detail').cito_tx, [{ to: 'bob', sig: 'sent-1', ts: EPOCH }]);
  h.statusMap.clear();
  h.emit('session_tree');
  assert.equal(h.payload('pi/meta').persona, 'engineer');
  assert.equal(h.payload('pi/meta').mesh, '');
  assert.deepEqual(h.payload('pi/detail').subagents, []);
  assert.deepEqual(h.payload('pi/detail').cito_tx, []);
  assert.ok(!h.live.has('pi/nunc'));
  await rm(h.planPath);
  await h.pulse();
  assert.ok(!h.live.has('vectl/plan'));
  assert.deepEqual(h.records.filter((r) => r.state === 'clear').map((r) => r.id), ['pi/nunc', 'vectl/plan']);
});

test('Nunc replays checkpoints in branch order without resurrecting older slots', async (t) => {
  const slots = [{ id: 's1', text: 'Build evidence' }];
  const manual = (data) => ({ type: 'custom', customType: 'nunc.memory', data });
  const compaction = (summary, details) => ({ type: 'compaction', summary, details });
  const prefix = 'Nunc working memory (session-local):';
  const branch = [manual({ nunc: { slots } })];
  const h = await harness(t, { branch, statuses: [['nunc', '🧠 1']] });
  const visible = () => h.payload('pi/nunc')?.slots;
  const publish = (entry) => { branch.push(entry); h.emit('session_compact'); };
  assert.deepEqual(visible(), [{ id: 's1', head: 'Build evidence' }]);
  publish(compaction(`${prefix}\n${JSON.stringify([{ id: 's2', text: 'Checkpoint' }])}`));
  assert.deepEqual(visible(), [{ id: 's2', head: 'Checkpoint' }]);
  publish(compaction('Legacy summary'));
  assert.deepEqual(visible(), [{ id: 'legacy', head: 'Legacy summary' }]);
  for (const reset of [compaction(`${prefix}\n[`), compaction(`${prefix}\n{}`), compaction(prefix), compaction(''),
    compaction('Ignored legacy text', { nunc: { slots: [] } }), manual(), manual({ nunc: { slots: {} } }), manual({ nunc: { slots: [] } })]) {
    publish(compaction(`${prefix}\ncorrupt`, { nunc: { slots } }));
    assert.deepEqual(visible(), [{ id: 's1', head: 'Build evidence' }], 'structured details take precedence');
    publish(reset);
    assert.equal(visible(), undefined);
    assert.equal(h.records.at(-1).state, 'clear');
  }
  publish(manual({ nunc: { slots } }));
  for (const status of ['🧠 0', '🧠 ×', 'disabled', undefined]) {
    h.statusMap.set('nunc', '🧠 1');
    h.emit('session_info_changed');
    assert.equal(visible().length, 1);
    if (status === undefined) h.statusMap.delete('nunc');
    else h.statusMap.set('nunc', status);
    h.emit('session_info_changed');
    assert.equal(visible(), undefined);
  }
});

test('projects full meta/detail telemetry, preserving semantic tool durations and the usage envelope', async (t) => {
  const branch = [{ type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'Build test fixtures' }] } }];
  const entries = [...branch,
    { type: 'message', message: { role: 'assistant', usage: { input: 50, output: 30, cacheRead: 40, cacheWrite: 10, cost: { total: 0.125 } } } },
    { type: 'message', message: { role: 'toolResult', usage: { input: 5, output: 3, cacheRead: 2 } } },
    { type: 'compaction', usage: { input: 7, output: 4, cost: 0.025 } },
  ];
  const h = await harness(t, { branch, entries, statuses: [['nunc', '🧠 ↻4·working']],
    gitBranch: 'feature/ready', getContextUsage: () => ({ percent: 25, tokens: 32_000, contextWindow: 128_000 }) });
  const detail = () => h.payload('pi/detail');
  const meta = () => h.payload('pi/meta');
  assert.equal(detail().intent, 'Build test fixtures');
  h.emit('message_end', { message: { role: 'assistant', content: [{ type: 'text', text: 'Fixtures drafted' }] } });
  h.emit('agent_start');
  h.emit('tool_execution_start', { toolCallId: 'test-1', toolName: 'bash', args: { command: 'node --test token=opaque' } });
  h.emit('ui_prompt_start', { kind: 'confirm', title: 'Never project prompt titles' });
  assert.deepEqual(meta(), {
    v: 1, sid: 'session-alice', blocked_kind: 'permission', persona: 'engineer', larva: false, sub: 0, rem: 0,
    mesh: '', sys: { ts: EPOCH, cpu_pct: null, mem_pct: 50, mem_used_bytes: 16384, mem_total_bytes: 32768,
      load1: 0.5, cores: 1, swap_gb: 1, pressure: 'warn', cpu_temp_c: 48.5, gpu_temp_c: 44, battery_temp_c: 29, fan_rpm: 0 },
    nunc: '↻4', nunc_count: 4, ctx: 25, win: '128k', cache: 40, cost: 0.15,
    model: 'test-model', provider: 'example', think: 'medium', branch: 'feature/ready', tool: 'bash', last: 'Fixtures drafted',
  });
  assert.deepEqual(detail().usage, { turns: 1, ctx_tok: 32000, win_tok: 128000, in_tok: 62, out_tok: 37, cache_tok: 52 });
  assert.deepEqual(detail().in_flight, [{ id: 'test-1', name: 'bash', summary: 'Running tests', started_at: EPOCH }]);
  h.emit('ui_prompt_end');
  assert.equal(meta().blocked_kind, undefined);
  h.advance(23);
  h.emit('tool_execution_end', { toolCallId: 'test-1', toolName: 'bash', isError: false });
  assert.equal(meta().tool, '');
  assert.deepEqual(detail().in_flight, []);
  h.emit('tool_execution_end', { toolCallId: 'missing', toolName: 'grep', isError: true, durationMs: 42.6,
    result: { content: [{ type: 'text', text: 'Unstructured failure details' }] } });
  assert.deepEqual(detail().tools, [
    { name: 'grep', summary: 'Searching files', ms: 43, err: true },
    { name: 'bash', summary: 'Running tests', ms: 23 },
  ]);
  assert.equal(meta().last, 'Fixtures drafted');
  assert.doesNotMatch(JSON.stringify(h.records), /opaque|Never project|Unstructured failure/);
  entries.push({ type: 'message', message: { role: 'assistant', usage: { input: 90, cacheRead: 10, output: 5 } } });
  h.emit('turn_end');
  assert.equal(meta().cache, 10);
  assert.equal(detail().usage.turns, 2);
  entries.push({ type: 'message', message: { role: 'assistant', usage: { input: 100, cacheRead: 0, cacheWrite: 0 } } });
  h.emit('turn_end');
  assert.equal(meta().cache, 0, 'a cold cache with positive input is measured, not missing');
});

test('semantic summaries never expose shell strings, search inputs, or directory prefixes', () => {
  const cases = [
    ['bash', { command: 'cargo test -- opaque-shell-argument' }, 'Running tests'],
    ['bash', { command: 'echo private-shell-content' }, 'Running shell command'],
    ['read', { path: '/alice/private/notes.md' }, 'Reading notes.md'],
    ['\x1b[33m📖 read\x1b[0m', { path: '/alice/notes.md' }, 'Reading notes.md'],
    ['edit', { path: 'C:\\alice\\private\\notes.md', edits: ['never visible'] }, 'Editing notes.md'],
    ['write', { path: '/alice/Authorization: Digest synthetic-suffix\npublic.md' }, 'Editing [redacted] public.md'],
    ['read', { path: `/${'a'.repeat(60)}/Cookie: id=private; other=opaque` }, 'Reading [redacted]'],
    ['grep', { pattern: 'sensitive needle' }, 'Searching files'],
    ['find', { pattern: 'sensitive needle' }, 'Searching files'],
    ['mcp__local__codegraph_explore', { query: 'sensitive query' }, 'Exploring CodeGraph'],
    ['larva_subagent', { persona_id: 'executor', task: 'sensitive task' }, 'Dispatching executor'],
    ['larva_subagent_wait', {}, 'Waiting on subagents'],
    ['larva_subagent_select', {}, 'Waiting on subagents'],
    ['mcp__local__vectl_claim', {}, 'Claiming Vectl step'],
    ['mcp__local__vectl_complete', {}, 'Completing Vectl step'],
    ['mcp__local__vectl_mutate', {}, 'Updating Vectl plan'],
    ['echo_tool', { result: 'raw' }, 'echo_tool'],
  ];
  for (const [name, args, expected] of cases) assert.equal(summarizeToolCall(name, args), expected);
});

test('passively probes supervisor snapshots and falls back to precise accepted receipts', async (t) => {
  const symbol = Symbol.for('larva.0.9.native-subagent-supervisor');
  const original = Object.getOwnPropertyDescriptor(process, symbol);
  t.after(() => {
    if (original) Object.defineProperty(process, symbol, original);
    else delete process[symbol];
  });
  let snapshot = { runs: [{ task_id: 'child-1', persona_id: 'executor', status: 'running',
    active_tool: { name: 'bash' }, live_thinking: true, started_at: new Date(EPOCH - 2_000).toISOString() }] };
  let failProbe = false;
  process[symbol] = { async status(params) {
    assert.deepEqual(params, { scope: 'active', limit: 25 });
    if (failProbe) throw new Error('Supervisor unavailable');
    return snapshot;
  } };
  const h = await harness(t);
  const rows = () => h.payload('pi/detail').subagents;
  assert.deepEqual(rows(), [{ id: 'child-1', persona: 'executor', status: 'running', active_tool: 'bash', thinking: true, age_s: 2 }]);
  assert.equal(h.payload('pi/meta').sub, 1);
  assert.equal(h.payload('pi/meta').larva, true);
  failProbe = true;
  h.emit('tool_execution_start', { toolName: 'larva_subagent', toolCallId: 'dispatch', args: { persona_id: 'auditor' } });
  h.emit('tool_execution_end', { toolName: 'larva_subagent', toolCallId: 'dispatch', result: { content: [{ type: 'text',
    text: JSON.stringify({ status: 'accepted', task_id: 'child-2', run_epoch: 'epoch-1', task: 'never transmit' }) }] } });
  h.advance(3_000);
  await h.pulse();
  assert.deepEqual(rows(), [{ id: 'child-2', persona: 'auditor', status: 'accepted', age_s: 3 }]);
  process[symbol] = { captureFleet: () => [{ task_id: 'child-2', run_epoch: 'epoch-1', active_tool: { tool_name: 'read' }, thinking: false }] };
  await h.pulse();
  assert.deepEqual(rows(), [{ id: 'child-2', persona: 'auditor', status: 'accepted', active_tool: 'read', thinking: false, age_s: 3 }]);
  h.emit('message_end', { message: { role: 'custom', customType: 'larva-subagent-result', details: { task_id: 'child-2', run_epoch: 'other-epoch' } } });
  assert.equal(rows().length, 1);
  h.emit('message_end', { message: { role: 'custom', customType: 'larva-subagent-result', details: { task_id: 'child-2', run_epoch: 'epoch-1' } } });
  assert.deepEqual(rows(), []);
  process[symbol] = { status: () => snapshot };
  snapshot = { runs: [] };
  await h.pulse();
  assert.equal(h.payload('pi/meta').sub, 0);
  assert.doesNotMatch(JSON.stringify(h.records), /never transmit/);
});

test('samples git asynchronously, coalesces dirty triggers for 10s, and cancels work on shutdown', { timeout: 5_000 }, async (t) => {
  let unblock;
  let signal;
  let probes = 0;
  let activeCommands = 0;
  let markThirdStarted;
  const thirdStarted = new Promise((resolve) => { markThirdStarted = resolve; });
  const commandCalls = [];
  const h = await harness(t, { options: { async runGit(bin, [flag, config, policy, op, ...args], options) {
    assert.deepEqual([bin, flag, config, policy], ['git', '--no-optional-locks', '-c', 'core.fsmonitor=false']);
    assert.equal(options.timeout, 3000);
    assert.match(options.cwd, /[\\/]src$/);
    signal = options.signal;
    commandCalls.push([op, ...args]);
    activeCommands++;
    try {
      if (op === 'rev-parse') {
        probes++;
        if (probes === 1) await new Promise((resolve) => { unblock = resolve; });
        if (probes === 3) {
          markThirdStarted();
          await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
        }
        return { stdout: '/git/worktrees/buildbox\n/git\n' };
      }
      if (op === 'status') return { stdout: ' M notes.md\0?? new.txt\0' };
      assert.equal(op, 'diff');
      assert.ok(args.includes('--no-ext-diff') && args.includes('--numstat'));
      return { stdout: '3\t1\tnotes.md\0-\t-\timage.png\0' };
    } finally { activeCommands--; }
  } } });
  const complete = () => h.emit('tool_execution_end', { toolName: 'write', toolCallId: 'edit-1' });
  assert.equal(probes, 1);
  assert.equal(h.payload('pi/detail').git, null);
  complete();
  complete();
  assert.equal(h.payload('pi/detail').tools.length, 2, 'in-flight Git must not block tool telemetry');
  assert.equal(probes, 1);
  const firstGit = h.nextFrame('pi/detail');
  unblock();
  assert.deepEqual((await firstGit).payload.git, { dirty: 2, ins: 3, del: 1, wt: true });
  await flush();
  assert.equal(commandCalls.length, 3);
  h.advance(9_999);
  assert.equal(probes, 1);
  h.advance(1);
  complete();
  assert.equal(probes, 2);
  h.advance(10_000);
  await thirdStarted;
  assert.equal(probes, 3);
  h.emit('session_shutdown');
  await flush();
  assert.ok(signal.aborted);
  assert.equal(activeCommands, 0);
  assert.equal(h.pendingTimers(), 0);
  assert.equal(h.live.size, 0);
});

test('linked worktrees prefer the main plan, fall back locally, and refresh Git on metadata changes and a 30s pulse', { timeout: 5_000 }, async (t) => {
  const git = (cwd, ...args) => execFileSync('git', ['--no-optional-locks', ...args],
    { cwd, timeout: 1_000, killSignal: 'SIGKILL', stdio: 'pipe' });
  const commit = (cwd, message) => git(cwd, '-c', 'user.name=Alice', '-c', 'user.email=alice@example.com',
    '-c', 'commit.gpgsign=false', 'commit', '-qm', message);
  let samples = 0;
  const exec = promisify(execFile);
  const runGit = (bin, args, options) => {
    if (args.includes('rev-parse')) samples++;
    return exec(bin, args, options);
  };
  const h = await harness(t, { relativeCwd: 'src/pkg/lib', options: { runGit }, async prepare(root) {
    git(root, 'init', '--quiet', '--template=', '--initial-branch=main');
    await writeFile(join(root, 'notes.md'), 'original\nkeep\n');
    git(root, 'add', 'notes.md');
    commit(root, 'Add notes');
    await rm(join(root, 'src'), { recursive: true });
    git(root, 'worktree', 'add', '--quiet', '-b', 'buildbox', 'src');
    const worktree = join(root, 'src');
    await mkdir(join(worktree, 'pkg', 'lib'), { recursive: true });
    await writeFile(join(worktree, 'notes.md'), 'keep\nchanged\nnew\n');
    await writeFile(join(worktree, 'extra.md'), 'new file\n');
    await writeFile(join(worktree, 'plan.yaml'), PLAN.replace('Build pipeline', 'Worktree copy'));
    await writeFile(join(worktree, 'pkg', 'plan.yaml'), PLAN.replace('Build pipeline', 'Intermediate copy'));
    await writeFile(join(root, 'plan.yaml'), PLAN);
    await mkdir(join(root, '.git', 'vectl'));
    await writeFile(join(root, '.git', 'vectl', 'claims.json'), JSON.stringify({
      'key:v1.3': { branch: 'buildbox', agent: 'auditor' },
      'other:v1.3': { branch: 'other', agent: 'ignored' },
    }));
  } });
  const initial = h.payload('pi/detail');
  const detail = initial.git ? initial : (await h.nextFrame('pi/detail')).payload;
  assert.deepEqual(detail.git, { dirty: 4, ins: 2, del: 1, wt: true });
  const { active, project, rem_claimed_steps } = h.payload('vectl/plan');
  assert.equal(project, 'Build pipeline');
  assert.equal(rem_claimed_steps, 2);
  assert.deepEqual(active.steps.at(-1), { id: 'v1.3', name: 'Run checks', status: 'claimed',
    agent: 'auditor', locked: false, depends_on: ['v1.2', 'v1.1'] });
  await rm(h.planPath);
  await h.pulse();
  assert.equal(h.payload('vectl/plan').project, 'Worktree copy', 'fallback is the worktree root, not the nearest subdirectory');
  assert.equal(h.payload('vectl/plan').rem_claimed_steps, 2, 'main Git claims also apply to the fallback plan');

  const worktree = join(h.root, 'src');
  git(worktree, 'add', '.');
  commit(worktree, 'Accept worktree changes externally');
  h.advance(10_000);
  const clean = h.nextFrame('pi/detail');
  await h.pulse();
  assert.deepEqual((await clean).payload.git, { dirty: 0, ins: 0, del: 0, wt: true });
  assert.equal(h.payload('pi/meta').sys.eco, true, 'Git metadata changes refresh even in eco mode');

  const notes = join(worktree, 'notes.md');
  await writeFile(notes, 'Unstaged worktree-only edit\n');
  git(worktree, 'branch', 'same-tip');
  git(worktree, 'symbolic-ref', 'HEAD', 'refs/heads/same-tip');
  h.advance(10_000);
  const dirty = h.nextFrame('pi/detail');
  await h.pulse();
  assert.deepEqual((await dirty).payload.git, { dirty: 1, ins: 1, del: 3, wt: true }, 'HEAD alone can trigger refresh');

  await writeFile(notes, 'keep\nchanged\nnew\n');
  h.advance(25_000);
  await h.pulse();
  assert.equal(samples, 3, 'not yet due');
  h.advance(5_000);
  await h.pulse();
  assert.equal(samples, 3, 'eco mode skips the 30s sample when Git metadata is unchanged');
  h.emit('agent_start');
  const refreshed = h.nextFrame('pi/detail');
  await h.pulse();
  assert.equal(samples, 4);
  assert.deepEqual((await refreshed).payload.git, { dirty: 0, ins: 0, del: 0, wt: true });
});

test('walks up to the nearest ancestor plan outside a linked worktree', async (t) => {
  const h = await harness(t, { relativeCwd: 'src/pkg/lib', plan: PLAN, async prepare(root) {
    await mkdir(join(root, '.git'));
    await writeFile(join(root, 'src', 'plan.yaml'), PLAN.replace('Build pipeline', 'Nearest plan'));
  } });
  assert.equal(h.payload('vectl/plan').project, 'Nearest plan');
  await rm(join(h.root, 'src', 'plan.yaml'));
  await h.pulse();
  assert.equal(h.payload('vectl/plan').project, 'Build pipeline');
});

test('VECTL_PLAN_PATH resolves relative to cwd and an absent override never falls back', async (t) => {
  const previous = process.env.VECTL_PLAN_PATH;
  t.after(() => {
    if (previous === undefined) delete process.env.VECTL_PLAN_PATH;
    else process.env.VECTL_PLAN_PATH = previous;
  });
  process.env.VECTL_PLAN_PATH = 'selected.yaml';
  const h = await harness(t, { plan: PLAN, async prepare(root) {
    await writeFile(join(root, 'selected.yaml'), PLAN.replace('Build pipeline', 'Wrong ancestor'));
    await writeFile(join(root, 'src', 'selected.yaml'), PLAN.replace('Build pipeline', 'Explicit plan'));
  } });
  assert.equal(h.payload('vectl/plan').project, 'Explicit plan');
  await rm(join(h.root, 'src', 'selected.yaml'));
  await h.pulse();
  assert.equal(h.payload('vectl/plan'), undefined);
});

test('both phase indents preserve post-evidence fields, recorded status, and exact qualified dependencies', async (t) => {
  const body = `- id: v1
  steps:
  - id: build
    evidence: |
      status: pending
      - id: ignored
    status: done
  evidence: |
    status: done
  status: in_progress
- id: v2
  status: pending
  steps:
  - id: exact
    status: pending
    depends_on: [build]
  - id: qualified
    evidence: |
      depends_on: [not-a-step]
    status: pending
    depends_on: [v1.build]
  - id: other-phase
    status: pending
    depends_on: [v0.build]`;
  const plan = (indent) => `phases:\n${body.split('\n').map((line) => indent + line).join('\n')}\n`;
  const h = await harness(t, { plan: plan('') });
  for (const indent of ['', '  ']) {
    const source = plan(indent);
    await writeFile(h.planPath, source);
    await h.pulse();
    const { active, done_phases, total_steps } = h.payload('vectl/plan');
    assert.deepEqual([active.id, active.done, active.total, active.status, done_phases, total_steps],
      ['v1', 1, 1, 'in_progress', 0, 4], 'recorded status prevails even with all steps done');
    await writeFile(h.planPath, source.replace('status: in_progress', 'status: done'));
    await h.pulse();
    const verify = h.payload('vectl/plan').active;
    assert.equal(verify.id, 'v2');
    assert.deepEqual(verify.steps.map(({ id, locked, depends_on }) => [id, locked, depends_on]), [
      ['exact', false, ['build']], ['qualified', false, ['v1.build']], ['other-phase', true, ['v0.build']],
    ]);
  }
});

test('keeps phase IDs alongside display names when two phases share the same name', async (t) => {
  const plan = `project: Build\nphases:\n- id: v6.2\n  name: Verify\n  status: pending\n- id: v6.10\n  name: Verify\n  status: pending\n`;
  const h = await harness(t, { plan });
  const names = (rows) => rows.map(({ id, name }) => `${id}: ${name}`);
  const snapshot = () => h.payload('vectl/plan');
  assert.deepEqual(names(snapshot().pipeline), ['v6.2: Verify', 'v6.10: Verify']);
  assert.deepEqual(names([snapshot().active, snapshot().last_phase]), ['v6.2: Verify', 'v6.10: Verify']);
  await writeFile(h.planPath, plan.replace('status: pending', 'status: done'));
  await h.pulse();
  assert.deepEqual(names([snapshot().active]), ['v6.10: Verify']);
  assert.deepEqual(snapshot().phases.map(({ id, status }) => [id, status]), [['v6.2', 'done'], ['v6.10', 'pending']]);
});

test('only the active phase gets up to 120 Unicode code points of sanitized title', async (t) => {
  const title = '船🧭'.repeat(65);
  const expected = '船🧭'.repeat(60);
  const h = await harness(t, { plan: `project: Build\nphases:\n- id: lead\n  name: ${title}\n  status: in_progress\n` });
  const record = h.payload('vectl/plan');
  assert.equal(record.active.name, expected);
  assert.equal(record.pipeline[0].name, '船🧭'.repeat(6) + '船');
  assert.equal(record.last_phase.name, record.pipeline[0].name);
});

test('keeps long phase IDs distinct and counts unrepresentable phase rows as omitted', async (t) => {
  const prefix = 'v'.repeat(36);
  const ids = [`${prefix}.one`, `${prefix}.two`];
  const invalid = 'v'.repeat(129);
  const phase = (id, status) => `- id: ${id}\n  name: Verify\n  status: ${status}\n`;
  const plan = `project: Build\nphases:\n${phase(ids[0], 'in_progress')}${phase(ids[1], 'pending')}`;
  const h = await harness(t, { plan });
  const snapshot = () => h.payload('vectl/plan');
  const phaseIds = (rows) => rows.map(({ id }) => id);
  assert.deepEqual(phaseIds(snapshot().pipeline), ids);
  assert.deepEqual(phaseIds(snapshot().phases), ids);
  assert.equal(snapshot().active.id, ids[0]);
  assert.equal(snapshot().last_phase.id, ids[1]);

  await writeFile(h.planPath, plan.replace('in_progress', 'pending') + phase(invalid, 'in_progress'));
  await h.pulse();
  assert.deepEqual(phaseIds(snapshot().pipeline), ids);
  assert.deepEqual(phaseIds(snapshot().phases), ids);
  assert.equal(snapshot().total_phases, 3);
  assert.equal(snapshot().more_phases, 1);
  assert.equal(snapshot().omitted, 1);
  assert.equal(snapshot().active, null);
  assert.equal(snapshot().last_phase, null);
});

test('long plans expose a late phase leaving the pipeline without relying on the first eight phases', async (t) => {
  const plan = (done, total) => 'project: Build\nphases:\n' + Array.from({ length: total }, (_, i) => {
    const status = i < done ? 'done' : i === done ? 'in_progress' : 'pending';
    return `- id: v${i + 1}\n  status: ${status}\n  steps:\n  - id: test\n    status: ${status}\n`;
  }).join('');
  const h = await harness(t, { plan: plan(19, 22) });
  const snapshot = () => h.payload('vectl/plan');
  assert.equal(snapshot().active.id, 'v20');
  assert.equal(snapshot().pipeline[0].id, 'v20');
  await writeFile(h.planPath, plan(20, 22));
  await h.pulse();
  const next = snapshot();
  assert.equal(next.active.id, 'v21');
  assert.equal(next.pipeline[0].id, 'v21');
  assert.deepEqual(next.phases[0], { id: 'v20', status: 'done', total_steps: 1, done_steps: 1 });
  assert.deepEqual(next.phases.map(p => p.id), ['v20', 'v19', 'v18', 'v17', 'v16', 'v15', 'v21', 'v22']);
  assert.equal(next.omitted, 14);
  assert.equal(next.done_phases, 20);
  await writeFile(h.planPath, plan(22, 22));
  await h.pulse();
  assert.equal(snapshot().complete, true);
  assert.equal(snapshot().phases[0].id, 'v22');
  assert.equal(snapshot().phases.length, 8);
});

test('concurrent work survives an OSC prefix shorter than the queue without duplicating active steps', async (t) => {
  const queue = Array.from({ length: 6 }, (_, i) => `- id: q${i}\n  status: pending\n`).join('');
  const plan = `project: Build
phases:
- id: first
  status: active
  steps:
  - id: a
    status: claimed
- id: second
  status: in_progress
${queue}- id: third
  name: Check
  status: pending
  steps:
  - id: b
    status: done
  - id: c
    status: claimed
- id: fourth
  status: pending
  steps:
  - id: d
    status: done
  - id: e
    status: pending
`;
  const h = await harness(t, { plan });
  const record = h.payload('vectl/plan');
  assert.equal(record.active.id, 'first');
  assert.equal(record.parallel_count, 2);
  assert.equal(record.active.steps[0].id, 'a');
  assert.deepEqual(record.parallel, [{ id: 'third', name: 'Check', status: 'in_progress', done: 1, claimed: 1, total: 2 }]);
  const { parallel, future, other, extra } = phaseHorizon(record);
  assert.deepEqual(parallel.map((p) => p.id), ['second', 'third']);
  assert.equal(future[0].id, 'q0');
  assert.deepEqual(other, []);
  assert.equal(extra + future.length, 7);
});

test('the OSC budget drops secondary labels before any of six running IDs and progress counts', async (t) => {
  const name = 'a'.repeat(48);
  const running = Array.from({ length: 6 }, (_, i) =>
    `- id: v${101 + i}\n  name: ${name}\n  status: in_progress\n  steps:\n` +
    `  - id: step${i}\n    name: ${name}\n    status: claimed\n`).join('');
  const h = await harness(t, { plan: `project: Build\nphases:\n${running}` });
  const record = h.payload('vectl/plan');
  const { parallel, parallelExtra, extra, future } = phaseHorizon(record);
  assert.equal(record.parallel_count, 5);
  assert.equal(record.active.name, name);
  assert.equal(record.active.steps[0].id, 'step0');
  assert.deepEqual([record.active, ...parallel].map((row) => [row.id, row.done, row.claimed, row.total]),
    Array.from({ length: 6 }, (_, i) => ['v' + (101 + i), 0, 1, 1]));
  assert.equal(parallelExtra, undefined);
  assert.equal(extra, 0);
  assert.deepEqual(future, []);
  assert.ok(parallel.some((p) => !p.name || p.name.length < name.length));

  // A longer active name, including JSON escapes, may only spend spare frame space.
  const longName = name + '"🧭\\'.repeat(30);
  await writeFile(h.planPath, `project: Build\nphases:\n${running.replace('name: ' + name, 'name: ' + longName)}`);
  await h.pulse();
  const extended = h.payload('vectl/plan');
  assert.ok(longName.startsWith(extended.active.name));
  assert.ok(extended.active.name.length >= name.length);
  assert.deepEqual({ ...extended, active: { ...extended.active, name } }, record);
});

test('wire shedding keeps a completion and current work for long plans under pressure', async (t) => {
  const label = '船'.repeat(40);
  const done = Array.from({ length: 20 }, (_, i) => `- id: v${i + 1}\n  status: done\n`).join('');
  const open = Array.from({ length: 8 }, (_, i) => `- id: next${i}\n  status: pending\n  name: ${label}\n  steps:\n` +
    Array.from({ length: 12 }, (_, j) => `  - id: s${j}\n    name: ${label}\n    status: pending\n`).join('')).join('');
  const h = await harness(t, { plan: `project: ${label}\nphases:\n${done}${open}` });
  const next = h.payload('vectl/plan');
  assert.deepEqual(next.phases.map(p => p.id), ['v20']);
  assert.equal(next.omitted, 27);
  assert.equal(next.pipeline[0].id, 'next0');
  assert.equal(next.more_phases, 8 - next.pipeline.length);
  assert.equal(next.active.steps[0].id, 's0');
  assert.ok(next.active.omitted_steps > 0);
  assert.equal(next.active.omitted_steps, 12 - next.active.steps.length);
});

test('retains plan aggregates and exact omission counts when extended telemetry exceeds the wire cap', async (t) => {
  const label = '船'.repeat(40);
  const plan = `project: ${label}\nphases:\n` + Array.from({ length: 10 }, (_, phase) =>
    `  - id: v${phase}\n    status: ${phase ? 'pending' : 'in_progress'}\n    name: ${label}\n    steps:\n` +
    Array.from({ length: 18 }, (_, step) => `      - id: v${phase}.${step}\n        name: ${label}\n        status: ${step === 17 ? 'claimed' : 'pending'}\n`).join(''),
  ).join('');
  const h = await harness(t, { plan });
  const record = h.payload('vectl/plan');
  assert.equal(record.total_steps, 180);
  assert.equal(record.rem_claimed_steps, 10);
  assert.equal(record.more_phases, 10 - record.pipeline.length);
  assert.equal(record.omitted, 10 - record.phases.length);
  assert.equal(record.active.omitted_steps, 18 - record.active.steps.length);
  assert.equal(record.pipeline[0].id, 'v0');
  assert.equal(record.active.steps[0].id, 'v0.17');
  assert.ok(record.active.steps.length < 12);
  assert.ok(record.pipeline.length < 6);
  const { parallel, future, extra, parallelExtra = 0 } = phaseHorizon(record);
  assert.equal(parallel[0].id, 'v1');
  assert.equal(record.parallel_count, 9);
  assert.equal(parallel.length + parallelExtra, 9);
  assert.equal(extra, 0);
  assert.deepEqual(future, []);
});

test('a large batch reports exact concurrent omissions separately from the remaining queue', async (t) => {
  const phases = Array.from({ length: 24 }, (_, i) =>
    `- id: run-${i}\n  name: Build module ${i}\n  status: in_progress\n`).join('');
  const h = await harness(t, { plan: `project: Build\nphases:\n${phases}- id: deploy\n  status: pending\n` });
  const record = h.payload('vectl/plan');
  const { parallel, parallelExtra, extra } = phaseHorizon(record);
  assert.equal(record.parallel_count, 23);
  assert.ok(parallelExtra > 0);
  assert.equal(parallel.length + parallelExtra, 23);
  assert.equal(extra, 1);
});

test('intent retains human goals across transient turns and excludes attachments before redaction and clipping', async (t) => {
  const user = (text) => ({ type: 'message', message: { role: 'user', content: [{ type: 'text', text }] } });
  const attachment = `<file name="notes.md">\r\n${'attachment-only text '.repeat(60)}\r\n</file>`;
  const branch = [user('[TIMER_EVENT]\nDo not use system continuation text'),
    user(`${attachment}\r\n\r\nContinue the fixture conversion`)];
  const h = await harness(t, { branch });
  const intent = () => h.payload('pi/detail').intent;
  const submit = (prompt) => {
    h.emit('before_agent_start', { prompt });
    h.emit('agent_start');
    return intent();
  };
  assert.equal(intent(), 'Continue the fixture conversion');
  assert.equal(submit(`${attachment}\n\nVerify ${'船'.repeat(119)}\nAuthorization: Digest ${'synthetic-secret '.repeat(50)}`),
    `Verify ${'船'.repeat(119)} [redacted]`);
  const task = intent();
  for (const prompt of [attachment, '[TIMER_EVENT] Resume the queued work', '[LARVA_SUBAGENT_RESULT]\nChild completed']) {
    assert.equal(submit(prompt), task);
  }
  assert.equal(submit(`Review the results\n\n${attachment}`), 'Review the results');
  h.emit('session_tree');
  assert.equal(intent(), 'Continue the fixture conversion');
  assert.doesNotMatch(JSON.stringify(h.records), /attachment-only|synthetic-secret|Resume the queued work|Child completed/);
});

test('redacts complete CLI credentials before emitting the prompt intent', async (t) => {
  const h = await harness(t);
  const url = 'https://rex.example.com/ready';
  const carriers = [
    '-u alice:private', '-ualice:private', '-u "alice:two words"', "-u'alice:two words'",
    '--user alice:private', '--user=alice:private', "--user='alice:two words'",
    '--proxy-user "alice:two words"', '--proxy-user=alice:private',
    '--oauth2-bearer private', '--oauth2-bearer="two words"', "--oauth2-bearer 'two words'",
    '-H Basic private', 'Bearer key:opaque', 'Bearer "private text"', 'Basic:private',
    '"Authorization: Bearer private"', "'Proxy-Authorization:Basic private'",
    '"Cookie: id=private; preference=another"', "'Set-Cookie: id=private; HttpOnly'",
    '"Bearer private"', "'Basic private'", String.raw`"X-API-Key: escaped\"private"`,
  ];
  for (const [index, carrier] of carriers.entries()) {
    const target = `${url}/${index}`;
    h.emit('before_agent_start', { prompt: `curl ${carrier} ${target}` });
    h.emit('agent_start');
    assert.equal(h.payload('pi/detail').intent, `curl [redacted] ${target}`, carrier);
  }
  for (const [carrier, flag] of [
    ['-H "Authorization: Bearer secret"', '-H '],
    ["--header 'Proxy-Authorization:Basic private'", '--header '],
    ['--header="Proxy-Authorization: Negotiate synthetic-quoted"', '--header '],
    ['--header="Cookie: id=private; preference=another"', '--header '],
    ["--header='Set-Cookie: id=private; HttpOnly'", '--header '],
    [String.raw`-H "X-API-Key: escaped\"private"`, '-H '],
    [`-H 'Authorization: Bearer first'private`, '-H '],
    ['-H "Bearer private"', '-H '],
  ]) {
    h.emit('before_agent_start', { prompt: `curl ${carrier} https://example.com` });
    h.emit('agent_start');
    assert.equal(h.payload('pi/detail').intent, `curl ${flag}[redacted] https://example.com`, carrier);
  }
  const secretUrls = ['https://alice:private@rex.example.com', 'sftp://alice:private@rex.example.com',
    'git+ssh://alice:private@rex.example.com', 'custom://rex.example.com/ready?access_token=private',
    'https://workstation.example.com/oauth2/callback/synthetic-path-value'];
  for (const [index, urlWithSecret] of secretUrls.entries()) {
    const target = `sftp://rex.example.com/ready/${index}`;
    h.emit('before_agent_start', { prompt: `Check ${urlWithSecret} and ${target}` });
    h.emit('agent_start');
    assert.equal(h.payload('pi/detail').intent, `Check [redacted URL] and ${target}`);
  }
  const publicRequest = `curl -H 'Accept: application/json' ${url}`;
  h.emit('before_agent_start', { prompt: publicRequest });
  h.emit('agent_start');
  assert.equal(h.payload('pi/detail').intent, publicRequest);
  h.emit('before_agent_start', { prompt: 'Check \ud800' });
  h.emit('agent_start');
  assert.equal(h.payload('pi/detail').intent, 'Check \uFFFD');
});

test('redacts unquoted credential headers through EOF or the physical line break', async (t) => {
  const h = await harness(t);
  const carriers = [
    [`Authorization: Digest realm="synthetic realm", , username*=UTF-8''alice`, 'Accept:application/json'],
    [`Proxy-Authorization: Digest username*= utf-8'en'alice&private|suffix`, 'Host:workstation'],
    ['Proxy-Authorization: NTLM TlRMTVNTUAABAA= prose, next=synthetic', 'Content-Type:text/plain'],
    ['Proxy-Authorization: AWS4-HMAC-SHA256 Credential=synthetic/credential, SignedHeaders=host;x-date, Signature=synthetic-signature',
      'Accept:application/json'],
    ['Cookie: id=opaque:value; theme=blue', 'Host:workstation'],
    ['Set-Cookie: id=private; HttpOnly', 'Content-Type:text/plain'],
    ['X-API-Key:', 'Accept:application/json'],
    ['-H Authorization:Bearer private', 'Host:workstation'],
    ['--header=Authorization:Basic private', 'Accept:application/json'],
    ['--header Proxy-Authorization: Negotiate https://rex.example.com/ready', 'Content-Type:text/plain'],
    ['-HX-API-Key:synthetic:opaque', 'Host:workstation'],
    ['authorization: "private text"', 'Accept:application/json'],
    ['X-API-Key:Host:workstation', 'Content-Type:text/plain'],
    ['X-API-Key://opaque', 'Accept:application/json'],
    ['X-API-Key: https://rex.example.com/ready?secret=synthetic', 'Host:workstation'],
  ];
  for (const [carrier, neighbor] of carriers) {
    for (const [sep, expected] of [[' ', '[redacted]'], ['\n', `[redacted] ${neighbor}`], ['\r\n', `[redacted] ${neighbor}`]]) {
      const prompt = carrier + sep + neighbor;
      h.emit('before_agent_start', { prompt });
      h.emit('agent_start');
      assert.equal(h.payload('pi/detail').intent, expected, JSON.stringify(prompt));
    }
  }
  const prompt = 'curl -H Authorization: Digest username*= Host:workstation, next=\nAccept:application/json';
  h.emit('before_agent_start', { prompt });
  h.emit('agent_start');
  assert.equal(h.payload('pi/detail').intent, 'curl [redacted] Accept:application/json');
});

test('redacts JSON string credentials before clipping and preserves neighboring fields', async (t) => {
  const h = await harness(t);
  const intent = (prompt) => {
    h.emit('before_agent_start', { prompt });
    h.emit('agent_start');
    return h.payload('pi/detail').intent;
  };
  const value = JSON.stringify('synthetic "quoted" value\\with escapes; and spaces');
  for (const key of ['Token', 'SECRET', 'password', 'API_KEY', 'apiKey', 'api key', 'API-KEY', 'Authorization', 'bearer',
    'X-API-Key', 'access_token', 'AccessToken', 'refresh-token', 'refresh token', 'passwd', 'Proxy-Authorization', 'cookie', 'Set-Cookie',
    String.raw`\u0058-API-Key`, String.raw`x\u002dapi\u002dkey`, String.raw`\u0041uthorization`]) {
    assert.equal(intent(`{"${key}"\t:\n ${value}, "label": "ready"}`), '{[redacted], "label": "ready"}', key);
  }
  assert.equal(intent('{"Authorization":"Bearer synthetic-token", "cookie":"sid=synthetic; theme=dark"}'), '{[redacted], [redacted]}');
  assert.equal(intent('{"token_count": "ready", "label": "token"}'), '{"token_count": "ready", "label": "token"}');
  const prefix = '船'.repeat(120);
  assert.equal(intent(String.raw`${prefix} {"\u0058-API-Key":"${'x'.repeat(500)}", "ok":true}`), `${prefix} {[redacted], "ok":true}`);
  const invalid = String.raw`{"\uZZZZ":"ready", "\u006cabel":"ready"}`;
  assert.equal(intent(invalid), invalid);
  assert.doesNotMatch(JSON.stringify(h.records), /synthetic|x{10}/);
});

test('bounds other credential scrubbers at physical line breaks', async (t) => {
  const h = await harness(t);
  for (const [prompt, expected] of [
    ['Bearer\r\nHost:workstation', 'Bearer Host:workstation'],
    ['Basic Accept:application/json trailing', '[redacted] trailing'],
    ['Bearer: Host:workstation trailing', '[redacted] trailing'],
    ['--header=Basic  Content-Type:text/plain trailing', '[redacted] trailing'],
    ['Proxy-Authorization: tok\rAccept:application/json', '[redacted] Accept:application/json'],
    ['-H "Authorization: Bearer private\nAccept:application/json', '-H [redacted] Accept:application/json'],
    ["'Basic private\r\nHost:workstation", '[redacted] Host:workstation'],
    ['token\nAccept:application/json', 'token Accept:application/json'],
    ['OPTION=\nAccept:application/json', 'OPTION= Accept:application/json'],
    ['OPTION\n=public', 'OPTION =public'],
    ['token: "synthetic\nAccept:application/json', '[redacted] Accept:application/json'],
    ['--user "synthetic\nAccept:application/json', '[redacted] Accept:application/json'],
    ['\x1b[32m--oauth2-bearer\tprivate\x1b[0m\x7f\x85ok', '[redacted]  ok'],
  ]) {
    h.emit('before_agent_start', { prompt });
    h.emit('agent_start');
    assert.equal(h.payload('pi/detail').intent, expected, JSON.stringify(prompt));
  }
});

test('scrubs bounded assignments and tokens without rewriting benign URLs', async (t) => {
  const h = await harness(t);
  for (const [prompt, expected] of [
    ['Check https://rex.example.com/a=b', 'Check https://rex.example.com/a=b'],
    ['DEST=https://rex.example.com/ready?private', '[redacted]'],
    [String.raw`--safe-looking="escaped\"private"; show`, '[redacted]; show'],
    [String.raw`-u alice:two\ words retain`, '[redacted] retain'],
    ['Check ghp_synthetic eyJsynth.payload.signature!', 'Check [redacted] [redacted]!'],
    ['Check eyJ-fragment-ghp_synthetic!', 'Check eyJ-fragment-[redacted]!'],
    ['Check sk-synthetic github_pat_synthetic xoxb-synthetic AKIAsynthetic', 'Check [redacted] [redacted] [redacted] [redacted]'],
  ]) {
    h.emit('before_agent_start', { prompt });
    h.emit('agent_start');
    assert.equal(h.payload('pi/detail').intent, expected, prompt);
  }
});

test('correlation identities preserve clean IDs and omit anything the preview rewrites', async (t) => {
  const h = await harness(t);
  for (const sid of ['session-alice', 'e7e6fe8b-3d66-4ff0-9c9e-525df5966046', 'vectl-orchestrator',
    'alice@workstation', 'agent:pi:workstation:1234', '/home/alice/sessions/alice.jsonl']) {
    h.setSid(sid);
    h.emit('session_info_changed');
    assert.equal(h.payload('pi/meta').sid, sid);
    assert.equal(h.payload('pi/meta').sid_truncated, undefined);
  }
  for (const sid of ['alice\nworkstation', 'alice\tworkstation', 'alice\x00workstation',
    'alice\x1b[32m', ' alice', 'alice ', 'token=private', 'https://alice:private@workstation']) {
    h.setSid(sid);
    h.emit('session_info_changed');
    assert.equal(h.payload('pi/meta').sid, undefined, JSON.stringify(sid));
    assert.equal(h.payload('pi/meta').sid_truncated, true);
  }
});

test('bounds 50 KiB C7 scans before clipping', async (t) => {
  const h = await harness(t);
  const cases = [
    ['a. runs', 'a.'.repeat(25_000), 'a.'.repeat(192)],
    ['.a runs', '.a'.repeat(25_000), '.a'.repeat(192)],
    ['scheme runs before a URL', `${'a.'.repeat(12_500)} ${'.a'.repeat(12_500)} https://rex.example.com`, 'a.'.repeat(192)],
    ['12,500 Digest params', `Authorization: Digest ${'a=b,'.repeat(12_499)}a=b\nAccept:application/json`, '[redacted] Accept:application/json'],
    ['50 KiB Digest ext-value with BWS', `Authorization: Digest username*= UTF-8''${'x'.repeat(50 * 1024)}\nAccept:application/json`, '[redacted] Accept:application/json'],
    ['unclosed quote', `--user "${'x'.repeat(50_000)}\nAccept:application/json`, '[redacted] Accept:application/json'],
    ['incomplete JWT runs', 'eyJ-'.repeat(12_500), 'eyJ-'.repeat(96)],
  ];
  for (const [label, prompt, expected] of cases) {
    const start = performance.now();
    h.emit('before_agent_start', { prompt });
    const ms = performance.now() - start;
    t.diagnostic(`${label}: ${ms.toFixed(3)} ms`);
    assert.ok(ms < 50, `${label} took ${ms.toFixed(3)} ms`);
    h.emit('agent_start');
    assert.equal(h.payload('pi/detail').intent, expected);
  }
});

test('keeps meta correlation and numeric vitals when escaped text expands the frame', async (t) => {
  const escaped = '\\'.repeat(200);
  const sid = `alice-${escaped.slice(0, 122)}`;
  const h = await harness(t, { sid, gitBranch: escaped, model: { id: escaped, provider: escaped }, thinkingLevel: escaped,
    statuses: [['cito', `Cito · ${escaped}`], ['larva-persona', `Larva: ${'a'.repeat(80)}`]] });
  h.emit('agent_start');
  h.emit('message_end', { message: { role: 'assistant', content: [{ type: 'text', text: escaped }] } });
  const meta = h.payload('pi/meta');
  assert.equal(meta.sid, sid);
  assert.equal(meta.sid_truncated, undefined);
  assert.equal(meta.sys.swap_gb, 1);
  assert.equal(meta.last, '', 'optional text is shed before exact identifiers or vitals');
});

test('redacts physical lines in newly projected labels and limits Cito to receipt fields', async (t) => {
  const plan = PLAN.replace("'Deploy to\n    buildbox'", "'Authorization: Digest opaque-plan-header\n    buildbox'");
  const h = await harness(t, { plan, statuses: [['cito', 'Cito · Cookie: id=opaque-mesh-header\nworkstation']] });
  assert.equal(h.payload('pi/meta').mesh, '[redacted] workstation');
  assert.equal(h.payload('vectl/plan').active.name, '[redacted] buildbox');
  h.emit('message_end', { message: { role: 'assistant', stopReason: 'error', errorMessage: 'opaque-error-message',
    content: [{ type: 'text', text: 'opaque-error-content' }] } });
  const cito = (result) => h.emit('tool_execution_end', { toolCallId: 'tx', toolName: 'mcp__local__cito_send', result });
  cito({ structuredContent: { ok: false, content: [{ type: 'text', text: '{"signal_id":"bad","to":"ignored"}' }] } });
  assert.deepEqual(h.payload('pi/detail').cito_tx, []);
  cito({ structuredContent: { structuredContent: { ok: true, signal_id: 'sent-1', to: 'buildbox', hub: 'workstation',
    text: 'opaque-receipt-body' } } });
  cito({ details: { ok: true, signal_id: 'sent-1', to: 'duplicate', hub: 'workstation' } });
  cito({ details: { ok: true, signal_id: 'token=opaque-receipt-id', to: 'invalid' } });
  assert.deepEqual(h.payload('pi/detail').cito_tx, [{ sig: 'sent-1', to: 'buildbox', hub: 'workstation', ts: EPOCH }]);
  assert.doesNotMatch(JSON.stringify(h.records), /opaque-|duplicate/);
});

test('deduplicates Cito receipts by normalized hub and signal ID', async (t) => {
  const h = await harness(t);
  const work = 'w'.repeat(48);
  const send = (to, signal_id, hub) => h.emit('tool_execution_end', { toolCallId: 'tx', toolName: 'cito_send',
    result: { details: { to, signal_id, hub } } });
  send('alice', 'same-id', `${work}-one`);
  send('bob', 'same-id', `${work}-two`);
  send('ignored', 'same-id', `${work}-one`);
  send('carol', 'another-id', `${work}-one`);
  send('invalid', 'same-id', ' token=synthetic-hub');
  send('dave', 'same-id');
  send('eve', 'same-id');
  send('first', 'work:sig_123');
  send('ignored', 'sig_123', 'work');
  send('ignored', 'work:sig_123', 'work');
  send('second', 'home:sig_123', 'home');
  const detail = h.payload('pi/detail');
  assert.deepEqual(detail.cito_tx, [
    { to: 'second', sig: 'sig_123', hub: 'home', ts: EPOCH },
    { to: 'first', sig: 'sig_123', hub: 'work', ts: EPOCH },
    { to: 'eve', sig: 'same-id', ts: EPOCH },
    { to: 'dave', sig: 'same-id', ts: EPOCH },
    { to: 'carol', sig: 'another-id', hub: `${work}-one`, ts: EPOCH },
    { to: 'bob', sig: 'same-id', hub: `${work}-two`, ts: EPOCH },
    { to: 'alice', sig: 'same-id', hub: `${work}-one`, ts: EPOCH },
  ]);
  const model = projectCitoForPanels(undefined, [{ host_id: 'workstation', block_id: 'build', detail }]);
  assert.deepEqual(model.signals.filter(({ hub }) => hub === 'work' || hub === 'home').map(({ id }) => id),
    ['["home","sig_123"]', '["work","sig_123"]']);
});

test('crowded pi/detail sheds history and reduces intent before live subagents', async (t) => {
  const child = { taskId: 'r'.repeat(96), personaId: 'p'.repeat(40), status: 'running', phase: 'working',
    startedAtMs: EPOCH, updatedAtMs: EPOCH, toolCallCount: 12, model: 'm'.repeat(64),
    thinking: 'medium', activeTool: 't'.repeat(64), liveThinking: true };
  const h = await harness(t, { events: { emit(_name, { reply }) {
    reply({ readiness: 'ready', subagents: { inFlightTotal: 1, activeRuns: [child] } });
  } } });
  const detail = () => h.payload('pi/detail');
  h.emit('tool_execution_end', { toolCallId: 'sent', toolName: 'cito_send', result: { structuredContent: {
    ok: true, signal_id: 's'.repeat(100), to: 'a'.repeat(100),
  } } });
  assert.equal(detail().cito_tx.length, 1);
  assert.equal(detail().tools.length, 1);
  const intent = 'Draft: ' + '"'.repeat(377); // JSON escaping consumes nearly twice the preview's UTF-8 bytes.
  h.emit('before_agent_start', { prompt: intent });
  h.emit('agent_start');
  for (let i = 0; i < 5; i++) {
    h.emit('tool_execution_start', { toolCallId: `call-${i}-${'a'.repeat(118)}`, toolName: 'tool'.repeat(16) });
  }
  assert.deepEqual(detail().tools, []);
  assert.deepEqual(detail().cito_tx, []);
  assert.ok(detail().intent.length < intent.length);
  assert.deepEqual(detail().subagents.map(({ id }) => id), [child.taskId]);
  assert.ok(detail().in_flight.length > 0);
});

test('clips sanitized UTF-8, sheds whole JSON rows, and never projects shell args or results', async (t) => {
  const prefix = '船'.repeat(117);
  const h = await harness(t, {
    plan: PLAN, name: 'Build at https://alice:url-secret@rex.example.com/ready',
    statuses: [['nunc', '🧠 30'], ['larva', '🎭 orchestrator'], ['larva-subagents', '🤖 8']],
    branch: [{ type: 'custom', customType: 'nunc.memory', data: { nunc: { slots: Array.from({ length: 30 }, (_, i) => ({
      id: `s${i}`, text: `TOKEN=env-secret password: inline-secret ${'🛠'.repeat(1000)}`,
    })) } } }],
  });
  for (const [embedded, marker, tail] of [
    ['Authorization: Negotiate confidential\n', '[redacted]', 5],
    ['https://rex.example.com/oauth2/confidential ', '[redacted URL]', 4],
  ]) {
    h.emit('before_agent_start', { prompt: `${prefix} ${embedded}${'🛠'.repeat(1000)}` });
    h.emit('agent_start');
    assert.equal(h.payload('pi/detail').intent, `${prefix} ${marker} ${'🛠'.repeat(tail)}`);
  }
  for (let i = 0; i < 10; i++) h.emit('tool_execution_start', {
    toolCallId: `call-${i}-${'船'.repeat(38)}`, toolName: i ? `custom-${'船'.repeat(40)}` : 'bash',
    args: { command: 'run --token opaque-shell-value; echo private-shell-arg' },
  });
  assert.ok(h.payload('pi/detail').in_flight.length > 0 && h.payload('pi/detail').in_flight.length < 8);
  h.emit('tool_execution_end', { toolCallId: `call-0-${'船'.repeat(38)}`, toolName: 'bash', isError: true,
    result: { content: [{ type: 'text', text: 'private-tool-output' }] } });
  const memory = h.payload('pi/nunc');
  assert.equal(memory.count, 30);
  assert.ok(memory.slots.length > 0);
  assert.equal(memory.omitted, 30 - memory.slots.length);
  assert.match(memory.slots[0].head, /\[redacted\].*\[redacted\].*🛠/u);
  const decoded = JSON.stringify(h.records);
  assert.doesNotMatch(decoded, /confidential|Bearer|url-secret|env-secret|inline-secret|opaque-shell-value|private-shell-arg|private-tool-output|�/u);
  const end = h.records.length;
  h.emit('session_shutdown');
  assert.deepEqual(h.records.slice(end).map((r) => r.id).sort(), ['', 'pi/detail', 'pi/meta', 'pi/nunc', 'vectl/plan']);
  assert.ok(h.records.slice(end).every((r) => r.state === 'clear'));
});

test('does not compete with native Pi root status or emit terminal output in non-TUI sessions', async (t) => {
  const modern = await harness(t, { nativeRoot: true });
  modern.statusMap.set('larva-persona', '🎭 orchestrator');
  modern.emit('agent_start');
  assert.deepEqual(modern.renderFooter(), ['native model and usage', '🎭 orchestrator']);
  assert.equal(modern.payload('pi/meta').persona, 'orchestrator');
  assert.equal(modern.payload('pi/meta').branch, 'work');
  modern.emit('session_shutdown');
  assert.ok(modern.records.length > 0);
  assert.ok(modern.records.every(({ id }) => id !== ''));
  const headless = await harness(t, { mode: 'json' });
  headless.emit('agent_start');
  headless.emit('session_shutdown');
  assert.deepEqual(headless.records, []);
});

test('reads and caches multi-megabyte plan.yaml files (>1 MB) and refreshes on modification', async (t) => {
  const padding = `# ${'x'.repeat(120)}\n`.repeat(12_000); // >1.4 MB
  const makeYaml = (phaseStatus, stepStatus) => `project: BigProject\nphases:\n  - id: v1\n    name: Core\n    status: ${phaseStatus}\n    steps:\n      - id: v1.1\n        name: Ship\n        status: ${stepStatus}\n${padding}`;
  const h = await harness(t, { plan: makeYaml('active', 'claimed') });
  assert.equal(h.payload('vectl/plan')?.project, 'BigProject');
  assert.equal(h.payload('vectl/plan')?.rem_claimed_steps, 1);
  // Modify file and ensure cache invalidates via mtime/size.
  await writeFile(h.planPath, `${makeYaml('done', 'done')}\n# updated\n`);
  await h.pulse();
  assert.equal(h.payload('vectl/plan')?.complete, true);
});
