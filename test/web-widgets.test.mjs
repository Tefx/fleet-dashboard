import assert from 'node:assert/strict';
import test from 'node:test';
import { personaArchetype } from '../src/core/persona.mjs';
import { bakeSprites, paintHistory, paintSprite, spritePose } from '../web/canvas-widgets.mjs';
import { hasCito, normalizePanelBindings, renderCito, updateCitoAges } from '../web/cito-graph.mjs';
import * as markdown from '../web/markdown-inline.mjs';
import { isCitoUncertain, isUrgentState } from '../web/focus-controller.mjs';

class Element {
  children = [];
  attributes = new Map();
  listeners = new Map();
  scrollTop = 0;
  text = '';
  constructor(tag) { this.tag = tag; }
  get previousSibling() {
    const siblings = this.parentNode.children;
    return siblings[siblings.indexOf(this) - 1];
  }
  get nextElementSibling() {
    const siblings = this.parentNode.children;
    return siblings.slice(siblings.indexOf(this) + 1).find(({ tag }) => tag !== '#text');
  }
  get textContent() { return this.text + this.children.map((node) => node.textContent).join(''); }
  set textContent(text) { this.text = text; this.children.length = 0; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name); }
  getBoundingClientRect() { return { width: 760 }; }
  getComputedTextLength() { return Array.from(this.textContent).reduce((width, char) => width + (char === '界' ? 24 : 13), 0); }
  addEventListener(type, callback) { this.listeners.set(type, callback); }
  click() { this.listeners.get('click')?.(); }
  append(...nodes) {
    for (const node of nodes.flatMap((node) => node.tag === '#fragment' ? node.children : [node])) {
      node.parentNode = this;
      this.children.push(node);
    }
  }
  querySelectorAll(selector) {
    const [, name, attribute] = /^\.(\S+?)(?:\[([^\]]+)\])?$/.exec(selector);
    return descendants(this).filter((node) => hasClass(node, name) && (!attribute || node.getAttribute(attribute) !== undefined));
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0]; }
  focus() { document.activeElement = this; }
}

function descendants(node) {
  return node.children.flatMap((child) => [child, ...descendants(child)]);
}

const hasClass = (node, name) => (node.className ?? node.getAttribute('class') ?? '').split(' ').includes(name);
const withClass = (root, name) => descendants(root).filter((node) => hasClass(node, name));
const peers = (root) => new Map(withClass(root, 'peer').map((dot) => {
  const group = descendants(root).find((node) => node.children.includes(dot));
  return [group.children[0].textContent, [Number(dot.getAttribute('cx')), Number(dot.getAttribute('cy'))]];
}));

function setGlobal(t, key, value) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { value, configurable: true });
  t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key]);
}

function setupDom(t, svgWidth = 760) {
  setGlobal(t, 'document', {
    createElement: (tag) => new Element(tag),
    createTextNode: (text) => Object.assign(new Element('#text'), { textContent: text }),
    createElementNS: (ns, tag) => {
      assert.equal(ns, 'http://www.w3.org/2000/svg');
      return tag === 'svg' ? Object.assign(new Element(tag), { getBoundingClientRect: () => ({ width: svgWidth }) }) : new Element(tag);
    },
    createDocumentFragment: () => new Element('#fragment'),
  });
  return new Element('section');
}

function canvas(width, height) {
  const calls = [];
  const ctx = Object.fromEntries(['beginPath', 'clearRect', 'drawImage', 'fillRect', 'fillText', 'lineTo', 'moveTo', 'scale', 'stroke']
    .map((method) => [method, (...args) => calls.push([method, ...args])]));
  ctx.stroke = () => calls.push(['stroke', ctx.strokeStyle, ctx.lineWidth]);
  return { width, height, clientHeight: height, calls, ctx, getContext: () => ctx,
    getBoundingClientRect: () => ({ width, height }) };
}

const empty = { lifecycle: 'running', db_status: 'ok', rails: { local: [], remote: [] },
  edges: [], summary_lines: [], unread_count: 0 };
const peer = (id) => ({ id, label: id });

test('sprite poses follow display state, preserve legacy state, and give staleness priority', () => {
  for (const [state, pose] of Object.entries({ working: 'working', sub_wait: 'sub_wait', rem_wait: 'sub_wait',
    blocked: 'blocked', error: 'blocked', unattended: 'blocked', done: 'done', idle: 'idle' })) {
    assert.equal(spritePose({ display_state: state, effective_state: 'sleep' }, isUrgentState), pose);
    assert.equal(spritePose({ effective_state: state }, isUrgentState), pose);
  }
  assert.equal(spritePose({ stale: true, display_state: 'error', effective_state: 'error' }, isUrgentState), 'sleep');
  assert.equal(spritePose({ display_state: null, effective_state: 'idle' }, isUrgentState), 'idle');
});

