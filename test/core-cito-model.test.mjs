import assert from 'node:assert/strict';
import test from 'node:test';
import { bindCitoListeners, buildCitoModel, decodeMesh } from '../src/core/cito-model.mjs';
import { panelKey } from '../src/core/normalize.mjs';
import { projectCitoForPanels } from '../src/collectors/cito-collector.mjs';

test('v1 Cito badges decode bare and legacy prefixes without becoming identities', () => {
  const expected = { v: 1, label: 'review-desk', unread_count: 4 };
  assert.deepEqual(decodeMesh('review-desk (4)'), expected);
  assert.deepEqual(decodeMesh('Cito · review-desk (4)'), expected);
  assert.deepEqual(decodeMesh('Cito · review-desk'), { ...expected, unread_count: 0 });
  for (const bad of [undefined, {}, '', 'Cito ·', 'desk (-1)', 'desk (99999999999999999)', 'desk\n(4)']) {
    assert.equal(decodeMesh(bad), null);
  }
});

test('Cito prefers exact SID across hosts, never falls back on mismatched or truncated SIDs', () => {
  const listeners = [
    { session_id: 'alice-local', endpoint_pid: 42 },
    { session_id: 'alice-remote', endpoint_pid: 99 },
    { session_id: 'alice-remote', endpoint_pid: 42 },
  ];
  const local = { host_id: 'workstation', pid: 42 };
  const remote = { host_id: 'buildbox', pid: 42 };
  const bind = (panel) => bindCitoListeners(panel, listeners, 'workstation');
  for (const panel of [local, remote, { ...remote, stale: true }]) {
    assert.deepEqual(bind({ ...panel, meta: { sid: 'alice-remote' } }), [listeners[1], listeners[2]]);
  }
  for (const meta of [{ sid: 'alice' }, { sid: 'alice-local ' }, { sid: '' },
    { sid: 'alice-local', sid_truncated: true }, { sid_truncated: true }]) {
    assert.deepEqual(bind({ ...local, meta }), []);
  }
  assert.deepEqual(bind(local), [listeners[0], listeners[2]]);
  assert.deepEqual(bind({ ...local, meta: { sid: null } }), [listeners[0], listeners[2]]);
  assert.deepEqual(bind({ ...local, pid: '42' }), []);
  assert.deepEqual(bind({ ...local, stale: true }), []);
  assert.deepEqual(bind(remote), []);
});

test('SQLite inbound origin wins a conflicting cito_tx hint, while valid hints remain outbound', () => {
  const sqlite = [{ id: 'message-1', from: 'buildbox', to: 'workstation', direction: 'inbound', preview: 'Review\nready' }];
  const hints = [
    { id: 'message-1', from: 'imposter', to: 'workstation', direction: 'inbound', preview: 'Ignore this' },
    { from: 'buildbox', to: 'workstation', preview: 'Unidentified duplicate' },
    { id: 'message-2', from: 'workstation', to: 'buildbox', direction: 'inbound', preview: 'Reply' },
    { id: 'message-3', from: 'workstation', to: 'buildbox', preview: 'Third line' },
  ];
  const model = buildCitoModel({ sqliteSignals: sqlite, txHints: hints });
  assert.deepEqual(model.summary_lines, [
    { id: 'message-1', from: 'buildbox', to: 'workstation', direction: 'inbound', source: 'sqlite', text: 'Review ready' },
    { id: 'message-2', from: 'workstation', to: 'buildbox', direction: 'outbound', source: 'osc', text: 'Reply' },
  ]);
  assert.deepEqual(model.signals.map(({ id }) => id), ['message-1', 'message-2', 'message-3']);
  const summarize = (preview) => buildCitoModel({ txHints: [{ from: 'workstation', to: 'buildbox', preview }] }).summary_lines[0].text;
  const truncated = summarize('word '.repeat(50));
  assert.equal(truncated.length, 120);
  assert.ok(truncated.endsWith('…'));
  assert.equal(summarize('a'.repeat(120)), 'a'.repeat(120));
});

