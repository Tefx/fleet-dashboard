import assert from 'node:assert/strict';
import test from 'node:test';
import { bindCitoListeners, buildCitoModel, decodeMesh } from '../src/core/cito-model.mjs';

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

test('default Cito model preserves the empty wire shape and adds empty bindings and signals', () => {
  assert.deepEqual(buildCitoModel(), { lifecycle: 'unloaded', db_status: 'absent', source: 'disabled', unread_count: 0,
    rails: { local: [], remote: [] }, edges: [], summary_lines: [], panel_bindings: {}, signals: [] });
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
  }
});

test('alternating rail barycenters remove a fan-out crossing left by strongest-pair admission', () => {
  const nodes = ['a', 'b', 'c', 'x', 'y', 'z'].map((id, i) => ({ id, rail: i < 3 ? 'local' : 'remote' }));
  const edges = ['ay', 'bx', 'bz', 'cx'].map(([from, to]) => ({ from, to }));
  const model = buildCitoModel({ nodes, edges });
  assert.deepEqual(model.rails.local.map(({ id }) => id), ['a', 'b', 'c']);
  assert.deepEqual(model.rails.remote.map(({ id }) => id), ['y', 'z', 'x']);
});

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
  assert.deepEqual(model.signals[2], { id: 'message-0', hub: 'work', from: 'bob', to: 'alice', from_label: 'Bob',
    to_label: 'Alice', direction: 'inbound', ts: nowMs - 10, unread: false, acknowledged: true, source: 'sqlite', text: 'Review 0' });
  assert.equal(model.signals.at(-1).id, 'message-27');
  assert.deepEqual(model.summary_lines.map(({ id }) => id), ['message-0', 'message-1']);
  assert.deepEqual(model.edges[0], { from: 'alice', to: 'bob', unread: true, unread_count: 32, bidirectional: true, recent: true });
  assert.ok(model.edges.slice(1).every(({ unread, recent }) => !unread && !recent));
});