test('sprite frames bake at 20×20 and paint both Hero and roster sizes without smoothing', (t) => {
  setGlobal(t, 'document', { createElement: (tag) => {
    assert.equal(tag, 'canvas');
    return canvas();
  } });
  const image = (pixel) => [pixel + '.'.repeat(19), ...Array(19).fill('.'.repeat(20))];
  const palette = { '.': null, W: '#ffffff', R: '#ff0000' };
  const poses = { working: [image('W'), image('W')], sub_wait: [image('W'), image('R')] };
  const archetypeName = personaArchetype('frontend-engineer');
  const cache = bakeSprites({ width: 20, height: 20, palette, sprites: { [archetypeName]: poses } });
  const archetype = cache.get(archetypeName);
  const waiting = archetype.get('sub_wait')[1];
  assert.deepEqual([waiting.width, waiting.height, waiting.ctx.fillStyle], [20, 20, '#ff0000']);
  assert.deepEqual(waiting.calls, [['fillRect', 0, 0, 1, 1]]);
  const panel = { display_state: 'sub_wait', effective_state: 'working', meta: { persona: 'frontend-engineer' } };
  for (const size of [40, 60, 80, 120]) {
    const target = canvas(size, size);
    paintSprite(target, cache, panel, 3, personaArchetype, isUrgentState);
    assert.equal(target.ctx.imageSmoothingEnabled, false);
    assert.deepEqual(target.calls, [['clearRect', 0, 0, size, size], ['drawImage', waiting, 0, 0, size, size]]);
  }
  const legacy = bakeSprites({ width: 20, height: 20, palette, sprites: { [archetypeName]: { working: poses.working } } });
  const target = canvas(40, 40);
  paintSprite(target, legacy, panel, 1, personaArchetype, isUrgentState);
  assert.deepEqual(target.calls[1], ['drawImage', legacy.get(archetypeName).get('working')[1], 0, 0, 40, 40]);
  paintSprite(target, legacy, null, 0, personaArchetype, isUrgentState);
  assert.deepEqual(target.calls.slice(2), [['clearRect', 0, 0, 40, 40]]);
});

test('15-minute history right-aligns 60 slots, caps DPR at 2, and breaks each trace on gaps', (t) => {
  setGlobal(t, 'window', { devicePixelRatio: 3 });
  setGlobal(t, 'getComputedStyle', () => ({ color: 'white', getPropertyValue: (name) => name }));
  const target = canvas(108, 42); // 59 CSS pixels across the data area.
  paintHistory(target, [{ cpu_pct: 99, mem_pct: 99 }, ...Array(55).fill(null), { cpu_pct: 99, mem_pct: 99 },
    { cpu_pct: 100, mem_pct: 25 }, null, { cpu_pct: null, mem_pct: 50 }, { cpu_pct: 0, mem_pct: 75 }], { inline: false });
  assert.deepEqual([target.width, target.height, target.calls[0]], [216, 84, ['scale', 2, 2]]);
  assert.deepEqual(target.calls.filter(([name]) => name === 'fillText'), [
    ['fillText', '100%', 0, 11], ['fillText', '50%', 0, 21], ['fillText', '0%', 0, 31],
  ]);
  const paths = target.calls.filter(([name]) => name === 'moveTo' || name === 'lineTo').slice(6);
  assert.deepEqual(paths, [
    ['moveTo', 99, 11.2], ['lineTo', 100, 11], ['moveTo', 103, 31],
    ['moveTo', 99, 11.2], ['lineTo', 100, 26], ['moveTo', 102, 21], ['lineTo', 103, 16],
  ]);
});