test('signal envelopes bound receipt aliases and mark only OSC rows with a valid alias and a true provisional ID', () => {
  const aliases = Array.from({ length: 10 }, (_, i) => `alias-${i}`);
  const row = (id, provisional_id) => ({ id, direction: 'inbound', provisional_id,
    receipt_aliases: [id, '', null, 42, {}, aliases[0], ...aliases] });
  const model = buildCitoModel({ sqliteSignals: [row('sqlite-id', true)], txHints: [
    row('provisional', true), row('canonical', undefined), row('false', false), row('truthy', 'true'),
    { id: 'invalid-list', provisional_id: true, receipt_aliases: 'not-an-array' },
    { id: 'self-only', provisional_id: true, receipt_aliases: ['self-only', '', null] },
    { id: 'no-alias', provisional_id: true },
  ] });
  assert.deepEqual(model.signals.map(({ id, source, receipt_aliases }) => [id, source, receipt_aliases]), [
    ['sqlite-id', 'sqlite', aliases.slice(0, 8)], ['provisional', 'osc', aliases.slice(0, 8)],
    ...['canonical', 'false', 'truthy'].map((id) => [id, 'osc', aliases.slice(0, 8)]),
    ...['invalid-list', 'self-only', 'no-alias'].map((id) => [id, 'osc', undefined]),
  ]);
  assert.deepEqual(model.signals.filter((row) => Object.hasOwn(row, 'provisional_id'))
    .map(({ id, provisional_id }) => [id, provisional_id]), [['provisional', true]]);
});

test('default Cito model retains the empty legacy fields and distinguishes unavailable unread from zero', () => {
  assert.deepEqual(buildCitoModel(), { lifecycle: 'unloaded', db_status: 'absent', source: 'disabled', unread_count: 0,
    rails: { local: [], remote: [] }, edges: [], standby_count: 0, summary_lines: [], panel_bindings: {}, signals: [],
    actors: [], routes: [], topology_counts: { standby_count: 0, omitted_active_routes: 0 } });
  assert.deepEqual(buildCitoModel({ nowMs: 4_000_000 }), { ...buildCitoModel(), now_ms: 4_000_000 });
  assert.equal(JSON.parse(JSON.stringify(buildCitoModel({ unreadCount: null }))).unread_count, null);
  assert.equal(buildCitoModel({ unreadCount: -1 }).unread_count, 0);
});

test('collector projection binds the actor to its panel and folds human receipts across hubs', () => {
  const nowMs = 50_000;
  const key = panelKey('workstation', 'review');
  const observation = { hostId: 'workstation', daemon: true, db_status: 'ok', nowMs, db: {
    listeners: [{ hub: 'work', listener_id: 'review', public_id: 'review-public', session_id: 'session', title: 'Review' },
      { hub: 'other', listener_id: 'review', public_id: 'other-public', title: 'Other review' }],
    signals: [{ hub: 'work', listener_id: 'review', signal_id: 'a', from_listener_id: 'owner', from_harness: 'human', ts: nowMs },
      { hub: 'work', listener_id: 'review', signal_id: 'b', from_listener_id: 'owner-alt', from_harness: 'human', ts: nowMs - 1 },
      { hub: 'other', listener_id: 'review', signal_id: 'c', from_listener_id: 'owner', from_harness: 'human', ts: nowMs - 2 }],
    unread: 3,
  } };
  const model = projectCitoForPanels(observation, [{ host_id: 'workstation', block_id: 'review', meta: { sid: 'session' } }]);
  const human = model.actors.filter(({ kind }) => kind === 'human');
  assert.equal(human.length, 1);
  assert.equal(human[0].label, '@Human');
  assert.equal(human[0].panel_key, null);
  const [a, b, c] = model.signals;
  assert.equal(a.fromActor, human[0].id);
  assert.equal(a.fromActor, b.fromActor);
  assert.equal(b.fromActor, c.fromActor);
  assert.equal(a.toActor, b.toActor);
  assert.notEqual(a.toActor, c.toActor);
  assert.equal(model.actors.find(({ id }) => id === a.toActor).panel_key, key);
  assert.deepEqual(model.routes.map(({ from, to, unread }) => [from, to, unread]),
    [[human[0].id, a.toActor, 2], [human[0].id, c.toActor, 1]]);
  assert.equal(model.edges.length, 3);
});

