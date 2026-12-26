import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { listenWithHandover, loadConfig } from '../bin/fleet-hub.mjs';

const hub = fileURLToPath(new URL('../bin/fleet-hub.mjs', import.meta.url));
const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const loopback = '127.0.0.1';

async function dir(t, prefix = 'fleet-cli-') {
  const path = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

function child(t, args, env = process.env, cwd) {
  const proc = spawn(process.execPath, args, { env, cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  proc.stdout.on('data', (chunk) => { stdout += chunk; });
  proc.stderr.on('data', (chunk) => { stderr += chunk; });
  const result = once(proc, 'close').then(([code, signal]) => ({ code, signal, stdout, stderr }));
  t.after(async () => {
    if (proc.exitCode !== null || proc.signalCode !== null) { await result; return; }
    const timer = setTimeout(() => proc.kill('SIGKILL'), 2_000);
    try { proc.kill('SIGTERM'); await result; }
    finally { clearTimeout(timer); }
  });
  return { proc, result, out: () => stdout };
}

async function until(check) {
  const deadline = performance.now() + 4_000;
  for (;;) {
    const value = await check();
    if (value) return value;
    assert.ok(performance.now() < deadline, 'Expected condition did not settle');
    await delay(15);
  }
}

async function health(port, options = {}) {
  let response;
  try { response = await fetch(`http://${loopback}:${port}/health`, { signal: AbortSignal.timeout(300), ...options }); }
  catch { return null; }
  return response.ok ? response.json() : null;
}

async function freePort() {
  const server = createServer();
  server.listen(0, loopback);
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function peer(t, { app = 'fleet-hub', oldVersion = '0.0.1', pid = null, authToken, healthDelay = 0,
  entrypoint = 'fleet-hub.mjs', packageName = 'fleet-dashboard', bin = { 'fleet-hub': './bin/fleet-hub.mjs' },
  relative = false, npmLink, prefix, installPath = '', nodeFlags = [], scriptArgs = [] } = {}) {
  prefix ??= await dir(t, 'fleet CLI install-');
  const root = npmLink ? join(prefix, 'lib', 'node_modules', 'fleet-dashboard') : join(prefix, installPath);
  const script = join('bin', entrypoint);
  await mkdir(join(root, 'bin'), { recursive: true });
  if (packageName !== null) {
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: packageName, version: oldVersion, bin }));
  }
  // Model an older package with a real separate listener and controllable health latency.
  await writeFile(join(root, script), `
    import { readFileSync } from 'node:fs';
    import { createServer } from 'node:http';
    import { setTimeout as delay } from 'node:timers/promises';
    const { app, pid, bind, authToken, healthDelay } = ${JSON.stringify({ app, pid, bind: loopback, authToken, healthDelay })};
    const oldVersion = ${packageName === null ? JSON.stringify(oldVersion) : 'JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version'};
    let nextHealthDelay = healthDelay;
    const server = createServer(async (req, res) => {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname !== '/health') { res.writeHead(404).end(); return; }
      if (req.headers.authorization) console.log('authorization-seen');
      if (authToken && req.headers.authorization !== 'Bearer ' + authToken && url.searchParams.get('token') !== authToken) {
        res.writeHead(401).end();
        return;
      }
      const wait = nextHealthDelay;
      nextHealthDelay = 0;
      if (wait) await delay(wait);
      res.end(JSON.stringify({ ok: true, app, version: oldVersion, pid: pid ?? process.pid }));
    });
    server.listen(0, bind, () => console.log(server.address().port));
    process.on('SIGTERM', () => server.close(() => process.exit(0)));
  `);
  let entry = relative ? join(installPath, script) : join(root, script);
  if (npmLink) {
    await mkdir(join(prefix, npmLink));
    entry = join(prefix, npmLink, 'fleet-hub');
    await symlink(`../lib/node_modules/fleet-dashboard/${script}`, entry);
  }
  const listener = child(t, [...nodeFlags, entry, ...scriptArgs], process.env, prefix);
  const port = Number(await until(() => /^(\d+)\n/.exec(listener.out())?.[1]));
  return { ...listener, port, bind: loopback };
}

function replacement(t) {
  const server = createServer((_req, res) => res.end('replacement'));
  t.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return server;
}

test('CLI values override JSON config, which overrides validated defaults', async (t) => {
  const defaults = await loadConfig([]);
  assert.deepEqual(defaults, { bind: loopback, port: 4790, hosts: [{ host_id: 'local', endpoint: 'local' }],
    citoDb: 'auto', citoHost: 'local', maxClients: 16, allowedHosts: [] });
  const config = join(await dir(t), 'config.json');
  await writeFile(config, JSON.stringify({ bind: '::1', port: 4801, hosts: 'workstation=https://rex.example.com',
    maxClients: 3, citoDb: 'off', citoPort: 4912, citoHost: 'workstation', rexBin: '/example/rex',
    allowedHosts: ['buildbox'], authToken: 'example-token' }));
  assert.deepEqual(await loadConfig(['--port', '4802', '--config', config, '--max-clients', '64', '--allowed-hosts',
    'alice.example.com, workstation', '--cito-host', 'buildbox']), { bind: '::1', port: 4802,
    hosts: [{ host_id: 'workstation', endpoint: 'https://rex.example.com' }], maxClients: 64, citoDb: 'off',
    citoPort: 4912, citoHost: 'buildbox', rexBin: '/example/rex', allowedHosts: ['alice.example.com', 'workstation'],
    authToken: 'example-token' });
  for (const [flag, value] of [['--max-clients', '0'], ['--max-clients', '65'], ['--port', '0'], ['--port', '65536'],
    ['--cito-port', '1e3'], ['--hosts', 'alice=ssh://rex.example.com'], ['--allowed-hosts', 'alice,']]) {
    await assert.rejects(loadConfig([flag, value]), /Invalid/);
  }
});

test('one named identity directory is opt-in and can be overridden on the CLI', async (t) => {
  const config = join(await dir(t), 'config.json');
  await writeFile(config, JSON.stringify({ citoHub: 'work' }));
  assert.equal((await loadConfig(['--config', config])).citoHub, 'work');
  assert.equal((await loadConfig(['--config', config, '--cito-hub', 'work-2'])).citoHub, 'work-2');
  assert.equal((await loadConfig(['--cito-hub', 'Home-Lab'])).citoHub, 'Home-Lab');
  for (const value of ['', 'work:alice', 'a'.repeat(33), 'work\n', '--help', 'Local']) {
    await assert.rejects(loadConfig(['--cito-hub=' + value]), /Invalid citoHub/);
  }
});

test('config admits only a single RFC 6750 bearer token and does not echo invalid values', async (t) => {
  const valid = 'Az09-._~+/===';
  assert.equal((await loadConfig(['--auth-token', valid])).authToken, valid);
  const path = join(await dir(t), 'config.json');
  for (const invalid of ['two tokens', ' trailing ', 'token\n', 'token\tvalue', '\u00a0token', 'tok=en', '=', 'token:', 123]) {
    await writeFile(path, JSON.stringify({ authToken: invalid }));
    await assert.rejects(loadConfig(['--config', path]), { message: 'Invalid authToken: expected a single Bearer token' });
    if (typeof invalid === 'string') {
      await assert.rejects(loadConfig(['--auth-token', invalid]), { message: 'Invalid authToken: expected a single Bearer token' });
    }
  }
});

test('both version flags print the package version and do not start a server', async (t) => {
  for (const flag of ['--version', '-v']) {
    assert.deepEqual(await child(t, [hub, flag]).result, { code: 0, signal: null, stdout: `${version}\n`, stderr: '' });
  }
});

test('SIGTERM settles an open SSE connection and reaps the real Rex child', { timeout: 8_000 }, async (t) => {
  const path = await dir(t);
  const rexBin = join(path, 'rex');
  const marker = join(path, 'events-pid');
  await writeFile(rexBin, `#!${process.execPath}
const fs = require('node:fs');
if (process.argv.includes('events')) {
  fs.writeFileSync(process.env.FLEET_TEST_MARKER, String(process.pid));
  setInterval(() => {}, 1000);
} else process.stdout.write('{"complete_inventory":true,"panels":{}}');
`, { mode: 0o755 });
  const daemon = createServer((_req, res) => res.end('{"ok":true}'));
  t.after(() => new Promise((resolve) => { daemon.close(resolve); daemon.closeAllConnections(); }));
  daemon.listen(0, loopback);
  await once(daemon, 'listening');
  const citoConfig = join(path, 'cito-config.json');
  await writeFile(citoConfig, JSON.stringify({ daemonPort: daemon.address().port }));
  const port = await freePort();
  const env = { ...process.env, FLEET_TEST_MARKER: marker, CITO_CONFIG_PATH: citoConfig, FLEET_CITO_HUB: '' };
  delete env.CITO_DAEMON_PORT;
  const running = child(t, [hub, '--port', String(port), '--cito-db', 'off', '--rex-bin', rexBin, '--max-clients', '1',
    '--allowed-hosts', 'workstation', '--auth-token', 'example-token'], env);
  const headers = { authorization: 'Bearer example-token', host: 'workstation' };
  const model = await until(async () => {
    const value = await health(port, { headers });
    return value?.hosts_reachable === 1 && value.cito_lifecycle === 'running' && value;
  });
  assert.equal(model.pid, running.proc.pid);
  assert.equal(model.version, version);
  assert.equal(model.max_clients, 1);
  const pid = Number(await until(() => readFile(marker, 'utf8').catch(() => null)));
  assert.doesNotThrow(() => process.kill(pid, 0));
  const response = await fetch(`http://${loopback}:${port}/api/stream`, { headers, signal: AbortSignal.timeout(5_000) });
  const reader = response.body.getReader();
  t.after(() => reader.cancel().catch(() => {}));
  assert.equal(response.status, 200);
  assert.match(Buffer.from((await reader.read()).value).toString(), /event: snapshot/);
  assert.equal((await health(port, { headers })).connected_clients, 1);
  running.proc.kill('SIGTERM');
  assert.deepEqual(await running.result, { code: 0, signal: null, stdout: '', stderr: '' });
  // Node fetch may terminate or close the HTTP body depending on timing.
  assert.equal(await reader.read().then((x) => x.done, () => true), true);
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  assert.equal(await health(port, { headers }), null);
});

test('native same-UID version handover replaces the CLI listener from an absolute install path with spaces', { timeout: 8_000 }, async (t) => {
  const old = await peer(t, { scriptArgs: ['--bind', loopback] });
  const fresh = child(t, [hub, '--port', String(old.port), '--cito-db', 'off', '--cito-port', '1', '--rex-bin', '/nonexistent/rex']);
  if (existsSync('/.dockerenv')) {
    assert.match((await fresh.result).stderr, /EADDRINUSE/);
    const server = replacement(t);
    await listenWithHandover(server, old, { container: false });
    assert.equal(server.address().port, old.port);
  } else {
    const current = await until(async () => {
      const value = await health(old.port);
      return value?.pid === fresh.proc.pid && value;
    });
    assert.equal(current.version, version);
    fresh.proc.kill('SIGTERM');
    assert.equal((await fresh.result).code, 0);
  }
  assert.equal((await old.result).code, 0);
});

for (const npmLink of ['bin', '.bin']) {
  test(`macOS version handover replaces a CLI listener launched through ${npmLink}/fleet-hub with spaces`,
    { skip: process.platform !== 'darwin', timeout: 8_000 }, async (t) => {
      // The trailing argument yields a longer candidate that does not exist.
      const old = await peer(t, { npmLink, nodeFlags: ['--no-warnings', '--'], scriptArgs: ['--bind', loopback, hub] });
      assert.notEqual(version, '0.0.1');
      assert.equal((await health(old.port))?.pid, old.proc.pid);
      const fresh = child(t, [hub, '--port', String(old.port), '--cito-db', 'off', '--cito-port', '1', '--rex-bin', '/nonexistent/rex']);
      const current = await until(async () => {
        const value = await health(old.port);
        return value?.pid === fresh.proc.pid && value;
      });
      assert.equal(current.version, version);
      assert.deepEqual(await old.result, { code: 0, signal: null, stdout: `${old.port}\n`, stderr: '' });
      fresh.proc.kill('SIGTERM');
      assert.equal((await fresh.result).code, 0);
    });
}

for (const earlier of ['absent', 'directory', 'file']) {
  test(`macOS version handover resolves the full spaced entrypoint with an earlier suffix (${earlier})`,
    { skip: process.platform !== 'darwin', timeout: 8_000 }, async (t) => {
      const prefix = await dir(t);
      const short = join(prefix, 'tools/bin/fleet-hub');
      if (earlier === 'directory') await mkdir(short, { recursive: true });
      if (earlier === 'file') {
        await mkdir(join(prefix, 'tools/bin'), { recursive: true });
        await writeFile(short, '');
      }
      const old = await peer(t, { prefix, relative: true, installPath: 'tools/bin/fleet-hub sandbox/install' });
      const server = replacement(t);
      await listenWithHandover(server, old, { container: false });
      assert.equal(server.address().port, old.port);
      assert.deepEqual(await old.result, { code: 0, signal: null, stdout: `${old.port}\n`, stderr: '' });
    });
}

test('macOS authenticated handover rejects an unrelated script followed by a real hub argument (ENOTDIR)',
  { skip: process.platform !== 'darwin', timeout: 8_000 }, async (t) => {
    const authToken = 'example-token';
    const prefix = await dir(t);
    const evil = join(prefix, 'bin/evil.mjs');
    const old = await peer(t, { prefix, authToken, entrypoint: 'evil.mjs', scriptArgs: [hub] });
    // ps inserts a space before the absolute argument. Make that joined path
    // traverse a file, so native resolution hits ENOTDIR rather than ENOENT.
    await writeFile(`${evil} `, '');
    assert.throws(() => realpathSync.native(`${evil} ${hub}`), { code: 'ENOTDIR' });
    const server = replacement(t);
    await assert.rejects(listenWithHandover(server, { ...old, authToken }, { container: false }), { code: 'EADDRINUSE' });
    assert.equal(server.listening, false);
    assert.equal(old.out(), `${old.port}\n`);
    assert.equal((await health(old.port, { headers: { authorization: `Bearer ${authToken}` } }))?.pid, old.proc.pid);
  });

test('authenticated native handover accepts slow health within the shared deadline and fails closed after it', { timeout: 8_000 }, async (t) => {
  const authToken = 'example-token';
  const slow = await peer(t, { authToken, healthDelay: 700 });
  const accepted = replacement(t);
  await listenWithHandover(accepted, { ...slow, authToken }, { container: false });
  assert.equal(accepted.address().port, slow.port);
  const result = await slow.result;
  assert.equal(result.code, 0);
  assert.equal(result.stdout, `${slow.port}\nauthorization-seen\n`);

  const late = await peer(t, { authToken, healthDelay: 3_250 });
  const rejected = replacement(t);
  const started = performance.now();
  await assert.rejects(listenWithHandover(rejected, { ...late, authToken }, { container: false }), { code: 'EADDRINUSE' });
  assert.ok(performance.now() - started >= 2_950, 'Handover expired before the shared deadline');
  assert.equal(rejected.listening, false);
  assert.equal(late.out(), `${late.port}\nauthorization-seen\n`);
  const headers = { authorization: `Bearer ${authToken}` };
  assert.equal((await health(late.port, { headers, signal: AbortSignal.timeout(1_000) }))?.pid, late.proc.pid);
});

test('authenticated native handover resolves relative entrypoints in the peer CWD without invoking Ruby', { timeout: 8_000 }, async (t) => {
  const authToken = 'example-token';
  // The replacement runs from an empty directory; caller-relative lookup cannot pass.
  const callerCwd = await dir(t);
  for (const nodeFlags of [[], ['--no-warnings', '--']]) {
    const old = await peer(t, { authToken, relative: true, oldVersion: '0.3.0', nodeFlags });
    const fresh = child(t, ['--input-type=module', '-e', `
      import { createServer } from 'node:http';
      import { listenWithHandover } from ${JSON.stringify(pathToFileURL(hub).href)};
      const server = createServer();
      await listenWithHandover(server, ${JSON.stringify({ bind: old.bind, port: old.port, authToken })}, { container: false });
      console.log(server.address().port);
      server.close();
    `], { NODE_DEBUG: 'child_process' }, callerCwd);
    // Use a minimal environment: Node's subprocess trace includes env pairs.
    const { stderr, ...result } = await fresh.result;
    assert.deepEqual(result, { code: 0, signal: null, stdout: `${old.port}\n` }, stderr);
    assert.doesNotMatch(stderr, /\/usr\/bin\/ruby|\brfiddle\b/);
    assert.match(stderr, /file: '\/bin\/ps'/);
    if (process.platform === 'darwin') {
      assert.match(stderr, /'uid=,ucomm='/);
      assert.match(stderr, /'command='/);
      assert.match(stderr, /file: '\/usr\/sbin\/lsof'/);
    }
    assert.deepEqual(await old.result, { code: 0, signal: null, stdout: `${old.port}\nauthorization-seen\n`, stderr: '' });
  }
});

test('authenticated handover does not send a token to an unverified process', { timeout: 6_000 }, async (t) => {
  const authToken = 'example-token';
  for (const identity of [{ entrypoint: 'unrelated.mjs', bin: { 'fleet-hub': hub }, scriptArgs: [hub] },
    { packageName: null }, { packageName: 'unrelated' }, { bin: null },
    { relative: true, bin: { 'fleet-hub': './package.json' } }, { nodeFlags: ['--trace-exit'] },
    { npmLink: 'bin', entrypoint: 'unrelated.mjs', bin: { 'fleet-hub': './bin/unrelated.mjs' } },
    { npmLink: 'bin', packageName: 'unrelated' }, { npmLink: 'bin', bin: { 'fleet-hub': './package.json' } },
    { npmLink: 'bin', nodeFlags: ['--trace-exit'] }]) {
    const old = await peer(t, { ...identity, authToken });
    const server = replacement(t);
    await assert.rejects(listenWithHandover(server, { ...old, authToken }, { container: false }), (error) => {
      assert.equal(error.code, 'EADDRINUSE');
      assert.match(error.message, /could not verify.*Stop it manually/);
      assert.ok(!error.message.includes(authToken));
      return true;
    });
    assert.equal(server.listening, false);
    assert.equal(old.out(), `${old.port}\n`);
    assert.equal(old.proc.exitCode, null);
    assert.equal(old.proc.signalCode, null);
  }
});

test('handover fails closed on container, version, app, PID, provenance, and auth mismatches', async (t) => {
  const unrelated = child(t, ['-e', 'setInterval(() => {}, 1000)']);
  const authToken = 'example-token';
  for (const [data, container, token] of [[{}, true], [{ oldVersion: version }, false], [{ app: 'foreign' }, false],
    [{ pid: unrelated.proc.pid }, false], [{ bin: null }, false], [{ authToken, oldVersion: version }, false, authToken],
    [{ authToken, app: 'foreign' }, false, authToken], [{ authToken, pid: unrelated.proc.pid }, false, authToken],
    [{ authToken }, false, 'wrong-token']]) {
    const old = await peer(t, data);
    try {
      await assert.rejects(listenWithHandover(replacement(t), { ...old, authToken: token }, { container }),
        { code: 'EADDRINUSE' });
      const headers = data.authToken ? { authorization: `Bearer ${data.authToken}` } : {};
      assert.equal((await health(old.port, { headers })).version, data.oldVersion ?? '0.0.1');
      assert.equal(old.proc.exitCode, null);
      assert.equal(unrelated.proc.exitCode, null);
      assert.equal(unrelated.proc.signalCode, null);
    } finally {
      old.proc.kill('SIGTERM');
      await old.result;
    }
  }
});