test('inline host history uses the full width and breaks CPU and RAM paths independently', (t) => {
  setGlobal(t, 'window', { devicePixelRatio: 1 });
  setGlobal(t, 'getComputedStyle', () => ({ color: 'white', getPropertyValue: (name) => name }));
  const start = { cpu_pct: 0, mem_pct: 100 };
  const end = { cpu_pct: 100, mem_pct: 0 };
  const points = Array(60).fill(null);
  points[0] = points[1] = start;
  points[57] = { cpu_pct: Infinity, mem_pct: 50 };
  points[58] = { cpu_pct: 50, mem_pct: NaN };
  points[59] = end;
  for (const [width, height, options] of [[110, 22], [220, 40], [100, 20], [96, 20], [110, 46, { inline: true }]]) {
    const target = canvas(width, height);
    paintHistory(target, points, options);
    assert.equal(target.calls.some(([name]) => name === 'fillText'), false);
    assert.deepEqual(target.calls.filter(([name]) => name === 'stroke'), [
      ['stroke', '--chart-grid', 1], ['stroke', '--chart-grid', 1], ['stroke', '--cpu', 1], ['stroke', '--ram', 1],
    ]);
    const paths = target.calls.filter(([name]) => name === 'moveTo' || name === 'lineTo');
    assert.deepEqual(paths.slice(0, 4), [
      ['moveTo', 0, 0.5], ['lineTo', width - 0.5, 0.5],
      ['moveTo', 0, height - 0.5], ['lineTo', width - 0.5, height - 0.5],
    ]);
    const step = (width - 1) / 59;
    assert.deepEqual(paths.slice(4), [
      ['moveTo', 0.5, height - 0.5], ['lineTo', width - 0.5 - 58 * (width - 1) / 59, height - 0.5],
      ['moveTo', width - 0.5 - step, height / 2], ['lineTo', width - 0.5, 0.5],
      ['moveTo', 0.5, 0.5], ['lineTo', width - 0.5 - 58 * (width - 1) / 59, 0.5],
      ['moveTo', width - 0.5 - 2 * step, height / 2], ['moveTo', width - 0.5, height - 0.5],
    ]);
  }
});

test('Cito visibility follows content (including signal-only models) or stale/degraded status', () => {
  assert.equal(hasCito(undefined), false);
  assert.equal(hasCito(null), false);
  assert.equal(hasCito(empty), false);
  for (const extension of [
    { lifecycle: 'degraded' }, { lifecycle: 'stale' }, { lifecycle: 'offline' },
    { db_status: 'degraded' }, { db_status: 'stale' }, { db_status: 'offline' },
    { rails: { local: [peer('Agent')] } }, { edges: [{ from: 'a', to: 'b' }] },
    { summary_lines: [{ text: 'Legacy' }] }, { signals: [{ text: 'Envelope' }] }, { unread_count: 1 },
  ]) {
    const model = { ...empty, ...extension };
    assert.equal(hasCito(model, isCitoUncertain(model)), true, JSON.stringify(extension));
  }
});

test('empty Cito uses the same uncertainty for admission, rendering, and gallery dim', (t) => {
  const target = setupDom(t);
  for (const [source, db_status, uncertain] of [
    ['sqlite', 'ok', true], ['disabled', 'disabled', false], ['osc_only', 'disabled', false],
  ]) {
    const model = { ...empty, lifecycle: 'unloaded', source, db_status };
    assert.equal(isCitoUncertain(model), uncertain, source);
    assert.equal(hasCito(model, isCitoUncertain(model)), uncertain, source);
    renderCito(target, model, false, false, { citoUncertain: isCitoUncertain(model) });
    assert.equal(target.querySelector('.cito-status')?.textContent, uncertain ? 'STALE' : undefined, source);
    assert.equal(target.querySelector('.topology'), undefined, source);
    assert.equal(target.querySelector('.signal').textContent, 'No recent signals', source);
  }
});

test('Cito preserves spatial order even for legacy rails with crossing routes', (t) => {
  const target = setupDom(t);
  const model = { ...empty, rails: { local: ['A', 'B', 'C'].map(peer), remote: ['X', 'Y'].map(peer) },
    edges: [{ from: 'A', to: 'X' }, { from: 'B', to: 'Y' }, { from: 'X', to: 'C', unread: true }] };
  for (const snapshot of [model, { ...model, signals: [], panel_bindings: {} }]) {
    renderCito(target, snapshot, false, false);
    assert.deepEqual([...peers(target)], [['A', [276, 43]], ['B', [276, 75]], ['C', [276, 107]],
      ['X', [484, 43]], ['Y', [484, 75]]]);
  }
});

test('Cito binding normalization accepts only own keys and preserves valid row order', () => {
  const first = { hub: 'a', listener_id: 'one' };
  const second = { hub: 'b', public_id: 'two' };
  const panel_bindings = Object.assign(Object.create({ inherited: first }), {
    rows: [null, first, [], 'invalid', second, false], single: second, '': first, nil: null,
  });
  const model = { panel_bindings };
  assert.deepEqual(normalizePanelBindings(model, 'rows'), [first, second]);
  assert.deepEqual(normalizePanelBindings(model, 'single'), [second]);
  assert.deepEqual(normalizePanelBindings(model, ''), [first]);
  for (const key of [null, undefined, 'nil', 'inherited', 'constructor', '__proto__', 'missing']) {
    assert.deepEqual(normalizePanelBindings(model, key), []);
  }
  assert.deepEqual(normalizePanelBindings(null, 'rows'), []);
});

