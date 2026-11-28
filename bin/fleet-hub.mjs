#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { readdir, readFile, readlink } from 'node:fs/promises';
import { request } from 'node:http';
import { isIP } from 'node:net';
import { endianness } from 'node:os';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { createCitoCollector, resolveCitoPort } from '../src/collectors/cito-collector.mjs';
import { createRexCollector, parseHostsSpec } from '../src/collectors/rex-collector.mjs';
import { createHttpServer } from '../src/server/http-server.mjs';

const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const runFile = promisify(execFile);
const flags = {
  bind: 'bind', port: 'port', hosts: 'hosts', 'cito-db': 'citoDb', 'cito-port': 'citoPort',
  'cito-host': 'citoHost', 'rex-bin': 'rexBin', 'max-clients': 'maxClients',
  'allowed-hosts': 'allowedHosts', 'auth-token': 'authToken',
};
const options = { ...Object.fromEntries([...Object.keys(flags), 'config'].map((key) => [key, { type: 'string' }])),
  version: { type: 'boolean', short: 'v' } };

function integer(value, label, max) {
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
  if (!Number.isSafeInteger(value) || value < 1 || value > max) throw new TypeError(`Invalid ${label}: expected 1..${max}`);
  return value;
}

export async function loadConfig(args) {
  const { values } = parseArgs({ args, options });
  if (values.version) return { version };
  const fromFile = values.config === undefined ? {} : JSON.parse(await readFile(values.config, 'utf8'));
  if (!fromFile || typeof fromFile !== 'object' || Array.isArray(fromFile)) throw new TypeError('Config must be a JSON object');
  const config = { bind: '127.0.0.1', port: 4790, hosts: 'local=local', citoDb: 'auto', citoHost: 'local', maxClients: 16 };
  for (const [flag, key] of Object.entries(flags)) {
    if (values[flag] !== undefined) config[key] = values[flag];
    else if (Object.hasOwn(fromFile, key)) config[key] = fromFile[key];
  }
  for (const key of ['bind', 'hosts', 'citoDb', 'citoHost', 'rexBin', 'authToken']) {
    const value = config[key];
    if (Object.hasOwn(config, key) && (typeof value !== 'string' || !value.trim() || /[\x00-\x1f\x7f]/.test(value))) {
      throw new TypeError(`Invalid ${key}: expected non-empty text`);
    }
  }
  config.port = integer(config.port, '--port', 65_535);
  config.maxClients = integer(config.maxClients, '--max-clients', 64);
  if (Object.hasOwn(config, 'citoPort')) config.citoPort = integer(config.citoPort, '--cito-port', 65_535);
  config.hosts = parseHostsSpec(config.hosts);
  const allowed = typeof config.allowedHosts === 'string' ? config.allowedHosts.split(',') :
    Object.hasOwn(config, 'allowedHosts') ? config.allowedHosts : [];
  if (!Array.isArray(allowed) || allowed.some((name) => typeof name !== 'string' || !name.trim())) {
    throw new TypeError('Invalid --allowed-hosts: expected hostnames');
  }
  config.allowedHosts = allowed.map((name) => name.trim());
  return config;
}

function listen(server, host, port) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      server.off('error', failed);
      server.off('listening', ready);
    };
    const failed = (error) => { cleanup(); reject(error); };
    const ready = () => { cleanup(); resolve(); };
    server.once('error', failed);
    server.once('listening', ready);
    try { server.listen({ host, port }); } catch (error) { failed(error); }
  });
}

