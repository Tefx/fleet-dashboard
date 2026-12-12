import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCitoModel } from '../src/core/cito-model.mjs';
import { actorNames, createNetwork, createStationFeedback, drawWorkshop } from '../web/network.mjs';
import { sessionKey } from '../web/model.mjs';
import { isCitoUncertain } from '../web/focus-controller.mjs';

class Element {
  constructor(tag) {
    this.tag = tag;
  }
  children = [];
  attrs = {};
  dataset = {};
  style = {
    setProperty(k, v) {
      this[k] = v;
    },
  };
  set className(v) {
    this.classes = new Set(v.split(' '));
  }
  get classList() {
    return {
      add: (v) => this.classes.add(v),
      contains: (v) => this.classes.has(v),
      toggle: (v, on) => (on ? this.classes.add(v) : this.classes.delete(v)),
    };
  }
  append(...children) {
    this.children.push(...children);
  }
  setAttribute(k, v) {
    if (k === 'class') this.className = v;
    this.attrs[k] = String(v);
  }
  focus() {
    document.activeElement = this;
  }
  all(cls) {
    return this.children.flatMap((e) => (e.classes?.has(cls) ? [e] : e.all(cls)));
  }
}
function graph(t, props, width = 360, height = 230) {
  if (!global.document) {
    global.document = {
      createElement: (tag) => new Element(tag),
      createElementNS: (_, tag) => new Element(tag),
    };
    t.after(() => {
      delete global.document;
    });
  }
  const root = createNetwork(props);
  root.draw();
  root.clientWidth = width;
  root.clientHeight = height;
  root.draw();
  return root;
}

function fixture() {
  const nodes = Array.from({ length: 14 }, (_, i) => ({
    id: 'id-' + i,
    hub: 'main',
    rail: i % 2 ? 'remote' : 'local',
    label: 'Worker ' + i,
    panel_key: i === 0 ? 'panel' : null,
  }));
  const pairs = [
    [0, 1],
    [0, 2],
    [0, 3],
    [2, 4],
    [5, 6],
    [5, 7],
    [5, 8],
    [9, 10],
    [11, 12],
    [11, 13],
  ];
  // The visible feed can publish additional endpoints beyond the rail limits.
  const sqliteSignals = Array.from({ length: 30 }, (_, i) => {
    const [a, b] = pairs[i % pairs.length];
    return { id: 'sig_' + i, from: nodes[a].id, to: nodes[b].id, direction: 'inbound', unread: i === 0 };
  });
  return buildCitoModel({ nodes, sqliteSignals });
}

test('TV removes obsolete lines without measuring any seats for off-page and Human routes', t => {
  const stage = graph(t, {});
  stage.classList.add('wstage');
  stage.getBoundingClientRect = () => assert.fail('No local routes need a layout measurement');
  let removed = false;
  stage.querySelector = () => ({ remove() { removed = true; } });
  stage.querySelectorAll = () => [{ dataset: { panelKey: 'first' } }, { dataset: { panelKey: 'second' } }];
  drawWorkshop(stage, {
    actors: [{ id: 'a', panel_key: 'first' }, { id: 'b', panel_key: 'elsewhere' }, { id: 'h', kind: 'human' }],
    routes: [{ from: 'a', to: 'b' }, { from: 'a', to: 'h' }],
  });
  assert.equal(removed, true);
});

