import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import * as persona from '../src/core/persona.mjs';
import * as personas from '../web/personas.mjs';
import { projectSnapshot, sessionKey, preferredPlan, validSnapshot } from '../web/model.mjs';
import { createFeed } from '../web/feed.mjs';
import { stepStyle } from '../web/ui.mjs';

const base = { v: 1, summary: {}, hosts: [{ host_id: 'workstation' }], panels: [], generated_at_ms: 1000 };
const agent = { host_id: 'workstation', panel_key: 'agent', session_id: 'a', block_id: 'b' };
const project = (snapshot) => projectSnapshot(snapshot, { persona, personas });

test('Desktop normalizes sparse telemetry without mutating its source or fabricating Cito activity', () => {
  const sparse = { ...base, panels: [agent], omitted_sections: ['detail'] };
  assert.equal(validSnapshot(sparse), true);
  assert.equal(validSnapshot({ ...sparse, snapshot_rev: -1 }), false);
  assert.equal(validSnapshot({ ...sparse, panels: [{}] }), false);
  const snapshot = project(sparse);
  assert.equal(snapshot.cito.source, 'disabled');
  assert.deepEqual(snapshot.cito.signals, []);
  const [panel] = snapshot.panels;
  assert.equal(panel.detail_omitted, true);
  assert.equal(panel.meta.ctx, undefined);
  assert.equal(panel.meta.cost, undefined);
  assert.deepEqual(panel.detail.subagents, []);
  assert.equal(panel.plan, null);
  assert.equal(agent.detail, undefined);
  assert.notEqual(sessionKey(panel), sessionKey({ ...panel, session_id: 'b' }));
});

test('Desktop keeps Larva, Nunc and Vectl data and differentiates completed, claimed and locked steps', () => {
  const session = {
    ...agent,
    display_state: 'working',
    meta: { persona: 'vectl-orchestrator' },
    detail: { usage: { ctx: 150, win: 1000 }, subagents: [{ persona: 'frontend', id: 'sub' }] },
    nunc: { count: 1, slots: [{ id: 'mem', head: 'Build' }] },
    plan: {
      active: {
        total_steps: 4,
        done_steps: 1,
        steps: [
          { id: '1', status: 'done' },
          { id: '2', status: 'claimed' },
          { id: '3', status: 'pending', locked: true, depends_on: ['2'] },
          { id: '4', status: 'pending' },
        ],
      },
    },
  };
  const snapshot = project({
    ...base,
    panels: [{ ...agent, display_state: 'blocked', panel_key: 'other' }, session],
  });
  const panel = preferredPlan(snapshot.panels);
  assert.equal(snapshot.panels[0].display_state, 'blocked');
  assert.equal(panel.meta.ctx, 15);
  assert.equal(panel.detail.subagents[0].id, 'sub');
  assert.equal(panel.nunc.slots[0].head, 'Build');
  assert.equal(panel.plan.active.done, 1);
  assert.equal(panel.plan.active.total, 4);
  assert.deepEqual(
    panel.plan.active.steps.map((s) => stepStyle(s)[0]),
    ['Done', 'Claimed', 'Locked', 'Ready'],
  );
  assert.deepEqual(panel.plan.active.steps[2].depends_on, ['2']);
  assert.equal(session.detail.subagents[0].portraitVariant, undefined);
});

// Exercise transport races without a real network or a browser dependency.
function streamFixture(t) {
  const requests = [],
    streams = [],
    updates = [];
  class Source extends EventTarget {
    constructor(url) {
      super();
      this.url = url;
      streams.push(this);
    }
    close() {
      this.closed = true;
    }
    send(next) {
      const event = new Event('snapshot');
      event.data = JSON.stringify(next);
      this.dispatchEvent(event);
    }
  }
  const original = Object.getOwnPropertyDescriptor(globalThis, 'EventSource');
  Object.defineProperty(globalThis, 'EventSource', { value: Source, configurable: true });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'EventSource', original);
    else delete globalThis.EventSource;
  });
  t.mock.method(
    globalThis,
    'fetch',
    (url, { signal }) =>
      new Promise((resolve) =>
        requests.push({
          url,
          signal,
          reply: (body, status = 200) => resolve({ ok: status === 200, status, json: async () => body }),
        }),
      ),
  );
  const feed = createFeed({
    query: '?token=example',
    validSnapshot,
    hidden: () => false,
    onUpdate: (snapshot, connection) => updates.push({ snapshot, connection }),
  });
  t.after(feed.disconnect);
  feed.connect();
  return { feed, streams, requests, latest: () => updates[updates.length - 1] };
}

test('A newer SSE revision wins a race with fallback and truncation recovery', async (t) => {
  const { streams, requests, latest } = streamFixture(t);
  assert.equal(streams[0].url, '/api/stream?token=example');
  streams[0].send({ ...base, snapshot_rev: 1, frame_truncated: true, omitted_sections: ['events'] });
  assert.equal(requests[0].signal.aborted, true);
  assert.equal(requests[1].url, '/api/snapshot?token=example');
  streams[0].send({ ...base, snapshot_rev: 2 });
  requests[0].reply({ ...base, snapshot_rev: 0 });
  requests[1].reply({ ...base, snapshot_rev: 1 });
  await setImmediate();
  streams[0].send({ ...base, snapshot_rev: 1 });
  assert.equal(latest().snapshot.snapshot_rev, 2);
  assert.equal(latest().connection.connected, true);
  assert.equal(latest().snapshot.frame_truncated, undefined);
});

test('A full snapshot restores missing sections. Pausing freezes the last good frame through old callbacks', async (t) => {
  const { feed, streams, requests, latest } = streamFixture(t);
  const partial = { ...base, snapshot_rev: 4, frame_truncated: true, omitted_sections: ['inventory'] };
  streams[0].send(partial);
  requests[1].reply({ ...base, snapshot_rev: 4, panels: [agent] });
  await setImmediate();
  streams[0].send(partial);
  assert.deepEqual(latest().snapshot.panels, [agent]);
  feed.pause(true);
  assert.ok(streams[0].closed);
  streams[0].send({ ...base, snapshot_rev: 5 });
  assert.equal(latest().connection.paused, true);
  assert.equal(latest().snapshot.snapshot_rev, 4);
  feed.pause(false);
  requests[2].reply(null, 401);
  await setImmediate();
  assert.equal(latest().connection.authRequired, true);
  assert.equal(latest().connection.lost, true);
  assert.equal(latest().snapshot.snapshot_rev, 4);
  feed.retry();
  streams[2].send({ ...base, snapshot_rev: 1 });
  assert.equal(latest().connection.connected, true);
  assert.equal(latest().connection.authRequired, false);
  assert.equal(latest().snapshot.snapshot_rev, 1);
});
