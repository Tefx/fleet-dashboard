import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fleetTools, historyTool, prepareFleetTool, prepareHistoryParams } from './tools.mjs';
import { citoMessagesTool, createCitoMessageReader } from './cito-messages.mjs';

const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
const versions = ['2025-11-25', '2025-06-18'];
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
const textContent = text => [{ type: 'text', text }];

function reply(res, status, body, extraHeaders) {
  const headers = { 'Cache-Control': 'no-store', ...extraHeaders };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  res.writeHead(status, headers);
  res.end(body === undefined ? undefined : JSON.stringify(body));
}

async function readJson(stream, limit) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of stream) {
    bytes += chunk.length;
    if (bytes > limit) throw new RangeError('Message too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks, bytes).toString('utf8'));
}

// A burst of tools from one agent or several agents shares the same Hub read.
function hubOrigin(hub) {
  const base = new URL(hub);
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password ||
      base.pathname !== '/' || base.search || base.hash) throw new TypeError('Expected an HTTP(S) Hub origin');
  return base;
}

function snapshotReader(base) {
  const url = new URL('/api/snapshot', base);
  let pending, cached, expires = 0;
  async function refresh() {
    const response = await fetch(url, { signal: AbortSignal.timeout(8_000), redirect: 'error' });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Hub returned HTTP ' + response.status);
    }
    const snapshot = await readJson(response.body, 16 * 1024 * 1024);
    if (!Array.isArray(snapshot?.hosts) || !Array.isArray(snapshot.panels)) throw new Error('Invalid Fleet snapshot');
    cached = snapshot;
    expires = performance.now() + 1_000;
    return snapshot;
  }
  return () => {
    if (cached && performance.now() < expires) return cached;
    pending ??= refresh().finally(() => { pending = undefined; });
    return pending;
  };
}

async function queryHistory(base, args) {
  const url = new URL('/api/host-history', base);
  try { url.search = prepareHistoryParams(args).toString(); }
  catch (error) { return { isError: true, content: textContent(error.message) }; }
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(30_000), redirect: 'error' });
    const data = await readJson(response.body, 8 * 1024 * 1024);
    if (response.ok && object(data)) return { structuredContent: data, content: textContent(JSON.stringify(data)) };
    if ([400, 404].includes(response.status) && typeof data?.error === 'string') {
      return { isError: true, content: textContent(data.error) };
    }
  } catch { /* The caller can retry after the recorder or Hub recovers. */ }
  return { isError: true, content: textContent('Fleet host history unavailable. Try again shortly.') };
}

async function dispatch(msg, { snapshot, base, tools, textHubs, readMessages }) {
  const id = msg?.id;
  if (!object(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string' ||
      (id !== undefined && typeof id !== 'string' && !Number.isSafeInteger(id))) {
    return rpcError(null, -32600, 'Invalid JSON-RPC request');
  }
  // This stateless server sends no unsolicited requests and keeps no session ID.
  if (id === undefined) return undefined;
  const params = msg.params === undefined ? {} : msg.params;
  if (!object(params)) return rpcError(id, -32602, 'Expected a parameter object');
  let result;
  switch (msg.method) {
    case 'initialize': {
      if (typeof params.protocolVersion !== 'string' || !object(params.capabilities) ||
          typeof params.clientInfo?.name !== 'string' || typeof params.clientInfo?.version !== 'string') {
        return rpcError(id, -32602, 'Expected protocolVersion, capabilities and clientInfo');
      }
      result = { protocolVersion: versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0],
        capabilities: { tools: {} }, serverInfo: { name: 'fleet-dashboard', version } };
      break;
    }
    case 'ping': result = {}; break;
    case 'tools/list': result = { tools }; break;
    case 'tools/call': {
      if (!tools.some(tool => tool.name === params.name)) return rpcError(id, -32602, 'Unknown Fleet tool');
      if (params.arguments !== undefined && !object(params.arguments)) return rpcError(id, -32602, 'Expected an arguments object');
      if (params.name === historyTool.name) {
        result = await queryHistory(base, params.arguments ?? {});
        break;
      }
      if (params.name === citoMessagesTool.name) {
        try {
          const data = await readMessages(params.arguments ?? {});
          result = { structuredContent: data, content: textContent(JSON.stringify(data)) };
        } catch (error) {
          result = { isError: true, content: textContent(error.message) };
        }
        break;
      }
      let query;
      try { query = prepareFleetTool(params.name, params.arguments ?? {}, textHubs); }
      catch (error) {
        result = { isError: true, content: textContent(error instanceof TypeError ? error.message : 'Invalid Fleet tool arguments.') };
        break;
      }
      let data;
      try { data = await snapshot(); }
      catch { result = { isError: true, content: textContent('Fleet Hub snapshot unavailable. Try again shortly.') }; break; }
      try {
        const structuredContent = query(data);
        result = { content: textContent(JSON.stringify(structuredContent)), structuredContent };
      } catch {
        result = { isError: true, content: textContent('Unable to query this Fleet snapshot.') };
      }
      break;
    }
    default: return rpcError(id, -32601, 'Method not found');
  }
  return { jsonrpc: '2.0', id, result };
}

export function createMcpServer({ hub = 'http://127.0.0.1:4790', allowedHosts = [], allowedOrigins = [], citoMessages = {} } = {}) {
  const base = hubOrigin(hub);
  const readMessages = createCitoMessageReader(citoMessages);
  const textHubs = new Set(Object.keys(citoMessages.hubs ?? {}));
  const tools = textHubs.size ? [...fleetTools, citoMessagesTool] : fleetTools;
  const service = { base, snapshot: snapshotReader(base), tools, textHubs, readMessages };
  const hosts = new Set(['localhost', '127.0.0.1', '[::1]', ...allowedHosts.map(host => host.toLowerCase())]);
  const origins = new Set(allowedOrigins);
  async function handle(req, res) {
    if (req.url !== '/mcp') return reply(res, 404);
    const host = req.headers.host;
    const hostname = /^(\[[a-f0-9:.]+\]|[a-z0-9.-]+)(?::\d{1,5})?$/i.exec(host ?? '')?.[1]?.toLowerCase();
    if (req.headersDistinct.host?.length !== 1 || !hosts.has(hostname)) return reply(res, 421);
    const origin = req.headers.origin;
    if (origin !== undefined && (!origins.has(origin) || req.headersDistinct.origin.length !== 1)) return reply(res, 403);
    if (req.method !== 'POST') return reply(res, 405, undefined, { Allow: 'POST' });
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) return reply(res, 415);
    const protocol = req.headers['mcp-protocol-version'];
    if (protocol !== undefined && !versions.includes(protocol)) return reply(res, 400, rpcError(null, -32600, 'Unsupported MCP protocol version'));
    let msg;
    try {
      msg = await readJson(req.iterator({ destroyOnReturn: false }), 64 * 1024);
    } catch (error) {
      req.resume();
      if (error instanceof RangeError) return reply(res, 413, rpcError(null, -32600, 'Message too large'));
      return reply(res, 400, rpcError(null, -32700, 'Invalid JSON'));
    }
    const response = await dispatch(msg, service);
    if (!response) return reply(res, 202);
    reply(res, response.error?.code === -32600 ? 400 : 200, response);
  }
  return createServer({ requestTimeout: 15_000 }, (req, res) => {
    handle(req, res).catch(() => {
      if (!res.destroyed && !res.headersSent) reply(res, 500, rpcError(null, -32603, 'Internal error'));
    });
  });
}