test('featured TV routes clear a centered letter and keep opposite deliveries on distinct tracks', t => {
  const actors = ['a', 'b', 'c'].map(id => ({ id, panel_key: id }));
  const routes = [{ from: 'a', to: 'b' }, { from: 'c', to: 'b' }, { from: 'a', to: 'c', bidirectional: true }];
  const cito = { actors, routes };
  const stage = graph(t, {});
  const box = bounds => ({ getBoundingClientRect: () => bounds });
  stage.getBoundingClientRect = () => ({ left: 0, top: 0 });
  stage.scrollTop = stage.scrollLeft = 0;
  stage.querySelector = () => null;
  stage.classList.add('wfeatured');
  stage.classList.add('wstage');
  stage.querySelectorAll = () => actors.map(({ id }, i) => {
    const card = box({ left: i * 300, top: 0 });
    const pilot = box({ left: i * 300, width: 300, height: 200, top: 0, bottom: 200 });
    pilot.querySelector = name => name === '.station-mail' && i === 1 ? box({ width: 44, bottom: 218 }) : null;
    card.dataset = { panelKey: id };
    card.querySelector = name => name === '.station-pilot' ? pilot : name === '.wagent-label' ? box({ top: 220 }) : null;
    return card;
  });
  drawWorkshop(stage, cito, actors[1]);
  const groups = stage.all('workshop-link');
  assert.equal(groups.length, 3);
  assert.equal(stage.all('workshop-arrow').length, 4);
  const direct = groups.filter(group => group.classes.has('linked'));
  assert.equal(direct.length, 2);
  const paths = direct.map(group => group.children[0].attrs.d);
  const ends = paths.map(d => Number(d.split(' H')[1]));
  assert.ok(ends.some(x => x < 428) && ends.some(x => x > 472));
  const bypass = groups.find(group => !group.classes.has('linked')).children[0].attrs.d;
  assert.match(bypass, / q/);
  const track = d => parseFloat(d.split(',')[1]);
  assert.ok(track(bypass) > track(paths[0]) && track(bypass) < 220 && track(paths[0]) > 200);
});

function feedbackStage(t) {
  const reduced = { matches: false };
  const root = {
    ownerDocument: { hidden: false, defaultView: { matchMedia: () => reduced } },
    closest: () => null,
    querySelector: () => root.paused,
    querySelectorAll: () => root.cards,
  };
  const events = [];
  const observe = createStationFeedback({ root, sessionKey, isCitoUncertain });
  t.after(() => observe(null, { connected: false }));
  const signal = (id, ts, changes = {}) => ({
    id, ts, hub: 'work', source: 'sqlite', direction: 'inbound', fromActor: 'one', toActor: 'two', ...changes,
  });
  function sample(rev, state, signals = [], patch = {}, status = {}) {
    const panels = ['alice', 'bob'].map((key, i) => ({
      panel_key: key, session_id: key, display_state: i ? state : 'working', meta: { sid: key },
    }));
    const frame = {
      snapshot_rev: rev,
      generated_at_ms: rev * 1000,
      panels,
      cito: {
        lifecycle: 'running', db_status: 'ok', source: 'sqlite', now_ms: rev * 1000, signals,
        actors: [{ id: 'one', panel_key: 'alice' }, { id: 'two', panel_key: 'bob' }],
      },
    };
    patch.edit?.(frame);
    root.cards = frame.panels.filter(p => p.panel_key !== patch.hidden).map(p => ({
      dataset: { panelKey: p.panel_key, state: p.display_state },
      classList: {
        add: cls => events.push([p.panel_key, cls]),
        remove() {},
      },
    }));
    observe(frame, { connected: true, ...status });
    return frame;
  }
  return { root, reduced, events, sample, signal, observe };
}

test('only a newly delivered Cito envelope animates the recipient, once per observation', t => {
  const { sample, signal, events, observe } = feedbackStage(t);
  const initial = signal('first', 950);
  sample(1, 'working', [initial]);
  const deliveries = [initial, signal('second', 1200), signal('third', 1300)];
  const frame = sample(2, 'working', deliveries);
  observe(frame, { connected: true });
  sample(2, 'working', deliveries, { edit: f => f.panels.reverse() });
  sample(3, 'working', [signal('second', 2550), signal('old', 300), signal('sent', 2800, { direction: 'outbound' }),
    signal('unknown', 2900, { toActor: 'missing' }), signal('undated', null), signal('future', 9000)]);
  sample(4, 'working', [signal('ambiguous', 3900)], {
    edit: f => f.cito.actors.push({ id: 'two', panel_key: 'alice' }),
  });
  assert.deepEqual(events, [['bob', 'station-received']]);
});

