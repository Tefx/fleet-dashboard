import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import configure from '../extensions/rex-status-bridge.mjs';
import { decodeMesh } from '../src/core/cito-model.mjs';
import { validHostSys } from '../src/core/host-sys.mjs';
import { personaIcon } from '../src/core/persona.mjs';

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

async function harness(t, { nativeRoot = false, plan = '', branch = [], statuses = [], mode = 'tui', name = 'Build ready', sid = 'session-alice' } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'fleet-bridge-'));
  const cwd = join(root, 'src');
  const planPath = join(root, 'plan.yaml');
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(cwd);
  await writeFile(join(root, '.git'), 'gitdir: example\n');
  if (plan) await writeFile(planPath, plan);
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
  const ctx = {
    mode, hasUI: mode === 'tui', cwd,
    model: { id: 'test-model', provider: 'example' }, thinkingLevel: 'medium',
    getContextUsage: () => ({ percent: 20 }),
    sessionManager: { getBranch: () => branch, getSessionId: () => sid, getSessionName: () => name },
    ui: { setFooter(factory) { factory({ terminal }, {}, { getExtensionStatuses: () => statusMap }); } },
  };
  configure({ on(event, handler) { assert.ok(!handlers.has(event)); handlers.set(event, handler); } });
  const emit = (event, data = {}) => handlers.get(event)({ type: event, ...data }, ctx);
  t.after(() => emit('session_shutdown'));
  await emit('session_start');
  const nextFrame = (id) => new Promise((resolve) => {
    const listener = (record) => {
      if (record.id !== id) return;
      frameListeners.delete(listener);
      resolve(record);
    };
    frameListeners.add(listener);
  });
  return { planPath, records, live, statusMap, emit, nextFrame, setSid: (value) => { sid = value; },
    payload: (id) => live.get(id)?.payload };
}

test('Pi entrypoint is an erasable wrapper around the standalone bridge', async () => {
  const source = await readFile(new URL('../extensions/rex-status-bridge.ts', import.meta.url), 'utf8');
  assert.match(source, /^\s*import type \{ ExtensionAPI \} from '@earendil-works\/pi-coding-agent';\s*import rexStatusBridgeImpl from '\.\/rex-status-bridge\.mjs';\s*export \* from '\.\/rex-status-bridge\.mjs';\s*export default function rexStatusBridge\(pi: ExtensionAPI\): void \{\s*rexStatusBridgeImpl\(pi\);\s*\}\s*$/);
  const js = await readFile(new URL('../extensions/rex-status-bridge.mjs', import.meta.url), 'utf8');
  const imports = [...js.matchAll(/^import\s+.*?['"]([^'"]+)['"];$/gm)].map((m) => m[1]);
  assert.equal([...js.matchAll(/\bimport\b/g)].length, imports.length);
  assert.deepEqual(imports.sort(), ['node:fs', 'node:fs/promises', 'node:path', 'node:util',
    '../src/core/host-sys.mjs', '../src/core/persona.mjs', '../src/collectors/host-sys.mjs'].sort());
  assert.doesNotMatch(js, /\brequire\s*\(/);
  if (Boolean(process.features?.typescript)) {
    const { default: configurePi } = await import('../extensions/rex-status-bridge.ts');
    const events = (extension) => {
      const names = [];
      extension({ on: (name) => names.push(name) });
      return names;
    };
    assert.deepEqual(events(configurePi), events(configure));
  }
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
});

const PLAN = `version: 1
phases:
- id: v0
  status: done
  steps:
  - id: v0.1
    status: done
- id: v1
  status: in_progress
  steps:
  - id: v1.1
    status: 'done' # accepted
  - id: v1.2
    description: |
      - id: ignored
        status: done
    status: claimed
  - id: v1.3
    status: pending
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

test('observes all four optional integrations, then clears stale optional projections', { timeout: 12_000 }, async (t) => {
  const branch = [{ type: 'custom', customType: 'nunc.memory', data: { nunc: { slots: [{ id: 's1', text: 'Keep test evidence' }] } } }];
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
  assert.deepEqual(h.payload('pi/nunc').slots, [{ id: 's1', head: 'Keep test evidence' }]);
  const { total_phases, done_phases, complete, rem_total_steps, rem_done_steps, rem_claimed_steps } = h.payload('vectl/plan');
  assert.deepEqual([total_phases, done_phases, complete, rem_total_steps, rem_done_steps, rem_claimed_steps], [2, 1, false, 3, 1, 1]);
  assert.equal(h.live.get('vectl/plan').progress, '33');
  h.emit('tool_execution_start', { toolCallId: 'a', toolName: 'larva_subagent', args: { persona_id: 'executor' } });
  h.emit('tool_execution_end', { toolCallId: 'a', toolName: 'larva_subagent', isError: false,
    result: { details: { status: 'accepted', task_id: 'child-run', run_epoch: 'epoch-1' } } });
  assert.deepEqual(h.payload('pi/detail').subagents, [{ persona: 'executor', status: 'accepted' }]);
  h.emit('message_end', { message: { role: 'custom', customType: 'larva-subagent-result',
    details: { task_id: 'child-run', run_epoch: 'epoch-1' } } });
  assert.deepEqual(h.payload('pi/detail').subagents, []);
  h.emit('tool_execution_start', { toolCallId: 'b', toolName: 'mcp__local__cito_send' });
  h.emit('tool_execution_end', { toolCallId: 'b', toolName: 'mcp__local__cito_send', isError: false,
    result: { structuredContent: { ok: true, signal_id: 'sent-1', to: 'bob' } } });
  assert.deepEqual(h.payload('pi/detail').cito_tx, [{ to: 'bob', sig: 'sent-1' }]);
  h.statusMap.clear();
  h.emit('session_tree');
  assert.equal(h.payload('pi/meta').persona, 'engineer');
  assert.equal(h.payload('pi/meta').mesh, '');
  assert.deepEqual(h.payload('pi/detail').subagents, []);
  assert.deepEqual(h.payload('pi/detail').cito_tx, []);
  assert.ok(!h.live.has('pi/nunc'));
  await rm(h.planPath);
  const planCleared = h.nextFrame('vectl/plan');
  // The real unref'ed refresh interval must also run on Node 20.
  const keepAlive = setTimeout(() => {}, 12_000);
  try { assert.equal((await planCleared).state, 'clear'); }
  finally { clearTimeout(keepAlive); }
  assert.ok(!h.live.has('vectl/plan'));
  assert.deepEqual(h.records.filter((r) => r.state === 'clear').map((r) => r.id), ['pi/nunc', 'vectl/plan']);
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
  modern.emit('agent_start');
  modern.emit('session_shutdown');
  assert.ok(modern.records.length > 0);
  assert.ok(modern.records.every(({ id }) => id !== ''));
  const headless = await harness(t, { mode: 'json' });
  headless.emit('agent_start');
  headless.emit('session_shutdown');
  assert.deepEqual(headless.records, []);
});
