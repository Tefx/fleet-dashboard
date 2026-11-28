import assert from 'node:assert/strict';
import test from 'node:test';
import { bindCitoListener, buildCitoModel, decodeMesh, reconcileCitoSignals } from '../src/core/cito-model.mjs';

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
  ];
  const local = { host_id: 'workstation', pid: 42 };
  const remote = { host_id: 'buildbox', pid: 42 };
  const bind = (panel) => bindCitoListener(panel, listeners, 'workstation');
  assert.equal(bind({ ...local, meta: { sid: 'alice-remote' } }), listeners[1]);
  assert.equal(bind({ ...remote, meta: { sid: 'alice-remote' } }), listeners[1]);
  for (const meta of [{ sid: 'alice' }, { sid: 'alice-local ' }, { sid: '' },
    { sid: 'alice-local', sid_truncated: true }, { sid_truncated: true }]) {
    assert.equal(bind({ ...local, meta }), null);
  }
  assert.equal(bind(local), listeners[0]);
  assert.equal(bind({ ...local, meta: { sid: null } }), listeners[0]);
  assert.equal(bind({ ...local, pid: '42' }), null);
  assert.equal(bind(remote), null);
});

test('SQLite inbound origin wins a conflicting cito_tx hint, while valid hints remain outbound', () => {
  const sqlite = [{ id: 'message-1', from: 'buildbox', to: 'workstation', direction: 'inbound', preview: 'Review\nready' }];
  const hints = [
    { id: 'message-1', from: 'imposter', to: 'workstation', direction: 'inbound', preview: 'Ignore this' },
    { from: 'buildbox', to: 'workstation', preview: 'Unidentified duplicate' },
    { id: 'message-2', from: 'workstation', to: 'buildbox', direction: 'inbound', preview: 'Reply' },
    { id: 'message-3', from: 'workstation', to: 'buildbox', preview: 'Third line' },
  ];
  assert.deepEqual(reconcileCitoSignals(sqlite, hints), [
    { id: 'message-1', from: 'buildbox', to: 'workstation', direction: 'inbound', source: 'sqlite', text: 'Review ready' },
    { id: 'message-2', from: 'workstation', to: 'buildbox', direction: 'outbound', source: 'osc', text: 'Reply' },
  ]);
  assert.equal(reconcileCitoSignals([], [])[0], undefined);
  const preview = 'word '.repeat(50);
  const [line] = reconcileCitoSignals([], [{ from: 'workstation', to: 'buildbox', preview }]);
  assert.equal(line.text.length, 120);
  assert.ok(line.text.endsWith('…'));
  assert.deepEqual(reconcileCitoSignals([], [{ from: 'workstation', to: 'buildbox', preview: 'a'.repeat(120) }])[0].text,
    'a'.repeat(120));
});

test('graph rails, connected edges and preview lines are bounded independently of total unread', () => {
  const group = (rail) => Array.from({ length: 8 }, (_, i) => ({ id: `${rail}-${i}`, rail, label: `Session ${i}` }));
  const local = group('local');
  const remote = group('remote');
  const edges = [
    { from: 'local-6', to: 'remote-0' }, { from: 'local-0', to: 'remote-6' },
    { from: 'local-0', to: 'remote-0' },
    ...local.flatMap(({ id: from }) => remote.map(({ id: to }) => ({ from, to }))),
  ];
  const txHints = edges.slice(0, 3).map((edge) => ({ ...edge, preview: 'Delivered' }));
  const model = buildCitoModel({ nodes: [...local, ...remote], edges, txHints, unreadCount: 80,
    lifecycle: 'ready', db_status: 'absent', source: 'osc_only' });
  assert.deepEqual(model.rails, { local: local.slice(0, 6), remote: remote.slice(0, 6) });
  assert.deepEqual(model.edges, [
    ...edges.slice(3, 9), ...edges.slice(11, 17),
  ]);
  assert.equal(model.summary_lines.length, 2);
  assert.equal(model.unread_count, 80);
  assert.equal(model.source, 'osc_only');
  assert.equal(model.db_status, 'absent');
});