test('completion reacts once to active work, not initial Done, idle, a new seat or a recycled session', t => {
  const { events, sample } = feedbackStage(t);
  sample(1, 'done');
  sample(2, 'idle');
  sample(3, 'done');
  sample(4, 'working', [], { hidden: 'bob' });
  sample(5, 'done');
  sample(6, 'working');
  sample(7, 'done', [], { edit: f => { f.panels[1].meta.sid = 'new'; } });
  sample(8, 'working');
  sample(9, 'done', [], { edit: f => f.panels.reverse() });
  sample(10, 'done');
  assert.deepEqual(events, [['bob', 'station-finished']]);
});

test('suspended, offline and incomplete samples never play through recovery', t => {
  const { sample, signal, events, reduced, root } = feedbackStage(t);
  let rev = 0;
  for (const suspend of [
    () => { root.paused = true; },
    () => { root.ownerDocument.hidden = true; },
    () => { reduced.matches = true; },
    () => { return { paused: true }; },
    () => { return { lost: true }; },
    () => { return { connected: false }; },
    () => { return { authRequired: true }; },
    () => { return { edit: f => { f.frame_truncated = true; } }; },
    () => { return { edit: f => { f.stale = true; } }; },
    () => { return { edit: f => { f.panels[1].stale = true; } }; },
  ]) {
    sample(++rev, 'working');
    const status = suspend() || {};
    sample(++rev, 'working', [signal('during-' + rev, rev * 1000 - 10)], status, status);
    root.paused = root.ownerDocument.hidden = reduced.matches = false;
    sample(++rev, 'done', [signal('recovery-' + rev, rev * 1000 - 10)]);
  }
  assert.deepEqual(events, []);
});

test('Cito recovery has its own baseline and does not suppress independent completion', t => {
  const { sample, signal, events } = feedbackStage(t);
  sample(1, 'working');
  sample(2, 'working', [signal('late', 1900)], { edit: f => { f.cito.db_status = 'stale'; } });
  sample(3, 'done', [signal('restored', 2900)]);
  sample(4, 'sub_wait');
  sample(5, 'done', [signal('delivered', 4800)]);
  assert.deepEqual(events, [
    ['bob', 'station-finished'], ['bob', 'station-finished'], ['bob', 'station-received'],
  ]);
});

test('shedding unrelated details preserves live events on a busy fleet', t => {
  const { sample, signal, events } = feedbackStage(t);
  const lean = { edit: f => { f.frame_truncated = true; f.omitted_sections = ['detail', 'nunc']; } };
  sample(1, 'working', [], lean);
  sample(2, 'done', [signal('new', 1800)], lean);
  assert.deepEqual(events, [['bob', 'station-finished'], ['bob', 'station-received']]);
});

test('all actors, named endpoints and directions fit in compact, full, TV and 4K views', (t) => {
  const cito = fixture();
  const root = graph(t, { cito, compact: true, select() {} });
  const actors = root.all('network-actor'),
    routes = root.all('network-route');
  assert.equal(actors.length, 14);
  assert.equal(routes.length, 10);
  assert.equal(root.all('network-edge').length, 10);
  assert.equal(root.all('network-edge').filter((e) => e.classes.has('unread')).length, 1);
  for (const [w, h, tv] of [
    [360, 230, false],
    [380, 200, false],
    [500, 250, false],
    [632, 195, false],
    [640, 360, false],
    [610, 340, true],
    [710, 342, true],
    [1220, 680, true],
    [1420, 684, true],
  ]) {
    const view = graph(t, { cito, compact: w === 360 || tv, tv, select: tv ? undefined : () => {} }, w, h);
    const field = view.all('network-field')[0];
    assert.equal(field.style.height, h + 'px');
    const placed = [];
    for (const button of view.all('network-actor')) {
      assert.equal(button.tag, tv ? 'span' : 'button');
      const y = parseFloat(button.style.top),
        size = parseFloat(button.style.height);
      assert.ok(y - size / 2 >= 0 && y + size / 2 <= h);
      const left = button.style.left;
      assert.ok(placed.every((p) => p.left !== left || Math.abs(y - p.y) >= size - 0.01));
      placed.push({ left, y });
    }
    const marks = [];
    for (const button of view.all('network-route')) {
      assert.equal(button.tag, tv ? 'span' : 'button');
      const x = parseFloat(button.style.left),
        y = parseFloat(button.style.top);
      assert.ok(x > w / 3 && x < (w * 2) / 3 && y > 0 && y < h);
      assert.ok(marks.every((p) => Math.hypot(x - p.x, y - p.y) > 12));
      marks.push({ x, y });
    }
    if (tv) assert.ok(parseFloat(field.style['--network-font']) >= (h / 340) * 16);
  }
});

