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
  assert.equal(tools.length, 5);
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
  for (const result of await Promise.all(tools.filter(tool => tool.name !== 'fleet_host_history').map(tool => call(tool.name)))) {
    assert.ok(!result.isError && result.structuredContent);
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  }
  assert.equal(reads, 2);
});

test('history queries read the archive directly and retain errors from the query contract', async t => {
  const reads = [];
  const hub = await serve(t, createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    reads.push(url.pathname);
    assert.equal(req.method, 'GET');
    const args = Object.fromEntries(url.searchParams);
    if (args.domain === 'activity') {
      assert.deepEqual(args, { domain: 'activity', view: 'summary', start_ms: '10', end_ms: '90' });
      return res.end(JSON.stringify({ host: null, activity_time: { active_agent_ms_est: 120 } }));
    }
    if (args.view === 'samples') {
      res.writeHead(400);
      return res.end(JSON.stringify({ error: 'Invalid samples cursor' }));
    }
    assert.deepEqual(args, { view: 'at', host: 'workstation', at_ms: '123', metrics: 'cpu_temp_c,fan_rpm' });
    res.end(JSON.stringify({ host: args.host, series: [{ metric: 'fan_rpm', value: 0 }] }));
  }));
  const url = await serve(t, createMcpServer({ hub }));
  const call = async args => (await (await post(url, rpc('tools/call',
    { name: 'fleet_host_history', arguments: args }))).json()).result;
  for (const args of [{ other: 1 }, { metrics: 'fan_rpm' }, { metrics: ['a,b'] }, { at_ms: null }]) {
    assert.equal((await call(args)).isError, true);
  }
  assert.deepEqual(reads, []);
  const ok = await call({ view: 'at', host: 'workstation', at_ms: 123, metrics: ['cpu_temp_c', 'fan_rpm'] });
  assert.equal(ok.structuredContent.series[0].value, 0);
  assert.deepEqual(ok.structuredContent, JSON.parse(ok.content[0].text));
  assert.match((await call({ view: 'samples' })).content[0].text, /cursor/);
  assert.equal((await call({ domain: 'invalid' })).isError, true);
  const activity = await call({ domain: 'activity', view: 'summary', start_ms: 10, end_ms: 90 });
  assert.equal(activity.structuredContent.host, null);
  assert.equal(activity.structuredContent.activity_time.active_agent_ms_est, 120);
  assert.deepEqual(reads, Array(3).fill('/api/host-history'));
});

test('trusted message access is scoped consistently across retained reads and live previews', async t => {
  let reads = 0;
  const secret = 'private upstream fixture';
  const native = 'sig_123';
  const signals = ['Home-Lab', 'Outside'].map(hub => ({ hub, id: JSON.stringify([hub, native]),
    source: 'sqlite', text: hub === 'Home-Lab' ? 'Local update' : secret }));
  signals.push({ hub: 'Home-Lab', id: '["osc-receipt","panel","unknown"]', source: 'osc', text: secret },
    { hub: 'Home-Lab', id: '["Home-Lab","Outside:sig_123"]', source: 'osc', text: secret });
  const hub = await serve(t, createServer((req, res) => {
    reads++;
    res.end(JSON.stringify({ hosts: [], panels: [], cito: { signals } }));
  }));
  const url = await serve(t, createMcpServer({ hub, citoMessages: { hubs: { 'Home-Lab': '/unused.sqlite' } } }));
  const tools = (await (await post(url, rpc('tools/list'))).json()).result.tools;
  assert.equal(tools.length, 6);
  assert.ok(tools.every(t => t.annotations.readOnlyHint));
  const call = async (name, args) => (await (await post(url, rpc('tools/call', { name, arguments: args }))).json()).result;
  for (const args of [{ view: 'list' }, { view: 'get', cito_signal_id: native }]) {
    const denied = await call('fleet_cito_messages', { ...args, hub: 'Outside' });
    assert.equal(denied.isError, true);
    assert.match(denied.content[0].text, /not configured/i);
  }
  assert.equal(reads, 0);
  const live = await call('fleet_cito', { view: 'signals' });
  assert.ok(!JSON.stringify(live).includes(secret));
  assert.deepEqual(live.structuredContent.signals.map(s => s.text), ['Local update', '', '', '']);
  assert.ok(live.structuredContent.signals.slice(1).every(s => s.text_withheld && s.text_truncated === null));
  assert.equal(reads, 1);
});
