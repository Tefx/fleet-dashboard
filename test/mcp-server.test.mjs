import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import test from 'node:test';
import { createMcpServer } from '../src/mcp/server.mjs';

async function serve(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return 'http://127.0.0.1:' + server.address().port;
}

const rpc = (method, params = {}, id = 1) => ({ jsonrpc: '2.0', id, method, params });
const post = (url, msg, headers = {}) => fetch(url + '/mcp', {
  method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
  body: JSON.stringify(msg),
});

test('MCP negotiates versions, discovers read-only tools, and accepts stateless notifications', async t => {
  const url = await serve(t, createMcpServer());
  const clientInfo = { name: 'fleet-test', version: '1' };
  for (const [offered, expected] of [['2025-11-25', '2025-11-25'], ['2025-06-18', '2025-06-18'], ['future', '2025-11-25']]) {
    const res = await post(url, rpc('initialize', { protocolVersion: offered, capabilities: {}, clientInfo }));
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('mcp-session-id'), null);
    const { result } = await res.json();
    assert.equal(result.protocolVersion, expected);
    assert.ok(result.serverInfo.version);
    assert.deepEqual(result.capabilities, { tools: {} });
  }
  const notification = await post(url, { jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(notification.status, 202);
  assert.equal(await notification.text(), '');
  const tools = (await (await post(url, rpc('tools/list'))).json()).result.tools;
  assert.equal(tools.length, 4);
  assert.ok(tools.every(tool => tool.inputSchema.type === 'object' && tool.annotations.readOnlyHint));
  assert.deepEqual(await (await post(url, rpc('ping', {}, 'call-2'))).json(), { jsonrpc: '2.0', id: 'call-2', result: {} });
  assert.equal((await (await post(url, rpc('tools/call', { name: 'unknown' }))).json()).error.code, -32602);
  assert.equal((await (await post(url, rpc('anything/else'))).json()).error.code, -32601);
});

test('MCP rejects unsupported transport requests and enforces browser Origin and Host allowlists', async t => {
  const url = await serve(t, createMcpServer({ allowedOrigins: ['https://fleet.example.com'] }));
  assert.equal((await fetch(url + '/mcp')).status, 405);
  assert.equal((await fetch(url + '/api/snapshot')).status, 404);
  assert.equal((await post(url, rpc('ping'), { Origin: 'https://fleet.example.com' })).status, 200);
  assert.equal((await post(url, rpc('ping'), { Origin: 'https://other.example.com' })).status, 403);
  const raw = request(url + '/mcp', { method: 'GET', headers: { Host: 'unlisted.example.com' } });
  raw.end();
  const [rejected] = await once(raw, 'response');
  assert.equal(rejected.statusCode, 421);
  rejected.resume();
  assert.equal((await post(url, rpc('ping'), { 'MCP-Protocol-Version': 'unknown' })).status, 400);
  assert.equal((await post(url, rpc('ping'), { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await post(url, [rpc('ping')])).status, 400);
  assert.equal((await post(url, rpc('ping', { padding: 'x'.repeat(70_000) }))).status, 413);
  const bad = await fetch(url + '/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error.code, -32700);
});

test('MCP fetches only the Hub snapshot, coalesces tool reads, and recovers after an upstream failure', async t => {
  let reads = 0;
  const hub = await serve(t, createServer((req, res) => {
    reads++;
    assert.equal(req.method, 'GET');
    assert.equal(req.url, '/api/snapshot');
    if (reads === 1) { res.writeHead(503); res.end(); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ hosts: [], panels: [], events: [], cito: {}, summary: {} }));
  }));
  const url = await serve(t, createMcpServer({ hub }));
  const tools = (await (await post(url, rpc('tools/list'))).json()).result.tools;
  const call = async (name, args = {}) =>
    (await (await post(url, rpc('tools/call', { name, arguments: args }))).json()).result;
  for (const [name, args, field] of [
    ['fleet_sessions', { state: 'unsupported' }, /state/i],
    ['fleet_cito', { view: 'actors', unread_only: true }, /unread_only/i],
  ]) {
    const invalid = await call(name, args);
    assert.equal(invalid.isError, true);
    assert.match(invalid.content[0].text, field);
  }
  assert.equal(reads, 0, 'invalid calls can be corrected without waking the Hub');
  const unavailable = await call(tools[0].name);
  assert.equal(unavailable.isError, true);
  assert.match(unavailable.content[0].text, /snapshot unavailable/);
  for (const result of await Promise.all(tools.map(tool => call(tool.name)))) {
    assert.ok(!result.isError && result.structuredContent);
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  }
  assert.equal(reads, 2);
});