test('canonical bindings fold public aliases, preserve typed peers, and orient unread lanes once', () => {
  const nodes = [{ id: 'agent', hub: 'work', rail: 'local' }, { id: 'public', hub: 'work', rail: 'local' },
    { id: 'peer', hub: 'work', rail: 'remote', label: '@Human', kind: 'peer' },
    { id: '@Human', hub: 'work', rail: 'remote' }];
  const panelBindings = { panel: [{ hub: 'work', listener_id: 'agent', public_id: 'public' }] };
  const model = buildCitoModel({ nodes, panelBindings, edges: [{ from: 'agent', to: 'peer', unread_count: 4, bidirectional: true }],
    sqliteSignals: [{ from: 'public', to: 'peer', direction: 'outbound', unread: true },
      { from: 'peer', to: 'agent', direction: 'inbound', unread: true }, { from: 'peer', to: null, direction: 'inbound' }] });
  const [agentSignal, peerSignal, partial] = model.signals;
  assert.equal(agentSignal.fromActor, peerSignal.toActor);
  assert.equal(agentSignal.toActor, peerSignal.fromActor);
  assert.equal(partial.toActor, null);
  assert.equal(model.actors.find(({ id }) => id === agentSignal.fromActor).panel_key, 'panel');
  assert.equal(model.actors.find(({ id }) => id === peerSignal.fromActor).kind, 'peer');
  assert.equal(model.topology_counts.standby_count, 0);
  assert.deepEqual(model.routes.map(({ laneUnread, pairUnread, unread, bidirectional }) =>
    [laneUnread, pairUnread, unread, bidirectional]), [[[1, 1], 4, 6, true]]);
});

test('weighted admission keeps focused, bound and unread routes ahead of quiet edges at both caps', () => {
  const group = (rail) => Array.from({ length: 8 }, (_, i) => ({ id: `${rail}-${i}`, rail, label: `Session ${i}` }));
  const local = group('local');
  const remote = group('remote');
  const quiet = local.slice(0, 5).flatMap(({ id: from }) => remote.slice(0, 5).map(({ id: to }) => ({ from, to })));
  const focus = { from: 'local-7', to: 'remote-7' };
  const unread = { from: 'remote-6', to: 'local-6', unread: true, ts: 2000 };
  const bound = { from: 'local-5', to: 'remote-5' };
  const model = buildCitoModel({ nodes: [...local, ...remote], edges: [...quiet, bound], unreadCount: 80,
    focusedNodes: new Set([focus.from]), boundNodes: new Set([bound.from]), nowMs: 3000,
    sqliteSignals: [{ ...unread, direction: 'inbound' }], txHints: [focus] });
  assert.equal(model.rails.local.length, 6);
  assert.equal(model.rails.remote.length, 6);
  assert.equal(model.edges.length, 12);
  assert.deepEqual(model.edges.slice(0, 3).map(({ from, to }) => ({ from, to })),
    [focus, { from: unread.from, to: unread.to }, bound]);
  const retained = new Set([...model.rails.local, ...model.rails.remote].map(({ id }) => id));
  assert.ok(model.edges.every(({ from, to }) => retained.has(from) && retained.has(to)));
  assert.equal(model.summary_lines.length, 2);
  assert.equal(model.unread_count, 80);
  assert.ok(!Object.hasOwn(model, 'omitted_active_routes')); // Only quiet routes were clipped.
  assert.equal(model.now_ms, 3000);
});

test('edge admission reserves space for distinct missing endpoints before changing either rail', () => {
  for (const [rail, peer] of [['local', 'remote'], ['remote', 'local']]) {
    const focused = Array.from({ length: 5 }, (_, i) => `focus-${i}`);
    const nodes = [...focused, 'first', 'second', 'loop'].map((id) => ({ id, rail }));
    nodes.push({ id: 'blocked-peer', rail: peer }, { id: 'admitted-peer', rail: peer });
    const loop = { from: 'loop', to: 'loop' };
    const later = { from: 'loop', to: 'admitted-peer' };
    const model = buildCitoModel({ nodes, focusedNodes: new Set(focused), edges: [
      { from: 'first', to: 'second', unread: true }, // Two distinct endpoints cannot fit one slot.
      loop, // One endpoint fits, even though it appears twice.
      { from: 'blocked-peer', to: 'first' }, // A full rail must not admit its peer first.
      later, // An already retained endpoint needs no space on the full rail.
    ] });
    assert.deepEqual(model.rails[rail].map(({ id }) => id), [...focused, 'loop']);
    assert.deepEqual(model.rails[peer].map(({ id }) => id), ['admitted-peer', 'blocked-peer']);
    assert.deepEqual(model.edges.map(({ from, to }) => ({ from, to })), [loop, later]);
    assert.equal(model.rails[peer][1].has_routes, true); // A quiet clipped route still gives its endpoint degree.
    assert.equal(model.omitted_active_routes, 1); // Only the unread route is active.
  }
});

