import assert from 'node:assert/strict';
import test from 'node:test';
import { clipUtf8, preview, previewIdentity, stripLegacyToolEmoji } from '../src/core/c7-redact.mjs';
import { DELTA_EVENT_LIMIT, deltaEvents, effectivePanelState, normalizeFleetSnapshot, normalizePlan, panelKey } from '../src/core/normalize.mjs';
import { buildCitoModel } from '../src/core/cito-model.mjs';

const panel = (host_id, block_id, state, extra = {}) => ({ host_id, block_id, state, ...extra });

test('C7 scrubs full credentials before a UTF-8 clip and preserves prose decoration', () => {
  const input = '🐚 deploy TOKEN="two words"\r\nhttps://alice:example@rex.example.com';
  assert.equal(preview(input, 19), '🐚 deploy [redact');
  assert.equal(preview(input), '🐚 deploy [redacted] [redacted URL]');
  assert.equal(preview('Authorization: Bearer sample-token\nContinue'), '[redacted] Continue');
  assert.equal(preview('{"api\\u005fkey":"example-value"} sk-example'), '{[redacted]} [redacted]');
  assert.equal(preview('# Heading\nTOKEN=hidden', 80, (lines) => lines.replace('\n', ' · ')), '# Heading · [redacted]');
  assert.equal(clipUtf8('a💡界', 7), 'a💡');
  assert.equal(preview('\ud800'), '\ufffd');
  assert.equal(previewIdentity('sid-界', 7), 'sid-界');
  for (const unsafe of [' sid-界', 'sid-too-long', 'TOKEN=hidden']) assert.equal(previewIdentity(unsafe, 7), undefined);
  assert.equal(previewIdentity('TOKEN=hidden', 80), undefined);
});

test('legacy decoration is stripped only from a tool field’s leading prefix', () => {
  for (const [input, expected] of [
    ['  🛠️ 🔍 reading 📖 this', 'reading 📖 this'], ['✍🏽編集', '編集'], ['📖Readme', '📖Readme'],
    ['✍️‍🔍 read', '✍️‍🔍 read'], ['notes\n📖 reading', 'notes\n📖 reading'], ['🐚 shell', 'shell'],
  ]) assert.equal(stripLegacyToolEmoji(input), expected);
  const title = '📖 notes from a human';
  assert.equal(preview(title), title);
});

test('panel keys distinguish hosts and delimiter-bearing opaque IDs', () => {
  assert.notEqual(panelKey('workstation', 'alice'), panelKey('buildbox', 'alice'));
  assert.notEqual(panelKey('workstation:alice', 'server'), panelKey('workstation', 'alice:server'));
  assert.deepEqual(JSON.parse(panelKey(' workstation ', 'alice"\\')), [' workstation ', 'alice"\\']);
});

test('done expires at 300 seconds without remembering viewers or earlier reads', () => {
  const done = panel('workstation', 'alice', 'done');
  for (const [age_sec, expected] of [[299.999, 'done'], [300, 'idle'], [301, 'idle'],
    [1, 'done'], [0, 'done'], [-1, 'idle'], [undefined, 'idle'], [NaN, 'idle']]) {
    assert.equal(effectivePanelState({ ...done, age_sec }), expected);
  }
  assert.equal(effectivePanelState(panel('workstation', 'alice', 'unknown')), 'idle');
});

test('unattended requires an incomplete claimed orchestration plan and both streams idle', () => {
  const meta = { persona: 'orchestrator', sub: 0, rem: 0 };
  const plan = { complete: false, rem_claimed_steps: 1 };
  const idle = panel('workstation', 'alice', 'idle', { meta, plan });
  for (const [persona, expected] of [['orchestrator', 'unattended'], ['commander', 'unattended'],
    ['vectl-orchestrator', 'unattended'], ['Vectl-Orchestrator', 'unattended'], ['vectl-planner', 'idle']]) {
    const entry = { ...idle, meta: { ...meta, persona } };
    assert.equal(effectivePanelState(entry), expected, persona);
    assert.equal(normalizeFleetSnapshot({ panels: [entry] }).panels[0].display_state, expected, persona);
  }
  assert.equal(effectivePanelState({ ...idle, state: 'done', age_sec: 10 }), 'unattended');
  for (const state of ['blocked', 'error', 'working']) assert.equal(effectivePanelState({ ...idle, state }), state);
  for (const patch of [{ meta: { ...meta, persona: 'architect' } }, { meta: { ...meta, rem: 1 } },
    { meta: { ...meta, sub: 1 } }, { meta: { persona: 'orchestrator', sub: 0 } },
    { plan: { ...plan, complete: true } }, { plan: { ...plan, rem_claimed_steps: 0 } },
    { plan: { rem_claimed_steps: 1 } }, { plan: null }]) {
    assert.equal(effectivePanelState({ ...idle, ...patch }), 'idle');
  }
});

