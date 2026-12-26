#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { constants, existsSync, readFileSync, realpathSync } from 'node:fs';
import { open, readdir, readFile, readlink, stat } from 'node:fs/promises';
import { request } from 'node:http';
import { connect, isIP } from 'node:net';
import { once } from 'node:events';
import { endianness } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { createCitoCollector } from '../src/collectors/cito-collector.mjs';
import { isCitoHubName } from '../src/core/cito-model.mjs';
import { createRexCollector, parseHostsSpec } from '../src/collectors/rex-collector.mjs';
import { createEventService } from '../src/events/service.mjs';
import { createHistoryReader } from '../src/history/store.mjs';
import { createHttpServer } from '../src/server/http-server.mjs';

const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const runFile = promisify(execFile);
const flags = {
  bind: 'bind', port: 'port', hosts: 'hosts', 'cito-db': 'citoDb', 'cito-port': 'citoPort',
  'cito-host': 'citoHost', 'cito-hub': 'citoHub', 'rex-bin': 'rexBin', 'max-clients': 'maxClients',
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
  for (const key of ['bind', 'hosts', 'citoDb', 'citoHost', 'rexBin']) {
    const value = config[key];
    if (Object.hasOwn(config, key) && (typeof value !== 'string' || !value.trim() || /[\x00-\x1f\x7f]/.test(value))) {
      throw new TypeError(`Invalid ${key}: expected non-empty text`);
    }
  }
  if (Object.hasOwn(config, 'citoHub') && !isCitoHubName(config.citoHub)) {
    throw new TypeError('Invalid citoHub: expected a Cito hub name');
  }
  // RFC 6750 b64token; the negative lookahead matches the true end of input.
  if (Object.hasOwn(config, 'authToken') && (typeof config.authToken !== 'string' ||
      !/^[A-Za-z0-9._~+/-]+=*(?![\s\S])/.test(config.authToken))) {
    throw new TypeError('Invalid authToken: expected a single Bearer token');
  }
  config.port = integer(config.port, '--port', 65_535);
  config.maxClients = integer(config.maxClients, '--max-clients', 64);
  if (Object.hasOwn(config, 'citoPort')) config.citoPort = integer(config.citoPort, '--cito-port', 65_535);
  if (Object.hasOwn(fromFile, 'history')) config.history = fromFile.history;
  if (Object.hasOwn(fromFile, 'events')) config.events = fromFile.events;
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

function probe(host, port, bind, signal, verified) {
  return new Promise((resolve, reject) => {
    const headers = isIP(bind) ? {} : { Host: bind };
    if (verified) headers.Authorization = `Bearer ${verified.token}`;
    const connection = verified ? { createConnection: () => verified.socket } : { agent: false };
    const req = request({ hostname: host, port, path: '/health', headers, signal, ...connection }, (res) => {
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

const endpoint = (address, port) => `${isIP(address) === 6 ? `[${address}]` : address}:${port}`;

async function* linuxTcp(root, signal) {
  for (const table of ['tcp', 'tcp6']) {
    const text = await readFile(`${root}/net/${table}`, { encoding: 'utf8', signal })
      .catch((error) => { if (error.code !== 'ENOENT') throw error; return ''; });
    for (const row of text.split('\n').slice(1)) {
      const [, local, remote, state, , , , uid, , inode] = row.trim().split(/\s+/);
      if (inode) yield { local, remote, state, uid, inode };
    }
  }
}

function decodeEndpoint(value) {
  const [raw, port] = value.split(':');
  const bytes = Buffer.from(raw, 'hex');
  if (endianness() === 'LE') bytes.swap32();
  const address = bytes.length === 4 ? bytes.join('.') :
    new URL(`http://[${bytes.toString('hex').match(/.{4}/g).join(':')}]`).hostname.slice(1, -1);
  return { address, port: parseInt(port, 16) };
}

const mapped = (address) => new URL(`http://[::ffff:${address}]`).hostname.slice(1, -1);
const matchesAddress = (actual, expected) => actual === expected || (isIP(expected) === 4 && actual === mapped(expected));

async function ownsSocket(pid, inodes, signal) {
  if (!inodes.size) return false;
  const root = `/proc/${pid}/fd`;
  for (const fd of await readdir(root)) {
    signal.throwIfAborted();
    const link = await readlink(`${root}/${fd}`).catch(() => null);
    if (inodes.has(link)) return true;
  }
  return false;
}

// Do not let an HTTP response select an unrelated same-UID process to kill.
async function ownsListener(pid, host, port, signal) {
  if (process.platform === 'darwin') {
    const { stdout } = await runFile('/usr/sbin/lsof', ['-nP', '-a', '-p', String(pid),
      `-iTCP:${port}`, '-sTCP:LISTEN', '-Fn'], { encoding: 'utf8', killSignal: 'SIGKILL', signal });
    return stdout.split('\n').some((line) => [`n${endpoint(host, port)}`, `n*:${port}`].includes(line));
  }
  if (process.platform !== 'linux') return false;
  const candidates = new Set();
  for await (const row of linuxTcp(`/proc/${pid}`, signal)) {
    if (row.state !== '0A') continue;
    const local = decodeEndpoint(row.local);
    if (local.port === port && (local.address === '::' || (local.address === '0.0.0.0' && isIP(host) === 4) ||
        matchesAddress(local.address, host))) candidates.add(`socket:[${row.inode}]`);
  }
  return ownsSocket(pid, candidates, signal);
}

// Verify the server end of the actual TCP connection, not just a PID found
// listening on the port. A later rebind must not receive the credential.
async function connectedOwner(socket, signal) {
  const { localAddress, localPort, remoteAddress, remotePort } = socket;
  const owners = new Set();
  if (process.platform === 'darwin') {
    const { stdout } = await runFile('/usr/sbin/lsof', ['-nP', `-u${process.getuid()}`,
      '-a', `-iTCP:${remotePort}`, '-sTCP:ESTABLISHED', '-Fpn'], { encoding: 'utf8', killSignal: 'SIGKILL', signal });
    const connection = `n${endpoint(remoteAddress, remotePort)}->${endpoint(localAddress, localPort)}`;
    let pid;
    for (const line of stdout.split('\n')) {
      if (line.startsWith('p')) pid = Number(line.slice(1));
      else if (line === connection) owners.add(pid);
    }
  } else if (process.platform === 'linux') {
    const candidates = new Set();
    for await (const row of linuxTcp('/proc/self', signal)) {
      if (row.state !== '01' || Number(row.uid) !== process.getuid()) continue;
      const local = decodeEndpoint(row.local);
      const remote = decodeEndpoint(row.remote);
      if (local.port === remotePort && remote.port === localPort && matchesAddress(local.address, remoteAddress) &&
          matchesAddress(remote.address, localAddress)) candidates.add(`socket:[${row.inode}]`);
    }
    if (!candidates.size) return null;
    for (const entry of await readdir('/proc')) {
      signal.throwIfAborted();
      if (/^\d+$/.test(entry) && await ownsSocket(entry, candidates, signal).catch((error) => {
        if (['EACCES', 'EPERM', 'ENOENT'].includes(error.code)) return false;
        throw error;
      })) owners.add(Number(entry));
    }
  }
  return owners.size === 1 ? owners.values().next().value : null;
}

async function peerCwd(pid, signal) {
  if (process.platform === 'linux') {
    const cwd = await readlink(`/proc/${pid}/cwd`);
    return cwd.endsWith(' (deleted)') ? null : cwd;
  }
  const { stdout } = await runFile('/usr/sbin/lsof', ['-nP', '-a', '-p', String(pid), '-d', 'cwd', '-Fn'],
    { encoding: 'utf8', killSignal: 'SIGKILL', signal });
  const fields = stdout.split('\n');
  const [owner, fd, name, end] = fields;
  return fields.length === 4 && owner === `p${pid}` && fd === 'fcwd' && end === '' && name.startsWith('n/') ?
    name.slice(1) : null;
}

// Accept known standalone runtime flags, never skip an unknown option or its
// operand looking for a familiar path. Eval, preload, and wrapper modes fail closed.
const nodeFlags = new Set(['--no-warnings', '--enable-source-maps', '--trace-warnings', '--trace-uncaught']);

const isNode = (name) => ['node', 'nodejs'].includes(basename(name ?? ''));

function darwinEntrypoints(command) {
  const invocation = /^(\S+) ([^\x00-\x1f\x7f]+)\n?$/.exec(command);
  if (!invocation || !isNode(invocation[1])) return [];
  let args = invocation[2];
  while (args.startsWith('-')) {
    const end = args.indexOf(' ');
    if (end === -1) return [];
    const flag = args.slice(0, end);
    args = args.slice(end + 1);
    if (flag === '--') break;
    if (!nodeFlags.has(flag)) return [];
  }
  // ps flattens argv: a suffix followed by a space can still be part of a path.
  const matches = Array.from(args.matchAll(/(?:^|\/)(?:bin\/|\.bin\/)?fleet-hub(?:\.mjs)?(?= |$)/g),
    (match) => args.slice(0, match.index + match[0].length));
  return matches.reverse();
}

async function sameUidProcess(pid, signal) {
  if (!Number.isInteger(pid) || pid <= 1 || pid > 2_147_483_647 || pid === process.pid) return false;
  const darwin = process.platform === 'darwin';
  if (!darwin && process.platform !== 'linux') return false;
  const args = ['-ww', '-p', String(pid), '-o', darwin ? 'uid=,ucomm=' : 'uid='];
  const options = { encoding: 'utf8', killSignal: 'SIGKILL', signal };
  const { stdout } = await runFile('/bin/ps', args, options);
  const [uid, comm] = stdout.trim().split(/\s+/);
  if (!/^\d+$/.test(uid) || Number(uid) !== process.getuid() || (darwin && !isNode(comm))) return false;
  let scripts;
  if (darwin) {
    const { stdout: command } = await runFile('/bin/ps', ['-ww', '-p', String(pid), '-o', 'command='], options);
    scripts = darwinEntrypoints(command);
  } else {
    const proc = `/proc/${pid}`;
    const command = `${await readlink(`${proc}/exe`)}\0${await readFile(`${proc}/cmdline`, { encoding: 'utf8', signal })}`;
    if (!command.endsWith('\0')) return false;
    const [executable, argv0, ...argv] = command.slice(0, -1).split('\0');
    if (!isNode(executable) || !isNode(argv0)) return false;
    let i = 0;
    while (nodeFlags.has(argv[i])) i++;
    if (argv[i] === '--') i++;
    scripts = [argv[i]];
  }
  let cwd;
  for (const script of scripts) {
    signal.throwIfAborted();
    if (!script || script.startsWith('-')) continue;
    let path = script;
    if (!isAbsolute(script)) {
      cwd ??= await peerCwd(pid, signal);
      if (!cwd || !isAbsolute(cwd)) return false;
      // On Darwin, lexical normalization could erase a misread argv prefix.
      path = darwin ? `${cwd}/${script}` : resolve(cwd, script);
    }
    try {
      if (await matchesHubEntrypoint(path, darwin, signal)) return true;
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    }
  }
  return false;
}

async function matchesHubEntrypoint(path, darwin, signal) {
  const entry = darwin ? realpathSync.native(path) : realpathSync(path);
  if (!entry.endsWith('/bin/fleet-hub.mjs') || !(await stat(entry)).isFile()) return false;
  const root = dirname(dirname(entry));
  const manifest = await open(join(root, 'package.json'), constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = await manifest.stat();
    if (!info.isFile() || info.size > 1_048_576) return false;
    const data = Buffer.alloc(info.size + 1);
    const { bytesRead } = await manifest.read(data, 0, data.length, 0);
    signal.throwIfAborted();
    if (bytesRead !== info.size) return false;
    const pkg = JSON.parse(data.toString('utf8', 0, bytesRead));
    const bin = pkg?.bin?.['fleet-hub'];
    return pkg?.name === 'fleet-dashboard' && typeof bin === 'string' && bin !== '' &&
      realpathSync(resolve(root, bin)) === entry;
  } finally { await manifest.close(); }
}

async function verifiedListener(pid, host, port, signal) {
  try { return await sameUidProcess(pid, signal) && await ownsListener(pid, host, port, signal); }
  catch { return false; }
}

async function authenticatedProbe(host, port, bind, token, signal) {
  const socket = connect({ host, port, signal });
  // Errors during kernel inspection must not become uncaught socket events.
  socket.on('error', () => {});
  try {
    await once(socket, 'connect', { signal });
    const pid = await connectedOwner(socket, signal).catch(() => null);
    if (!await verifiedListener(pid, host, port, signal) || socket.destroyed) return null;
    signal.throwIfAborted();
    return { pid, health: await probe(host, port, bind, signal, { socket, token }) };
  } finally {
    socket.destroy();
  }
}

/** Rebind only after a native old-version peer identifies itself on the contested address. */
export async function listenWithHandover(server, { bind, port, authToken }, {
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
    const manualStop = () => {
      error.message += '; could not verify fleet-hub listener ownership. Stop it manually before retrying.';
      return error;
    };
    try {
      const verified = authToken === undefined ? undefined : await authenticatedProbe(target, port, bind, authToken, handover);
      if (verified === null) throw manualStop();
      const health = verified ? verified.health : await probe(target, port, bind, handover);
      const pid = health?.pid;
      if (health?.ok !== true || health.app !== 'fleet-hub' || typeof health.version !== 'string' ||
          !health.version.trim() || health.version === version) throw error;
      if ((verified && verified.pid !== pid) || !await verifiedListener(pid, target, port, handover)) {
        throw manualStop();
      }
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
  // Fail early on invalid explicit overrides. The collector alone selects and reads
  // CITO_CONFIG_PATH so the health probe and directory lookup use the same config.
  const envPort = process.env.CITO_DAEMON_PORT;
  const citoPort = config.citoPort ?? (envPort == null ? undefined : integer(envPort.trim(), 'CITO_DAEMON_PORT', 65_535));
  const citoCollector = createCitoCollector({ ...config, citoPort, citoHostId: config.citoHost });
  const historyQuery = config.history === undefined ? undefined : createHistoryReader(config.history);
  const eventService = createEventService(config.events, { historyQuery, hosts: config.hosts,
    intervalMs: config.history?.intervalMs, maxClients: config.maxClients });
  const rexCollector = createRexCollector({ ...config, monitorRex: eventService?.requiresRex,
    probeReachability: eventService?.requiresReachability });
  const { server, close } = createHttpServer({ ...config, rexCollector, citoCollector, historyQuery, eventService, version });
  const shutdown = new AbortController();
  const stop = () => shutdown.abort();
  const stopped = new Promise((resolve) => shutdown.signal.addEventListener('abort', resolve, { once: true }));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    await listenWithHandover(server, config, { signal: shutdown.signal });
    if (!shutdown.signal.aborted) await eventService?.start();
    if (!shutdown.signal.aborted) {
      const start = rexCollector.start();
      await Promise.race([stopped, start.then(() => stopped)]);
    }
  } catch (error) {
    if (!shutdown.signal.aborted) throw error;
  } finally {
    try { await Promise.all([close(), rexCollector.stop(), eventService?.close()]); }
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
