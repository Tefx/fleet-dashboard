import assert from 'node:assert/strict';
import test from 'node:test';
import { personaArchetype } from '../src/core/persona.mjs';
import { bakeSprites, paintHistory, paintSprite, spritePose } from '../web/canvas-widgets.mjs';
import { hasCito, renderCito } from '../web/cito-graph.mjs';
import { isUrgentState } from '../web/focus-controller.mjs';

class Element {
  children = [];
  attributes = new Map();
  style = {};
  scrollTop = 0;
  text = '';
  constructor(tag) { this.tag = tag; }
  get textContent() { return this.text + this.children.map((node) => node.textContent).join(''); }
  set textContent(text) { this.text = text; this.children.length = 0; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name); }
  getComputedTextLength() { return this.textContent.length * 13; }
  append(...nodes) { this.children.push(...nodes.flatMap((node) => node.tag === '#fragment' ? node.children : [node])); }
  querySelector(selector) { return descendants(this).find((node) => hasClass(node, selector.slice(1))); }
  focus() { document.activeElement = this; }
}

function descendants(node) {
  return node.children.flatMap((child) => [child, ...descendants(child)]);
}

const hasClass = (node, name) => (node.className ?? node.getAttribute('class') ?? '').split(' ').includes(name);
const withClass = (root, name) => descendants(root).filter((node) => hasClass(node, name));
const peers = (root) => new Map(withClass(root, 'peer').map((dot) => {
  const group = descendants(root).find((node) => node.children.includes(dot));
  return [group.children[0].textContent, Number(dot.getAttribute('cx'))];
}));

function setGlobal(t, key, value) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { value, configurable: true });
  t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key]);
}

function setupDom(t) {
  setGlobal(t, 'document', {
    createElement: (tag) => new Element(tag),
    createElementNS: (ns, tag) => {
      assert.equal(ns, 'http://www.w3.org/2000/svg');
      return new Element(tag);
    },
    createDocumentFragment: () => new Element('#fragment'),
  });
  return new Element('section');
}

function canvas(width, height) {
  const calls = [];
  const ctx = Object.fromEntries(['beginPath', 'clearRect', 'drawImage', 'fillRect', 'fillText', 'lineTo', 'moveTo', 'scale', 'stroke']
    .map((method) => [method, (...args) => calls.push([method, ...args])]));
  return { width, height, calls, ctx, getContext: () => ctx, getBoundingClientRect: () => ({ width, height }) };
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
  paintHistory(target, [...Array(56).fill(null), { cpu_pct: 99, mem_pct: 99 },
    { cpu_pct: 100, mem_pct: 25 }, null, { cpu_pct: null, mem_pct: 50 }, { cpu_pct: 0, mem_pct: 75 }]);
  assert.deepEqual([target.width, target.height, target.calls[0]], [216, 84, ['scale', 2, 2]]);
  const paths = target.calls.filter(([name]) => name === 'moveTo' || name === 'lineTo').slice(4);
  assert.deepEqual(paths, [
    ['moveTo', 99, 11.2], ['lineTo', 100, 11], ['moveTo', 103, 31],
    ['moveTo', 99, 11.2], ['lineTo', 100, 26], ['moveTo', 102, 21], ['lineTo', 103, 16],
  ]);
});

test('Cito visibility follows content (including signal-only models) or stale/degraded status', () => {
  assert.equal(hasCito(undefined), false);
  assert.equal(hasCito(null), false);
  assert.equal(hasCito(empty), false);
  for (const extension of [
    { lifecycle: 'degraded' }, { lifecycle: 'stale' }, { db_status: 'degraded' }, { db_status: 'stale' },
    { rails: { local: [peer('Agent')] } }, { edges: [{ from: 'a', to: 'b' }] },
    { summary_lines: [{ text: 'Legacy' }] }, { signals: [{ text: 'Envelope' }] }, { unread_count: 1 },
  ]) assert.equal(hasCito({ ...empty, ...extension }), true, JSON.stringify(extension));
});

test('legacy rails use unread-weighted barycenters; rich pre-ordered rails keep producer order', (t) => {
  const target = setupDom(t);
  const model = { ...empty, rails: { local: ['A', 'B', 'C'].map(peer), remote: ['X', 'Y'].map(peer) },
    edges: [{ from: 'A', to: 'X' }, { from: 'B', to: 'Y' }, { from: 'X', to: 'C', unread: true }] };
  renderCito(target, model, false, false);
  const positions = peers(target);
  // Unread X→C breaks the equal-vote tie and places X after Y. The
  // opposite sweep must align B→Y to the left of both routes to X.
  assert.ok(positions.get('Y') < positions.get('X'));
  assert.ok(positions.get('B') < Math.min(positions.get('A'), positions.get('C')));
  assert.deepEqual(model.rails.remote.map(({ id }) => id), ['X', 'Y']);
  renderCito(target, { ...model, signals: [], panel_bindings: {} }, false, false);
  assert.deepEqual([...peers(target)].slice(-2), [['X', 112], ['Y', 233]]);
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
  assert.equal(unread.style.strokeWidth, '4');
  assert.match(unread.style.stroke, /--ram/);
  assert.match(edges.find((edge) => hasClass(edge, 'recent')).style.stroke, /--cpu/);
  assert.match(edges.find((edge) => hasClass(edge, 'quiet')).style.stroke, /--muted/);
  assert.equal(withClass(target, 'focused').length, 1);
  assert.equal(withClass(target, 'edge-marker').length, 4);
  assert.deepEqual(withClass(target, 'edge-unread-badge').map((badge) => badge.textContent), ['12']);
  assert.equal(withClass(target, 'packet').length, 1);
  renderCito(target, model, false, false);
  assert.equal(withClass(target, 'focused').length, 0);
  renderCito(target, { ...model, panel_bindings: undefined }, false, false, { selectedPanelKey: key });
  assert.equal(withClass(target, 'focused').length, 0);
});