test('legacy plan completion requires a nonempty completed phase inventory with no active phase', () => {
  const completePhases = { done_phases: 2, total_phases: 2 };
  for (const [fields, complete] of [
    [completePhases, true], [{ ...completePhases, complete: null }, true],
    [{ ...completePhases, complete: false }, false], [{ complete: true, active: {} }, true],
    [{ ...completePhases, active: {} }, false], [{ done_phases: 0, total_phases: 0 }, false],
    [{ done_phases: 1, total_phases: 2, rem_done_steps: 3, rem_total_steps: 3 }, false],
    [{ rem_done_steps: 0, rem_total_steps: 0 }, false],
  ]) {
    const source = { ...fields, rem_claimed_steps: 1 };
    const plan = normalizePlan(source);
    assert.equal(plan.complete, complete);
    const projected = panel('workstation', 'alice', 'idle', { meta: { persona: 'orchestrator', rem: 0 }, plan });
    assert.equal(effectivePanelState(projected), complete ? 'idle' : 'unattended');
    assert.equal(source.complete, fields.complete);
  }
});

test('delta events track state and topology changes independently by host and bound retained history', () => {
  const work = panel('workstation', 'alice', 'working');
  const remote = panel('buildbox', 'alice', 'done', { age_sec: 299 });
  const dropped = panel('buildbox', 'old', 'idle');
  const added = panel('workstation', 'new', 'blocked');
  const previous = [work, remote, dropped];
  const current = [work, { ...remote, age_sec: 300 }, added];
  const old = Array.from({ length: DELTA_EVENT_LIMIT }, (_, ts) => ({ panel_key: panelKey('workstation', 'alice'), ts,
    from: 'idle', to: 'working' }));
  const at = DELTA_EVENT_LIMIT + 1;
  const updated = deltaEvents(previous, current, old, at);
  assert.equal(updated.length, DELTA_EVENT_LIMIT);
  assert.equal(updated[0].ts, 3);
  assert.deepEqual(updated.slice(-3), [
    { kind: 'state_changed', panel_key: panelKey('buildbox', 'alice'), ts: at, from: 'done', to: 'idle', actor: 'Agent', action: 'is idle', reason: null, text: 'Agent is idle' },
    { kind: 'joined', panel_key: panelKey('workstation', 'new'), ts: at, from: null, to: 'blocked', actor: 'Agent', action: 'joined', reason: null, text: 'Agent joined' },
    { kind: 'left', panel_key: panelKey('buildbox', 'old'), ts: at, from: 'idle', to: null, actor: 'Agent', action: 'left', reason: null, text: 'Agent left' },
  ]);
  assert.equal(old[0].ts, 0);
  assert.deepEqual(deltaEvents(current, current, updated, at + 1), updated);
  const excess = [...old, ...updated.slice(-3)];
  assert.deepEqual(normalizeFleetSnapshot({ events: excess }).events, updated);
});

