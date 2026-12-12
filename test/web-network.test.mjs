import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCitoModel } from '../src/core/cito-model.mjs';
import { createNetwork } from '../web/network.mjs';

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
    global.document = { createElement: (tag) => new Element(tag), createElementNS: (_, tag) => new Element(tag) };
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
    [632, 195, false],
    [640, 360, false],
    [710, 342, true],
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
    if (tv) assert.ok(parseFloat(field.style['--network-font']) >= (w === 710 ? 17 : 34));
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
    b.all('network-edge').map((e) => e.attrs.d)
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
    root.all('network-route').some((n) => n.title === 'Atlas · one and Atlas · two in both directions, 2 unread')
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
