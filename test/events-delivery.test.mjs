import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, get } from 'node:http';
import { createHmac } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { openEventJournal } from '../src/events/journal.mjs';
import { createEventDelivery, validateWebhook } from '../src/events/delivery.mjs';
import { createQuietHours } from '../src/events/quiet-hours.mjs';
import { createEventService } from '../src/events/service.mjs';

const needsSqlite = { skip: spawnSync('sqlite3', ['-version']).status !== 0 && 'sqlite3 missing' };

async function storage(t) {
  const dir = await mkdtemp(join(tmpdir(), 'fleet-events-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, 'journal.sqlite');
}
async function serve(handler) {
  const server = createServer(handler);
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
  return { url: 'http://127.0.0.1:' + server.address().port, close: () => new Promise(resolve => {
    server.close(resolve); server.closeAllConnections();
  }) };
}
async function waitFor(predicate) {
  for (let i = 0; i < 300; i++) { if (predicate()) return; await sleep(10); }
  assert.fail('Timed out waiting for event delivery');
}
function connect(url, cursor) {
  return new Promise((ok, fail) => {
    const req = get(url, { headers: cursor === undefined ? {} : { 'Last-Event-ID': cursor } }, res => {
      const frames = []; let buffered = '';
      res.setEncoding('utf8');
      res.on('data', chunk => {
        buffered += chunk; let split;
        while ((split = buffered.indexOf('\n\n')) >= 0) { frames.push(buffered.slice(0, split)); buffered = buffered.slice(split + 2); }
      });
      res.on('error', () => {});
      ok({ frames, close: () => req.destroy() });
    });
    req.on('error', fail);
  });
}
const event = (type, key) => ({ type, dedupe_key: key, ts_ms: 123, data: { preview: 'Batch ✓' } });

test('journal publishes only committed, deduplicated events and atomically maintains independent source state across restart', needsSqlite, async t => {
  const db = await storage(t); let now = 100000;
  let j = await openEventJournal({ db, now: () => now, retentionMs: 500 });
  const published = []; j.subscribe(() => published.push(j.tail));
  assert.equal(j.state('cito'), null);
  await j.commit('cito', 5, [event('cito.human', 's1'), event('cito.human', 's2')]);
  await j.commit('cito', 5, [event('cito.human', 's1')]);
  assert.deepEqual(published, [2]);
  await assert.rejects(j.commit('cito', 8, [event('cito.human', 's3'), { ...event('invalid type'), ts_ms: -1 }]));
  assert.equal(j.state('cito'), 5);
  await Promise.all([1, 2, 3].map(() => j.update('rex', previous => previous ? { state: previous } : { state: { on: true }, events: [event('agent.blocked')] })));
  const { events } = await j.read(0, null);
  assert.deepEqual(events.map(e => e.type), ['cito.human', 'cito.human', 'agent.blocked']);
  const last = events.at(-1);
  await j.close();
  j = await openEventJournal({ db, now: () => now, retentionMs: 500 }); t.after(() => j.close());
  assert.equal(j.id(last.event_seq), last.event_id);
  assert.deepEqual(j.state('rex'), { on: true }); assert.equal(j.state('cito'), 5);
  now += 501;
  await j.commit('cito', 8, [event('cito.human', 's3')]);
  await j.maintain();
  assert.equal(j.floor, last.event_seq);
  await assert.rejects(j.read(0, null), { code: 'EVENT_GAP' });
  assert.deepEqual((await j.read(j.floor, null)).events.map(e => e.type), ['cito.human']);
});

test('retention preserves pending deliveries and reports a gap when an acknowledged event expires', needsSqlite, async t => {
  const db = await storage(t); let now = 100000;
  const j = await openEventJournal({ db, now: () => now, retentionMs: 1000 });
  t.after(() => j.close());
  await j.configureWebhooks(['bot']);
  await j.commit('rex', 1, [event('agent.error')]);
  now += 1001;
  await j.maintain();
  assert.equal(j.floor, 0);
  assert.equal((await j.read(0)).events.length, 1);
  await j.acknowledge('bot', 1);
  const clean = j.maintain();
  await assert.rejects(j.read(0), { code: 'EVENT_GAP' });
  await clean;
  assert.equal(j.floor, 1);
});

test('event SSE starts at the tail, filters, idles with heartbeats and resumes retained events after server restart', needsSqlite, async t => {
  const db = await storage(t); let now = 100000;
  let j, d, host;
  async function start() {
    j = await openEventJournal({ db, now: () => now, retentionMs: 1000 });
    d = await createEventDelivery({ journal: j, heartbeatMs: 30 });
    host = await serve(d.stream);
  }
  async function end() { await d.close(); await host.close(); await j.close(); }
  await start(); t.after(end);
  await j.commit('rex', 1, [event('agent.blocked')]);
  const live = await connect(host.url + '/api/events/stream?types=plan.complete');
  await waitFor(() => live.frames.some(f => f.startsWith(': heartbeat')));
  assert.ok(live.frames[0].includes(j.id(1))); assert.equal(live.frames.some(f => f.includes('data:')), false);
  await j.commit('rex', 1, [event('agent.error')]);
  await waitFor(() => live.frames.some(f => f.startsWith(': heartbeat') && f.includes(j.id(2))));
  assert.equal(live.frames.some(f => f.includes('data:')), false);
  await j.commit('rex', 2, [event('agent.error'), event('plan.complete')]);
  await waitFor(() => live.frames.some(f => f.includes('event: plan.complete')));
  assert.equal(live.frames.some(f => f.includes('event: agent.error')), false);
  const id = j.id(j.tail); live.close();
  await j.commit('rex', 3, [event('agent.error'), event('host.offline')]);
  await end(); await start();
  const replay = await connect(host.url + '/api/events/stream', id);
  await waitFor(() => replay.frames.some(f => f.includes('event: host.offline')));
  const records = replay.frames.filter(f => f.includes('data:')).map(f => JSON.parse(f.split('\ndata: ')[1]));
  assert.deepEqual(records.map(e => e.type), ['agent.error', 'host.offline']);
  assert.ok(records[1].event_seq > records[0].event_seq); replay.close();
  now += 1001; await j.maintain();
  const getStatus = cursor => fetch(host.url, { headers: { 'Last-Event-ID': cursor } });
  assert.equal((await getStatus('not-a-cursor')).status, 400);
  const expired = await getStatus(id); assert.equal(expired.status, 410);
  assert.equal((await expired.json()).oldest_cursor, j.id(j.floor));
  assert.equal((await getStatus('999999999')).status, 410);
});

test('webhook starts at tail, signs exact bytes, retries across restart and persists successes and terminal failures', needsSqlite, async t => {
  const db = await storage(t);
  const calls = [];
  const receiver = await serve(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    calls.push({ json: JSON.parse(body), body, key: req.headers['idempotency-key'], sig: req.headers['x-test-signature'] });
    res.writeHead(calls.length === 1 ? 503 : calls.length === 2 ? 200 : 400).end();
  });
  t.after(() => receiver.close());
  const hook = { id: 'on-call', url: receiver.url + '/bot', secret: 'shared-example', signatureHeader: 'X-Test-Signature', types: ['agent.error'] };
  let j = await openEventJournal({ db });
  await j.commit('rex', 1, [event('agent.error')]);
  let d = await createEventDelivery({ journal: j, webhooks: [hook], retryMs: 300 });
  t.after(async () => { await d.close(); await j.close(); });
  assert.equal(d.status().webhooks[0].cursor, 1);
  await j.commit('rex', 2, [event('plan.complete')]);
  await waitFor(() => d.status().webhooks[0].cursor === 2);
  assert.equal(calls.length, 0);
  await j.commit('rex', 3, [event('agent.error', 'new')]);
  await waitFor(() => d.status().webhooks[0].attempts === 1);
  await d.close(); await j.close(); j = await openEventJournal({ db });
  d = await createEventDelivery({ journal: j, webhooks: [hook], retryMs: 300 });
  await waitFor(() => d.status().webhooks[0].cursor === 3);
  assert.equal(calls.length, 2); assert.equal(calls[0].key, calls[1].key);
  for (const call of calls) {
    assert.equal(call.key, j.id(call.json.event_seq));
    const [, stamp, signature] = /^t=(\d+),v1=([a-f0-9]+)$/.exec(call.sig);
    assert.equal(signature, createHmac('sha256', hook.secret).update(stamp + '.' + call.body).digest('hex'));
  }
  await j.commit('rex', 4, [event('agent.error', 'permanent')]);
  await waitFor(() => d.status().webhooks[0].cursor === 4);
  assert.equal(calls.length, 3); assert.equal(d.status().webhooks[0].last_failure, 'HTTP 400');
  await d.close(); await j.close(); j = await openEventJournal({ db });
  d = await createEventDelivery({ journal: j, webhooks: [hook] });
  await sleep(50); assert.equal(calls.length, 3); assert.equal(d.status().webhooks[0].failures, 1);
});

test('webhooks reject conflicting signature headers, non-HTTP schemes and malformed filters', () => {
  for (const opts of [{ signatureHeader: 'Content-Length' }, { signatureHeader: 'bad\nheader' }, { url: 'file:///tmp/test' }, { types: ['x\ny'] }]) {
    assert.throws(() => validateWebhook({ id: 'test', url: 'http://localhost/', secret: 'key', ...opts }));
  }
});

const quietHours = { timeZone: 'Asia/Singapore', start: '01:30', end: '09:00' };

test('quiet hours include the start, exclude the end and follow local time through midnight and DST', () => {
  const delay = createQuietHours(quietHours);
  assert.equal(delay(Date.parse('2026-01-01T01:29:59.999+08:00')), 0);
  assert.equal(delay(Date.parse('2026-01-01T01:30:00+08:00')), 450 * 60_000);
  assert.equal(delay(Date.parse('2026-01-01T08:59:59.999+08:00')), 1);
  assert.equal(delay(Date.parse('2026-01-01T09:00:00+08:00')), 0);
  const overnight = createQuietHours({ timeZone: 'UTC', start: '23:00', end: '02:15' });
  assert.equal(overnight(Date.parse('2026-01-01T23:45:01.123Z')), 150 * 60_000 - 1123);
  const eastern = createQuietHours({ timeZone: 'America/New_York', start: '01:30', end: '02:15' });
  // The clock skips 02:15 in March and revisits 01:00 in November.
  assert.equal(eastern(Date.parse('2026-03-08T01:55:00-05:00')), 5 * 60_000);
  assert.equal(eastern(Date.parse('2026-11-01T01:50:00-04:00')), 10 * 60_000);
  assert.equal(eastern(Date.parse('2026-11-01T01:35:00-05:00')), 40 * 60_000);
  const { skipsEvent } = createQuietHours({ timeZone: 'America/New_York', start: '01:30', end: '02:15', mode: 'skip' });
  assert.equal(skipsEvent(Date.parse('2026-11-01T01:35:00-04:00')), true);
  assert.equal(skipsEvent(Date.parse('2026-11-01T01:15:00-05:00')), false);
  assert.equal(skipsEvent(Date.parse('2026-11-01T01:35:00-05:00')), true);
  assert.equal(skipsEvent(Date.parse('2026-03-08T03:00:00-04:00')), false);
});

test('invalid quiet windows are rejected during webhook validation', () => {
  const hook = { id: 'oncall', url: 'https://alerts.example.com/fleet' };
  for (const invalid of [{ timeZone: 'No/Such_Zone' }, { start: '1:30' }, { end: '09:60' },
    { timeZone: '' }, { start: '24:00' }, { start: quietHours.end }, { mode: 'silent' }]) {
    assert.throws(() => validateWebhook({ ...hook, quietHours: { ...quietHours, ...invalid } }));
  }
});

for (const mode of ['default', 'skip']) test(`quiet webhook (${mode}) keeps daytime retries across restart while another webhook and SSE continue`, needsSqlite, async t => {
  const db = await storage(t);
  const start = Date.parse('2026-01-01T01:30:00+08:00');
  const end = Date.parse('2026-01-01T09:00:00+08:00');
  let time = start - 1, resumeAt;
  const now = () => time + (resumeAt === undefined ? 0 : Date.now() - resumeAt);
  const calls = { oncall: [], audit: [] };
  const receiver = await serve(async (req, res) => {
    const target = req.url.slice(1);
    let raw = '';
    for await (const chunk of req) raw += chunk;
    calls[target].push({ key: req.headers['idempotency-key'], body: JSON.parse(raw), time: now() });
    if (target === 'oncall' && calls.oncall.length === 1) {
      time = start;
      res.writeHead(503).end();
    } else res.writeHead(204).end();
  });
  t.after(receiver.close);
  const webhooks = [
    { id: 'oncall', url: receiver.url + '/oncall', quietHours: mode === 'default' ? quietHours : { ...quietHours, mode } },
    { id: 'audit', url: receiver.url + '/audit' },
  ];
  let journal = await openEventJournal({ db, now });
  let delivery = await createEventDelivery({ journal, webhooks, now, retryMs: 80 });
  t.after(async () => { await delivery.close(); await journal.close(); });
  const server = await serve(delivery.stream);
  t.after(server.close);
  const stream = await connect(server.url + '/api/events/stream');
  t.after(stream.close);
  const target = id => delivery.status().webhooks.find(hook => hook.id === id);
  await journal.commit('rex', 1, [{ ...event('agent.error', 'before'), ts_ms: start - 1 }]);
  await waitFor(() => target('oncall').attempts === 1);
  time = start + 1000; // Backoff has elapsed; only the quiet window holds this retry.
  await journal.commit('rex', 2, [{ ...event('plan.completed', 'during'), ts_ms: start }]);
  await waitFor(() => target('audit').cursor === 2 && stream.frames.some(f => f.includes('event: plan.completed')));
  await sleep(100);
  assert.deepEqual(calls.oncall.map(c => c.body.event_seq), [1]);
  assert.equal(target('oncall').cursor, 0);
  assert.deepEqual(calls.audit.map(c => c.body.event_seq), [1, 2]);
  stream.close();
  await delivery.close();
  await journal.close();

  time = end - 150;
  journal = await openEventJournal({ db, now });
  delivery = await createEventDelivery({ journal, webhooks, now, retryMs: 80 });
  assert.equal(target('oncall').attempts, 1);
  resumeAt = Date.now();
  // No further commits: the quiet-hours timer alone must release the backlog.
  await waitFor(() => target('oncall').cursor === 2);
  const eligible = mode === 'default' ? calls.audit : calls.audit.slice(0, 1);
  assert.deepEqual(calls.oncall.map(c => c.body.event_seq), [1, ...eligible.map(c => c.body.event_seq)]);
  assert.ok(calls.oncall.slice(1).every(c => c.time >= end));
  assert.deepEqual(calls.oncall.map(c => c.key), [journal.id(1), ...eligible.map(c => c.key)]);
  assert.deepEqual(calls.oncall.slice(1).map(c => c.body), eligible.map(c => c.body));
  assert.equal(calls.audit.length, 2);
});

test('skip advances the webhook cursor overnight and suppresses late quiet-hour events after the morning restart', needsSqlite, async t => {
  const db = await storage(t);
  const start = Date.parse('2026-01-01T01:30:00+08:00');
  const end = Date.parse('2026-01-01T09:00:00+08:00');
  let clock = start;
  const now = () => clock;
  const received = [];
  const receiver = await serve(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    received.push(JSON.parse(body).event_seq);
    res.writeHead(204).end();
  });
  t.after(receiver.close);
  const webhooks = [{ id: 'oncall', url: receiver.url, quietHours: { ...quietHours, mode: 'skip' } }];
  let journal = await openEventJournal({ db, now });
  let delivery = await createEventDelivery({ journal, webhooks, now });
  t.after(async () => { await delivery.close(); await journal.close(); });
  const record = ts_ms => ({ ...event('agent.error'), ts_ms });
  await journal.commit('rex', 1, [record(start)]);
  await waitFor(() => delivery.status().webhooks[0].cursor === 1);
  assert.deepEqual(received, []);
  await delivery.close();
  clock = end - 1;
  await journal.commit('rex', 2, [record(clock)]);
  await journal.close();

  clock = end;
  journal = await openEventJournal({ db, now });
  delivery = await createEventDelivery({ journal, webhooks, now });
  await waitFor(() => delivery.status().webhooks[0].cursor === 2);
  assert.deepEqual(received, []);
  // Cross-source catch-up can append older timestamps after the morning has begun.
  await journal.commit('rex', 6, [record(start - 1), record(start), record(end - 1), record(end)]);
  await waitFor(() => delivery.status().webhooks[0].cursor === 6);
  assert.deepEqual(received, [3, 6]);
  assert.equal(delivery.status().webhooks[0].failures, 0);
  assert.equal((await journal.read(0)).events.length, 6);
});

test('a service resolves the callback URL from its environment and delivers to that route', needsSqlite, async t => {
  const db = await storage(t);
  const requests = [];
  const receiver = await serve(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({ path: req.url, event: JSON.parse(body) });
    res.writeHead(204).end();
  });
  t.after(receiver.close);
  const host = { host_id: 'workstation', reachable: true, complete_inventory: true };
  const service = createEventService({ db, types: ['agent.error'], webhooks: [{ id: 'bot', urlEnv: 'TEST_ALERT_URL' }] },
    { hosts: [host], env: { TEST_ALERT_URL: receiver.url + '/fleet' } });
  t.after(() => service.close());
  await service.start();
  const observe = display_state => service.observe({ hosts: [host], panels: [{ host_id: host.host_id,
    panel_key: 'block:test', session_id: 'work', display_state }] });
  observe('working');
  await waitFor(() => service.status().sources['inventory/workstation']);
  observe('error');
  await waitFor(() => service.status().webhooks[0].cursor === 1);
  assert.deepEqual(requests.map(r => [r.path, r.event.type]), [['/fleet', 'agent.error']]);
  assert.ok(!JSON.stringify(service.status()).includes(receiver.url));
});