test('Fleet Pulse emits structured state and progress transitions from comparable observations', () => {
  const entry = panel('workstation', 'alice', 'idle', { repo_name: 'Build', meta: { sub: 1 } });
  const old = { ...entry, plan: { project: 'build', done_steps: 3 } };
  const active = { ...old, state: 'working', plan: { project: 'build', done_steps: 5 }, detail: { subagents: [{}, {}, {}] } };
  const blocked = { ...active, state: 'blocked', message: 'Needs\nconfirmation' };
  const failed = { ...active, state: 'error' };
  const finished = { ...active, state: 'done', age_sec: 0, meta: { last: 'Ready' } };
  const key = panelKey('workstation', 'alice');
  const event = (kind, ts, from, to, action, reason = null) => ({ kind, panel_key: key, ts, from, to,
    actor: 'Build', action, reason, text: `Build ${action}${reason ? `: ${reason}` : ''}` });
  assert.deepEqual(deltaEvents([old], [active], [], 1), [
    event('started_working', 1, 'idle', 'working', 'started working'),
    event('vectl_progress', 1, 'idle', 'working', 'completed +2 Vectl steps'),
    event('subagents_spawned', 1, 'idle', 'working', 'spawned 2 subagents'),
  ]);
  assert.deepEqual(deltaEvents([{ ...old, state: 'working' }], [active], [], 2), [
    event('vectl_progress', 2, 'working', 'working', 'completed +2 Vectl steps'),
    event('subagents_spawned', 2, 'working', 'working', 'spawned 2 subagents'),
  ]);
  assert.deepEqual(deltaEvents([active], [blocked], [], 3), [event('blocked', 3, 'working', 'blocked', 'blocked', 'Needs confirmation')]);
  assert.deepEqual(deltaEvents([blocked], [failed], [], 4), [event('error', 4, 'blocked', 'error', 'error', 'failed')]);
  assert.deepEqual(deltaEvents([failed], [finished], [], 5), [event('finished', 5, 'error', 'done', 'finished', 'Ready')]);
  const [withDelimiter] = deltaEvents([active], [{ ...blocked, repo_name: 'Build blocked: West', message: 'Proceed: yes?' }], [], 5);
  assert.deepEqual([withDelimiter.actor, withDelimiter.action, withDelimiter.reason, withDelimiter.text],
    ['Build blocked: West', 'blocked', 'Proceed: yes?', 'Build blocked: West blocked: Proceed: yes?']);
  assert.deepEqual(deltaEvents([active], [{ ...active, plan: { project: 'other', done_steps: 10 } }], [], 6), []);
  const legacy = (rem_done_steps, done_phases) => ({ ...entry, plan: { rem_done_steps, done_phases, rem_total_steps: 4 } });
  assert.deepEqual(deltaEvents([legacy(1, 0)], [legacy(2, 0)], [], 7),
    [event('vectl_progress', 7, 'idle', 'idle', 'completed +1 Vectl step')]);
  assert.deepEqual(deltaEvents([legacy(1, 0)], [legacy(2, 1)], [], 8), []);
});

test('session replacement resets progress and child baselines but preserves panel state transitions', () => {
  const before = panel('workstation', 'agent', 'idle', { session_id: 'old', meta: { sub: 1 },
    plan: { project: 'Build', done_steps: 1 } });
  const moved = { ...before, session_id: 'new', state: 'working', meta: { sub: 3 }, plan: { ...before.plan, done_steps: 4 } };
  const next = { ...moved, meta: { sub: 4 }, plan: { ...moved.plan, done_steps: 5 } };
  const events = deltaEvents([before], [moved], [], 1);
  assert.deepEqual(events.map(({ kind }) => kind), ['started_working']);
  assert.deepEqual(deltaEvents([moved], [next], events, 2).slice(1).map(({ kind, text }) => [kind, text]), [
    ['vectl_progress', 'Agent completed +1 Vectl step'], ['subagents_spawned', 'Agent spawned 1 subagent'],
  ]);
});