test('Cito classifies edges and highlights only the selected hub-scoped routes', (t) => {
  const target = setupDom(t);
  const a = JSON.stringify(['listener', 'first', 'same']);
  const b = JSON.stringify(['listener', 'second', 'same']);
  const key = '["workstation","panel"]';
  const model = { ...empty, rails: { local: [{ id: a, label: 'Alpha' }, { id: b, label: 'Beta' }],
    remote: [peer('Human')] },
  edges: [{ from: a, to: 'Human', unread: true, unread_count: 12, recent: true, bidirectional: true },
    { from: b, to: 'Human', recent: true }, { from: 'Human', to: 'Human' }],
  panel_bindings: { [key]: [{ hub: 'first', listener_id: 'same', public_id: 'public', unread_count: 12 }] } };
  renderCito(target, model, false, false, { selectedPanelKey: key });
  const edges = withClass(target, 'edge');
  const unread = edges.find((edge) => hasClass(edge, 'unread'));
  assert.equal(unread.getAttribute('class'), 'edge unread focused bidirectional');
  assert.deepEqual(withClass(target, 'edge-marker').map((marker) => marker.getAttribute('class')),
    ['edge-marker recent', 'edge-marker quiet', 'edge-marker unread', 'edge-marker unread']);
  assert.equal(withClass(target, 'focused').length, 2);
  assert.equal(withClass(target, 'peer').filter((dot) => hasClass(dot, 'focused')).length, 1);
  const [badge] = withClass(target, 'edge-unread-badge');
  assert.equal(badge.textContent, '●12');
  const [rect, text] = badge.children;
  assert.equal(rect.getAttribute('rx'), '9999');
  assert.equal(text.getAttribute('x'), '380');
  assert.equal(text.getAttribute('y'), '43');
  assert.equal(Number(rect.getAttribute('x')) + Number(rect.getAttribute('width')) / 2, 380);
  assert.equal(withClass(target, 'packet').length, 1);
  renderCito(target, model, false, false);
  assert.equal(withClass(target, 'focused').length, 0);
  renderCito(target, { ...model, panel_bindings: undefined }, false, false, { selectedPanelKey: key });
  assert.equal(withClass(target, 'focused').length, 0);
});

test('Cito uses vertical anchors, width-fitted labels and channel-only connectors', (t) => {
  const target = setupDom(t);
  const wide = '界'.repeat(20);
  renderCito(target, { ...empty, signals: [], panel_bindings: {},
    rails: { local: [{ id: 'a', label: wide }, peer('b')], remote: [peer('x'), peer('y')] }, edges: [
      { from: 'a', to: 'y' }, { from: 'x', to: 'b' }, { from: 'a', to: 'b' }, { from: 'x', to: 'y' },
    ] }, false, false);
  const svg = target.querySelector('.topology');
  assert.equal(svg.getAttribute('viewBox'), '0 0 760 92');
  assert.deepEqual([...peers(target)], [[wide, [276, 43]], ['b', [276, 75]], ['x', [484, 43]], ['y', [484, 75]]]);
  const labels = svg.children.filter((node) => node.tag === 'g').map((node) => node.children.find((n) => n.tag === 'text'));
  assert.equal(labels[0].textContent, '界'.repeat(9) + '…');
  assert.equal(labels[0].getAttribute('textLength'), undefined);
  assert.deepEqual(labels.map((node) => [node.getAttribute('x'), node.getAttribute('text-anchor')]),
    [['266', 'end'], ['266', 'end'], ['494', 'start'], ['494', 'start']]);
  assert.deepEqual(svg.children.filter((node) => node.tag === 'text').map((node) => node.textContent), ['Local', 'Remote / Human']);
  assert.deepEqual(withClass(svg, 'edge').map((node) => node.getAttribute('d')), [
    'M 276 43 C 359.2 43, 400.8 75, 484 75', 'M 484 43 C 400.8 43, 359.2 75, 276 75',
    'M 276 43 C 310 43, 310 75, 276 75', 'M 484 43 C 450 43, 450 75, 484 75',
  ]);
  for (const underlay of withClass(svg, 'edge-underlay')) {
    const edge = svg.children[svg.children.indexOf(underlay) + 1];
    assert.ok(hasClass(edge, 'edge'));
    assert.equal(edge.getAttribute('d'), underlay.getAttribute('d'));
  }
});

