import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { listenWithHandover, loadConfig } from '../bin/fleet-hub.mjs';

const hub = fileURLToPath(new URL('../bin/fleet-hub.mjs', import.meta.url));
const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const loopback = '127.0.0.1';

async function dir(t) {
  const path = await mkdtemp(join(tmpdir(), 'fleet-cli-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

function child(t, args, env = process.env) {
  const proc = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  proc.stdout.on('data', (chunk) => { stdout += chunk; });
  proc.stderr.on('data', (chunk) => { stderr += chunk; });
  const result = once(proc, 'close').then(([code, signal]) => ({ code, signal, stdout, stderr }));
  t.after(async () => {
    if (proc.exitCode !== null || proc.signalCode !== null) return;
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

async function peer(t, { app = 'fleet-hub', oldVersion = '0.0.1', pid = null, bind = loopback, authToken, healthDelay = 0 } = {}) {
  // A real separate listener reports health and exits on SIGTERM, as an older hub would.
  const listener = child(t, ['--input-type=module', '-e', `
    import { createServer } from 'node:http';
    import { setTimeout as delay } from 'node:timers/promises';
    const { app, oldVersion, pid, bind, authToken, healthDelay } = ${JSON.stringify({ app, oldVersion, pid, bind, authToken, healthDelay })};
    let nextHealthDelay = healthDelay;
    const server = createServer(async (req, res) => {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname !== '/health') { res.writeHead(404).end(); return; }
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
  `]);
  const port = Number(await until(() => /^\d+\n$/.test(listener.out()) && listener.out().trim()));
  return { ...listener, port, bind };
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
  const port = await freePort();
  const running = child(t, [hub, '--port', String(port), '--cito-db', 'off', '--cito-port', '1', '--rex-bin', rexBin, '--max-clients', '1',
    '--allowed-hosts', 'workstation', '--auth-token', 'example-token'], { ...process.env, FLEET_TEST_MARKER: marker });
  const headers = { authorization: 'Bearer example-token', host: 'workstation' };
  const model = await until(async () => {
    const value = await health(port, { headers });
    return value?.hosts_reachable === 1 && value;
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

test('native same-UID version handover replaces the listener in the CLI subprocess', { timeout: 8_000 }, async (t) => {
  const old = await peer(t);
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

test('native handover accepts slow health identification within the deadline and fails closed after it', { timeout: 8_000 }, async (t) => {
  const slow = await peer(t, { healthDelay: 700 });
  const accepted = replacement(t);
  await listenWithHandover(accepted, slow, { container: false });
  assert.equal(accepted.address().port, slow.port);
  assert.equal((await slow.result).code, 0);

  const late = await peer(t, { healthDelay: 3_250 });
  const rejected = replacement(t);
  const started = performance.now();
  await assert.rejects(listenWithHandover(rejected, late, { container: false }), { code: 'EADDRINUSE' });
  assert.ok(performance.now() - started >= 2_950, 'Handover expired before the shared deadline');
  assert.equal(rejected.listening, false);
  assert.equal((await health(late.port, { signal: AbortSignal.timeout(1_000) }))?.pid, late.proc.pid);
});

test('native handover probes IPv6 for an IPv6 bind', { timeout: 6_000 }, async (t) => {
  const old = await peer(t, { bind: '::1' });
  const server = replacement(t);
  await listenWithHandover(server, old, { container: false });
  assert.deepEqual(server.address(), { address: '::1', family: 'IPv6', port: old.port });
  assert.equal((await old.result).code, 0);
});

test('handover fails closed in containers, on same version, on foreign app, and on a false PID claim', async (t) => {
  const unrelated = child(t, ['-e', 'setInterval(() => {}, 1000)']);
  for (const [data, container] of [[{}, true], [{ oldVersion: version }, false], [{ app: 'foreign' }, false],
    [{ pid: unrelated.proc.pid }, false], [{ authToken: 'example-token' }, false]]) {
    const old = await peer(t, data);
    try {
      await assert.rejects(listenWithHandover(replacement(t), { ...old, authToken: data.authToken }, { container }),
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