test('layout stays fixed through direction, ordering and unread changes, and redraw resizes in place', (t) => {
  const cito = fixture();
  const a = graph(t, { cito, compact: true });
  const b = graph(t, {
    cito: {
      actors: cito.actors.slice().reverse(),
      routes: cito.routes
        .slice()
        .reverse()
        .map((r) => ({ from: r.to, to: r.from, unread: 4 })),
    },
    compact: true,
  });
  for (const cls of ['network-actor', 'network-route']) {
    const positions = (root) => root.all(cls).map((e) => [e.style.left, e.style.top, e.style.right]);
    assert.deepEqual(positions(a), positions(b));
  }
  assert.deepEqual(
    a.all('network-edge').map((e) => e.attrs.d),
    b.all('network-edge').map((e) => e.attrs.d),
  );
  const arrow = a.all('network-route')[0];
  assert.notEqual(arrow.children[0].style.transform, b.all('network-route')[0].children[0].style.transform);
  const before = arrow.style.left;
  a.clientWidth = 580;
  a.draw();
  assert.equal(a.all('network-route')[0], arrow);
  assert.notEqual(arrow.style.left, before);
});

test('click and keyboard filters preserve canonical IDs, attached panels, unread lanes and selection', (t) => {
  const cito = buildCitoModel({
    nodes: [
      { id: 'alice', label: 'Alice', rail: 'local', panel_key: 'panel' },
      { id: 'bob', label: 'Bob', rail: 'remote' },
    ],
    edges: [
      { from: 'alice', to: 'bob', unread_count: 2 },
      { from: 'bob', to: 'alice', unread_count: 1 },
    ],
  });
  const { from, to } = cito.routes[0];
  const selections = [];
  const root = graph(t, {
    cito,
    panels: [{ panel_key: 'panel', callsign: 'Atlas' }, { callsign: 'Orphan' }],
    select: (ids, key) => selections.push([ids, key]),
    selected: [to, from],
  });
  const actor = root.all('network-actor').find((e) => e.dataset.auxKey === 'actor' + from);
  const route = root.all('network-route')[0];
  assert.equal(route.attrs['aria-pressed'], 'true');
  assert.equal(root.nameFor(from), 'Atlas');
  assert.equal(root.nameFor(to), 'Bob');
  assert.equal(root.nameFor('absent'), undefined);
  assert.equal(route.title, 'Atlas to Bob, 2 unread. Bob to Atlas, 1 unread.');
  assert.equal(actor.title, 'Filter signals for Atlas');
  actor.onfocus();
  assert.ok(route.classes.has('linked'));
  actor.onclick();
  root.onkeydown({ key: 'ArrowRight', target: actor, preventDefault() {}, stopPropagation() {} });
  assert.equal(document.activeElement, route);
  root.all('network-hit')[0].onclick();
  assert.deepEqual(selections, [
    [[from], 'actor' + from],
    [[], JSON.stringify(['network', from, to])],
  ]);
});

test('missing endpoints, duplicate labels, stale pairs, loops and empty snapshots retain only real connections', (t) => {
  const cito = {
    stale: true,
    actors: [
      { id: 'a', hub: 'one', label: 'Atlas' },
      { id: 'b', hub: 'two', label: 'Atlas' },
    ],
    routes: [
      { from: 'a', to: 'b', bidirectional: true, pairUnread: 2, unread: 2, laneUnread: [0, 0] },
      { from: 'a', to: 'a' },
      { from: 'a', to: 'absent' },
    ],
  };
  const root = graph(t, { cito });
  assert.ok(root.classes.has('network-stale'));
  assert.equal(root.all('network-route').length, 2);
  assert.ok(
    root
      .all('network-route')
      .some((n) => n.title === 'Atlas · one and Atlas · two in both directions, 2 unread'),
  );
  for (const e of root.all('network-edge')) assert.doesNotMatch(e.attrs.d, /NaN|undefined|Infinity/);
  assert.equal(graph(t, { cito: null }).children.length, 0);
});