test('Cito fits labels and disjoint shared-endpoint badges to the measured channel', (t) => {
  const target = setupDom(t);
  const wide = '界'.repeat(20);
  const model = { ...empty, signals: [], panel_bindings: {},
    rails: { local: [{ id: 'a', label: wide }, peer('b'), peer('c')], remote: [peer('x'), peer('y')] },
    edges: [['a', 'x'], ['a', 'y'], ['b', 'x'], ['c', 'x'], ['a', 'a'], ['b', 'a'], ['x', 'x'], ['y', 'x']]
      .map(([from, to], i) => ({ from, to, unread_count: 10 + i })) };
  for (const [options, expectedWidth, left, right] of [
    [{}, 760, 276, 484], [{ narrow: true }, 380, 136, 244],
    [{ width: 527 }, 527, 191, 336], [{ width: 366 }, 366, 129, 237],
  ]) {
    renderCito(target, model, false, false, options);
    const svg = target.querySelector('.topology');
    const [, , width, height] = svg.getAttribute('viewBox').split(' ').map(Number);
    assert.equal(width, expectedWidth);
    assert.deepEqual(withClass(svg, 'rail').map((rail) => Number(rail.getAttribute('x1'))), [left, right]);
    assert.deepEqual(svg.children.filter((node) => node.tag === 'text').map((text) => Number(text.getAttribute('x'))),
      [left - 10, right + 10]);
    const label = svg.children.find((node) => node.children.some((child) => child.tag === 'title' && child.textContent === wide))
      .children.find((node) => node.tag === 'text');
    assert.equal(Number(label.getAttribute('x')), left - 10);
    assert.ok(label.getComputedTextLength() <= left - 24);
    assert.match(label.textContent, /…$/);
    const badges = withClass(svg, 'edge-unread-badge');
    assert.deepEqual(badges.map((badge) => badge.textContent), model.edges.map(({ unread_count }) => `●${unread_count}`));
    const boxes = badges.map(({ children: [rect] }) => ['x', 'y', 'width', 'height'].map((key) => Number(rect.getAttribute(key))));
    for (const [i, [x, y, w, h]] of boxes.entries()) {
      assert.ok(x >= left && y >= 0 && x + w <= right && y + h <= height);
      for (const [a, b, c, d] of boxes.slice(i + 1)) {
        assert.ok(x + w < a || a + c < x || y + h < b || b + d < y, `badge at ${x},${y} overlaps ${a},${b}`);
      }
    }
  }
});

test('Cito packs four local unread handoffs inside the short landscape dock', (t) => {
  const target = setupDom(t);
  const local = ['a', 'b', 'c', 'd', 'e', 'f'].map(peer);
  const remote = ['u', 'v', 'w', 'x', 'y', 'z'].map(peer);
  renderCito(target, { ...empty, rails: { local, remote }, unread_count: 4,
    edges: [['a', 'b'], ['a', 'c'], ['b', 'c'], ['a', 'd']].map(([from, to]) => ({ from, to, unread: true }))
  }, false, false, { width: 527 });
  const svg = target.querySelector('.topology');
  const height = Number(svg.getAttribute('viewBox').split(' ')[3]);
  assert.ok(height <= 156, `short dock viewBox grew to ${height}px`);
  const boxes = withClass(svg, 'edge-unread-badge').map(({ children: [rect] }) =>
    ['x', 'y', 'width', 'height'].map((key) => Number(rect.getAttribute(key))));
  assert.equal(boxes.length, 4);
  for (const [i, [x, y, w, h]] of boxes.entries()) {
    assert.ok(x >= 191 && x + w <= 336 && y >= 14 && y + h <= 84);
    for (const [a, b, c, d] of boxes.slice(i + 1)) assert.ok(x + w < a || a + c < x || y + h < b || b + d < y);
  }
});

test('Cito measures the 4K dock proportionally and caps the viewBox at 1800', (t) => {
  const target = setupDom(t);
  const model = { ...empty, rails: { local: [peer('Agent')], remote: [peer('Human')] } };
  for (const [measured, expected] of [[899, 899], [1797, 1797], [1800, 1800], [1840, 1800]]) {
    renderCito(target, model, false, false, { tv: true, width: measured });
    const svg = target.querySelector('.topology');
    const [, , width] = svg.getAttribute('viewBox').split(' ').map(Number);
    assert.equal(width, expected);
    if (measured >= 1797) assert.ok(24 * measured / width <= 26);
  }
});

