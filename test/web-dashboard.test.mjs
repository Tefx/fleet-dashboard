import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import * as persona from '../src/core/persona.mjs';
import * as personas from '../web/personas.mjs';
import { projectSnapshot, sessionKey, preferredPlan, validSnapshot } from '../web/model.mjs';
import { createFeed } from '../web/feed.mjs';
import { stepStyle } from '../web/ui.mjs';
import { actorNames } from '../web/network.mjs';
import { framePortrait } from '../web/frame-cast.mjs';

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

test('Sparse legacy names are allocated once across the inventory, consistently for cards, TV and Cito', () => {
  const panels = ['c', 'b', 'a'].map((panel_key) => Object.freeze({
    host_id: 'workstation', panel_key, repo_name: 'service', persona: 'agent',
    meta: { persona: 'agent -> roles/SOFTWARE-ARCHITECT.md' },
    display_state: panel_key === 'a' ? 'idle' : 'working',
  }));
  const actors = panels.map(({ panel_key }) => ({ id: 'listener-' + panel_key, panel_key, kind: 'agent' }));
  for (const source of [panels, [...panels].reverse()]) {
    const frame = project({ ...base, panels: source, cito: { actors } });
    const names = actorNames(frame.cito.actors, frame.panels);
    for (const [key, label, cast] of [['a', 'Daedalus', 4], ['b', 'Sira', 35], ['c', 'Daedalus I', 4]]) {
      const panel = frame.panels.find((p) => p.panel_key === key);
      assert.equal(panel.callsign, label);
      assert.equal(panel.portraitId, 'software-architect');
      assert.equal(framePortrait(panel), cast);
      assert.equal(names.get('listener-' + key), label);
    }
  }
  assert.ok(panels.every((panel) => panel.callsign === undefined));
});

test('Partially named frames reserve supplied names and keep shell titles and delegated plan ownership', () => {
  const panel = (panel_key, callsign) => ({
    host_id: 'workstation', panel_key, repo_name: 'service', callsign,
    meta: { persona: 'vectl-orchestrator -> roles/architect.md' },
  });
  const panels = [panel('a', 'Daedalus'), panel('b', '  '), panel('c', null), panel('d', '  Alice  '),
    { host_id: 'workstation', panel_key: 'shell', kind: 'shell', block_label: 'Console' }];
  const snapshot = project({ ...base, panels });
  const names = new Map(snapshot.panels.map((p) => [p.panel_key, p.callsign]));
  assert.deepEqual(panels.map((p) => names.get(p.panel_key)), ['Daedalus', 'Sira', 'Daedalus I', '  Alice  ', 'Console']);
  const delegated = snapshot.panels.find((p) => p.panel_key === 'b');
  assert.equal(delegated.roleClass, 'orchestrator');
  assert.equal(delegated.portraitId, 'software-architect');
  assert.equal(delegated.meta.persona, panels[1].meta.persona);
});

test('Desktop keeps Larva, Nunc and Vectl data and differentiates completed, claimed and locked steps', () => {
  const session = {
    ...agent,
    display_state: 'working',
    meta: { persona: 'vectl-orchestrator' },
    detail: { usage: { ctx: 150, win: 1000 }, subagents: [{ persona: 'frontend', id: 'sub' }] },
    nunc: { count: 1, slots: [{ id: 'mem', head: 'Build' }] },
    plan: {
      parallel_count: 3, parallel: [null, { id: 'check', status: 'in_progress', done_steps: 2, total_steps: 5 }],
      phases: [{ id: 'review', status: 'in_progress', done_steps: 0, total_steps: 4 }],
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
  assert.deepEqual(panel.plan.parallel.map((p) => [p.id, p.done, p.total]), [['check', 2, 5]]);
  assert.equal(panel.plan.parallel_count, 3);
  assert.deepEqual(panel.plan.phases.map((p) => [p.id, p.done, p.total]), [['review', 0, 4]]);
  assert.equal(session.plan.parallel[1].done, undefined);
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
    send(next, type = 'snapshot') {
      const event = new Event(type);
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
  assert.equal(streams[0].url, '/api/stream?token=example&format=delta-v1');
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

test('Delta frames use the SSE baseline across HTTP recovery and replace only changed branches', async (t) => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { streams, requests, latest } = streamFixture(t);
  const [source] = streams;
  const partial = { ...base, snapshot_rev: 1, frame_truncated: true, omitted_sections: ['events'],
    events: [], panels: [{ ...agent, title: 'Review' }] };
  source.send(partial);
  const first = latest().snapshot;
  requests[1].reply({ ...partial, snapshot_rev: 3, frame_truncated: false, omitted_sections: [],
    panels: [{ ...agent, title: 'Ready' }], events: [{ id: 'a' }] });
  await setImmediate();
  const recovered = latest().snapshot;
  source.send({ base_rev: 1, snapshot_rev: 2, changes: [[['panels', 0, 'title'], 'Build']] }, 'delta');
  source.send({ base_rev: 2, snapshot_rev: 3, changes: [[['panels', 0, 'title'], 'Ready']] }, 'delta');
  assert.equal(latest().snapshot, recovered);
  source.send({ base_rev: 3, snapshot_rev: 4, changes: [[['generated_at_ms'], 2000]] }, 'delta');
  const next = latest().snapshot;
  assert.equal(next.snapshot_rev, 4);
  assert.equal(next.panels[0].title, 'Ready');
  assert.equal(next.frame_truncated, true);
  assert.deepEqual(next.events, []);
  assert.equal(next.hosts, first.hosts);
  assert.equal(first.panels[0].title, 'Review');
  assert.equal(recovered.generated_at_ms, 1000);
  now = 14999;
  t.mock.timers.tick(14999);
  assert.equal(requests.length, 2, 'successive oversized observations wait for the recovery interval');
  now++;
  t.mock.timers.tick(1);
  assert.equal(requests.length, 3);
  requests[2].reply({ ...base, snapshot_rev: 4, events: [{ id: 'b' }] });
  await setImmediate();
  assert.deepEqual(latest().snapshot.events, [{ id: 'b' }]);
});

test('Invalid delta bases or paths close the connection and preserve the last complete observation', (t) => {
  const { feed, streams, latest } = streamFixture(t);
  for (const delta of [
    { base_rev: 0, snapshot_rev: 2, changes: [] },
    { base_rev: 1, snapshot_rev: 1, changes: [] },
    { base_rev: 1, snapshot_rev: 2, changes: [[['hosts', 99], {}]] },
    { base_rev: 1, snapshot_rev: 2, changes: [[['hosts', '0'], {}]] },
    { base_rev: 1, snapshot_rev: 2, changes: [[['hosts', 0, '__proto__'], {}]] },
    { base_rev: 1, snapshot_rev: 2, changes: [[['summary', 'constructor', 'prototype'], {}]] },
    { base_rev: 1, snapshot_rev: 2, changes: [[['v'], 8]] },
  ]) {
    const source = streams[streams.length - 1];
    source.send({ ...base, snapshot_rev: 1 });
    const last = latest().snapshot;
    source.send(delta, 'delta');
    assert.ok(source.closed);
    assert.equal(latest().connection.lost, true);
    assert.equal(latest().snapshot, last);
    feed.connect();
  }
  const unseeded = streams[streams.length - 1];
  unseeded.send({ base_rev: 1, snapshot_rev: 2, changes: [] }, 'delta');
  assert.ok(unseeded.closed);
});