test('a single busy hub keeps every spoke reachable without recycling labels or dropping arrows', (t) => {
  const actors = Array.from({ length: 14 }, (_, i) => ({ id: 'a' + i, label: 'Agent', hub: 'main' }));
  const routes = actors.slice(1).map((a) => ({ from: a.id, to: actors[0].id }));
  const root = graph(t, { cito: { actors, routes }, select() {}, compact: true });
  const buttons = root.all('network-route');
  assert.equal(buttons.length, routes.length);
  assert.equal(new Set(root.all('network-actor').map((n) => n.title)).size, actors.length);
  const points = buttons.map((b) => [parseFloat(b.style.left), parseFloat(b.style.top)]);
  for (const [x, y] of points) {
    assert.equal(points.filter(([u, v]) => Math.abs(u - x) < 12 && Math.abs(v - y) < 12).length, 1);
  }
});

test('roster focus follows exact panel bindings independently of hover and the selected filter', (t) => {
  const panels = [
    { panel_key: 'p', callsign: 'Atlas' },
    { panel_key: 'q', callsign: 'Relay' },
  ];
  const cito = {
    actors: [
      { id: 'a', hub: 'work', panel_key: 'p', label: 'former alias' },
      { id: 'b', hub: 'work', panel_key: 'p', label: 'another listener' },
      { id: 'c', panel_key: 'q' },
      { id: 'd', label: 'Atlas' },
      { id: 'e', kind: 'human', panel_key: 'p' },
    ],
    routes: [
      { from: 'a', to: 'c' },
      { from: 'd', to: 'b' },
      { from: 'c', to: 'e' },
    ],
  };
  const select = () => assert.fail('focus must never change the filter');
  const root = graph(t, { cito, panels, select, selected: ['e'], focusPanel: panels[0] });
  const actors = root.all('network-actor');
  const edges = root.all('network-edge');
  const current = (group) => group.filter((n) => n.classes.has('network-current'));
  const keys = () =>
    current(actors)
      .map((a) => a.dataset.auxKey)
      .sort();
  assert.deepEqual(keys(), ['actora', 'actorb']);
  assert.equal(current(edges).length, 2);
  assert.equal(current(root.all('network-route')).length, 2);
  assert.ok(current(actors).every((a) => a.attrs['aria-label'].includes('Current agent')));
  assert.notEqual(root.nameFor('a'), root.nameFor('b'));
  assert.match(root.nameFor('a'), /^Atlas · /);
  const chosen = actors.find((a) => a.dataset.auxKey === 'actore');
  chosen.onmouseenter();
  root.focusPanel(panels[1]);
  assert.deepEqual(keys(), ['actorc']);
  assert.equal(chosen.attrs['aria-pressed'], 'true');
  assert.ok(chosen.classes.has('chosen') && chosen.classes.has('linked'));
  chosen.onmouseleave();
  for (const p of [null, {}, { panel_key: 'missing', callsign: 'Atlas' }, { panel_key: '' }]) {
    root.focusPanel(p);
    assert.equal(root.all('network-current').length, 0);
  }
  assert.equal(root.all('network-edge')[0], edges[0]);
  assert.equal(root.all('network-actor').length, 5);
  const tv = graph(t, { cito, panels, tv: true });
  tv.focusPanel(panels[0]);
  assert.equal(current(tv.all('network-actor')).length, 2);
  graph(t, {}).focusPanel(panels[1]);
});