test('rail order stays in strongest-pair admission order even when fan-out routes cross', () => {
  const nodes = ['a', 'b', 'c', 'x', 'y', 'z'].map((id, i) => ({ id, rail: i < 3 ? 'local' : 'remote' }));
  const edges = ['ay', 'bx', 'bz', 'cx'].map(([from, to]) => ({ from, to }));
  const model = buildCitoModel({ nodes, edges });
  assert.deepEqual(model.rails.local.map(({ id }) => id), ['a', 'b', 'c']);
  assert.deepEqual(model.rails.remote.map(({ id }) => id), ['y', 'x', 'z']);
  assert.ok([...model.rails.local, ...model.rails.remote].every((node) => !Object.hasOwn(node, 'has_routes')));
  assert.ok(!Object.hasOwn(model, 'omitted_active_routes'));
});

test('standby counts zero-degree nodes before caps, not omitted unread endpoints', () => {
  const panel_key = JSON.stringify(['workstation', 'build']);
  const focus = Array.from({ length: 6 }, (_, i) => ({ id: `local-${i}`, rail: 'local' }));
  const omitted = { id: '["listener","work","unread-local"]', rail: 'local', kind: 'agent', label: '\x1b[31mReview desk\x1b[0m' };
  const agent = { ...focus[0], label: 'Build', kind: 'agent', panel_key, hub: 'work' };
  const human = { id: 'human', rail: 'remote', label: '@Human', kind: 'human', panel_key: null, hub: 'work' };
  const peer = { id: 'quiet-peer', rail: 'remote', label: 'Quiet', kind: 'peer', panel_key: null, hub: null };
  const input = { nodes: [agent, ...focus.slice(1), omitted, human, peer, { id: 'quiet-local', rail: 'local' }],
    focusedNodes: new Set(focus.map(({ id }) => id)), edges: [{ from: agent.id, to: human.id }],
    unreadCount: 1, sqliteSignals: [{ from: human.id, to: omitted.id, direction: 'inbound', unread: true }] };
  const model = buildCitoModel(input);
  assert.deepEqual(model.rails.local[0], agent);
  assert.deepEqual(model.rails.remote, [human, peer]);
  assert.equal(model.rails.local.length, 6);
  assert.ok(!model.rails.local.some(({ id }) => id === omitted.id || id === 'quiet-local'));
  assert.deepEqual(model.edges.map(({ from, to }) => ({ from, to })), [{ from: agent.id, to: human.id }]);
  assert.deepEqual(model.signals.map(({ from, from_kind, from_label, to, to_kind, to_label }) =>
    [from, from_kind, from_label, to, to_kind, to_label]), [[human.id, 'human', '@Human', omitted.id, 'agent', 'Review desk']]);
  assert.equal(model.unread_count, 1);
  assert.equal(model.standby_count, 7); // Five focused standbys plus the two quiet nodes.
  assert.equal(model.omitted_active_routes, 1);
  assert.ok(model.rails.local.every((node) => !Object.hasOwn(node, 'has_routes')));
  assert.ok(!Object.hasOwn(model, 'now_ms'));
  for (const nowMs of [NaN, Infinity, -Infinity]) {
    assert.deepEqual(buildCitoModel({ ...input, nowMs }), model);
  }
  assert.deepEqual(buildCitoModel({ ...input, nowMs: 0 }), { ...model, now_ms: 0 });
});

