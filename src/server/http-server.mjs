import { createHash, timingSafeEqual } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { hostname, networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { constants as zlib, createGzip, gzip } from 'node:zlib';
import { projectCitoForPanels } from '../collectors/cito-collector.mjs';
import { buildCitoModel } from '../core/cito-model.mjs';
import { createPlanHistory } from '../core/plan-history.mjs';
import { getSpritePayload } from '../core/sprites.mjs';
import { parseHistoryParams } from './history-params.mjs';
import { streamFrame } from './snapshot-delta.mjs';

const WEB_DIR = fileURLToPath(new URL('../../web/', import.meta.url));
const CORE_DIR = fileURLToPath(new URL('../core/', import.meta.url));
const ASSETS = new Map([
  ['/', 'index.html'], ['/index.html', 'index.html'], ['/styles.css', 'styles.css'],
  ['/classic.html', 'classic.html'],
  ['/fleet.css', 'fleet.css'],
  ['/fleet.mjs', 'fleet.mjs'],
  ['/feed.mjs', 'feed.mjs'],
  ['/dashboard.mjs', 'dashboard.mjs'],
  ['/board.mjs', 'board.mjs'],
  ['/network.mjs', 'network.mjs'],
  ['/network.css', 'network.css'],
  ['/overview.mjs', 'overview.mjs'],
  ['/overview.css', 'overview.css'],
  ['/desktop-workshop.mjs', 'desktop-workshop.mjs'],
  ['/desktop-workshop.css', 'desktop-workshop.css'],
  ['/insights.mjs', 'insights.mjs'], ['/host-history.mjs', 'host-history.mjs'],
  ['/trends-data.mjs', 'trends-data.mjs'], ['/trends-overview.mjs', 'trends-overview.mjs'],
  ['/host-investigation.mjs', 'host-investigation.mjs'], ['/investigation.css', 'investigation.css'], ['/trends.css', 'trends.css'],
  ['/plan-view.mjs', 'plan-view.mjs'],
  ['/ui.mjs', 'ui.mjs'],
  ['/model.mjs', 'model.mjs'],
  ['/wall.mjs', 'wall.mjs'],
  ['/tv-trends.mjs', 'tv-trends.mjs'],
  ['/frame-layout.mjs', 'frame-layout.mjs'],
  ['/stage-stability.mjs', 'stage-stability.mjs'],
  ['/workshop-scroll.mjs', 'workshop-scroll.mjs'],
  ['/frame-cast.mjs', 'frame-cast.mjs'],
  ['/frame-mini.webp', 'frame-mini.webp'],
  ['/frame-tools.webp', 'frame-tools.webp'],
  ['/frame-atelier-day.webp', 'frame-atelier-day.webp'],
  ['/frame-atelier-night.webp', 'frame-atelier-night.webp'],
  ['/frame-makers.webp', 'frame-makers.webp'],
  ['/frame-builders.webp', 'frame-builders.webp'],
  ['/frame.css', 'frame.css'],
  ['/frame-rail.css', 'frame-rail.css'],
  ['/frame-companions.webp', 'frame-companions.webp'],
  ['/frame-day.webp', 'frame-day.webp'],
  ['/frame-guild-day.webp', 'frame-guild-day.webp'],
  ['/frame-guild-night.webp', 'frame-guild-night.webp'],
  ['/frame-bench.webp', 'frame-bench.webp'],
  ['/frame-landscape.webp', 'frame-landscape.webp'],
  ['/frame-night.webp', 'frame-night.webp'],
  ['/frame-party-a.webp', 'frame-party-a.webp'],
  ['/frame-party-b.webp', 'frame-party-b.webp'],
  ['/frame-party-c.webp', 'frame-party-c.webp'],
  ['/frame-party-d.webp', 'frame-party-d.webp'],
  ['/wall.css', 'wall.css'],
  ['/personas.mjs', 'personas.mjs'],
  ['/personas.css', 'personas.css'],
  ['/guide.mjs', 'guide.mjs'],
  ['/guide.css', 'guide.css'],
  ['/app.mjs', 'app.mjs'], ['/roster.mjs', 'roster.mjs'], ['/workbench.mjs', 'workbench.mjs'],
  ['/focus-controller.mjs', 'focus-controller.mjs'],
  ['/canvas-widgets.mjs', 'canvas-widgets.mjs'], ['/cito-graph.mjs', 'cito-graph.mjs'],
  ['/markdown-inline.mjs', 'markdown-inline.mjs'], ['/icons.mjs', 'icons.mjs'],
  ['/apple-touch-icon.png', 'apple-touch-icon.png'], ['/favicon.png', 'favicon.png'],
  ['/app-icon-192.png', 'app-icon-192.png'], ['/app-icon-512.png', 'app-icon-512.png'],
  ['/favicon.ico', 'favicon.ico'],
]);
const MIME = { html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8', webp: 'image/webp', png: 'image/png', ico: 'image/x-icon' };
const FRAME_BYTES = 262_144;
const FRAME_MS = 1_000;
const JSON_TYPE = 'application/json; charset=utf-8';
const NO_STORE = { 'Cache-Control': 'no-store' };
const AUTH_CHALLENGE = { ...NO_STORE, 'WWW-Authenticate': 'Bearer realm="fleet-hub"' };
const SSE_HEADERS = { ...NO_STORE, 'Content-Type': 'text/event-stream' };
const gzipBody = promisify(gzip);
const DENIED_DOCUMENT = '<!doctype html><meta charset="utf-8"><title>Access denied</title><p>Access denied.</p>';
const digest = (data) => createHash('sha256').update(data).digest();
const sprites = getSpritePayload();
const spriteBody = JSON.stringify(sprites);

// Parse the authority without WHATWG's permissive IPv4 and path normalization.
function hostName(authority) {
  const match = /^(\[[0-9a-f:.]+\]|[a-z\d_.-]+)(?::(\d{1,5}))?$/i.exec(authority ?? '');
  if (!match || match[0] !== authority || (match[2] !== undefined && (+match[2] < 1 || +match[2] > 65_535))) return null;
  const name = match[1].toLowerCase();
  if (name.startsWith('[')) return isIP(name.slice(1, -1)) === 6 ? new URL(`http://${name}`).hostname : null;
  const dns = name.replace(/\.$/, '');
  return dns.length <= 253 && dns.split('.').every((label) =>
    /^[a-z\d_](?:[a-z\d_-]{0,61}[a-z\d_])?$/.test(label)) ? dns : null;
}

function hostAllowlist(bind, hosts, allowedHosts, getNetworkInterfaces, now, hostRefreshMs) {
  const localName = hostname();
  const configured = hosts.filter(({ endpoint }) => endpoint.startsWith('https://'))
    .map(({ endpoint }) => new URL(endpoint).hostname);
  const ipAuthority = (ip) => isIP(ip) === 6 ? `[${ip}]` : ip;
  const fixed = ['localhost', localName, `${localName}.local`, ipAuthority(bind), ...configured, ...allowedHosts]
    .map(hostName).filter(Boolean);
  function read() {
    const allowed = new Set(fixed);
    for (const addresses of Object.values(getNetworkInterfaces())) {
      for (const { address } of addresses ?? []) {
        const name = hostName(ipAuthority(address));
        if (name) allowed.add(name);
      }
    }
    return allowed;
  }
  if (bind !== '0.0.0.0' && bind !== '::') {
    const allowed = read();
    return () => allowed;
  }
  let cached;
  let refreshedAt;
  return () => {
    const time = now();
    if (!cached || time - refreshedAt >= hostRefreshMs) {
      cached = read();
      refreshedAt = time;
    }
    return cached;
  };
}

function hasTag(header, tag) {
  return (header ?? '').split(',').some((value) => {
    const candidate = value.trim().replace(/^W\//, '');
    return candidate === '*' || candidate === tag;
  });
}

function send(req, res, code, headers = {}, body = '') {
  res.writeHead(code, { 'Content-Length': Buffer.byteLength(body), ...headers });
  res.end(req.method === 'HEAD' ? undefined : body);
}

function telemetryEncoding(header = '') {
  const quality = new Map();
  for (const item of header.toLowerCase().split(',')) {
    const [name, ...params] = item.trim().split(/\s*;\s*/);
    if (!['gzip', 'identity', '*'].includes(name)) continue;
    const weight = /^q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.exec(params.join(';'));
    quality.set(name, params.length === 0 ? 1 : Number(weight?.[1] ?? 0));
  }
  const wildcard = quality.get('*');
  const gzip = quality.get('gzip') ?? wildcard ?? 0;
  const identity = quality.get('identity') ?? (wildcard === 0 ? 0 : undefined);
  if (gzip > 0 && gzip >= (identity ?? 0)) return 'gzip';
  return identity === 0 ? null : 'identity';
}

function cached(req, res, body, etag, cacheControl, contentType) {
  const headers = { ETag: etag, 'Cache-Control': cacheControl };
  if (hasTag(req.headers['if-none-match'], etag)) {
    res.writeHead(304, headers).end();
  } else {
    send(req, res, 200, { ...headers, 'Content-Type': contentType }, body);
  }
}

function assetVersion({ dev, ino, size, mtimeNs, ctimeNs }) {
  // Rehash on coarse clocks, during edits, and where ctime can mean creation time.
  if (process.platform === 'win32' || !ino || ctimeNs % 1_000_000n === 0n ||
      ctimeNs / 1_000_000n >= BigInt(Date.now() - 100)) return null;
  return [dev, ino, size, mtimeNs, ctimeNs].join(':');
}

async function serveAsset(req, res, path, asset, auth, tags) {
  let file;
  try {
    const name = join(path, asset);
    file = await open(name, constants.O_RDONLY | constants.O_NONBLOCK);
    const stat = await file.stat({ bigint: true });
    if (res.destroyed) return;
    if (!stat.isFile()) return send(req, res, 404, NO_STORE);
    const version = assetVersion(stat);
    const saved = tags.get(name);
    const type = MIME[asset.split('.').pop()];
    const policy = auth ? 'private, no-cache' : 'no-cache';
    if (version && saved?.version === version) {
      const headers = { ETag: saved.etag, 'Cache-Control': policy };
      if (hasTag(req.headers['if-none-match'], saved.etag)) return res.writeHead(304, headers).end();
      if (req.method === 'HEAD') return send(req, res, 200, {
        ...headers, 'Content-Type': type, 'Content-Length': String(stat.size),
      });
    }
    const body = await file.readFile();
    const etag = `"${digest(body).toString('hex')}"`;
    // Only publish a validator when the same open file stayed stable throughout the read.
    if (version && BigInt(body.length) === stat.size && assetVersion(await file.stat({ bigint: true })) === version) {
      tags.set(name, { version, etag });
    }
    if (!res.destroyed) cached(req, res, body, etag, policy, type);
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    // Older custom static directories do not contain an ICO file.
    if (!res.destroyed) send(req, res, asset === 'favicon.ico' ? 204 : 404, NO_STORE);
  } finally {
    await file?.close();
  }
}

function observedIntegrations(panels) {
  const flags = { larva: false, vectl: false, nunc: false, cito: false };
  for (const { meta, plan, nunc, detail } of panels) {
    flags.larva ||= meta?.larva === true ||
      (typeof meta?.persona === 'string' && !['', 'engineer', 'agent', 'general', 'pi-agent'].includes(meta.persona)) ||
      (meta?.sub ?? 0) > 0 || (Array.isArray(detail?.subagents) && detail.subagents.length > 0);
    flags.vectl ||= plan != null;
    flags.nunc ||= nunc != null;
    flags.cito ||= Boolean(meta?.mesh) || (Array.isArray(detail?.cito_tx) && detail.cito_tx.length > 0);
  }
  return flags;
}

function snapshotFrame(snapshot) {
  let json = JSON.stringify(snapshot);
  if (Buffer.byteLength(json) > FRAME_BYTES) {
    const omitted = new Set();
    const encode = (frame) => JSON.stringify({ ...frame, frame_truncated: true, omitted_sections: [...omitted] });
    const frame = { ...snapshot, panels: snapshot.panels.map((panel) => {
      if (panel.focused || panel.effective_state !== 'idle' || panel.detail == null) return panel;
      const { detail, ...lean } = panel;
      omitted.add('detail');
      return { ...lean, detail_omitted: true };
    }) };
    json = encode(frame);
    if (Buffer.byteLength(json) > FRAME_BYTES) {
      if (frame.events.length) omitted.add('events');
      frame.events = [];
      frame.panels = frame.panels.map((panel) => {
        if (panel.focused) return panel;
        const { detail, nunc, ...lean } = panel;
        if (nunc != null) omitted.add('nunc');
        if (detail == null) return lean;
        omitted.add('detail');
        return { ...lean, detail_omitted: true };
      });
      json = encode(frame);
    }
    if (Buffer.byteLength(json) > FRAME_BYTES) {
      // Keep the status envelope without presenting the inventory as complete.
      for (const panel of frame.panels) {
        if (panel.detail != null) omitted.add('detail');
        if (panel.nunc != null) omitted.add('nunc');
      }
      if (frame.hosts.length || frame.panels.length || frame.shells?.length) omitted.add('inventory');
      const { lifecycle, db_status, source, unread_count, citoAvailable, actors, routes, topology_counts,
        panel_bindings, signals, now_ms } = frame.cito;
      if (actors.length || routes.length || signals.length || Object.values(topology_counts).some(Boolean) ||
          Object.keys(panel_bindings).length) omitted.add('cito');
      json = encode({ ...frame, hosts: [], panels: [], shells: Array.isArray(frame.shells) ? [] : undefined, events: [],
        summary: omitted.has('inventory') ? { ...frame.summary, complete_inventory: false } : frame.summary,
        cito: { ...buildCitoModel({ lifecycle, db_status, source, unreadCount: unread_count, nowMs: now_ms }), citoAvailable } });
    }
  }
  return { json, wire: `id: ${snapshot.seq}\nevent: snapshot\ndata: ${json}\n\n` };
}

/** The caller owns Rex startup/shutdown; close() settles HTTP, SSE and Cito work. */
export function createHttpServer({ rexCollector, citoCollector, historyQuery, eventService, version, webDir = WEB_DIR,
  bind = '127.0.0.1', hosts = [], allowedHosts = [], authToken, maxClients = 16,
  heartbeatMs = 15_000, stallMs = 15_000, citoPollMs = 5_000,
  getNetworkInterfaces = networkInterfaces, now = () => performance.now(), hostRefreshMs = 5_000,
} = {}) {
  if (!Number.isInteger(maxClients) || maxClients < 1 || maxClients > 64) throw new RangeError('Invalid max clients');
  const allowedHostsForRequest = hostAllowlist(bind, hosts, allowedHosts, getNetworkInterfaces, now, hostRefreshMs);
  const auth = authToken === undefined ? null : digest(authToken);
  // One validator per allowlisted file, independent of query parameters and client count.
  const assetTags = new Map();
  const clients = new Set();
  const history = createPlanHistory();
  let snapshot = history.project(rexCollector.getSnapshot());
  let integrations = observedIntegrations(snapshot.panels);
  let observation;
  let cito = projectCitoForPanels(observation, snapshot.panels);
  let snapshotRev = 0;
  let frame;
  let citoWork;
  let citoWakePending = false;
  let lastCitoRequest = -Infinity;
  let citoMode;
  let citoTimer;
  let heartbeatTimer;
  let unsubscribe;
  let closeWork;

  const current = () => ({ ...snapshot, cito, snapshot_rev: snapshotRev });

  function writeChunk(client, chunk) {
    if (!client.res.destroyed && !client.res.write(chunk) && !client.stall) {
      client.stall = setTimeout(() => client.res.destroy(), stallMs);
    }
  }

  function write(client, data) {
    if (!client.gzip) return writeChunk(client, data);
    // At most one frame can be in zlib while publishes coalesce behind it.
    client.compressing = true;
    client.gzip.write(data, (error) => {
      client.compressing = false;
      if (error) client.res.destroy();
      else flush(client);
    });
  }

  function flush(client) {
    if (!client.ready || !client.pending || client.compressing || client.stall || client.sendTimer || client.res.destroyed) return;
    const delay = client.nextAt - performance.now();
    if (delay > 0) {
      client.sendTimer = setTimeout(() => {
        client.sendTimer = undefined;
        flush(client);
      }, Math.ceil(delay));
      return;
    }
    frame ??= snapshotFrame(current());
    client.pending = false;
    client.nextAt = performance.now() + FRAME_MS;
    const wire = streamFrame(frame, client.base);
    if (client.delta) client.base = frame;
    write(client, wire);
  }

  function publish() {
    cito = projectCitoForPanels(observation, snapshot.panels);
    snapshotRev++;
    frame = undefined;
    for (const client of clients) {
      client.pending = true;
      flush(client);
    }
  }

  function refreshCito(trigger) {
    if (!citoCollector || closeWork) return;
    const mode = rexCollector.getHealthMetrics?.()?.collector_mode ?? snapshot.collector_mode ?? 'active';
    const oneShot = trigger === 'wake' && eventService?.requiresRex && !clients.size;
    if (eventService?.requiresRex && !clients.size && !oneShot && !citoWakePending) return;
    if (oneShot && now() - lastCitoRequest < citoPollMs) return;
    const activated = citoMode !== 'active' && mode === 'active';
    citoMode = mode;
    if (mode !== 'active') {
      citoWakePending = false;
      return;
    }
    if (citoWork) {
      if (activated || trigger === 'wake') citoWakePending = true;
      return;
    }
    if (!activated && !citoWakePending && trigger !== 'periodic' && !oneShot) return;
    citoWakePending = false;
    lastCitoRequest = now();
    citoWork = Promise.resolve().then(() => citoCollector.observe())
      .catch(() => ({ hostId: observation?.hostId, db_status: 'degraded' }))
      .then((next) => {
        if (closeWork) return;
        observation = next;
        publish();
      }).finally(() => {
        citoWork = undefined;
        if (citoWakePending) refreshCito();
      });
  }

  function wakeRex() {
    const waking = rexCollector.wake();
    // Rex changes mode before its first new snapshot is ready.
    refreshCito('wake');
    return waking;
  }

  function release(client) {
    client.gzip?.destroy();
    clearTimeout(client.stall);
    clearTimeout(client.sendTimer);
    if (clients.delete(client)) rexCollector.setConnectedClients(clients.size);
  }

  async function stream(req, res, encoding, delta) {
    if (clients.size >= maxClients) return send(req, res, 503, { ...NO_STORE, 'Retry-After': '5' });
    const headers = encoding === 'gzip' ? { ...SSE_HEADERS, 'Content-Encoding': 'gzip' } : SSE_HEADERS;
    if (req.method === 'HEAD') return res.writeHead(200, headers).end();
    const client = { res, delta, ready: false, pending: true, nextAt: 0, stall: undefined, sendTimer: undefined };
    clients.add(client);
    res.once('close', () => release(client));
    res.on('drain', () => {
      clearTimeout(client.stall);
      client.stall = undefined;
      if (clients.has(client)) flush(client);
    });
    rexCollector.setConnectedClients(clients.size);
    await wakeRex();
    if (res.destroyed || closeWork) return;
    if (encoding === 'gzip') {
      client.gzip = createGzip({ level: zlib.Z_BEST_SPEED, flush: zlib.Z_SYNC_FLUSH });
      client.gzip.on('data', (chunk) => writeChunk(client, chunk));
      client.gzip.on('error', () => res.destroy());
    }
    res.writeHead(200, headers);
    client.ready = true;
    flush(client);
  }

  async function handle(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(req, res, 405, { ...NO_STORE, Allow: 'GET, HEAD' });
    const authorities = req.headersDistinct.host;
    if (authorities?.length !== 1 || !allowedHostsForRequest().has(hostName(authorities[0]))) return send(req, res, 421, NO_STORE);
    const queryAt = req.url.indexOf('?');
    const path = queryAt < 0 ? req.url : req.url.slice(0, queryAt);
    const query = queryAt < 0 ? null : new URLSearchParams(req.url.slice(queryAt + 1));
    if (auth) {
      const authorization = req.headersDistinct?.authorization ?? [];
      const tokens = query?.getAll('token') ?? [];
      const token = authorization.length === 1 ? /^Bearer (\S+)$/i.exec(authorization[0])?.[1] : tokens[0];
      if (authorization.length + tokens.length !== 1 || token == null || !timingSafeEqual(auth, digest(token))) {
        if (ASSETS.get(path)?.endsWith('.html')) {
          return send(req, res, 401, { ...AUTH_CHALLENGE, 'Content-Type': 'text/html; charset=utf-8' }, DENIED_DOCUMENT);
        }
        return send(req, res, 401, AUTH_CHALLENGE);
      }
    }
    switch (path) {
      case '/health': {
        const body = JSON.stringify({ ok: true, app: 'fleet-hub', pid: process.pid, version,
          ...rexCollector.getHealthMetrics(), ...(eventService && { events: eventService.status() }), max_clients: maxClients, cito_lifecycle: cito.lifecycle,
          cito_db_status: cito.db_status, integrations: { ...integrations,
            cito: Boolean(cito.citoAvailable) || integrations.cito } });
        return send(req, res, 200, { ...NO_STORE, 'Content-Type': JSON_TYPE }, body);
      }
      case '/api/events/stream':
        return eventService ? eventService.stream(req, res) : send(req, res, 503, NO_STORE);
      case '/api/host-history': {
        const headers = { ...NO_STORE, 'Content-Type': JSON_TYPE };
        if (!historyQuery) return send(req, res, 503, headers, JSON.stringify({ error: 'Host history is not configured.' }));
        try {
          const data = await historyQuery(parseHistoryParams(query));
          return send(req, res, 200, headers, JSON.stringify(data));
        } catch (error) {
          const status = error instanceof TypeError ? 400 : error instanceof RangeError ? 404 : 503;
          const message = status === 503 ? 'Host history is unavailable.' : error.message;
          return send(req, res, status, headers, JSON.stringify({ error: message }));
        }
      }
      case '/api/plan-history.mjs':
        return serveAsset(req, res, CORE_DIR, 'plan-history.mjs', auth, assetTags);
      case '/api/persona.mjs':
        return serveAsset(req, res, CORE_DIR, 'persona.mjs', auth, assetTags);
      case '/api/sprites':
        return cached(req, res, spriteBody, `"${sprites.etag}"`, 'public, max-age=86400, must-revalidate', JSON_TYPE);
      case '/api/snapshot':
      case '/api/stream': {
        const encoding = telemetryEncoding(req.headers['accept-encoding']);
        res.setHeader('Vary', 'Accept-Encoding');
        if (!encoding) return send(req, res, 406, NO_STORE);
        if (path === '/api/stream') return stream(req, res, encoding, query?.get('format') === 'delta-v1');
        if (req.method === 'GET') await wakeRex();
        if (res.destroyed) return;
        const headers = { ...NO_STORE, 'Content-Type': JSON_TYPE };
        let body = JSON.stringify(current());
        if (encoding === 'gzip') {
          body = await gzipBody(body, { level: zlib.Z_BEST_SPEED });
          headers['Content-Encoding'] = 'gzip';
        }
        if (!res.destroyed) send(req, res, 200, headers, body);
        return;
      }
      default: {
        const asset = ASSETS.get(path);
        return asset ? serveAsset(req, res, webDir, asset, auth, assetTags) : send(req, res, 404, NO_STORE);
      }
    }
  }

  // Node may otherwise issue a default 400 before our missing-Host 421.
  const server = createServer({ requireHostHeader: false }, (req, res) => {
    handle(req, res).catch(() => {
      if (res.destroyed) return;
      if (res.headersSent) res.destroy();
      else send(req, res, 500, NO_STORE);
    });
  });
  // CONNECT bypasses the HTTP request event even on a read-only server.
  server.on('connect', (_req, socket) => {
    socket.end('HTTP/1.1 405 Method Not Allowed\r\nAllow: GET, HEAD\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    socket.destroySoon();
  });
  server.once('listening', () => {
    unsubscribe = rexCollector.subscribe((next, probe) => {
      snapshot = history.project(next);
      eventService?.observe(snapshot, probe);
      integrations = observedIntegrations(next.panels);
      publish();
      refreshCito();
    });
    refreshCito();
    if (citoCollector) citoTimer = setInterval(() => refreshCito('periodic'), citoPollMs);
    heartbeatTimer = setInterval(() => {
      const comment = `: heartbeat ${Math.floor(performance.now())}\n\n`;
      for (const client of clients) {
        if (client.ready && !client.compressing && !client.stall && !client.res.destroyed) write(client, comment);
      }
    }, heartbeatMs);
  });

  function close() {
    citoWakePending = false;
    closeWork ??= Promise.resolve().then(async () => {
      clearInterval(citoTimer);
      clearInterval(heartbeatTimer);
      unsubscribe?.();
      const closed = new Promise((resolve) => server.close(() => resolve()));
      server.closeAllConnections();
      for (const client of clients) release(client);
      await Promise.all([closed, citoWork]);
    });
    return closeWork;
  }

  return { server, close };
}