test('route arrow points from the canonical sender to receiver even when lexical and rail order disagree', (t) => {
  for (const rail of ['local', 'remote']) {
    for (const [from, to] of [
      ['a', 'z'],
      ['z', 'a'],
    ]) {
      const cito = {
        actors: [
          { id: 'a', rail, label: 'Alice' },
          { id: 'z', label: 'Zoe' },
        ],
        routes: [{ from, to }],
      };
      const selections = [];
      const root = graph(t, { cito, select: (ids) => selections.push(ids) });
      const sender = root.all('network-actor').find((n) => n.dataset.auxKey === 'actor' + from);
      const arrow = root.all('network-route')[0];
      const angle = parseFloat(arrow.children[0].style.transform.slice('rotate('.length));
      assert.equal(Math.sign(Math.cos(angle)), sender.classes.has('west') ? 1 : -1);
      assert.equal(arrow.all('network-direction').length, 1);
      arrow.onclick();
      assert.deepEqual(selections, [[from, to]]);
    }
  }
});

test('reciprocal signals keep a separate arrowhead per lane and never assign pair-only counts to a direction', (t) => {
  const nodes = [
    { id: 'a', rail: 'local', label: 'Alice' },
    { id: 'b', rail: 'remote', label: 'Bob' },
  ];
  const edges = [
    { from: 'b', to: 'a', unread_count: 0 },
    { from: 'a', to: 'b', unread_count: 2 },
  ];
  const view = () => graph(t, { cito: buildCitoModel({ nodes, edges }) });
  const root = view();
  const [forward, reverse] = root.all('network-direction');
  assert.ok(forward.classes.has('clear'));
  assert.ok(reverse.classes.has('pending'));
  assert.equal(root.all('network-route')[0].title, 'Bob to Alice, 0 unread. Alice to Bob, 2 unread.');
  edges.push({ from: 'a', to: 'b', bidirectional: true, unread_count: 4 });
  const mixed = view();
  assert.equal(mixed.all('pending').length + mixed.all('clear').length, 0);
  assert.match(
    mixed.all('network-route')[0].title,
    /Alice to Bob, 2 unread\. 4 more unread with unknown direction/,
  );
});

test('overlapping stroke hit regions follow the nearest curve, independent of paint order', (t) => {
  const actors = Array.from({ length: 10 }, (_, i) => ({ id: String(i), label: 'Agent ' + i }));
  const routes = actors.slice(1).map((a) => ({ from: '0', to: a.id }));
  const selection = [];
  const root = graph(t, { cito: { actors, routes }, select: (ids) => selection.push(ids) }, 380, 230);
  const hits = root.all('network-hit');
  const paths = hits.map((hit) => hit.attrs.d.match(/-?[\d.]+/g).map(Number));
  assert.equal(new Set(paths.map((p) => p[1])).size, routes.length);
  const sample = (path, i) =>
    0.95 ** 3 * path[i] +
    3 * 0.95 ** 2 * 0.05 * path[i + 2] +
    3 * 0.95 * 0.05 ** 2 * path[i + 4] +
    0.05 ** 3 * path[i + 6];
  const x = sample(paths[0], 0),
    y = sample(paths[0], 1);
  const overlap = paths.findIndex((p, i) => i && Math.hypot(x - sample(p, 0), y - sample(p, 1)) < 7);
  assert.ok(overlap > 0);
  root.all('network-wires')[0].getBoundingClientRect = () => ({ left: 25, top: 31 });
  const event = { clientX: x + 25, clientY: y + 31 };
  hits[overlap].onmouseenter(event);
  assert.ok(root.all('network-edge')[0].classes.has('linked'));
  hits[overlap].onclick(event);
  assert.deepEqual(selection, [['0', '1']]);
});