test('192 unread signals fit as twelve readable, non-overlapping route badges in a compact dock', (t) => {
  const target = setupDom(t);
  const local = ['a', 'b', 'c', 'd'].map(peer);
  const remote = ['w', 'x', 'y', 'z'].map(peer);
  const edges = local.flatMap(({ id }) => remote.map(({ id: to }) => ({ from: id, to, unread_count: 16 }))).slice(0, 12);
  const model = { ...empty, rails: { local: [...local, peer('quiet')], remote }, edges, unread_count: 192 };
  for (const width of [366, 527]) {
    renderCito(target, model, false, false, { width, compact: true });
    const svg = target.querySelector('.topology');
    const [, , boxWidth, height] = svg.getAttribute('viewBox').split(' ').map(Number);
    // Account for aspect-ratio preservation at the CSS minimum SVG height.
    assert.ok(13 * Math.min(width / boxWidth, 100 / height) >= 12);
    assert.match(svg.getAttribute('aria-label'), /12 active routes, 12 unread routes shown/);
    const badges = withClass(svg, 'edge-unread-badge');
    assert.deepEqual(badges.map((badge) => badge.textContent), Array(12).fill('●16'));
    const [left, right] = withClass(svg, 'rail').map((rail) => Number(rail.getAttribute('x1')));
    const boxes = badges.map(({ children: [rect] }) => ['x', 'y', 'width', 'height'].map((key) => Number(rect.getAttribute(key))));
    for (const [i, [x, y, w, h]] of boxes.entries()) {
      assert.ok(x >= left && x + w <= right && y >= 14 && y + h <= 84);
      for (const [a, b, c, d] of boxes.slice(i + 1)) assert.ok(x + w < a || a + c < x || y + h < b || b + d < y);
    }
  }
});

test('compact Cito spends side gutters on the scrollbar without shrinking rail headers', (t) => {
  const target = setupDom(t, 512);
  renderCito(target, { ...empty, rails: { local: [peer('Agent')], remote: [peer('Human')] } },
    false, false, { width: 527, compact: true });
  assert.equal(target.querySelector('.topology').getAttribute('viewBox'), '7.5 0 512 36');
});

test('Cito caps the visible graph and pauses packets with dashed strokes', (t) => {
  const target = setupDom(t);
  const model = { ...empty, rails: { local: Array.from({ length: 7 }, (_, i) => peer(`l${i}`)),
    remote: Array.from({ length: 7 }, (_, i) => peer(`r${i}`)) }, edges: [
    { from: 'l6', to: 'r6', recent: true },
    ...Array.from({ length: 18 }, (_, i) => ({ from: `l${i % 6}`, to: `r${(i + Math.floor(i / 6)) % 6}`, recent: true })),
  ] };
  renderCito(target, model, false, false);
  assert.equal(withClass(target, 'peer').length, 12);
  assert.equal(withClass(target, 'edge').length, 12);
  assert.equal(target.querySelector('.topology-overflow').textContent, '[+7 active/unread]');
  assert.equal(withClass(target, 'packet').length, 6);
  assert.equal(descendants(target).filter((node) => node.tag === 'animateMotion').length, 6);
  assert.ok(withClass(target, 'edge').every((edge) => !edge.getAttribute('stroke-dasharray')));
  for (const [data, degraded, reduced, options, stale] of [
    [{}, false, true, {}, false], [{}, false, false, { galleryDim: true }, false],
    [{ db_status: 'stale' }, false, false, {}, true], [{ lifecycle: 'degraded' }, false, false, {}, true],
    [{}, true, false, {}, true],
  ]) {
    const snapshot = { ...model, ...data };
    renderCito(target, snapshot, degraded, reduced, { ...options, citoUncertain: isCitoUncertain(snapshot) });
    assert.equal(withClass(target, 'stale').length, Number(stale));
    assert.equal(withClass(target, 'packet').length, 0);
    assert.equal(target.querySelector('.cito-status')?.textContent, stale ? 'STALE' : undefined);
    const edges = withClass(target, 'edge');
    assert.equal(edges.length, 12);
    assert.ok(edges.every((edge) => edge.getAttribute('stroke-dasharray') === '6 5'));
  }
  renderCito(target, model, false, false);
  assert.equal(withClass(target, 'packet').length, 6);
  const degradedModel = { ...empty, db_status: 'degraded' };
  assert.equal(hasCito(degradedModel), false, 'admission does not infer uncertainty');
  renderCito(target, degradedModel, false, false);
  assert.equal(target.querySelector('.cito-status'), undefined, 'rendering does not infer uncertainty');
  renderCito(target, degradedModel, false, false, { citoUncertain: isCitoUncertain(degradedModel) });
  assert.equal(withClass(target, 'cito-status')[0].textContent, 'STALE');
  assert.equal(withClass(target, 'topology').length, 0);

  renderCito(target, { ...model, edges: [] }, false, false, { width: 564 });
  assert.deepEqual([...peers(target).keys()], ['l0', 'l1', 'l2', 'l3', 'r0', 'r1', 'r2', 'r3']);
  assert.equal(target.querySelector('.topology-overflow').textContent, '[+6 quiet]');
  assert.ok(Number(target.querySelector('.topology').getAttribute('viewBox').split(' ')[3]) <= 156);
});