test('Cito caps the visible graph and suppresses particles on reduced motion or stale/degraded data', (t) => {
  const target = setupDom(t);
  const model = { ...empty, rails: { local: Array.from({ length: 7 }, (_, i) => peer(`l${i}`)),
    remote: Array.from({ length: 7 }, (_, i) => peer(`r${i}`)) }, edges: [
    { from: 'l6', to: 'r6', recent: true },
    ...Array.from({ length: 18 }, (_, i) => ({ from: `l${i % 6}`, to: `r${(i + Math.floor(i / 6)) % 6}`, recent: true })),
  ] };
  renderCito(target, model, false, false);
  assert.equal(withClass(target, 'peer').length, 12);
  assert.equal(withClass(target, 'edge').length, 12);
  assert.equal(withClass(target, 'packet').length, 6);
  renderCito(target, model, false, true);
  assert.equal(withClass(target, 'packet').length, 0);
  assert.equal(withClass(target, 'stale').length, 0);
  for (const [data, degraded] of [[{ db_status: 'stale' }, false], [{ lifecycle: 'degraded' }, false], [{}, true]]) {
    renderCito(target, { ...model, ...data }, degraded, false);
    assert.equal(withClass(target, 'stale').length, 1);
    assert.equal(withClass(target, 'packet').length, 0);
    assert.equal(withClass(target, 'cito-status')[0].textContent, 'STALE');
    assert.equal(withClass(target, 'edge').length, 12);
  }
  renderCito(target, { ...empty, db_status: 'degraded' }, false, false);
  assert.equal(withClass(target, 'cito-status')[0].textContent, 'STALE');
  assert.equal(withClass(target, 'topology').length, 0);
});

test('Cito renders up to 30 scrollable envelopes or two pinned TV lines, then falls back to previews', (t) => {
  const target = setupDom(t);
  const now = Date.UTC(2026, 0, 15, 12);
  const model = { ...empty, now_ms: now,
    rails: { local: [peer('Agent')], remote: [peer('Human')] },
    signals: Array.from({ length: 33 }, (_, i) => ({ from: 'Agent', to: 'Human', from_label: i === 0 ? 'Alice' : '',
      ts: new Date(now - (i + 1) * 60_000).toISOString(), unread: i === 2, acknowledged: i !== 2,
      text: i === 0 ? '<b>Literal signal</b>' : `Signal ${i}` })),
    summary_lines: [{ from: 'Human', to: 'Agent', direction: 'inbound', text: 'Legacy preview' }], unread_count: 1 };
  renderCito(target, model, false, false);
  const feed = target.querySelector('.signal-feed');
  assert.equal(feed.style.overflowY, 'auto');
  assert.equal(feed.tabIndex, 0);
  assert.equal(feed.children.length, 30);
  assert.equal(feed.children[0].textContent, 'Alice → Human · Ack · 1m ago · <b>Literal signal</b>');
  assert.equal(feed.children[29].textContent, 'Agent → Human · Ack · 30m ago · Signal 29');
  feed.focus();
  feed.scrollTop = 140;
  renderCito(target, model, false, false);
  assert.equal(target.querySelector('.signal-feed').scrollTop, 140);
  assert.equal(document.activeElement, target.querySelector('.signal-feed'));

  renderCito(target, model, false, false, { tv: true });
  assert.equal(target.querySelector('.signal-feed'), undefined);
  assert.deepEqual(withClass(target, 'signal').map((line) => line.textContent), [
    'Alice → Human · Ack · 1m ago · <b>Literal signal</b>', 'Agent → Human · Unread · 3m ago · Signal 2',
  ]);
  target.closest = (selector) => selector === '.tv' ? target : null;
  renderCito(target, model, false, false);
  assert.equal(withClass(target, 'signal').length, 2, 'legacy four-argument TV call');
  renderCito(target, model, false, false, { tv: false });
  assert.equal(withClass(target, 'signal').length, 30, 'explicit mode overrides the legacy inference');

  const { signals, ...legacy } = model;
  renderCito(target, legacy, false, false);
  assert.deepEqual(withClass(target, 'signal').map((line) => line.textContent), ['1 unread · Incoming · Human → Agent · Legacy preview']);
  renderCito(target, { ...model, signals: [] }, false, false);
  assert.deepEqual(withClass(target, 'signal').map((line) => line.textContent), ['1 unread']);
});
