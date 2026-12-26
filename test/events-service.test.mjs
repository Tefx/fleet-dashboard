import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createEventService } from '../src/events/service.mjs';

const options = { hosts: [{ host_id: 'workstation' }], env: {} };
const db = '/tmp/example-events.sqlite';

test('only the explicitly configured Personal Hub can feed Human events', () => {
  assert.throws(() => createEventService({ db, types: ['cito.human_message'] }, options), /cito.db/);
  assert.throws(() => createEventService({ db, cito: { hub: 'external', db: '/tmp/external.db' } }, options), /Personal/);
  assert.throws(() => createEventService({ db, types: ['host.high_temperature'] }, options), /history/);
  assert.throws(() => createEventService({ db, webhooks: [{ secretEnv: 'MISSING' }] }, options), /environment/);
  assert.equal(createEventService(undefined, options), undefined);
});

test('Cito and thermal-only configurations leave the interactive Rex idle policy enabled', () => {
  const cito = createEventService({ db, types: ['cito.human_message'], cito: { db: '/tmp/personal.db' } }, options);
  assert.equal(cito.requiresRex, false);
  assert.equal(createEventService({ db, types: ['host.high_temperature'] },
    { ...options, historyQuery() {} }).requiresRex, false);
  const inventory = createEventService({ db, types: ['agent.error'] }, options);
  assert.equal(inventory.requiresRex, true);
  assert.equal(inventory.requiresReachability, false);
  assert.equal(createEventService({ db }, options).requiresReachability, true);
});

test('webhooks require an unambiguous URL source and a populated URL environment variable', () => {
  for (const hook of [
    { url: 'https://alerts.example.com/fleet', urlEnv: 'EXAMPLE_HOOK' },
    { urlEnv: 'MISSING_HOOK' },
    { urlEnv: 'EXAMPLE-HOOK' },
  ]) {
    assert.throws(() => createEventService({ db, webhooks: [{ id: 'test', ...hook }] }, options), TypeError);
  }
});

test('waiting for a secret still validates the registered destination and requires an explicit signing key name', () => {
  const hook = { id: 'oncall', url: 'https://alerts.example.com/fleet', waitForSecret: true, secretEnv: 'SIGNING_KEY' };
  for (const invalid of [{ secretEnv: undefined }, { secretEnv: 'invalid name' }, { waitForSecret: 'true' },
    { url: 'invalid' }, { id: '' }, { signatureHeader: 'Authorization' }, { quietHours: {} }, { secret: 'inline' }]) {
    assert.throws(() => createEventService({ db, webhooks: [{ ...hook, ...invalid }] }, options), TypeError);
  }
  assert.throws(() => createEventService({ db, webhooks: [hook, { ...hook, secretEnv: undefined, waitForSecret: false }] }, options), /Duplicate/);
  const service = createEventService({ db, webhooks: [hook] }, { ...options, env: { SIGNING_KEY: '' } });
  assert.deepEqual(service.status().webhooks, [{ id: 'oncall', state: 'awaiting_secret' }]);
});

test('pending registration records events without sending, activates at the tail and preserves an existing delivery cursor',
  { skip: spawnSync('sqlite3', ['-version']).status !== 0 && 'sqlite3 missing' }, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'fleet-pending-webhook-'));
    const posts = [];
    const receiver = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      posts.push({ body: Buffer.concat(chunks).toString(), signature: req.headers['x-fleet-signature'] });
      res.writeHead(204).end();
    });
    await new Promise((ok, fail) => receiver.once('error', fail).listen(0, '127.0.0.1', ok));
    const hook = { id: 'oncall', url: 'http://127.0.0.1:' + receiver.address().port,
      signatureHeader: 'X-Fleet-Signature', waitForSecret: true, secretEnv: 'SIGNING_KEY' };
    const config = { db: join(dir, 'events.sqlite'), types: ['agent.error', 'agent.blocked'], webhooks: [hook] };
    const host = { host_id: 'workstation', reachable: true, complete_inventory: true };
    const withSecret = { SIGNING_KEY: 'test-signing-value' };
    let service;
    t.after(async () => {
      await service?.close();
      await new Promise(ok => { receiver.close(ok); receiver.closeAllConnections(); });
      await rm(dir, { recursive: true, force: true });
    });
    async function start(env) {
      await service?.close();
      service = createEventService(config, { hosts: [host], env });
      await service.start();
      assert.equal(service.status().ready, true);
    }
    function observe(display_state) {
      service.observe({ hosts: [host], panels: [{ host_id: host.host_id, panel_key: 'block:test', session_id: 'work', display_state }] });
    }
    async function until(condition) {
      for (let i = 0; i < 300; i++) { if (condition()) return; await sleep(10); }
      assert.fail('Timed out waiting for event checkpoint');
    }
    await start({});
    observe('working');
    await until(() => service.status().sources['inventory/workstation']);
    observe('error');
    await until(() => service.status().latest_event_seq === 1);
    assert.deepEqual(service.status().webhooks, [{ id: 'oncall', state: 'awaiting_secret' }]);
    assert.equal(posts.length, 0);
    await start(withSecret);
    assert.equal(service.status().webhooks[0].cursor, 1);
    observe('blocked');
    await until(() => service.status().webhooks[0].cursor === 2);
    await start({});
    observe('error');
    await until(() => service.status().latest_event_seq === 3);
    assert.equal(posts.length, 1);
    await start(withSecret);
    await until(() => service.status().webhooks[0].cursor === 3);
    assert.deepEqual(posts.map(post => JSON.parse(post.body).event_seq), [2, 3]);
    for (const { body, signature } of posts) {
      const [, ts, hex] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(signature);
      assert.equal(hex, createHmac('sha256', withSecret.SIGNING_KEY).update(ts + '.' + body).digest('hex'));
    }
    const health = service.status();
    assert.equal(health.webhooks[0].state, 'active');
    assert.ok(!JSON.stringify(health).includes(hook.url) && !JSON.stringify(health).includes(withSecret.SIGNING_KEY));
  });