test('compact Cito keeps a recent route ahead of four quiet bindings in producer order', (t) => {
  const target = setupDom(t);
  const quiet = ['a', 'b', 'c', 'd'];
  const model = { ...empty, rails: { local: ['a', 'b', 'recent', 'c', 'd'].map(peer), remote: [peer('human')] },
    panel_bindings: Object.fromEntries(quiet.map((id) => [id, { listener_id: id }])),
    edges: [{ from: 'recent', to: 'human', recent: true }] };
  renderCito(target, model, false, false, { compact: true });
  assert.deepEqual([...peers(target).keys()], ['a', 'b', 'recent', 'c', 'human']);
  assert.equal(withClass(target, 'edge').length, 1);
  assert.equal(target.querySelector('.topology-overflow').textContent, '[+1 quiet]');
});

test('compact Cito caps both rails and the signal list and offers a focus-preserving Expand button', (t) => {
  const target = setupDom(t);
  const model = { ...empty, unread_count: 2, rails: { local: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(peer),
    remote: ['v', 'w', 'x', 'y', 'z'].map(peer) },
  panel_bindings: { selected: { listener_id: 'f' }, other: { listener_id: 'g' } },
  edges: [{ from: 'e', to: 'x', unread_count: 2 }, { from: 'h', to: 'v', recent: true }, { from: 'd', to: 'z', recent: true }],
  signals: [{ from: 'e', to: 'x', ts: 0, text: 'Delivered' }, { from: 'v', to: 'a', unread: true }], now_ms: 1000 };
  let expansions = 0;
  const options = { compact: true, selectedPanelKey: 'selected', onExpand: () => { expansions++; } };
  renderCito(target, model, false, false, options);
  const header = target.querySelector('.cito-head');
  assert.equal(header.children[0].textContent, '◈ CITO MESH · 13 active · ●2 unread');
  assert.equal(target.querySelector('.topology-overflow').textContent, '[+5 quiet]');
  assert.deepEqual([...peers(target).keys()], ['d', 'e', 'f', 'h', 'v', 'w', 'x', 'z']);
  assert.equal(withClass(target, 'edge').length, 3);
  assert.equal(target.querySelector('.topology').getAttribute('aria-label'),
    'Cito topology: 4 local and 4 remote / human peers; 3 active routes, 1 unread routes shown; 5 quiet peers omitted');
  assert.deepEqual(withClass(target, 'signal').map((line) => line.textContent), ['e ╌●▶ x · Sent · 1s ago · Delivered']);
  const expand = target.querySelector('.cito-expand');
  assert.equal(expand.tag, 'button');
  assert.equal(expand.textContent, 'Expand');
  expand.click();
  expand.focus();
  renderCito(target, model, false, false, options);
  assert.equal(expansions, 1);
  assert.equal(document.activeElement, target.querySelector('.cito-expand'));
  renderCito(target, model, false, false);
  assert.equal(target.querySelector('.cito-expand'), undefined);
  assert.equal(target.querySelector('.topology-overflow').textContent, '[+2 quiet]');
  assert.equal(withClass(target, 'edge').length, 3);
  assert.match(target.querySelector('.topology').getAttribute('aria-label'), /6 local and 5 remote.*3 active routes, 1 unread routes shown/);
});