test('same-plan sibling observers share a progress baseline without sharing child counts', () => {
  const observe = (host, block, cwd, project, done_steps, sub = 0) => panel(host, block, 'working', {
    cwd, session_id: block, plan: { project, done_steps }, meta: { sub },
  });
  const before = [observe('workstation', 'orch', '/work/build', 'Build', 1),
    observe('workstation', 'peer', '/work/build', 'Build', 1), observe('workstation', 'other', '/scratch/build', 'Build', 1),
    observe('workstation', 'deploy', '/work/build', 'Deploy', 1), observe('buildbox', 'remote', '/work/build', 'Build', 1)];
  const after = before.map((p) => ({ ...p, plan: { ...p.plan, done_steps: 3 }, meta: { sub: 1 } }));
  const keys = (events, kind) => events.filter((e) => e.kind === kind).map((e) => JSON.parse(e.panel_key)[1]);
  const events = deltaEvents(before, after, [], 1);
  assert.deepEqual(keys(events, 'vectl_progress'), ['orch', 'other', 'deploy', 'remote']);
  assert.deepEqual(keys(events, 'subagents_spawned'), ['orch', 'peer', 'other', 'deploy', 'remote']);
  const delayed = [after[0], before[1]];
  assert.deepEqual(deltaEvents(delayed, after.slice(0, 2), [], 2).map(({ kind }) => kind), ['subagents_spawned']);
  assert.deepEqual(deltaEvents(delayed, [after[0], { ...after[1], plan: { ...after[1].plan, done_steps: 4 } }], [], 3)
    .filter(({ kind }) => kind === 'vectl_progress').map(({ text }) => text), ['Agent completed +1 Vectl step']);

  const stale = { ...after[0], stale: true };
  const advancing = { ...after[1], plan: { ...after[1].plan, done_steps: 4 } };
  assert.deepEqual(deltaEvents(delayed, [stale, advancing], [], 4)
    .map(({ kind, text }) => [kind, text]), [
    ['vectl_progress', 'Agent completed +1 Vectl step'], ['subagents_spawned', 'Agent spawned 1 subagent'],
  ]);
  assert.deepEqual(keys(deltaEvents(delayed, [stale, { ...advancing, cwd: '/tmp/build' }], [], 5), 'vectl_progress'), []);
});

for (const [label, location, advancingPanels] of [
  ['missing cwd', {}, ['alice', 'bob']],
  ['empty cwd', { cwd: '' }, ['alice', 'bob']],
  ['shared cwd', { cwd: '/work/build' }, ['alice']],
]) {
  test(`same-host plans with the same project label: ${label}`, () => {
    const before = ['alice', 'bob'].map((block) => panel('workstation', block, 'working', {
      ...location, session_id: block, plan: { project: 'Build', done_steps: 1 },
    }));
    const after = before.map((entry) => ({ ...entry, plan: { ...entry.plan, done_steps: 2 } }));
    assert.deepEqual(deltaEvents(before, after, [], 1), advancingPanels.map((block) => ({
      kind: 'vectl_progress', panel_key: panelKey('workstation', block), ts: 1,
      from: 'working', to: 'working', actor: 'Agent', action: 'completed +1 Vectl step', reason: null,
      text: 'Agent completed +1 Vectl step',
    })));
  });
}

test('FleetSnapshot preserves collector status and derives a coherent summary and projection', () => {
  const hosts = [{ host_id: 'workstation', reachable: true, complete_inventory: true },
    { host_id: 'buildbox', reachable: false, complete_inventory: false }];
  const panels = [panel('workstation', 'alice', 'working'), panel('buildbox', 'alice', 'blocked'),
    panel('workstation', 'review', 'error'), panel('workstation', 'done', 'done', { age_sec: 50 }),
    panel('buildbox', 'expired', 'done', { age_sec: 300, panel_key: 'ignored', effective_state: 'working' }),
    panel('workstation', 'coordination', 'idle', { meta: { persona: 'orchestrator', sub: 0, rem: 0 },
      plan: { complete: false, rem_claimed_steps: 2 } }),
    panel('workstation', 'waiting', 'working', { meta: { tool: 'larva_subagent_select' } }),
    panel('workstation', 'timer', 'idle', { meta: { persona: 'orchestrator', rem: 1 } })];
  const cito = buildCitoModel({ source: 'osc_only', unreadCount: 5 });
  const events = deltaEvents([], panels, [], 5000);
  const status = { seq: 3, generated_at_ms: 5000, bootstrapping: true, stale: true,
    collector_mode: 'idle_sleep', frame_truncated: true };
  const snapshot = normalizeFleetSnapshot({ ...status, hosts, panels, cito, events });
  const { panels: normalized, ...envelope } = snapshot;
  assert.deepEqual(envelope, { v: 1, ...status,
    summary: { total_panels: 8, working: 2, sub_wait: 1, blocked: 1, error: 1, unattended: 1, done: 1, idle: 2,
      subagents: 0, reminders: 1, hosts_total: 2, hosts_reachable: 1, complete_inventory: false },
    display_summary: { total_panels: 8, working: 1, sub_wait: 1, blocked: 1, error: 1, unattended: 1, done: 1, idle: 1, rem_wait: 1 },
    hosts: [{ ...hosts[0], load_level: 'unavailable', active_agents: 6 },
      { ...hosts[1], load_level: 'offline', active_agents: null }], cito, events });
  assert.deepEqual(normalized.map(({ callsign, ...entry }) => entry), panels.map((entry, i) => {
    const state = ['working', 'blocked', 'error', 'done', 'idle', 'unattended', 'working', 'idle'][i];
    return { ...entry, panel_key: panelKey(entry.host_id, entry.block_id), effective_state: state,
      display_state: i === 6 ? 'sub_wait' : i === 7 ? 'rem_wait' : state };
  }));
  assert.equal(new Set(normalized.map(({ callsign }) => callsign)).size, panels.length);
  assert.equal(panels[4].panel_key, 'ignored');
  assert.equal(normalizeFleetSnapshot({ hosts: hosts.slice(0, 1) }).summary.complete_inventory, true);
  const empty = normalizeFleetSnapshot();
  assert.equal(empty.summary.complete_inventory, false);
  assert.ok(Object.values(empty.display_summary).every((n) => n === 0));
  assert.equal(empty.cito.lifecycle, 'unloaded');
});