function probe(host, port, bind, signal) {
  return new Promise((resolve, reject) => {
    // The listener has not been identified yet. Never send a configured token
    // to a process merely because it happens to own the requested port.
    const headers = isIP(bind) ? undefined : { Host: bind };
    const req = request({ hostname: host, port, path: '/health', headers, signal, agent: false }, (res) => {
      if (res.statusCode !== 200) {
        res.destroy();
        resolve(null);
        return;
      }
      let bytes = 0;
      const chunks = [];
      res.on('error', reject);
      res.on('data', (chunk) => {
        bytes += chunk.length;
        if (bytes > 8_192) res.destroy(new Error('Health response too large'));
        else chunks.push(chunk);
      });
      res.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch { resolve(null); }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

// Do not let an HTTP response select an unrelated same-UID process to kill.
async function ownsListener(pid, host, port, signal) {
  if (process.platform === 'darwin') {
    const { stdout } = await runFile('/usr/sbin/lsof', ['-nP', '-a', '-p', String(pid),
      `-iTCP:${port}`, '-sTCP:LISTEN', '-Fn'], { encoding: 'utf8', killSignal: 'SIGKILL', signal });
    const address = isIP(host) === 6 ? `[${host}]` : host;
    return stdout.split('\n').some((line) => [`n${address}:${port}`, `n*:${port}`].includes(line));
  }
  if (process.platform !== 'linux') return false;
  const root = `/proc/${pid}`;
  const slots = await readdir(`${root}/fd`);
  const candidates = new Set();
  const hexPort = port.toString(16).toUpperCase().padStart(4, '0');
  for (const table of ['tcp', 'tcp6']) {
    const text = await readFile(`${root}/net/${table}`, { encoding: 'utf8', signal })
      .catch((error) => { if (error.code !== 'ENOENT') throw error; return ''; });
    for (const row of text.split('\n').slice(1)) {
      const fields = row.trim().split(/\s+/);
      const [raw, localPort] = (fields[1] ?? '').split(':');
      if (localPort !== hexPort || fields[3] !== '0A' || !/^(?:[A-F0-9]{8}|[A-F0-9]{32})$/.test(raw)) continue;
      const bytes = Buffer.from(raw, 'hex');
      if (endianness() === 'LE') bytes.swap32();
      const compatible = bytes.length === 4 ? isIP(host) === 4 && (bytes.every((b) => b === 0) || bytes.join('.') === host) :
        bytes.every((b) => b === 0) || new URL(`http://[${bytes.toString('hex').match(/.{4}/g).join(':')}]`).hostname ===
          (isIP(host) === 6 ? `[${host}]` : new URL(`http://[::ffff:${host}]`).hostname);
      if (compatible) candidates.add(`socket:[${fields[9]}]`);
    }
  }
  if (!candidates.size) return false;
  for (const fd of slots) {
    signal.throwIfAborted();
    const link = await readlink(`${root}/fd/${fd}`).catch(() => null);
    if (candidates.has(link)) return true;
  }
  return false;
}

/** Rebind only after a native old-version peer identifies itself on the contested address. */
export async function listenWithHandover(server, { bind, port }, {
  container = existsSync('/.dockerenv'), signal = new AbortController().signal,
} = {}) {
  // Resolve once: probe the same endpoint we tried to bind, not a second DNS answer.
  const host = isIP(bind) ? bind : (await lookup(bind)).address;
  signal.throwIfAborted();
  try {
    await listen(server, host, port);
    return;
  } catch (error) {
    if (error.code !== 'EADDRINUSE' || container || typeof process.getuid !== 'function') throw error;
    const address = isIP(host) === 6 ? new URL(`http://[${host}]`).hostname.slice(1, -1) : host;
    const target = address === '0.0.0.0' ? '127.0.0.1' : address === '::' ? '::1' : address;
    const deadline = performance.now() + 3_000;
    const remaining = () => deadline - performance.now();
    const handover = AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, Math.ceil(remaining())))]);
    try {
      const health = await probe(target, port, bind, handover);
      const pid = health?.pid;
      if (health?.ok !== true || health.app !== 'fleet-hub' || typeof health.version !== 'string' ||
          !health.version.trim() || health.version === version || !Number.isInteger(pid) || pid <= 1 ||
          pid > 2_147_483_647 || pid === process.pid) throw error;
      const { stdout } = await runFile('/bin/ps', ['-o', 'uid=', '-p', String(pid)], {
        encoding: 'utf8', killSignal: 'SIGKILL', signal: handover,
      });
      const uid = stdout.trim();
      if (!/^\d+$/.test(uid) || Number(uid) !== process.getuid() ||
          !await ownsListener(pid, target, port, handover)) throw error;
      handover.throwIfAborted();
      // A ready I/O callback can run before the deadline's abort timer.
      if (remaining() <= 0) throw error;
      process.kill(pid, 'SIGTERM');
    } catch {
      signal.throwIfAborted();
      throw error;
    }
    for (;;) {
      signal.throwIfAborted();
      if (remaining() <= 0) throw error;
      try { await listen(server, host, port); return; }
      catch (retryError) {
        const wait = remaining();
        if (retryError.code !== 'EADDRINUSE' || wait <= 0) throw retryError;
        await delay(Math.min(50, wait), undefined, { signal });
      }
    }
  }
}

export async function main(args = process.argv.slice(2)) {
  const config = await loadConfig(args);
  if (config.version) {
    console.log(config.version);
    return;
  }
  const citoPort = await resolveCitoPort(config);
  const rexCollector = createRexCollector(config);
  const citoCollector = createCitoCollector({ ...config, citoPort, citoHostId: config.citoHost });
  const { server, close } = createHttpServer({ ...config, rexCollector, citoCollector, version });
  const shutdown = new AbortController();
  const stop = () => shutdown.abort();
  const stopped = new Promise((resolve) => shutdown.signal.addEventListener('abort', resolve, { once: true }));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    await listenWithHandover(server, config, { signal: shutdown.signal });
    if (!shutdown.signal.aborted) {
      const start = rexCollector.start();
      await Promise.race([stopped, start.then(() => stopped)]);
    }
  } catch (error) {
    if (!shutdown.signal.aborted) throw error;
  } finally {
    try { await Promise.all([close(), rexCollector.stop()]); }
    finally {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
    }
  }
}

if (process.argv[1] && existsSync(process.argv[1]) && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  main().catch((error) => {
    console.error(`fleet-hub: ${error.message}`);
    process.exitCode = 1;
  });
}