for (const newerCount of [29, 30]) {
  test(`retained endpoints of a clipped recent route are not standby with ${newerCount} newer signals`, () => {
    const nowMs = 4_000_000;
    const group = (rail, size) => Array.from({ length: size }, (_, i) => ({ id: `${rail}-${i}`, rail }));
    const local = group('local', 3);
    const remote = group('remote', 4);
    const clippedLocal = { id: 'clipped-local', rail: 'local' };
    const clippedRemote = { id: 'clipped-remote', rail: 'remote' };
    const older = { id: 'older', from: clippedLocal.id, to: clippedRemote.id, direction: 'outbound', ts: nowMs - 30 * 60_000 };
    const pairs = local.flatMap(({ id: from }) => remote.map(({ id: to }) => ({ from, to })));
    const newer = Array.from({ length: newerCount }, (_, i) => ({ ...pairs[i % pairs.length],
      id: `newer-${i}`, direction: 'outbound', ts: nowMs - i }));
    const input = { nodes: [...local, ...remote, clippedLocal, clippedRemote], sqliteSignals: [older, ...newer] };
    const model = buildCitoModel({ ...input, nowMs });

    assert.equal(model.standby_count, 0);
    assert.deepEqual(model.edges.map(({ from, to }) => ({ from, to })), pairs);
    assert.equal(model.signals.length, 30);
    assert.equal(model.signals.some(({ id }) => id === older.id), newerCount === 29);
    assert.deepEqual(model.topology_counts, { standby_count: 0, omitted_active_routes: newerCount === 29 ? 0 : 1 });
    assert.equal(model.routes.length, newerCount === 29 ? 13 : 12);
    const actorIds = new Set(model.actors.map(({ id }) => id));
    assert.ok(model.routes.every(({ from, to }) => actorIds.has(from) && actorIds.has(to)));
    const marked = [...model.rails.local, ...model.rails.remote].filter((node) => Object.hasOwn(node, 'has_routes'));
    assert.deepEqual(marked.map(({ id, has_routes }) => [id, has_routes]), [[clippedLocal.id, true], [clippedRemote.id, true]]);
    assert.equal(model.omitted_active_routes, 1);
    assert.equal(model.now_ms, nowMs);

    const later = buildCitoModel({ ...input, nowMs: nowMs + 2 });
    assert.ok(!Object.hasOwn(later, 'omitted_active_routes'));
    assert.equal(later.now_ms, nowMs + 2);
  });
}

test('feed is newest-first and bounded, while full-envelope edge counts and SQLite-first summaries are preserved', () => {
  const nowMs = 4_000_000;
  const nodes = [{ id: 'alice', rail: 'local', label: 'Alice' }, { id: 'bob', rail: 'remote', label: '\x1b[32mBob\x1b[0m' },
    { id: 'quiet', rail: 'remote' }, { id: 'future', rail: 'remote' }];
  const rows = Array.from({ length: 33 }, (_, i) => ({ id: `message-${i}`, hub: 'work', from: 'bob', to: 'alice',
    direction: 'inbound', ts: nowMs - i - 10, unread: i > 0, acknowledged: i === 0, preview: `Review\n${i}` }));
  const tx = { id: 'reply', hub: 'work', from: 'alice', to: 'bob', ts: nowMs, preview: 'Thanks' };
  const model = buildCitoModel({ nodes, nowMs, sqliteSignals: [...rows,
    { from: 'quiet', to: 'alice', direction: 'inbound', acknowledged: true, ts: nowMs - 30 * 60_000 - 1 },
    { from: 'future', to: 'alice', direction: 'inbound', acknowledged: true, ts: nowMs + 1 }], txHints: [tx] });
  assert.equal(model.signals.length, 30);
  assert.equal(model.signals[1].id, 'reply');
  assert.deepEqual(model.signals[2], { id: 'message-0', hub: 'work', from: 'bob', to: 'alice',
    fromActor: '["opaque","bob"]', toActor: '["opaque","alice"]', from_label: 'Bob',
    to_label: 'Alice', direction: 'inbound', ts: nowMs - 10, unread: false, acknowledged: true, source: 'sqlite', text: 'Review 0' });
  assert.equal(model.signals.at(-1).id, 'message-27');
  assert.deepEqual(model.summary_lines.map(({ id }) => id), ['message-0', 'message-1']);
  assert.deepEqual(model.edges[0], { from: 'alice', to: 'bob', unread: true, unread_count: 32, bidirectional: true, recent: true });
  assert.ok(model.edges.slice(1).every(({ unread, recent }) => !unread && !recent));
  assert.equal(model.now_ms, nowMs);
});