test('hosts rank by live active root agents and keep configuration order for ties', () => {
  const ids = ['offline', 'idle-box', 'buildbox', 'runner', 'desktop', 'partial'];
  const hosts = ids.map((host_id) => ({ host_id, reachable: host_id !== 'offline',
    complete_inventory: host_id !== 'partial', eco: host_id === 'idle-box' }));
  const panels = [
    panel('offline', 'unreachable', 'working'),
    panel('idle-box', 'idle', 'idle'),
    panel('idle-box', 'expired', 'done', { age_sec: 300 }),
    panel('idle-box', 'stale', 'working', { stale: true }),
    panel('idle-box', 'shell', 'working', { kind: 'shell' }),
    panel('buildbox', 'needs-input', 'blocked'),
    panel('runner', 'finished', 'done', { age_sec: 10 }),
    panel('desktop', 'working', 'working'),
    panel('desktop', 'waiting', 'idle', { meta: { sub: 3 } }),
    panel('partial', 'observed', 'working'),
  ];
  const ordered = normalizeFleetSnapshot({ hosts, panels }).hosts.map((host) => [host.host_id, host.active_agents]);
  assert.deepEqual(ordered, [['desktop', 2], ['buildbox', 1], ['runner', 1], ['partial', null],
    ['offline', null], ['idle-box', 0]]);
  assert.deepEqual(hosts.map((host) => host.host_id), ids);
});

test('display waits use counts and detail without reclassifying legacy summary buckets', () => {
  const input = [
    panel('workstation', 'alice', 'working', { repo_name: 'Alice', display_state: 'blocked', callsign: 'ignored',
      meta: { persona: 'orchestrator', sub: 2, rem: 1, tool: 'bash' }, detail: { subagents: [{}] } }),
    panel('buildbox', 'alice', 'idle', { repo_name: 'alice', meta: { persona: 'Orchestrator', rem: 1 } }),
    panel('buildbox', 'bob', 'idle', { meta: { rem: 1 }, detail: { subagents: [{}] } }),
    panel('buildbox', 'review', 'idle', { meta: { persona: 'engineer', sub: '2', rem: 2 } }),
    panel('buildbox', 'blocked', 'blocked', { subagents: [{}], meta: { rem: 2 } }),
  ];
  const { panels, summary } = normalizeFleetSnapshot({ panels: input });
  assert.deepEqual(panels.map((p) => [p.effective_state, p.display_state]), [
    ['working', 'working'], ['idle', 'rem_wait'], ['idle', 'sub_wait'], ['idle', 'idle'], ['blocked', 'blocked'],
  ]);
  assert.deepEqual(panels.slice(0, 2).map((p) => p.callsign), ['Nzinga', 'Cyrus']);
  assert.equal(input[0].callsign, 'ignored');
  assert.equal(input[0].display_state, 'blocked');
  assert.deepEqual(summary, { total_panels: 5, working: 1, sub_wait: 1, blocked: 1, error: 0, unattended: 0,
    done: 0, idle: 3, subagents: 4, reminders: 7, hosts_total: 0, hosts_reachable: 0, complete_inventory: false });
});