test('Cito renders two pinned envelopes or up to 30 scrollable lines, then falls back to previews', (t) => {
  const target = setupDom(t);
  const now = Date.UTC(2026, 0, 15, 12);
  const model = { ...empty, now_ms: now,
    rails: { local: [peer('Agent')], remote: [peer('Human')] },
    signals: Array.from({ length: 33 }, (_, i) => ({ from: 'Agent', to: 'Human', from_label: i === 0 ? 'Alice' : '',
      ts: new Date(now - (i + 1) * 60_000).toISOString(), unread: i === 2, acknowledged: i !== 2,
      text: i === 0 ? '<b>Literal signal</b>' : `Signal ${i}` })),
    summary_lines: [{ from: 'Human', to: 'Agent', direction: 'inbound', text: 'Legacy preview' }], unread_count: 1 };
  renderCito(target, model, false, false, { full: true });
  const feed = target.querySelector('.signal-feed');
  assert.equal(feed.tag, 'ul');
  assert.equal(feed, target.querySelector('.cito-signals'));
  assert.equal(feed.tabIndex, 0);
  assert.equal(feed.children.length, 30);
  assert.equal(feed.children[0].textContent, 'Alice ╌●▶ Human · Ack · 1m ago · <b>Literal signal</b>');
  assert.equal(feed.children[0].title, feed.children[0].textContent);
  assert.equal(feed.children[29].textContent, 'Agent ╌●▶ Human · Ack · 30m ago · Signal 29');
  feed.focus();
  feed.scrollTop = 140;
  renderCito(target, model, false, false, { full: true });
  assert.equal(target.querySelector('.signal-feed').scrollTop, 140);
  assert.equal(document.activeElement, target.querySelector('.signal-feed'));

  for (const options of [{}, { tv: true }, { tv: false, full: false }]) {
    renderCito(target, model, false, false, options);
    assert.equal(target.querySelector('.signal-feed'), undefined);
    assert.deepEqual(withClass(target, 'signal').map((line) => line.textContent), [
      'Alice ╌●▶ Human · Ack · 1m ago · <b>Literal signal</b>', 'Agent ╌●▶ Human · Unread · 3m ago · Signal 2',
    ]);
  }
  renderCito(target, model, false, false, { tv: false });
  assert.equal(withClass(target, 'signal').length, 30, 'legacy standalone tab');

  const { signals, ...legacy } = model;
  renderCito(target, legacy, false, false);
  assert.deepEqual(withClass(target, 'signal').map((line) => line.textContent), ['1 unread · Incoming · Human → Agent · Legacy preview']);
  renderCito(target, { ...model, signals: [] }, false, false);
  assert.deepEqual(withClass(target, 'signal').map((line) => line.textContent), ['1 unread']);
});

test('Cito projects envelope and legacy previews as inert inline Markdown with plain titles', (t) => {
  const target = setupDom(t);
  const preview = '## **Ready `build`** [docs](https://example.com) <b>literal</b>';
  const rich = { ...empty, now_ms: 1000, signals: [{ from_label: '*agent*', ts: 0, text: preview }] };
  const legacy = { ...empty, summary_lines: [{ direction: 'inbound', text: preview }] };
  for (const [model, prefix] of [[rich, '*agent* ╌●▶ Unattributed · Sent · 1s ago'], [legacy, 'Incoming']]) {
    renderCito(target, model, false, false, { markdown });
    const line = target.querySelector('.signal');
    assert.equal(line.title, `${prefix} · Ready build docs <b>literal</b>`);
    assert.equal(line.textContent, line.title);
    assert.deepEqual(withClass(line, 'peer-handle').map((node) => node.textContent), model === rich ? ['*agent*', 'Unattributed'] : []);
    const strong = descendants(line).find(({ tag }) => tag === 'strong');
    assert.equal(strong.textContent, 'Ready build');
    assert.equal(strong.children.find(({ tag }) => tag === 'code').className, 'md-code');
    assert.ok(!descendants(line).some(({ tag }) => ['b', 'a', 'em'].includes(tag)));
  }
  renderCito(target, legacy, false, false);
  const literal = target.querySelector('.signal');
  assert.equal(literal.textContent, `Incoming · ${preview}`);
  assert.equal(literal.title, literal.textContent);
  assert.ok(!descendants(literal).some(({ tag }) => ['b', 'a', 'code', 'strong'].includes(tag)));
});

test('Cito age ticks keep the SVG, animateMotion, feed focus and preview nodes intact', (t) => {
  const target = setupDom(t);
  renderCito(target, { ...empty, now_ms: 59000, rails: { local: [peer('Agent')], remote: [peer('Human')] },
    edges: [{ from: 'Agent', to: 'Human', recent: true }],
    signals: [{ ts: 0, text: '**Ready**' }, { ts: null, text: 'No timestamp' }],
  }, false, false, { full: true, markdown });
  const svg = target.querySelector('.topology');
  const motion = target.querySelector('.packet').children[0];
  assert.equal(motion.tag, 'animateMotion');
  const feed = target.querySelector('.signal-feed');
  feed.focus();
  feed.scrollTop = 30;
  const line = feed.children[0];
  const age = line.querySelector('.cito-age');
  const strong = descendants(line).find(({ tag }) => tag === 'strong');
  assert.equal(age.textContent, '59s ago');
  updateCitoAges(target, 60000);
  assert.equal(age.textContent, '1m ago');
  assert.match(line.title, /1m ago · Ready$/);
  assert.match(feed.children[1].title, /Age unknown/);
  assert.equal(target.querySelector('.topology'), svg);
  assert.equal(target.querySelector('.packet').children[0], motion);
  assert.equal(target.querySelector('.signal-feed'), feed);
  assert.equal(feed.children[0], line);
  assert.ok(descendants(line).includes(strong));
  assert.equal(document.activeElement, feed);
  assert.equal(feed.scrollTop, 30);
});
