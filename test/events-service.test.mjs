import assert from 'node:assert/strict';
import test from 'node:test';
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