test('wide listener labels remain distinct on a narrow chart while matching the ledger and route filters', (t) => {
  const cito = fixture();
  cito.actors.forEach((a, i) => {
    a.label = 'release/'.repeat(7) + String(i).padStart(2, '0') + '/worker'.repeat(8);
  });
  const panels = [{ panel_key: 'panel', callsign: 'Atlas' }];
  const names = actorNames(cito.actors, panels);
  const chosen = [];
  cito.actors.push({ ...cito.actors[0] });
  const view = graph(t, { cito, panels, select: (ids) => chosen.push(ids) }, 380, 200);
  const actors = view.all('network-actor');
  assert.equal(actors.length, 14);
  assert.equal(new Set(view.all('network-name').map((e) => e.textContent)).size, 14);
  assert.ok(view.all('network-name').some((e) => e.textContent === 'Atlas'));
  for (const actor of actors) {
    const id = actor.dataset.auxKey.slice('actor'.length);
    assert.equal(view.nameFor(id), names.get(id));
    assert.ok(actor.title.includes(names.get(id)));
    actor.onclick();
    assert.deepEqual(chosen.pop(), [id]);
  }
});

test('Human traffic uses independent outer branches and counts incoming previews only', (t) => {
  const actors = Array.from({ length: 20 }, (_, i) => ({ id: 'p' + i, label: 'Agent ' + i }));
  const routes = actors.map((p, i) =>
    i === 1
      ? { from: 'h', to: p.id }
      : { from: p.id, to: 'h', bidirectional: i === 0, unread: i === 0 ? 4 : 0, laneUnread: [1, 3] },
  );
  const peerRoute = { from: 'p0', to: 'p1' };
  const signals = [
    { fromActor: 'p0', toActor: 'h' },
    { fromActor: 'p0', toActor: 'h', unread: true },
    { fromActor: 'p2', toActor: 'h' },
    { fromActor: 'h', toActor: 'p0', unread: true },
    { fromActor: 'h', toActor: 'h' },
    { fromActor: 'p0', toActor: 'p1' },
  ];
  const cito = { actors: [...actors, { id: 'h', kind: 'human' }], routes: [...routes, peerRoute], signals };
  const selected = [];
  const root = graph(t, { cito, select: (ids) => selected.push(ids) }, 420, 350);
  const [human] = root.all('network-human');
  assert.equal(human.all('network-received')[0].textContent, '3 received');
  assert.equal(human.all('network-senders')[0].textContent, '2 senders');
  assert.match(human.title, /current feed/);
  const labels = root.all('network-actor').filter((n) => n !== human);
  assert.equal(labels.length, 20);
  const markers = root.all('network-route').filter((e) => e.classes.has('network-mail'));
  assert.equal(markers.length, 20);
  assert.equal(root.all('network-edge').filter((e) => e.classes.has('network-mail')).length, 20);
  assert.equal(root.all('network-direction').length, 22);
  const arrows = new Set();
  human.onclick();
  for (const marker of markers) {
    const x = parseFloat(marker.style.left),
      y = parseFloat(marker.style.top);
    assert.ok(x < 40 || x > 380);
    assert.ok(y > parseFloat(human.style.height));
    const arrow = marker.children[0].style.transform;
    const towardHuman = !marker.title.startsWith('@Human to ');
    assert.equal(arrow, x < 40 === towardHuman ? 'rotate(' + Math.PI + 'rad)' : 'rotate(0rad)');
    arrows.add(x + ',' + y);
    marker.onclick();
  }
  assert.equal(arrows.size, 20);
  assert.deepEqual(selected[0], ['h']);
  assert.ok(selected.slice(1).every((pair) => pair.length === 2 && pair.includes('h')));
  const hidden = graph(t, { cito: { ...cito, signals: undefined, stale: true }, tv: true }, 640, 340);
  assert.equal(hidden.all('network-received').length, 0);
  assert.equal(hidden.all('network-human')[0].tag, 'span');
  const anonymous = graph(t, {
    cito: { actors: [...actors, { id: 'h', kind: 'peer', label: '@Human' }], routes, signals },
  });
  assert.equal(anonymous.all('network-human').length, 0);
});

test('a Human self-loop and a lone recipient use the normal graph without creating extra actors', (t) => {
  const root = graph(t, { cito: { actors: [{ id: 'h', kind: 'human' }], routes: [{ from: 'h', to: 'h' }] } });
  assert.equal(root.all('network-actor').length, 1);
  assert.equal(root.all('network-route').length, 1);
  assert.doesNotMatch(root.all('network-edge')[0].attrs.d, /NaN/);
});

