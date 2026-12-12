import assert from 'node:assert/strict';
import test from 'node:test';
import { stageGrid } from '../web/overview.mjs';
import { workshopLinks } from '../web/network.mjs';
import { companions, workshopOrder } from '../web/board.mjs';

const agent = (panel_key, persona = 'executor', display_state = 'working') =>
  Object.freeze({ panel_key, meta: Object.freeze({ persona }), display_state });
const lead = agent('lead', 'vectl-orchestrator');
const team = Object.freeze([lead, agent('a'), agent('b'), agent('c')]);
const ids = (panels) => panels.map((p) => p.panel_key);
const network = (panels, pairs) => ({
  actors: panels.map((p) => ({ id: 'actor-' + p.panel_key, panel_key: p.panel_key })),
  routes: pairs.map(([a, b]) => ({ from: 'actor-' + a, to: 'actor-' + b })),
});

test('A proven route shortens the distance on the grid, preserving ties and the input', () => {
  const cito = network(team, [['lead', 'c']]);
  const line = workshopOrder(team, cito, [], 4);
  assert.deepEqual(ids(line), ['lead', 'c', 'b', 'a']);
  assert.equal(line[1], team[3]);
  // In three columns, c is already immediately below the lead.
  const grid = workshopOrder(team, cito, [], 3);
  assert.notEqual(grid, team);
  assert.deepEqual(ids(grid), ['lead', 'a', 'b', 'c']);
});

test('Observers move closer to their own orchestrator without crossing exact persona or state boundaries', () => {
  const panels = [
    lead,
    agent('second', 'vectl-orchestrator'),
    ...['blocked', 'working', 'sub_wait', 'done', 'idle'].map((s) => agent(s, 'software-architect', s)),
    agent('one'),
    agent('two'),
  ];
  const rows = [{ owner: lead, observers: [lead, panels[8], panels[6]] }];
  const ordered = workshopOrder(panels, null, rows, 9);
  assert.deepEqual(ids(ordered), [...ids(panels.slice(0, 7)), 'two', 'one']);
  assert.equal(ordered[0], lead);
  assert.deepEqual(workshopOrder(panels, null, [{ owner: null, observers: panels }], 9), panels);
});

test('Routing direction, traffic, duplicate links and reports never break a distance tie', () => {
  const links = network(team, [
    ['lead', 'a'],
    ['lead', 'b'],
    ['lead', 'c'],
  ]);
  const noisy = {
    actors: [...links.actors].reverse(),
    routes: [...links.routes, links.routes[2]]
      .reverse()
      .map(({ from, to }, i) => ({ from: to, to: from, unread: 9 - i, ts: i, bidirectional: true })),
  };
  const project = { owner: lead, observers: [team[3], lead, team[3]] };
  assert.deepEqual(workshopOrder(team, links, [], 4), team);
  assert.deepEqual(workshopOrder(team, noisy, [project], 4), team);
});

test('Unbound, ambiguous and off-roster endpoints cannot move agents, and large rosters stay in order', () => {
  const cito = network(team, [
    ['lead', 'c'],
    ['lead', 'b'],
    ['lead', 'missing'],
  ]);
  cito.actors[3] = { id: 'actor-c', label: 'c', panel_key: null };
  cito.actors.push({ id: 'actor-b', panel_key: 'c' }, { id: 'actor-missing', panel_key: 'elsewhere' });
  assert.deepEqual(workshopOrder(team, cito, [], 4), team);
  const large = Array.from({ length: 37 }, (_, i) => agent('worker-' + i));
  assert.deepEqual(workshopOrder(large, network(large, [['worker-0', 'worker-36']]), [], 6), large);
});

test('small and dense workshops balance every row without a hidden last seat', () => {
  for (const [width, height] of [
    [830, 515],
    [930, 660],
    [1270, 810],
    [1392, 790],
    [1392, 420],
  ]) {
    for (let count = 1; count <= 24; count++) {
      const layout = stageGrid(count, width, height);
      const { rows, gap, tile, span, tracks } = layout;
      assert.ok(rows * tile + (rows - 1) * gap <= height, 'fits ' + count);
      let size = 0,
        filled = 0;
      for (let i = 0; i < count; i++) {
        size += span(i);
        assert.ok(Number.isInteger(size) && size <= tracks);
        if (size === tracks) {
          filled++;
          size = 0;
        }
      }
      assert.equal(filled, rows);
      assert.equal(size, 0);
      if (count <= 3) assert.equal(layout.density, 'solo');
    }
  }
});

test('companions reveal only roles, multiplicities and unreported slots', () => {
  const report = companions({
    meta: { sub: 5 },
    detail: {
      subagents: [
        { persona: 'orchestrator->executor', active_tool: 'build', id: 'private' },
        { persona: 'executor' },
        { persona: 'gate-reviewer.caller-bound' },
        {},
      ],
    },
  });
  assert.deepEqual(report, {
    count: 5,
    roles: [
      { persona: 'executor', count: 2 },
      { persona: 'gate-reviewer', count: 1 },
    ],
    unknown: 2,
  });
  assert.deepEqual(companions({}), { count: 0, roles: [], unknown: 0 });
});

test('workshop links use panel keys, combine opposite listeners and never guess a missing identity', () => {
  const cito = network(team, [
    ['b', 'lead'],
    ['a', 'c'],
    ['lead', 'a'],
  ]);
  cito.actors.push(
    { id: 'second', panel_key: 'lead' },
    { id: 'user', kind: 'human', panel_key: 'b' },
    { id: 'peer', label: 'b' },
  );
  cito.routes.push(
    { from: 'second', to: 'actor-b', unread: 1 },
    { from: 'second', to: 'actor-lead' },
    { from: 'user', to: 'actor-a' },
    { from: 'peer', to: 'actor-c' },
  );
  const links = workshopLinks(cito, new Set(ids(team)), 'lead');
  assert.equal(links.length, 3);
  const both = links.find((x) => x.both);
  assert.ok(both.focused && both.unread);
  assert.equal(workshopLinks(cito, new Set(['a', 'b']), 'lead').length, 0);
  const dense = new Set([...ids(team), ...Array.from({ length: 10 }, (_, i) => String(i))]);
  assert.equal(workshopLinks(cito, dense, 'a').length, 3);
  assert.equal(workshopLinks(cito, dense, 'lead').length, 2);
});