for (const [label, state, extra, effective, display, subagents, reminders] of [
  ['explicit subagent wait without live children', 'working', { meta: { tool: 'larva_subagent_wait' } }, 'working', 'sub_wait', 0, 0],
  ['explicit subagent select without live children', 'working', { detail: { in_flight: [{ name: 'larva_subagent_select' }] } },
    'working', 'sub_wait', 0, 0],
  ['empty meta tool overrides fallback tools', 'working', { meta: { sub: 2, tool: ' ' }, tool: 'bash',
    detail: { in_flight: [{ name: 'read' }] } }, 'working', 'sub_wait', 2, 0],
  ['flat active tool overrides in-flight tool', 'working', { meta: { sub: 1 }, tool: 'read',
    detail: { in_flight: [{ name: 'larva_subagent_wait' }] } }, 'working', 'working', 1, 0],
  ['first in-flight tool is trimmed', 'working', { detail: { in_flight: [{ name: ' larva_subagent_wait ' }, { name: 'bash' }] } },
    'working', 'sub_wait', 0, 0],
  ['recent done panel with reminders', 'done', { age_sec: 1, meta: { persona: 'engineer', rem: 2 } }, 'done', 'rem_wait', 0, 2],
  ['expired done panel still displays reminder wait', 'done', { age_sec: 300, meta: { rem: 1 } }, 'idle', 'rem_wait', 0, 1],
  ['idle commander with reminders', 'idle', { meta: { persona: 'commander', rem: 1 } }, 'idle', 'rem_wait', 0, 1],
  ['idle Vectl planner with reminders and claimed steps', 'idle', { meta: { persona: 'vectl-planner', sub: 0, rem: 1 },
    plan: { complete: false, rem_claimed_steps: 1 } }, 'idle', 'idle', 0, 1],
  ['error takes precedence over wait states', 'error', { meta: { sub: 1, rem: 1 } }, 'error', 'error', 1, 1],
  ['flat child evidence prevents unattended', 'idle', { meta: { persona: 'orchestrator', sub: 0, rem: 0 },
    plan: { complete: false, rem_claimed_steps: 1 }, subagents: [{}] }, 'idle', 'sub_wait', 1, 0],
  ['detail child evidence prevents unattended', 'done', { age_sec: 1, meta: { persona: 'orchestrator', sub: 0, rem: 0 },
    plan: { complete: false, rem_claimed_steps: 1 }, detail: { subagents: [{}] } }, 'done', 'sub_wait', 1, 0],
  ['advisor with reminders stays done during review window', 'done', { age_sec: 299, meta: { persona: 'architect', rem: 2 } },
    'done', 'done', 0, 2],
  ['advisor with reminders becomes idle at expiry', 'done', { age_sec: 300, meta: { persona: 'architect', rem: 2 } },
    'idle', 'idle', 0, 2],
]) {
  test(`display state: ${label}`, () => {
    const { panels: [entry], summary, display_summary } = normalizeFleetSnapshot({ panels: [panel('workstation', 'alice', state, extra)] });
    const { total_panels, ...displayCounts } = display_summary;
    assert.equal(total_panels, 1);
    assert.equal(Object.keys(displayCounts).length, 8);
    assert.equal(displayCounts[display], 1);
    assert.equal(Object.values(displayCounts).reduce((sum, n) => sum + n, 0), total_panels);
    assert.equal(entry.effective_state, effective);
    assert.equal(entry.display_state, display);
    assert.equal(summary.total_panels, total_panels);
    for (const state of ['working', 'blocked', 'error', 'unattended', 'done', 'idle']) {
      assert.equal(summary[state], state === effective ? 1 : 0);
    }
    assert.equal(summary.sub_wait, display === 'sub_wait' ? 1 : 0);
    assert.equal(Object.hasOwn(summary, 'rem_wait'), false);
    assert.equal(summary.subagents, subagents);
    assert.equal(summary.reminders, reminders);
    assert.equal(entry.meta?.rem, extra.meta?.rem);
  });
}