test('TV overview keeps Human branches in the row gaps and focus on the bound listener', (t) => {
  for (const count of [3, 8, 10, 20]) {
    const peers = Array.from({ length: count }, (_, i) => ({
      id: 'p' + i, label: 'Worker ' + i, panel_key: 'panel-' + i,
    }));
    const cito = {
      actors: [...peers, { id: 'human', kind: 'human' }],
      routes: [...peers.map((p, i) => i % 2
        ? { from: 'human', to: p.id }
        : { from: p.id, to: 'human' }), { from: 'p0', to: 'p1' }],
      signals: [
        { fromActor: 'p0', toActor: 'human' },
        { fromActor: 'p0', toActor: 'human' },
        { fromActor: 'p1', toActor: 'human' },
      ],
    };
    const nodes = graph(t, { cito, tv: true, compact: true, focusPanel: peers[0] }, 385, 370);
    const [human] = nodes.all('network-human');
    assert.equal(human.all('network-received')[0].textContent, '3 received');
    assert.equal(human.all('network-senders')[0].textContent, '2 senders');
    assert.ok(!human.classes.has('short'));
    const current = () => nodes.all('network-actor').find(a => a.classes.has('network-current'));
    const mail = nodes.all('network-route').filter(a => a.classes.has('network-mail'));
    assert.equal(mail.length, count);
    assert.equal(nodes.all('network-edge').length, count + 1);
    assert.equal(current().title, 'Worker 0');
    nodes.focusPanel(peers[2]);
    assert.equal(current().title, 'Worker 2');
    assert.equal(nodes.all('network-route').filter(r => r.classes.has('network-current')).length, 1);
    for (const scale of [1, 2 / 3, 2]) {
      nodes.clientWidth = 385 * scale;
      nodes.clientHeight = 370 * scale;
      nodes.draw();
      const header = parseFloat(human.style.height);
      const placed = new Set();
      const listeners = nodes.all('network-actor').filter(n => n !== human);
      for (const route of mail) {
        const x = parseFloat(route.style.left);
        const y = parseFloat(route.style.top);
        const west = x < nodes.clientWidth / 2;
        const bank = listeners.filter(n => n.classes.has('west') === west);
        const incoming = route.title.endsWith(' to @Human');
        const endpoint = bank.find(n => route.title === (incoming ? n.title + ' to @Human' : '@Human to ' + n.title));
        assert.ok(endpoint);
        assert.ok(!placed.has(x + ',' + y));
        placed.add(x + ',' + y);
        assert.ok(y < parseFloat(endpoint.style.top) && y > header * 0.75);
        for (const peer of bank) {
          assert.ok(Math.abs(y - parseFloat(peer.style.top)) > parseFloat(peer.style.height) / 2);
        }
        const angle = parseFloat(route.children[0].style.transform.slice('rotate('.length));
        if (endpoint === bank[0]) assert.equal(Math.sign(Math.sin(angle)), incoming ? -1 : 1);
        else assert.equal(Math.sign(Math.cos(angle)), west === incoming ? -1 : 1);
      }
      assert.equal(current().title, 'Worker 2');
    }
  }
});

test('a quiet inbox distinguishes visible routes from missing incoming previews', (t) => {
  const actors = [
    { id: 'h', kind: 'human' },
    { id: 'a', label: 'Worker' },
    { id: 'b', label: 'Review' },
  ];
  const routes = [
    { from: 'a', to: 'h' },
    { from: 'b', to: 'h', bidirectional: true },
    { from: 'a', to: 'b' },
  ];
  const signals = [
    { fromActor: 'h', toActor: 'b' },
    { fromActor: 'a', toActor: 'b' },
  ];
  const root = graph(t, { cito: { actors, routes, signals }, tv: true }, 616, 300);
  const [bar] = root.all('network-human');
  assert.match(bar.title, /2 routes · No inbox previews in the current feed/);
  assert.equal(bar.all('network-branches')[0].textContent, '2 routes');
  assert.equal(bar.all('network-received').length, 0);
  assert.equal(root.all('network-route').length, 3);
});
