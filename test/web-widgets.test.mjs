import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCitoModel } from '../src/core/cito-model.mjs';
import { createCitoProjection } from '../src/collectors/cito-collector.mjs';
import { personaArchetype } from '../src/core/persona.mjs';
import { bakeSprites, paintCompanionStrip, paintHistory, paintHostRack, paintSeismograph, paintSprite,
  spriteDataUrl, spritePose } from '../web/canvas-widgets.mjs';
import { createStatusIcon } from '../web/icons.mjs';
import { hasCito, normalizePanelBindings, renderCito, resolveCitoActors, updateCitoAges } from '../web/cito-graph.mjs';
import * as markdown from '../web/markdown-inline.mjs';
import { isCitoUncertain, isUrgentState } from '../web/focus-controller.mjs';
import { curateIntent } from '../web/workbench.mjs';

test('Task Intent retains the final sentence and removes numbered wrapper boilerplate', () => {
  const wrapper = 'Load and execute the `release-check` skill for: ';
  for (const punctuation of ['。', '！', '？']) {
    for (const space of ['', ' ']) {
      const text = `检查发布${punctuation}`;
      assert.deepEqual(curateIntent(`${wrapper}${text}${space}1. Load the local playbook.`), { tag: 'release-check', text });
    }
  }
  for (const punctuation of ['.', '!', '?']) {
    const text = `Check the release${punctuation}`;
    assert.deepEqual(curateIntent(`${wrapper}${text} 1) Load the local playbook.`), { tag: 'release-check', text });
  }
  assert.deepEqual(curateIntent(`${wrapper}Check the release\n1. Load the local playbook.`),
    { tag: 'release-check', text: 'Check the release' });
  assert.deepEqual(curateIntent('检查发布。1. Keep this unwrapped instruction.'),
    { tag: '', text: '检查发布。1. Keep this unwrapped instruction.' });
});

class Element {
  children = [];
  attributes = new Map();
  listeners = new Map();
  text = '';
  constructor(tag) { this.tag = tag; }
  get isConnected() { return this.tag === 'body' || Boolean(this.parentNode?.isConnected); }
  get textContent() { return this.text + this.children.map((node) => node.textContent).join(''); }
  set textContent(text) { this.text = text; for (const node of [...this.children]) node.remove(); }
  set innerHTML(value) { assert.fail(`Unexpected HTML insertion: ${value}`); }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name); }
  removeAttribute(name) { this.attributes.delete(name); }
  getBoundingClientRect() { return { width: 0, height: 0 }; }
  getComputedTextLength() { return Array.from(this.textContent).reduce((width, char) => width + (char === '界' ? 24 : 8), 0); }
  addEventListener(type, callback) { this.listeners.set(type, callback); }
  click() { this.listeners.get('click')?.(); }
  remove() {
    if (!this.parentNode) return;
    const { children } = this.parentNode;
    children.splice(children.indexOf(this), 1);
    this.parentNode = undefined;
  }
  insertBefore(node, before = null) {
    node.remove();
    const i = before === null ? this.children.length : this.children.indexOf(before);
    assert.ok(i >= 0, 'reference node is a child');
    node.parentNode = this;
    this.children.splice(i, 0, node);
  }
  append(...nodes) {
    for (const node of nodes.flatMap((node) => node.tag === '#fragment' ? [...node.children] : [node])) this.insertBefore(node);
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
const actorPositions = (root) => Object.fromEntries(withClass(root, 'cito-actor').map((actor) => [
  actor.querySelector('.cito-actor-name').textContent, actor.getAttribute('transform'),
]));

function setGlobal(t, key, value) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { value, configurable: true });
  t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key]);
}

function setupDom(t, { width = 760, height = 320, heading = 28, ledger = 42 } = {}) {
  const body = new Element('body');
  const documentEvents = new Map();
  setGlobal(t, 'document', {
    hidden: false,
    addEventListener: (type, callback) => documentEvents.set(type, callback),
    removeEventListener: (type) => documentEvents.delete(type),
    dispatchEvent: ({ type }) => documentEvents.get(type)?.(),
    createElement: (tag) => Object.assign(new Element(tag), {
      getBoundingClientRect: () => ({ width, height: tag === 'ul' ? ledger : tag === 'div' ? heading : 0 }),
    }),
    createTextNode: (text) => Object.assign(new Element('#text'), { textContent: text }),
    createElementNS: (ns, tag) => {
      assert.equal(ns, 'http://www.w3.org/2000/svg');
      return new Element(tag);
    },
    createDocumentFragment: () => new Element('#fragment'),
  });
  const target = Object.assign(new Element('section'), { clientWidth: width, clientHeight: height });
  body.append(target);
  return target;
}

function canvas(width, height) {
  const calls = [];
  const ctx = Object.fromEntries(['beginPath', 'clearRect', 'drawImage', 'fillRect', 'fillText', 'lineTo', 'moveTo', 'scale', 'setLineDash', 'stroke']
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
  assert.equal(spritePose({ display_state: 'idle' }, isUrgentState, { standby: true }), 'sleep');
});

test('new and upgraded icons are namespace-built monochrome symbols; routes use a 12×8 solid arrow', (t) => {
  setupDom(t);
  const shapes = new Set();
  for (const kind of ['subagents', 'rem_wait', 'unread', 'cache', 'git', 'think', 'stale', 'arrow_right']) {
    const wrapper = createStatusIcon(kind, 'vital');
    const [svg] = wrapper.children;
    const [path] = svg.children;
    const route = kind === 'arrow_right';
    assert.equal(wrapper.className, 'ico vital');
    assert.equal(svg.tag, 'svg');
    assert.equal(svg.getAttribute('aria-hidden'), 'true');
    assert.equal(svg.getAttribute('focusable'), 'false');
    assert.deepEqual(['viewBox', 'width', 'height'].map((attr) => svg.getAttribute(attr)),
      route ? ['0 0 12 8', '12', '8'] : ['0 0 16 16', '16', '16']);
    assert.equal(svg.getAttribute(route ? 'fill' : 'stroke'), 'currentColor');
    assert.equal(path.tag, 'path');
    assert.match(path.getAttribute('d'), /^M/);
    shapes.add(path.getAttribute('d'));
    if (kind === 'subagents') assert.match(path.getAttribute('d'), /v3m-4.5 4v-4h9v4/);
    if (kind === 'rem_wait') assert.match(path.getAttribute('d'), /M6 1h4 M8 1v2.5/);
    if (kind === 'unread') assert.match(path.getAttribute('d'), /M8\.65 8a\.65 \.65 .*Z$/);
  }
  assert.equal(shapes.size, 8);
  for (const [alias, canonical] of [['unread_count', 'unread'], ['reminders', 'rem_wait']]) {
    const shapesFor = (kind) => createStatusIcon(kind).children[0].children.map(({ tag, attributes }) => [tag, attributes]);
    assert.deepEqual(shapesFor(alias), shapesFor(canonical));
  }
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
  assert.equal(legacy.human, undefined);
  assert.equal(legacy.companions, undefined);
  const target = canvas(40, 40);
  paintSprite(target, legacy, panel, 1, personaArchetype, isUrgentState);
  assert.deepEqual(target.calls[1], ['drawImage', legacy.get(archetypeName).get('working')[1], 0, 0, 40, 40]);
  paintSprite(target, legacy, null, 0, personaArchetype, isUrgentState);
  assert.deepEqual(target.calls.slice(2), [['clearRect', 0, 0, 40, 40]]);
});

function livingSprites(t) {
  let encoded = 0;
  setGlobal(t, 'document', { createElement: () => Object.assign(canvas(), {
    toDataURL(type) {
      assert.equal(type, 'image/png');
      return `data:image/png;base64,${++encoded}`;
    },
  }) });
  const grid = (size, first, last) => [first + '.'.repeat(size - 1), ...Array(size - 2).fill('.'.repeat(size)),
    '.'.repeat(size - 1) + last];
  const frames = (size) => [grid(size, 'W', '.'), grid(size, '.', 'R')];
  const archetype = personaArchetype('frontend-engineer');
  return bakeSprites({ width: 20, height: 20, palette: { W: 'white', R: 'red' },
    sprites: { [archetype]: { working: frames(20), sub_wait: frames(20), sleep: frames(20) } }, human: frames(20),
    companions: { width: 8, height: 8, sprites: { [archetype]: frames(8) } } });
}

test('human and companion frames bake independently and only requested frames are encoded once', (t) => {
  const cache = livingSprites(t);
  const [first, second] = cache.human;
  const [chibi, blink] = cache.companions.get(personaArchetype('frontend-engineer'));
  for (const [sprite, size, x, color] of [[first, 20, 0, 'white'], [second, 20, 19, 'red'],
    [chibi, 8, 0, 'white'], [blink, 8, 7, 'red']]) {
    assert.deepEqual([sprite.width, sprite.height, sprite.ctx.fillStyle], [size, size, color]);
    assert.deepEqual(sprite.calls, [['fillRect', x, x, 1, 1]]);
  }
  assert.equal(spriteDataUrl(undefined), undefined);
  assert.equal(spriteDataUrl(blink), 'data:image/png;base64,1');
  assert.equal(spriteDataUrl(blink), 'data:image/png;base64,1');
  assert.equal(spriteDataUrl(first), 'data:image/png;base64,2');
  const target = canvas(20, 20);
  const panel = { display_state: 'idle', meta: { persona: 'frontend-engineer' } };
  paintSprite(target, cache, panel, 1, personaArchetype, isUrgentState, { standby: true });
  assert.deepEqual(target.calls[1], ['drawImage', cache.get(personaArchetype(panel.meta.persona)).get('sleep')[1],
    0, 0, 20, 20]);
});

function pixelCanvas(t, width, height) {
  setGlobal(t, 'getComputedStyle', () => ({ color: 'text', getPropertyValue: (prop) => prop }));
  const target = canvas(width, height);
  target.ctx.fillRect = (...coords) => target.calls.push([target.ctx.fillStyle, ...coords]);
  return target;
}

test('companion strip staggers observed frames, marks unobserved slots and counts undisplayed children', (t) => {
  const cache = livingSprites(t);
  const target = pixelCanvas(t, 120, 16);
  const subagents = Array.from({ length: 2 }, () => ({ persona: 'frontend-engineer' }));
  const [first, second] = cache.companions.get(personaArchetype(subagents[0].persona));
  paintCompanionStrip(target, { cache, subagents, total: 4, frame: 1, personaArchetype });
  assert.equal(target.ctx.imageSmoothingEnabled, false);
  assert.deepEqual(target.calls, [['clearRect', 0, 0, 120, 16], ['drawImage', second, 0, 0, 16, 16],
    ['drawImage', first, 18, 0, 16, 16], ['--cpu', 42, 6, 4, 4], ['--cpu', 60, 6, 4, 4]]);
  target.calls.length = 0;
  paintCompanionStrip(target, { cache, subagents, total: 8, scale: 1, personaArchetype });
  assert.deepEqual(target.calls.slice(1), [['drawImage', first, 0, 0, 8, 8], ['drawImage', second, 9, 0, 8, 8],
    ['--cpu', 21, 3, 2, 2], ['fillText', '+5', 27, 0, 93]]);
  target.calls.length = 0;
  paintCompanionStrip(target, { subagents, total: 1 });
  assert.deepEqual(target.calls.slice(1), [['--muted', 6, 6, 4, 4], ['--muted', 24, 6, 4, 4]]);
  target.calls.length = 0;
  paintCompanionStrip(target);
  assert.deepEqual(target.calls, [['clearRect', 0, 0, 120, 16]]);
});

test('host rack paints integer LED levels and never shows stale metrics as fresh eco/offline readings', (t) => {
  const target = pixelCanvas(t, 24, 36);
  const sys = { cpu_pct: 26, mem_pct: 100 };
  paintHostRack(target, { sys });
  assert.equal(target.ctx.imageSmoothingEnabled, false);
  assert.deepEqual(target.calls.slice(1), [['--cpu', 3, 27, 6, 3], ['--cpu', 3, 21, 6, 3],
    ['--chart-grid', 3, 15, 6, 3], ['--chart-grid', 3, 9, 6, 3],
    ['--ram', 15, 27, 6, 3], ['--ram', 15, 21, 6, 3], ['--ram', 15, 15, 6, 3], ['--ram', 15, 9, 6, 3]]);
  target.calls.length = 0;
  paintHostRack(target, { sys: { cpu_pct: 0, mem_pct: null } });
  assert.deepEqual(target.calls.slice(1), [27, 21, 15, 9].map((y) => ['--chart-grid', 3, y, 6, 3]));
  target.calls.length = 0;
  for (const [frame, ink] of [[undefined, '--good'], [0, '--good'], [1, '--chart-grid']]) {
    target.calls.length = 0;
    paintHostRack(target, { sys, eco: true }, { frame });
    assert.deepEqual(target.calls.slice(1), [[ink, 12, 27, 3, 3]]);
  }
  target.calls.length = 0;
  paintHostRack(target, { sys, eco: true, reachable: false });
  const cross = target.calls.slice(1);
  assert.equal(cross.length, 8);
  assert.deepEqual(cross[0], ['--muted', 6, 12, 3, 3]);
  assert.ok(cross.every(([color, ...pixels]) => color === '--muted' && pixels.every((n) => n % 3 === 0)));
  target.calls.length = 0;
  paintHostRack(target, { sys, load_level: 'nominal' }, { level: 'stale' });
  assert.deepEqual(target.calls.slice(1), [['--warning', 3, 15, 6, 3], ['--warning', 15, 15, 6, 3]]);
});

test('Seismograph bins snapshot time, preserves coverage gaps and blinks only its write cursor', (t) => {
  const target = pixelCanvas(t, 9, 16);
  const options = { snapshot: { generated_at_ms: 5000 }, windowMs: 4000, coveredSinceMs: 2000,
    gaps: [[3000, 4000]] };
  const events = [{ ts: 999, kind: 'blocked' }, { ts: 2800, kind: 'blocked' }, { ts: 2200, to: 'working' },
    { ts: 5000, kind: 'finished' }, { ts: 5001, to: 'error' }];
  paintSeismograph(target, events, options);
  assert.equal(target.ctx.imageSmoothingEnabled, false);
  const track = [['--chart-grid', 0, 14, 2, 2], ['--meter-track', 2, 14, 2, 2],
    ['--chart-grid', 4, 14, 2, 2], ['--meter-track', 6, 14, 2, 2]];
  const expected = [['clearRect', 0, 0, 9, 16], ...track, ['--danger', 2, 2, 2, 10], ['--good', 6, 6, 2, 6]];
  assert.deepEqual(target.calls, [...expected, ['--accent', 6, 0, 2, 2]]);
  target.calls.length = 0;
  paintSeismograph(target, events, { ...options, frame: 1 });
  assert.deepEqual(target.calls, expected);
  target.calls.length = 0;
  paintSeismograph(target, events, { ...options, generatedAtMs: 6000, frame: 1 });
  assert.deepEqual(target.calls.slice(5), [['--danger', 0, 2, 2, 10], ['--danger', 6, 2, 2, 10]]);
  target.calls.length = 0;
  paintSeismograph(target, [], { ...options, frame: 1 });
  assert.deepEqual(target.calls.slice(1), track);
  const hatched = [['--chart-grid', 0, 14, 2, 2], ['--chart-grid', 2, 12, 2, 2],
    ['--chart-grid', 4, 14, 2, 2], ['--chart-grid', 6, 12, 2, 2]];
  for (const [rows, view] of [[events, { ...options, snapshot: { ...options.snapshot, omitted_sections: ['events'] } }],
    [[], { ...options, coveredSinceMs: undefined, frame: 1 }], [events, {}]]) {
    target.calls.length = 0;
    paintSeismograph(target, rows, view);
    assert.deepEqual(target.calls.slice(1), hatched);
  }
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
  assert.deepEqual(target.calls.filter(([name]) => name === 'setLineDash'), [['setLineDash', []], ['setLineDash', [2, 2]]]);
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

test('coincident isolated history samples use separate device-aligned marks without bridging gaps', (t) => {
  setGlobal(t, 'window', { devicePixelRatio: 1 });
  setGlobal(t, 'getComputedStyle', () => ({ color: 'white', getPropertyValue: (name) => name }));
  const target = canvas(110, 22);
  paintHistory(target, [null, { cpu_pct: 50, mem_pct: 50 }, null]);
  const [cpu, ram] = target.calls.filter(([name]) => name === 'fillRect');
  assert.deepEqual(cpu, ['fillRect', 107, 11, 1, 1]);
  assert.deepEqual(ram, ['fillRect', 106, 11, 1, 1]);
  assert.equal(target.calls.filter(([name]) => name === 'lineTo').length, 2, 'only the grid lines may cross gaps');
});

test('Cito visibility follows content (including signal-only models) or stale/degraded status', () => {
  assert.equal(hasCito(undefined), false);
  assert.equal(hasCito(null), false);
  assert.equal(hasCito(empty), false);
  const canonical = { ...empty, actors: [], routes: [], signals: [], standby_count: 3, omitted_active_routes: 4,
    topology_counts: { standby_count: 0, omitted_active_routes: 0 } };
  assert.equal(hasCito(canonical), false, 'canonical zero overrides legacy raw counts');
  for (const count of ['standby_count', 'omitted_active_routes']) {
    assert.equal(hasCito({ ...canonical, standby_count: 0, omitted_active_routes: 0,
      topology_counts: { ...canonical.topology_counts, [count]: 1 } }), true, count);
  }
  for (const extension of [
    { lifecycle: 'degraded' }, { lifecycle: 'stale' }, { lifecycle: 'offline' },
    { db_status: 'degraded' }, { db_status: 'stale' }, { db_status: 'offline' },
    { actors: [{ id: 'actor' }] }, { routes: [{ from: 'a', to: 'b' }] },
    { signals: [{ text: 'Envelope' }] }, { unread_count: 1 },
  ]) {
    const model = { ...empty, ...extension };
    assert.equal(hasCito(model, isCitoUncertain(model)), true, JSON.stringify(extension));
  }
});

test('Cito distinguishes unavailable unread counts from verified empty data', (t) => {
  const target = setupDom(t);
  const draw = (unreadCount) => {
    const model = buildCitoModel({ lifecycle: 'running', unreadCount });
    renderCito(target, model, false, true, { compact: true });
    return [hasCito(model), target.querySelector('.cito-title').textContent, target.querySelector('.signal').textContent];
  };
  assert.deepEqual(draw(null), [true, '◈ CITO MESH · 0 actors · — unread', 'Cito data unavailable']);
  assert.deepEqual(draw(0), [false, '◈ CITO MESH · 0 actors · 0 unread', 'No recent signals']);
});

test('empty Cito uses the same uncertainty for admission, rendering, and gallery dim', (t) => {
  const target = setupDom(t);
  for (const [source, db_status, uncertain] of [
    ['sqlite', 'ok', true], ['disabled', 'disabled', false], ['osc_only', 'disabled', false],
  ]) {
    const model = buildCitoModel({ lifecycle: 'unloaded', source, db_status });
    assert.equal(isCitoUncertain(model), uncertain, source);
    assert.equal(hasCito(model, isCitoUncertain(model)), uncertain, source);
    renderCito(target, model, false, false, { citoUncertain: isCitoUncertain(model) });
    assert.equal(target.querySelector('.cito-status')?.textContent, uncertain ? 'STALE' : undefined, source);
    assert.equal(target.querySelector('.topology'), undefined, source);
    assert.equal(target.querySelector('.signal').textContent, 'No recent signals', source);
  }
});

const listener = (hub, id) => JSON.stringify(['listener', hub, id]);
const panelKeys = ['["workstation","one"]', '["buildbox","two"]'];
const human = { id: listener('a', 'owner'), kind: 'human', label: 'Operator' };

function widgetMesh(nodes, input = {}) {
  return buildCitoModel({ lifecycle: 'running', db_status: 'ok', nowMs: 59000,
    nodes: nodes.map((node) => ({ rail: 'local', ...node })), ...input });
}

function mesh({ aggregateUnread } = {}) {
  const [first, second] = panelKeys;
  const panels = [
    { host_id: 'workstation', block_id: 'one', callsign: 'Alice', repo_name: 'fleet', display_state: 'working' },
    { panel_key: second, callsign: 'Bob', repo_name: 'fleet', display_state: 'rem_wait' },
  ].map((panel) => ({ ...panel, meta: { persona: 'frontend-engineer' } }));
  const a = listener('a', 'shared'), b = listener('b', 'shared');
  const alias = listener('a', 'public-alice'), outside = listener('a', 'opaque-peer-id');
  const makeModel = (bound = true) => widgetMesh([{ id: alias, label: 'Same' }, { id: b, label: 'Same' }, human,
    peer('standby'), { id: a, label: 'Same' }, { id: outside, label: '@Human', kind: 'peer', rail: 'remote' },
    { id: 'sovereign', label: '@Human', rail: 'remote' }], {
    panelBindings: bound ? {
      [first]: [{ hub: 'a', listener_id: 'shared', public_id: 'public-alice' }],
      [second]: { hub: 'b', listener_id: 'shared' },
    } : {},
    edges: [{ from: a, to: human.id, unread_count: aggregateUnread == null ? 2 : aggregateUnread - 1, bidirectional: true },
      { from: alias, to: 'sovereign' }, { from: b, to: outside, recent: true,
        ...(aggregateUnread != null && { bidirectional: true, unread_count: aggregateUnread }) }],
    sqliteSignals: [{ id: 'initial', hub: 'a', from: a, to: human.id, direction: 'inbound', ts: 0, unread: true,
      preview: '**Ready**' }], unreadCount: 3,
  });
  return { model: makeModel(), makeModel, panels, options: { panels, personaArchetype, personaMonogram: () => '◇', createStatusIcon, markdown,
    spritePose: (display_state) => spritePose({ display_state }, isUrgentState) } };
}

test('Cito resolves scoped listener and public IDs, human sovereignty and external labels without merging titles', () => {
  const { model, makeModel, panels, options } = mesh();
  const result = resolveCitoActors(model, panels, { ...options, selectedPanelKey: panelKeys[0] });
  assert.equal(result.actors.length, 4);
  assert.equal(result.actors.filter(({ kind }) => kind === 'human').length, 1);
  const labels = result.actors.map(({ label }) => label);
  assert.ok(labels.includes('@Human'));
  assert.match(labels.find((label) => label.startsWith('◇ peer')), /^◇ peer · #[0-9a-f]{4}$/);
  const alice = result.actors.find(({ callsign }) => callsign === 'Alice');
  assert.deepEqual([alice.monogram, alice.repo_name, alice.archetype, alice.display_state, alice.focused],
    ['◇', 'fleet', personaArchetype('frontend-engineer'), 'working', true]);
  assert.equal(result.actors.find(({ callsign }) => callsign === 'Bob').focused, false);
  assert.deepEqual(result.routes.map(({ from, to, unread, bidirectional }) => [result.label(from), result.label(to), unread, bidirectional]),
    [['◇ Alice', '@Human', 3, true], ['◇ Bob', labels.find((label) => label.startsWith('◇ peer')), 0, false]]);
  assert.equal(result.standbyCount, 1);
  const noBindings = resolveCitoActors(makeModel(false), panels);
  assert.equal(noBindings.actors.filter(({ label }) => label === 'Same').length, 3);
  assert.ok(noBindings.actors.every(({ callsign }) => !callsign));
});

test('Cito uses canonical topology and joins current panel metadata without refolding legacy aliases', (t) => {
  const target = setupDom(t, { height: 342 });
  const { options } = mesh();
  const [panel_key] = panelKeys;
  const agentId = 'opaque-agent';
  const model = widgetMesh([human, { id: agentId, kind: 'agent', label: 'Old title', panel_key },
    ...Array.from({ length: 5 }, (_, i) => peer(`standby-${i}`))], {
    edges: [{ from: agentId, to: human.id, bidirectional: true, unread_count: 4 }], unreadCount: 7,
    sqliteSignals: [{ id: 'canonical-signal', from: agentId, to: human.id, direction: 'inbound',
      preview: 'Ready for review', ts: 1000 }],
  });
  const agent = model.actors.find((actor) => actor.panel_key === panel_key);
  const panels = [{ panel_key, callsign: 'Avery', meta: { persona: 'frontend-engineer' }, display_state: 'working', focused: true }];
  const opts = { ...options, panels, full: true };
  const resolved = resolveCitoActors(model, panels, opts);
  const joined = resolved.actors.find(({ id }) => id === agent.id);
  assert.deepEqual([joined.label, joined.callsign, joined.persona, joined.display_state, joined.focused],
    ['◇ Avery', 'Avery', 'frontend-engineer', 'working', true]);
  renderCito(target, model, false, true, opts);
  assert.equal(withClass(target, 'edge').length, 2);
  assert.ok(withClass(target, 'edge').every((edge) => hasClass(edge, 'focused')));
  assert.equal(target.querySelector('.topology-overflow').textContent, '+5 standby');
  assert.match(target.querySelector('.cito-title').textContent, /2 actors · 7 unread$/);
  const row = target.querySelector('.cito-signal');
  assert.deepEqual(withClass(row, 'peer-handle').map((handle) => handle.textContent), ['◇ Avery', '@Human']);
  assert.match(row.textContent, /Ready for review$/);

  const refreshed = panels.map((panel) => ({ ...panel, callsign: 'Jordan', stale: true, focused: false }));
  assert.equal(resolveCitoActors(model, refreshed, opts).actors.find(({ id }) => id === agent.id).stale, true);
  target.clientWidth = 479;
  renderCito(target, model, false, true, { ...opts, panels: refreshed });
  assert.equal(target.querySelector('.topology'), undefined);
  const list = target.querySelector('.cito-route-list');
  assert.equal(list.children.length, 1);
  assert.equal(list.children[0].querySelector('.cito-route').getAttribute('aria-label'),
    '◇ Jordan and @Human, both directions; 4 unread across both directions');
  assert.match(list.textContent, /4 unread$/);
  for (const absent of ['actors', 'routes']) {
    const partial = { ...model, [absent]: undefined };
    const { label, ...resolved } = resolveCitoActors(partial, panels);
    assert.deepEqual(resolved, { actors: [], routes: [], signals: [], standbyCount: 0, omittedActive: 0 });
    assert.equal(label(agent.id), undefined);
  }
});

test('Cito keeps named peers and disambiguates opaque handles in either input order', () => {
  // These two IDs share the low 16 bits of their scoped display hash.
  const peers = [
    { id: 'architect', kind: 'peer', label: 'Cito Architect' },
    { id: 'project-architect', kind: 'peer', label: 'FleetDashboard Architect' },
    { id: 'plan', kind: 'peer', label: 'Planner' },
    { id: 'peer-388', kind: 'peer', label: 'peer-388' },
    { id: 'peer-1246', kind: 'peer' },
  ];
  const labels = (nodes) => Object.fromEntries(resolveCitoActors(widgetMesh([human, ...nodes], {
    edges: nodes.map(({ id }) => ({ from: human.id, to: id })),
  })).actors.filter(({ kind }) => kind !== 'human').map(({ id, label }) => [JSON.parse(id)[1], label]));
  const first = labels(peers);
  for (const { id, label } of peers.slice(0, 3)) assert.equal(first[id], label);
  for (const { id } of peers.slice(3)) assert.match(first[id], /^◇ peer · #[0-9a-f]{4}$/);
  assert.notEqual(first['peer-388'], first['peer-1246']);
  assert.deepEqual(labels([...peers].reverse()), first);
});

test('Cito shows producer-retained endpoint titles and kinds beyond the rail cap', (t) => {
  const target = setupDom(t);
  const clipped = { id: 'clipped', rail: 'remote', kind: 'peer', label: 'FleetDashboard Architect' };
  const omittedHuman = { ...human, rail: 'remote' };
  const retained = Array.from({ length: 6 }, (_, i) => ({ id: `focus-${i}`, rail: 'remote' }));
  const model = buildCitoModel({ nodes: [...retained, clipped, omittedHuman],
    focusedNodes: new Set(retained.map(({ id }) => id)), nowMs: 500,
    sqliteSignals: [{ id: 'clipped-signal', from: clipped.id, to: human.id, direction: 'inbound',
      ts: 500, unread: true, preview: 'Ready' }] });
  assert.deepEqual(model.rails.remote.map(({ id }) => id), retained.map(({ id }) => id));
  assert.equal(model.edges.length, 0);
  const { actors } = resolveCitoActors(model);
  assert.deepEqual(actors.map(({ kind, label }) => [kind, label]), [['human', '@Human'], ['peer', clipped.label]]);
  renderCito(target, model, false, true);
  assert.deepEqual(withClass(target.querySelector('.cito-signal'), 'peer-handle').map((node) => node.textContent),
    [clipped.label, '@Human']);
  assert.match(target.querySelector('.edge').textContent, /^FleetDashboard Architect → @Human · 1 unread$/);
});

test('Cito preserves unresolved endpoints and does not cross explicitly different hubs', () => {
  const a = listener('a', 'same'), b = listener('b', 'same');
  const model = widgetMesh([human, ...[a, b].map((id) => ({ id, label: 'Title' }))], {
    edges: [{ from: a, to: human.id }, { from: b, to: human.id }],
    sqliteSignals: [null, 'same'].map((from, i) => ({ id: `signal-${i}`, from, to: human.id,
      direction: 'inbound', hub: 'c' })),
  });
  const resolved = resolveCitoActors(model);
  assert.deepEqual(resolved.actors.filter(({ label }) => label === 'Title').map(({ id }) => id), [a, b]);
  assert.equal(resolved.signals[0].fromActor, null);
  assert.equal(resolved.signals[1].fromActor, listener('c', 'same'));
  assert.match(resolved.label(resolved.signals[1].fromActor), /^◇ peer · #/);
});

test('Cito keeps a positively bound OSC endpoint scoped to its host and panel when a receipt adds a hub', () => {
  const from = JSON.stringify(['osc', 'workstation', 'one']);
  const to = listener('a', 'recipient');
  const model = widgetMesh([{ id: from, kind: 'agent', label: 'Old title' }, { id: to, label: 'Recipient' }], {
    panelBindings: { [panelKeys[0]]: [{ hub: null, listener_id: from }] },
    edges: [{ from, to }], sqliteSignals: [{ id: 'receipt', hub: 'a', from, to, unread: true, direction: 'inbound' }],
  });
  const { actors, routes, signals } = resolveCitoActors(model, [{ panel_key: panelKeys[0], callsign: 'Alice' }]);
  assert.equal(actors.length, 2);
  assert.equal(routes.length, 1);
  assert.equal(routes[0].from, signals[0].fromActor);
  assert.equal(actors.find(({ id }) => id === routes[0].from).label, '◇ Alice');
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

test('Cito keeps its scene and geometry across refreshes and relaxes deterministically', (t) => {
  const target = setupDom(t);
  const { model, options } = mesh();
  const opts = { ...options, selectedPanelKey: panelKeys[0] };
  renderCito(target, model, false, false, opts);
  const svg = target.querySelector('.cito-constellation');
  const positions = actorPositions(svg);
  const paths = withClass(svg, 'edge');
  const [forward, reverse] = paths.filter((edge) => hasClass(edge, 'unread'));
  assert.ok(hasClass(forward, 'focused') && hasClass(reverse, 'focused'));
  assert.notEqual(forward.getAttribute('d'), reverse.getAttribute('d'));
  assert.match(forward.getAttribute('d'), /^M .+ C /);
  const underlays = withClass(svg, 'edge-underlay');
  assert.deepEqual(underlays.map((arc) => arc.getAttribute('d')), paths.map((arc) => arc.getAttribute('d')));
  for (const path of [...paths, ...underlays]) {
    for (const name of ['stroke', 'stroke-width', 'fill']) assert.equal(path.getAttribute(name), undefined);
  }
  assert.equal(svg.querySelector('.cito-project-arc'), undefined);
  const badge = svg.querySelector('.edge-unread-badge');
  assert.equal(badge.textContent, '↔ •3');
  assert.equal(badge.getAttribute('aria-label'), '◇ Alice ↔ @Human · 3 unread across both directions');
  assert.ok([forward, reverse].every((edge) => !edge.textContent.includes('unread')));
  assert.equal(positions['@Human'], 'translate(319 125)');
  const actor = svg.querySelector('.cito-actor');
  const next = { ...model, now_ms: 60000 };
  renderCito(target, next, false, false, opts);
  assert.equal(target.querySelector('.cito-constellation'), svg);
  assert.equal(svg.querySelector('.cito-actor'), actor);
  assert.equal(withClass(svg, 'edge')[0], paths[0]);
  assert.deepEqual(actorPositions(svg), positions);
  const unmounted = svg.querySelectorAll('.cito-actor')[1];
  unmounted.remove();
  renderCito(target, next, false, false, opts);
  assert.equal(withClass(svg, 'edge')[0], paths[0], 'actor remount does not invalidate route geometry');
  assert.ok(!withClass(svg, 'cito-actor').includes(unmounted), 'a new actor group was mounted');
  assert.deepEqual(actorPositions(svg), positions, 'the replacement group receives cached coordinates');
  const changed = opts.panels.map((panel) => ({ ...panel, display_state: 'error' }));
  renderCito(target, next, false, false, { ...opts, panels: changed });
  assert.equal(svg.querySelector('.cito-actor'), actor);
  assert.deepEqual(actorPositions(svg), positions);
  assert.equal(withClass(svg, 'peer').filter((circle) => circle.getAttribute('style').includes('stroke:var(--danger)')).length, 2);
  assert.match(withClass(svg, 'peer').find((circle) => hasClass(circle, 'focused')).getAttribute('style'), /stroke:var\(--danger\);stroke-width:2px/);
  const other = Object.assign(new Element('section'), { clientWidth: 760, clientHeight: 320 });
  renderCito(other, { ...model, routes: [...model.routes].reverse() }, false, false, opts);
  assert.deepEqual(actorPositions(other), positions);
  target.clientWidth = 900;
  renderCito(target, next, false, false, opts);
  assert.equal(actorPositions(svg)['@Human'], 'translate(378 125)');
  assert.notDeepEqual(actorPositions(svg), positions);
});

test('Cito docks independently observed unread counts to their actual opposing lanes', (t) => {
  const target = setupDom(t);
  const named = { id: 'named', kind: 'peer', label: 'Planner' };
  const endpointPairs = [[human.id, named.id], [named.id, human.id], [named.id, human.id]];
  const model = widgetMesh([human, named], { sqliteSignals: endpointPairs.map(([from, to], i) =>
    ({ id: `message-${i}`, from, to, unread: true, direction: 'inbound' })) });
  const readBadges = () => Object.fromEntries(withClass(target, 'edge-unread-badge')
    .map((badge) => [badge.getAttribute('aria-label'), badge.textContent]));
  for (const signals of [model.signals, [...model.signals].reverse()]) {
    renderCito(target, { ...model, signals }, false, false);
    const expected = { '@Human → Planner · 1 unread': '•1', 'Planner → @Human · 2 unread': '•2' };
    assert.deepEqual(readBadges(), expected);
    const edges = withClass(target, 'edge');
    assert.deepEqual(edges.map((edge) => edge.textContent).sort(), Object.keys(expected).sort());
    const group = edges[0].parentNode;
    assert.equal(edges[1].parentNode, group);
    assert.equal(target.querySelector('.topology').getAttribute('role'), 'group');
    assert.equal(group.getAttribute('role'), 'group');
    assert.match(group.getAttribute('aria-label'), /both directions/);
    assert.match(group.getAttribute('aria-label'), /@Human to Planner: 1 unread/);
    assert.match(group.getAttribute('aria-label'), /Planner to @Human: 2 unread/);
  }
  renderCito(target, model, false, false, { collapsed: true, createStatusIcon });
  const route = target.querySelector('.cito-route-list').querySelector('.cito-route');
  assert.equal(route.getAttribute('role'), 'group');
  assert.equal(route.getAttribute('aria-label'), '@Human and Planner, both directions; @Human to Planner: 1 unread; Planner to @Human: 2 unread');
  const routeArrow = target.querySelector('.cito-route-list').querySelector('.cito-arrow');
  assert.deepEqual(routeArrow.children[0].children[0].attributes, createStatusIcon('arrow_both').children[0].children[0].attributes);
  renderCito(target, model, false, false, { collapsed: true });
  assert.equal(target.querySelector('.cito-route-list').querySelector('.cito-arrow').textContent, '↔');
  assert.equal(target.querySelector('.cito-signals').querySelector('.cito-arrow').textContent, '→');
});

test('Cito labels a human-only scene by its actor count, not route activity', (t) => {
  const target = setupDom(t);
  const model = widgetMesh([human]);
  renderCito(target, model, false, false);
  assert.equal(target.querySelector('.cito-title').textContent, '◈ CITO MESH · 1 actor · 0 unread');
  assert.equal(withClass(target, 'cito-actor').length, 1);
  assert.equal(withClass(target, 'edge').length, 0);
  renderCito(target, widgetMesh([human], { edges: [{ from: human.id, to: human.id, unread_count: 1 }] }), false, false);
  assert.equal(withClass(target, 'edge').length, 1);
  assertCurvesInFrame(target);
  renderCito(target, widgetMesh([]), false, false);
  assert.equal(target.querySelector('.cito-title').textContent, '◈ CITO MESH · 0 actors · 0 unread');
});

test('Cito keys project arcs and springs to confirmed missions, not a shared repo basename', (t) => {
  const target = setupDom(t);
  const { model, options, panels } = mesh();
  const first = '["workstation","cwd","/home/alice/service"]';
  const split = '["buildbox","cwd","/srv/service"]';
  const changed = '["workstation","cwd","/home/bob/service"]';
  const draw = (keys) => renderCito(target, model, false, false, { ...options, panels: panels.map((panel, i) =>
    ({ ...panel, repo_name: 'service', mission_key: keys[i] })) });
  for (const [a, b] of [[undefined, undefined], [first, split], [first, changed]]) {
    draw([a, b]);
    assert.equal(withClass(target, 'cito-project-arc').length, 0);
  }
  const unrelated = actorPositions(target);
  draw([first, first]);
  assert.equal(target.querySelector('.cito-project-arc').getAttribute('stroke-width'), '1');
  assert.notDeepEqual(actorPositions(target), unrelated);
  draw([first, changed]);
  assert.equal(withClass(target, 'cito-project-arc').length, 0);
  assert.deepEqual(actorPositions(target), unrelated);
});

test('Cito uses producer-clock recency and omissions despite positive and negative browser skew', (t) => {
  const target = setupDom(t);
  const now = 2_000_000;
  const ids = ['dense-a', 'dense-b', 'dense-c', 'dense-d', 'dense-e'];
  const nodes = [...ids, 'a', 'b'].map((id) => ({ id, rail: 'local', label: `Actor ${id}` }));
  const edges = ids.flatMap((from, i) => ids.slice(i).map((to) => ({ from, to, unread_count: 1 }))).slice(0, 13);
  for (const [ts, recent] of [[now - 1_800_001, false], [now - 1_800_000, true], [now, true], [now + 1, false]]) {
    const model = buildCitoModel({ nowMs: now, nodes, edges,
      sqliteSignals: [{ id: 'clipped', from: 'a', to: 'b', ts, direction: 'inbound' }] });
    assert.equal(model.now_ms, now);
    assert.equal(model.edges.some((edge) => edge.from === 'a'), false, 'route is clipped from the ranked rail');
    for (const skew of [-10_000, 10_000]) {
      const options = { nowMs: now + skew, collapsed: true };
      const resolved = resolveCitoActors(model, [], options);
      const signal = model.signals[0];
      assert.equal(resolved.routes.find(({ from, to }) => from === signal.fromActor && to === signal.toActor).recent, recent);
      assert.equal(resolved.omittedActive, 1);
      renderCito(target, model, false, true, options);
      assert.equal(target.querySelector('.topology-overflow').textContent, '+1 active/unread omitted');
    }
  }
});

test('Cito ages an unchanged ledger on the display clock without changing producer omissions', (t) => {
  const target = setupDom(t);
  const t0 = 2_000_000;
  const model = buildCitoModel({ nowMs: t0, sqliteSignals: [
    { id: 'latest', from: 'a', to: 'b', direction: 'inbound', ts: t0, preview: 'Latest' },
    { id: 'older', from: 'c', to: 'd', direction: 'inbound', ts: t0 - 1_800_000, preview: 'Still recent at observation' },
  ] });
  const options = { collapsed: true };
  renderCito(target, model, false, true, options);
  const age = target.querySelector('.cito-age');
  assert.equal(age.textContent, '0s ago', 'without a display clock, use producer time');
  updateCitoAges(target, t0 + 2000);
  assert.equal(age.textContent, '2s ago');
  renderCito(target, model, false, true, { ...options, nowMs: t0 + 3000 });
  assert.equal(target.querySelector('.cito-age'), age, 'same row across an unrelated render');
  assert.equal(age.textContent, '3s ago');
  assert.equal(target.querySelector('.topology-overflow').textContent, '');
});

test('Cito preserves active omissions as a retained actor crosses the 30-signal cutoff', (t) => {
  const target = setupDom(t);
  const now = 100000;
  const dense = Array.from({ length: 5 }, (_, i) => `dense-${i}`);
  const [a] = dense;
  const nodes = [...dense, 'clipped'].map((id) => ({ id, rail: 'local', label: `Actor ${id}` }));
  const edges = dense.flatMap((from, i) => dense.slice(i).map((to) => ({ from, to, unread_count: 1, ts: now })));
  for (const newer of [29, 30]) {
    const sqliteSignals = [...Array.from({ length: newer }, (_, i) => ({ id: `newer-${i}`, from: a, to: a,
      direction: 'inbound', unread: true, ts: now - i })),
    { id: 'clipped-signal', from: a, to: 'clipped', direction: 'inbound', unread: true, ts: now - 1000 }];
    const model = buildCitoModel({ nodes, edges, sqliteSignals, nowMs: now });
    assert.equal(model.rails.local.find(({ id }) => id === 'clipped').has_routes, true);
    assert.equal(model.omitted_active_routes, 4);
    assert.equal(model.signals.some(({ id }) => id === 'clipped-signal'), newer === 29);
    const omitted = newer === 29 ? 3 : 4;
    assert.equal(model.topology_counts.omitted_active_routes, omitted);
    renderCito(target, model, false, true, { collapsed: true });
    assert.equal(target.querySelector('.cito-route-list').children.length, newer === 29 ? 13 : 12);
    assert.equal(target.querySelector('.topology-overflow').textContent, `+${omitted} active/unread omitted`);
  }
});

test('Cito uses folded human routes and canonical counts even when alias receipts leave the ledger', (t) => {
  const target = setupDom(t);
  const now = 100000;
  const agent = listener('a', 'agent');
  const [panel_key] = panelKeys;
  const dense = [agent, ...Array.from({ length: 4 }, (_, i) => listener('a', `dense-${i}`))];
  const nodes = [...dense.map((id) => ({ id, hub: 'a', rail: 'local' })), { ...human, hub: 'a', rail: 'remote' },
    { id: listener('a', 'standby-human'), hub: 'a', rail: 'remote', kind: 'human' },
    { id: listener('a', 'standby-agent'), hub: 'a', rail: 'remote' },
    { id: listener('a', 'standby-peer'), hub: 'a', rail: 'remote' }];
  const panel_bindings = { [panel_key]: [{ hub: 'a', listener_id: 'agent', public_id: 'standby-agent' }] };
  const panels = [{ panel_key, callsign: 'Alice' }];
  const edges = [{ from: agent, to: human.id, unread_count: 2, ts: now },
    ...dense.flatMap((from, i) => dense.slice(i).map((to) => ({ from, to, unread_count: 1, ts: now }))).slice(0, 11)];
  const signal = (id, to, ts) => ({ id, hub: 'a', from: agent, to, ts, direction: 'inbound', unread: true });
  for (const aliasCount of [1, 2]) {
    const aliases = Array.from({ length: aliasCount }, (_, i) => ({ ...human, id: listener('a', `owner-${i}`), hub: 'a', rail: 'remote' }));
    for (const newer of new Set([30 - aliasCount, 29, 30])) {
      const sqliteSignals = [...Array.from({ length: newer }, (_, i) => signal(`ranked-${i}`, human.id, now - i)),
        ...aliases.map(({ id }, i) => signal(`alias-${i}`, id, now - 1000 - i))];
      const model = buildCitoModel({ nodes: [...nodes, ...aliases], edges, sqliteSignals, nowMs: now,
        panelBindings: panel_bindings });
      assert.equal(model.omitted_active_routes, aliasCount);
      assert.equal(model.standby_count, 3);
      assert.deepEqual(model.topology_counts, { standby_count: 1, omitted_active_routes: 0 });
      assert.equal(model.signals.filter(({ id }) => id.startsWith('alias-')).length, Math.min(aliasCount, 30 - newer));
      const resolved = resolveCitoActors(model, panels);
      // Ranking counts all producer envelopes; the 30-signal cap only bounds the visible feed.
      assert.equal(resolved.routes.find(({ to }) => resolved.label(to) === '@Human').unread, 2 + newer + aliasCount);
      assert.equal(resolved.omittedActive, 0);
      renderCito(target, model, false, true, { panels, collapsed: true });
      assert.equal(target.querySelector('.topology-overflow').textContent, '+1 standby');
    }
  }
});

test('Cito shows integer baked badges and geometric fallbacks for missing sprites', (t) => {
  const cache = livingSprites(t);
  const target = setupDom(t);
  const { model, options } = mesh();
  renderCito(target, model, false, false, { ...options, spriteCache: cache, spriteDataUrl });
  const images = descendants(target).filter(({ tag }) => tag === 'image');
  assert.equal(images.length, 3);
  const poses = cache.get(personaArchetype('frontend-engineer'));
  assert.deepEqual(new Set(images.map((image) => image.getAttribute('href'))),
    new Set([spriteDataUrl(cache.human[0]), spriteDataUrl(poses.get('working')[0]), spriteDataUrl(poses.get('sub_wait')[0])]));
  assert.ok(images.every((image) => image.getAttribute('width') === '20' && image.getAttribute('height') === '20'));
  assert.equal(withClass(target, 'peer').length, 4);
  assert.equal(withClass(target, 'cito-actor-repo').length, 2);
  const stale = options.panels.map((panel, i) => ({ ...panel, display_state: 'error', stale: i === 0 }));
  const alice = withClass(target, 'cito-actor').find((actor) => actor.querySelector('.cito-actor-name').textContent === '◇ Alice');
  renderCito(target, model, false, false, { ...options, panels: stale });
  assert.match(alice.querySelector('.peer').getAttribute('style'), /stroke:var\(--accent\)/, 'stale error uses sleep ink');
  renderCito(target, model, false, false, { ...options, panels: stale, spriteCache: cache, spriteDataUrl });
  assert.equal(alice.children.find(({ tag }) => tag === 'image').getAttribute('href'), spriteDataUrl(poses.get('sleep')[0]));
  assert.notEqual(spriteDataUrl(poses.get('sleep')[0]), spriteDataUrl(poses.get('working')[0]));
});

test('Cito measures drawable space after chrome at each tier and reuses the SVG after fallback', (t) => {
  const target = setupDom(t);
  const viewport = { innerWidth: 1920, innerHeight: 1080 };
  setGlobal(t, 'window', viewport);
  const { model, options } = mesh();
  for (const [screen, tv, full, width, height, font] of [
    [[3840, 2160], true, false, 1040, 300, 24], [[1920, 1080], true, false, 700, 200, 16],
    [[820, 1180], true, false, 700, 200, 16], [[1133, 744], true, false, 480, 132, 12],
    [[1280, 900], false, false, 480, 132, 12], [[1280, 900], false, true, 480, 272, 12],
  ]) {
    [viewport.innerWidth, viewport.innerHeight] = screen;
    const opts = { ...options, tv, full };
    target.clientWidth = width;
    target.clientHeight = height + 70;
    renderCito(target, model, false, false, opts);
    const svg = target.querySelector('.topology');
    assert.equal(svg.getAttribute('viewBox'), `0 0 ${width} ${height}`);
    assert.equal(withClass(svg, 'edge').length, 3, 'both reciprocal lanes and the unidirectional lane are drawn');
    assert.match(svg.querySelector('.cito-actor-name').getAttribute('style'), new RegExp(`${font}px`));
    for (const [w, h] of [[width - 1, height + 70], [width, height + 69]]) {
      target.clientWidth = w;
      target.clientHeight = h;
      renderCito(target, model, false, false, opts);
      if (font === 16 && viewport.innerWidth >= 1024) {
        assert.match(target.querySelector('.cito-actor-name').getAttribute('style'), /12px/, 'TV falls through to its compact tier');
        continue;
      }
      assert.equal(target.querySelector('.topology'), undefined);
      assert.deepEqual(withClass(target.querySelector('.cito-route-list'), 'peer-handle').slice(0, 2).map((n) => n.textContent),
        ['◇ Alice', '@Human']);
    }
    target.clientHeight = height + 70;
    renderCito(target, model, false, false, opts);
    assert.equal(target.querySelector('.topology'), svg);
    assert.equal(target.querySelector('.cito-route-list'), undefined);
  }
  for (const [screenW, screenH, width, height, tv] of [[1440, 850, 479, 290, true], [1280, 619, 600, 214, false],
    [600, 844, 576, 290, true], [390, 844, 370, 340, false]]) {
    Object.assign(viewport, { innerWidth: screenW, innerHeight: screenH });
    Object.assign(target, { clientWidth: width, clientHeight: height });
    renderCito(target, model, false, false, { ...options, tv });
    assert.equal(target.querySelector('.topology'), undefined);
    const rows = withClass(target.querySelector('.cito-route-list'), 'cito-canonical-route');
    assert.equal(rows.length, 2);
    assert.ok(rows.every((row) => !row.hidden), 'Fallback keeps all canonical routes when there is no measured layout');
  }
});

test('Cito keeps compact TV fallback routes visible when the interactive dock would collapse', (t) => {
  const target = setupDom(t, { width: 600, height: 214 });
  setGlobal(t, 'window', { innerWidth: 1280, innerHeight: 619 });
  target.classList = new Set(['collapsed']);
  target.classList.remove = (name) => target.classList.delete(name);
  const { model, options } = mesh();
  renderCito(target, model, false, true, { ...options, tv: true, collapsed: true });
  assert.equal(target.classList.has('collapsed'), false);
  assert.equal(target.querySelector('.topology'), undefined);
  const list = target.querySelector('.cito-route-list');
  assert.equal(list.getAttribute('aria-label'), 'Canonical Cito routes');
  assert.equal(list.children.filter((row) => !row.hidden).length, 2);
  target.classList.add('collapsed');
  renderCito(target, model, false, true, { ...options, tv: false, collapsed: true });
  assert.equal(target.classList.has('collapsed'), true);
});

test('Cito counts clipped docked routes by activity and restores them when expanded', (t) => {
  const target = setupDom(t, { width: 479 });
  setGlobal(t, 'window', { innerWidth: 1440, innerHeight: 850 });
  const peers = Array.from({ length: 12 }, (_, i) => peer(`peer-${i}`));
  const draw = (options, active, omitted = 0, standby = 0) => {
    const nodes = [human, ...peers.slice(0, 5), ...peers.slice(5, 11).map((node) => ({ ...node, rail: 'remote' })),
      ...Array.from({ length: standby }, (_, i) => peer(`standby-${i}`)),
      ...Array.from({ length: omitted }, (_, i) => peer(`omitted-${i}`))];
    const edges = Array.from({ length: omitted }, (_, i) => ({ from: human.id, to: `omitted-${i}`, recent: true }));
    // The ledger retains these routes even when their endpoints exceed a rail cap.
    const sqliteSignals = peers.map(({ id, label }, i) => ({ from: human.id, to: id,
      direction: 'inbound', ts: i < active ? 0 : undefined, unread: i === 0, to_label: label }));
    renderCito(target, widgetMesh(nodes, { edges, sqliteSignals,
      focusedNodes: new Set([human.id, ...peers.slice(0, 5).map(({ id }) => id)]) }), false, true, options);
  };
  draw({ tv: true }, 1);
  const list = target.querySelector('.cito-route-list');
  let budget;
  list.getBoundingClientRect = () => ({ bottom: budget * 20 });
  list.children.forEach((row, i) => { row.getBoundingClientRect = () => ({ bottom: (i + 1) * 20 }); });
  const check = (visible, copy) => {
    assert.equal(target.querySelector('.cito-route-list'), list);
    assert.deepEqual(list.children.map((row) => Boolean(row.hidden)), peers.map((_, i) => i >= visible));
    assert.equal(target.querySelector('.topology-overflow').textContent, copy);
  };
  for (const options of [{ tv: true }, { tv: false, full: false }]) {
    budget = 8;
    draw(options, 1);
    check(8, '+4 quiet omitted');
    draw(options, 10, 3, 2);
    check(8, '+2 standby · +5 active/unread omitted · +2 quiet omitted');
    budget = 9;
    draw(options, 12);
    check(9, '+3 active/unread omitted');
    draw({ ...options, full: true }, 12);
    check(12, '');
    draw(options, 12);
    check(9, '+3 active/unread omitted');
    budget = 12;
    draw(options, 12);
    check(12, '');
  }
  budget = 8;
  draw({ tv: false, full: false }, 12);
  check(8, '+4 active/unread omitted');
  draw({ tv: false }, 12);
  check(12, '');
});

test('Cito Expand keeps reconstructed routes and the displaced quiet route in canonical fallback', (t) => {
  const target = setupDom(t, { width: 479 });
  const local = [human, ...Array.from({ length: 5 }, (_, i) => ({ id: `peer-${i}`, label: `Peer ${i}` }))];
  const active = local.flatMap(({ id: from }, i) => local.slice(i + 1).map(({ id: to }) => ({ from, to }))).slice(0, 12);
  const quiet = { from: human.id, to: 'quiet-peer' };
  const now = 4_000_000;
  const model = widgetMesh([...local, { id: quiet.to, label: 'Quiet peer', rail: 'remote' }],
    { nowMs: now, edges: [quiet], boundNodes: new Set([quiet.to]),
    sqliteSignals: [...active, ...active.slice(0, 2)].map((pair, i) => ({ ...pair, ts: now - i, direction: 'inbound',
      to_label: local.find(({ id }) => id === pair.to).label })) });
  const draw = (full) => renderCito(target, model, false, true, { full, onExpand: full ? undefined : () => draw(true) });
  target.clientWidth = 760;
  target.clientHeight = 400;
  draw(true);
  assert.equal(withClass(target, 'edge').length, 12);
  assert.equal(target.querySelector('.topology-overflow').textContent, '+1 quiet omitted');
  target.clientWidth = 479;
  draw(false);
  target.querySelector('.cito-expand').click();
  assert.equal(target.querySelector('.cito-constellation'), undefined);
  const list = target.querySelector('.cito-route-list');
  assert.equal(list.getAttribute('aria-label'), 'Canonical Cito routes');
  const names = new Map(local.map(({ id, label }) => [id, label]));
  names.set(human.id, '@Human');
  names.set(quiet.to, 'Quiet peer');
  assert.deepEqual(list.children.filter((row) => !row.hidden).map((row) => row.querySelector('.cito-route').getAttribute('aria-label')),
    [...active, quiet].map(({ from, to }) => `${names.get(from)} to ${names.get(to)}; 0 unread`));
  assert.equal(target.querySelector('.topology-overflow').textContent, '');
});

test('Cito admits six in standard docks, ten on large TV and twelve expanded, with separate omission counts', (t) => {
  const target = setupDom(t, { width: 520, height: 342 });
  const viewport = { innerWidth: 3840, innerHeight: 2160 };
  setGlobal(t, 'window', viewport);
  const local = [human, ...Array.from({ length: 11 }, (_, i) => ({ id: `actor-${i}`, label: `Actor ${i}` })), peer('standby')];
  const model = widgetMesh([...local.map((node, i) => ({ ...node, rail: i < 6 ? 'local' : 'remote' })),
    ...Array.from({ length: 7 }, (_, i) => peer(`standby-${i}`))], {
    edges: local.slice(1, -1).map(({ id }) => ({ from: id, to: human.id, unread_count: 2 })),
  });
  renderCito(target, model, false, false, { full: false });
  assert.equal(withClass(target, 'cito-actor').length, 6);
  assert.equal(target.querySelector('.topology-overflow').textContent, '+8 standby · +6 active/unread omitted');
  Object.assign(target, { clientWidth: 1774, clientHeight: 622 });
  renderCito(target, model, false, false, { full: false, tv: true });
  assert.equal(withClass(target, 'cito-actor').length, 10);
  assert.equal(target.querySelector('.topology-overflow').textContent, '+8 standby · +2 active/unread omitted');
  viewport.innerWidth = 1920;
  renderCito(target, model, false, false, { full: false, tv: true });
  assert.equal(withClass(target, 'cito-actor').length, 6);
  Object.assign(target, { clientWidth: 520, clientHeight: 342 });
  renderCito(target, model, false, false, { full: true });
  // At the minimum expanded size, crossings use bridges instead of collapsing the mesh.
  assert.equal(target.querySelector('.cito-route-list'), undefined);
  assert.equal(withClass(target, 'cito-actor').length, 12);
  assert.equal(withClass(target, 'edge').length, 11);
  assert.equal(withClass(target, 'edge-underlay').length, 11);
  assert.deepEqual(withClass(target, 'edge-unread-badge').map((badge) => badge.textContent), Array(11).fill('•2'));
  assertCurvesInFrame(target);
  assert.equal(target.querySelector('.topology-overflow').textContent, '+8 standby');
  Object.assign(target, { clientWidth: 1120, clientHeight: 670 });
  renderCito(target, model, false, false, { full: true });
  assert.equal(withClass(target, 'cito-actor').length, 12);
  assert.equal(target.querySelector('.topology-overflow').textContent, '+8 standby');
  const positions = Object.values(actorPositions(target)).map((transform) => transform.match(/\d+/g).map(Number));
  assert.equal(positions.length, 12);
  for (const [i, [x, y]] of positions.entries()) {
    assert.ok(x >= 68 && x <= 1052 && y >= 12 && y <= 561);
    assert.ok(positions.slice(i + 1).every(([a, b]) => Math.abs(x - a) >= 119 || Math.abs(y - b) >= 49));
  }
  const capsules = descendants(target).filter((node) => node.tag === 'rect')
    .map((node) => ['x', 'y', 'width', 'height'].map((key) => Number(node.getAttribute(key))));
  assert.equal(capsules.length, 11);
  for (const [i, [x, y, w, h]] of capsules.entries()) {
    assert.ok(x >= 0 && x + w <= 1120 && y >= 0 && y + h <= 600);
    assert.ok(capsules.slice(i + 1).every(([a, b, c, d]) => x + w <= a || a + c <= x || y + h <= b || b + d <= y));
  }
});

test('Cito fits wrapped portrait actors and lists omitted wire routes even when the ledger is monopolized', (t) => {
  const target = setupDom(t);
  const viewport = { innerWidth: 544, innerHeight: 620 };
  setGlobal(t, 'window', viewport);
  const peers = Array.from({ length: 11 }, (_, i) => ({ id: `peer-${i}`, label: `ReleaseCoordinator Stage${i}` }));
  const edges = peers.map(({ id }, i) => ({ from: human.id, to: id, recent: true, unread_count: i || 30 }));
  const signals = Array.from({ length: 30 }, (_, i) => ({ ...edges[0], ts: 42_000 - i, text: `Handoff ${i}` }));
  const unread_count = edges.reduce((total, edge) => total + edge.unread_count, 0);
  const nodes = [human, ...peers.map((node, i) => ({ ...node, rail: i < 5 ? 'local' : 'remote' }))];
  const sqliteSignals = signals.map(({ from, to, ts, text }) => ({ from, to, ts, preview: text, direction: 'inbound' }));
  const draw = (width, height, options) => renderCito(target, widgetMesh(nodes, {
    edges, nowMs: 42_000, sqliteSignals, unreadCount: unread_count,
  }), false, true, { width, height, full: true, ...options });
  const check = (count, drawn, overflow) => {
    const svg = target.querySelector('.topology');
    const positions = Object.values(actorPositions(target)).map((transform) => transform.match(/\d+/g).map(Number));
    assert.equal(positions.length, count);
    assert.ok(positions.every(([x, y], i) => positions.slice(i + 1).every(([a, b]) =>
      Math.abs(x - a) >= 182 || Math.abs(y - b) >= 62)), 'each actor must have its own non-overlapping slot');
    assert.equal(target.querySelector('.topology-overflow').textContent, overflow);
    assert.equal(svg.getAttribute('aria-label'), `Cito constellation: ${count} actors, ${drawn} routes${overflow ? `; ${overflow}` : ''}`);
    assert.equal(target.querySelector('.cito-title').textContent, `◈ CITO MESH · 12 actors · ●${unread_count} unread`);
    assert.equal(withClass(svg, 'edge').length, drawn);
    assertCurvesInFrame(target);
    assert.deepEqual(withClass(target, 'signal-preview').map((node) => node.textContent), signals.map(({ text }) => text));
  };
  const checkList = (label, routes) => {
    const list = target.querySelector('.cito-route-list');
    const svg = target.querySelector('.topology');
    assert.deepEqual(target.children, [target.querySelector('.cito-head'), ...(svg ? [svg] : []), list,
      target.querySelector('.cito-signals')]);
    assert.equal(list.getAttribute('aria-label'), label);
    assert.deepEqual(list.children.map((row) => {
      assert.ok(!row.hidden);
      return [withClass(row, 'peer-handle').map((handle) => handle.textContent), row.querySelector('.signal-unread')?.textContent];
    }), routes.map(({ to, unread_count }) => [['@Human', peers.find(({ id }) => id === to).label],
      unread_count ? ` · •${unread_count} unread` : undefined]));
  };
  draw(520, 297);
  assert.equal(target.querySelector('.topology').getAttribute('viewBox'), '0 0 520 297');
  check(8, 7, '+4 active/unread omitted');
  const omitted = () => {
    const drawn = new Set(withClass(target, 'edge').map((edge) => edge.textContent.replace(/ · \d+ unread$/, '')));
    return edges.filter(({ to }) => !drawn.has(`@Human → ${peers.find(({ id }) => id === to).label}`));
  };
  assert.deepEqual(omitted(), edges.slice(7), 'only capacity, not routing, omits routes');
  checkList('Omitted Cito routes', omitted());
  const edge = target.querySelector('.edge');
  draw(520, 297);
  assert.equal(target.querySelector('.edge'), edge, 'cache hit preserves route elements');
  check(8, 7, '+4 active/unread omitted');
  checkList('Omitted Cito routes', omitted());
  draw(479, 297);
  checkList('Canonical Cito routes', edges);
  draw(520, 297);
  checkList('Omitted Cito routes', omitted());
  Object.assign(viewport, { innerWidth: 744, innerHeight: 1133 });
  draw(720, 935);
  check(12, 11, '');
  assert.equal(target.querySelector('.cito-route-list'), undefined);
  Object.assign(viewport, { innerWidth: 544, innerHeight: 620 });
  Object.assign(edges[7], { recent: false, unread_count: 0 });
  draw(520, 297);
  check(8, 7, '+3 active/unread omitted · +1 quiet omitted');
  checkList('Omitted Cito routes', omitted().sort((a, b) => Number(b.recent) - Number(a.recent)));
  draw(520, 297, { full: false });
  assert.equal(target.querySelector('.cito-route-list'), undefined);
  Object.assign(viewport, { innerWidth: 1920, innerHeight: 1080 });
  draw(700, 230, { tv: true });
  assert.equal(withClass(target, 'cito-actor').length, 6);
  assert.equal(target.querySelector('.cito-route-list'), undefined);
});

function pointOn(route) {
  const d = route.getAttribute('d');
  const number = '-?(?:\\d+(?:\\.\\d+)?)(?:e[+-]?\\d+)?';
  const point = `${number} ${number}`;
  assert.match(d, new RegExp(`^M ${point} C ${point}, ${point}, ${point}$`, 'i'));
  const values = d.match(new RegExp(number, 'gi')).map(Number);
  return (t) => {
    const s = 1 - t;
    const weights = [s ** 3, 3 * s * s * t, 3 * s * t * t, t ** 3];
    return [0, 1].map((axis) => weights.reduce((sum, w, i) => sum + w * values[i * 2 + axis], 0));
  };
}

function assertCurvesInFrame(target) {
  const [, , width, height] = target.querySelector('.topology').getAttribute('viewBox').split(' ').map(Number);
  for (const route of withClass(target, 'edge')) {
    const point = pointOn(route);
    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      const [x, y] = point(t);
      assert.ok(x >= 0 && x <= width && y >= 0 && y <= height, `${route.textContent}: outside frame`);
    }
  }
}

test('Cito fits two whole title words and moves a bound actor’s repository below the second baseline', (t) => {
  const target = setupDom(t, { width: 700, height: 270 });
  setGlobal(t, 'window', { innerWidth: 1920, innerHeight: 1080 });
  const others = Array.from({ length: 4 }, (_, i) => ({ id: `peer-${i}`, label: `Viewer ${i}`, hub: 'work' }));
  const peers = [{ id: 'peer', hub: 'work', kind: 'peer' }, ...others];
  const model = widgetMesh([human, ...peers], {
    edges: peers.map(({ id }) => ({ from: id, to: human.id, hub: 'work', unread_count: 1 })),
    panelBindings: { panel: { hub: 'work', listener_id: 'peer' } },
  });
  const draw = (callsign) => renderCito(target, model, false, true, { tv: true,
    panels: [{ panel_key: 'panel', callsign, repo_name: 'service' }] });
  draw('FleetDashboard Architect');
  const repo = target.querySelector('.cito-actor-repo');
  const name = repo.parentNode.querySelector('.cito-actor-name');
  assert.deepEqual(name.children.map((line) => [line.tag, line.textContent, line.getAttribute('x'), line.getAttribute('dy')]),
    [['tspan', '◇ FleetDashboard', '0', '0'], ['tspan', 'Architect', '0', '18']]);
  assert.equal(Number(repo.getAttribute('y')) - Number(name.getAttribute('y')), 32);
  const actors = Object.values(actorPositions(target)).map((transform) => transform.match(/\d+/g).map(Number));
  assert.equal(actors.length, 6);
  assert.ok(actors.every(([x, y], i) => actors.slice(i + 1).every(([a, b]) =>
    Math.abs(x - a) >= 181 || Math.abs(y - b) >= 95)), 'the extra baseline must leave room for all six actors');

  for (const [word, fitted] of [['VerificationDesk', 'VerificationDesk…'],
    ['CoordinationDirectory', 'CoordinationDirector…']]) {
    const callsign = `FleetDashboard ${word} Western Division`;
    draw(callsign);
    const actor = target.querySelector('.cito-actor-repo').parentNode;
    assert.deepEqual(actor.querySelector('.cito-actor-name').children.map((line) => line.textContent),
      ['◇ FleetDashboard', fitted]);
    assert.equal(actor.children.find((node) => node.tag === 'title').textContent, `◇ ${callsign} · service`);
  }
});

test('Cito keeps actor label halos and docks unread capsules away from actor ink', (t) => {
  const target = setupDom(t);
  const viewport = {};
  setGlobal(t, 'window', viewport);
  const { model, panels, options } = mesh({ aggregateUnread: 1234 });
  const opts = { ...options, panels: panels.map((panel) => ({ ...panel, repo_name: 'release-checks' })) };
  for (const [innerWidth, innerHeight, width, height, font, tv] of [
    [3840, 2160, 1040, 300, 24, true], [1920, 1080, 700, 200, 16, true], [1133, 744, 530, 272, 12, false],
  ]) {
    Object.assign(viewport, { innerWidth, innerHeight });
    Object.assign(target, { clientWidth: width, clientHeight: height + 70 });
    renderCito(target, model, false, true, { ...opts, tv, full: !tv });
    const obstacles = withClass(target, 'cito-actor').map((actor) => {
      const [x, y] = actor.getAttribute('transform').match(/\d+/g).map(Number);
      const r = Number(actor.querySelector('.peer').getAttribute('r'));
      const labels = [...withClass(actor, 'cito-actor-name'), ...withClass(actor, 'cito-actor-repo')];
      return [[x - r, y - r, x + r, y + r], ...labels.map((node) => {
        const w = node.getComputedTextLength(), base = y + Number(node.getAttribute('y'));
        return [x - w / 2, base - font, x + w / 2, base + font / 4];
      })];
    });
    const capsules = withClass(target, 'edge-unread-badge');
    assert.equal(capsules.length, 2);
    for (const badge of capsules) {
      const box = badge.children.find(({ tag }) => tag === 'rect');
      const [x, y, w, h] = ['x', 'y', 'width', 'height'].map((name) => Number(box.getAttribute(name)));
      assert.ok(obstacles.flat().every(([l, t, r, b]) => x + w < l || x > r || y + h < t || y > b),
        `${innerWidth}: capsule overlaps actor ink`);
    }
    const routes = withClass(target, 'edge');
    assert.equal(routes.length, 4);
    assertCurvesInFrame(target);
    for (const label of [...withClass(target, 'cito-actor-name'), ...withClass(target, 'cito-actor-repo')]) {
      assert.match(label.getAttribute('style'), /paint-order:stroke/);
    }
  }
});

test('Cito paints every admitted lane in a dense TV mesh, with symmetric opposing cubics', (t) => {
  const target = setupDom(t, { width: 887 });
  setGlobal(t, 'window', { innerWidth: 1920, innerHeight: 1080 });
  const peers = ['Build', 'Observability Reliability Readiness', 'Runtime Systems Validation Specialist',
    'Infrastructure Routing Coordinator', 'Documentation Compliance Reviewer']
    .map((label, i) => ({ id: `p${i + 1}`, label, rail: 'local' }));
  const pairs = [...peers.map(({ id }) => [human.id, id]), ['p1', 'p3'], ['p2', 'p4'], ['p2', 'p5']];
  const edges = pairs.map(([from, to]) => ({ from, to, unread_count: 2, bidirectional: true }));
  const model = buildCitoModel({ nodes: [{ ...human, rail: 'local' }, ...peers], edges });
  const draw = () => renderCito(target, model, false, true, { tv: true, width: 887, height: 276 });
  draw();
  const svg = target.querySelector('.topology');
  const strokes = withClass(svg, 'edge');
  assert.equal(strokes.length, pairs.length * 2);
  assert.equal(svg.getAttribute('aria-label'), `Cito constellation: 6 actors, ${pairs.length} routes`);
  assertCurvesInFrame(target);
  const centers = new Map(withClass(svg, 'cito-actor').map((actor) => [
    actor.children.find(({ tag }) => tag === 'title').textContent,
    actor.getAttribute('transform').match(/\d+/g).map(Number),
  ]));
  const labels = new Map([[human.id, '@Human'], ...peers.map(({ id, label }) => [id, label])]);
  const path = (from, to) => strokes.find((edge) => edge.textContent === `${from} → ${to}`);
  for (const [fromId, toId] of pairs) {
    const from = labels.get(fromId), to = labels.get(toId);
    const [a, b] = [centers.get(from), centers.get(to)];
    const dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy);
    const normal = ([x, y]) => (dx * (y - a[1]) - dy * (x - a[0])) / length;
    const forward = pointOn(path(from, to)), reverse = pointOn(path(to, from));
    for (const t of [0, 0.5, 1]) {
      const p = normal(forward(t)), q = normal(reverse(1 - t));
      assert.ok(p - q >= 6, `${from} ↔ ${to} needs two visible lanes`);
      assert.ok(Math.abs(p + q) < 1e-9, `${from} ↔ ${to} lanes must straddle the centerline`);
    }
  }
  const underlays = withClass(svg, 'edge-underlay');
  assert.deepEqual(underlays.map((arc) => arc.getAttribute('d')), strokes.map((arc) => arc.getAttribute('d')));
  for (const [i, edge] of strokes.entries()) {
    assert.equal(edge.parentNode.children[edge.parentNode.children.indexOf(edge) - 1], underlays[i]);
  }
  draw();
  assert.deepEqual(withClass(svg, 'edge'), strokes);
});

function animationClock(t) {
  let sequence = 0;
  const frames = new Map();
  setGlobal(t, 'requestAnimationFrame', (callback) => { frames.set(++sequence, callback); return sequence; });
  setGlobal(t, 'cancelAnimationFrame', (id) => frames.delete(id));
  return { frames, step(time) {
    const next = [...frames];
    frames.clear();
    for (const [, callback] of next) callback(time);
  } };
}

test('Cito pulses only unseen arrivals, and settles the single frame chain on pause or unmount', (t) => {
  const target = setupDom(t);
  const clock = animationClock(t);
  const { model, options } = mesh();
  const draw = (signals, overrides, reduced = false) => renderCito(target, { ...model, signals }, false, reduced,
    { ...options, ...overrides });
  const [initial] = model.signals;
  const incoming = (id) => ({ ...initial, id });
  draw([initial]);
  assert.equal(clock.frames.size, 0, 'first snapshot only seeds history');
  const first = incoming('first');
  draw([first, incoming('coalesced'), initial]);
  const dot = target.querySelector('.packet');
  assert.deepEqual([dot.tag, dot.getAttribute('width'), dot.getAttribute('height')], ['rect', '4', '4']);
  clock.step(0);
  const x = dot.getAttribute('x');
  clock.step(160);
  assert.notEqual(dot.getAttribute('x'), x);
  const edge = target.querySelector('.edge');
  draw([initial, first], { selectedPanelKey: panelKeys[0] });
  assert.notEqual(target.querySelector('.edge'), edge, 'focus causes a real route redraw');
  assert.equal(target.querySelector('.packet'), dot, 'the same packet remains mounted through redraw');
  assert.equal(dot.parentNode.getAttribute('aria-hidden'), 'true');
  assert.equal(clock.frames.size, 1);
  clock.step(650);
  assert.equal(target.querySelector('.packet'), undefined);
  assert.equal(clock.frames.size, 0);
  draw([{ ...first, hub: 'later-receipt' }, incoming('coalesced')]);
  assert.equal(clock.frames.size, 0, 'displaced and coalesced IDs do not replay when metadata changes');

  for (const [i, pause] of [
    () => draw([], { dim: true }), () => draw([], { quiet: true }), () => draw([], {}, true),
    () => { document.hidden = true; document.dispatchEvent({ type: 'visibilitychange' }); },
    () => { target.hidden = true; clock.step(10); },
  ].entries()) {
    const signal = incoming(`cancel-${i}`);
    draw([signal]);
    assert.equal(clock.frames.size, 1);
    pause();
    assert.equal(clock.frames.size, 0);
    assert.equal(target.querySelector('.packet'), undefined);
    document.hidden = target.hidden = false;
    draw([signal]);
    assert.equal(clock.frames.size, 0);
  }
  const original = target.querySelector('.edge');
  for (const [paused, extra] of [[true, {}], [false, { dim: true }], [false, { quiet: true }], [false, { galleryDim: true }]]) {
    draw([], extra, paused);
    assert.equal(target.querySelector('.edge'), original, 'pause alone does not repaint the route');
    assert.equal(hasClass(target.querySelector('.topology'), 'stale'), false);
    assert.equal(original.getAttribute('style'), undefined);
  }
  const quiet = incoming('quiet-arrival');
  draw([quiet], { quiet: true });
  draw([quiet]);
  assert.equal(clock.frames.size, 0);
  draw([incoming('detach')]);
  assert.equal(clock.frames.size, 1);
  target.remove();
  clock.step(20);
  assert.equal(clock.frames.size, 0);
  assert.equal(target.querySelector('.packet'), undefined);
});

test('Cito pulse history follows exact receipt aliases and accepts late and undated arrivals after eviction', (t) => {
  const target = setupDom(t);
  const clock = animationClock(t);
  const project = createCitoProjection();
  const [panel_key] = panelKeys;
  const panel = { panel_key, host_id: 'workstation', block_id: 'one', meta: { sid: 'alice-session' }, callsign: 'Alice' };
  const send = (sig) => ({ ...panel, detail: { cito_tx: [{ sig, to: 'bob', ts: 59000 }] } });
  const observation = { daemon: true, hostId: panel.host_id, nowMs: 59000 };
  const sqlite = { ...observation, db_status: 'ok', db: { listeners: [
    { hub: 'a', listener_id: 'alice', session_id: 'alice-session', title: 'Alice' },
  ], signals: [{ hub: 'a', signal_id: 'opaque:id', listener_id: 'alice', from_listener_id: 'bob',
    from_title: 'Bob', ts: 59000, preview: 'Ready' }] } };
  const raw = project(observation, [send('a:opaque:id')]);
  renderCito(target, raw, false, false, { panels: [panel] });
  const receipt = project(sqlite, [send('a:opaque:id')]);
  assert.deepEqual(receipt.signals.map(({ id, receipt_aliases }) => [id, receipt_aliases]),
    [['["a","opaque:id"]', [raw.signals[0].id]]]);
  renderCito(target, receipt, false, false, { panels: [panel] });
  renderCito(target, project(sqlite, [panel]), false, false, { panels: [panel] });
  assert.equal(clock.frames.size, 0, 'SQLite-only must not replay the earlier OSC delivery');
  renderCito(target, project(observation, [send('a:opaque:id')]), false, false, { panels: [panel] });
  assert.equal(clock.frames.size, 0, 'OSC and its correlated receipt never pulse twice in either direction');
  const distinct = project(observation, [send('opaque:id')]);
  renderCito(target, distinct, false, false, { panels: [panel] });
  assert.ok(target.querySelector('.packet'), 'a colon is not evidence of identity');
  const model = distinct;
  const [sample] = model.signals;
  const draw = (signals, reduced = false) => renderCito(target, { ...model, signals }, false, reduced, { panels: [panel] });
  // Fill the history to its exact capacity with real-sized signal windows, then overflow by one.
  const capacity = 4096;
  for (let start = 0; start < capacity; start += 30) {
    draw(Array.from({ length: Math.min(30, capacity - start) }, (_, i) => ({ ...sample, id: `receipt-${start + i}` })), true);
  }
  const seen = (id) => {
    draw([{ ...sample, id, ts: 1 }]);
    assert.equal(clock.frames.size, 0, `${id} should still be seen despite a timestamp change`);
  };
  seen('receipt-0');
  draw([{ ...sample, id: `receipt-${capacity}` }], true);
  seen('receipt-1');
  seen(`receipt-${capacity}`);
  for (const [id, ts] of [['receipt-0', 50_000], ['late', 1], ['undated', null]]) {
    draw([{ ...sample, id, ts }]);
    assert.ok(target.querySelector('.packet'), id);
    clock.step(0);
    clock.step(650);
    assert.equal(clock.frames.size, 0);
  }
});

for (const [entry, name] of [
  ['SQLite-first', 'Cito frees a provisional receipt ID after SQLite-first arrival'],
  ['OSC-first', 'Cito frees a provisional receipt ID after OSC-first arrival'],
  ['cold', 'Cito frees a provisional receipt ID after a cold fallback join'],
  ['missed', 'Cito frees a provisional receipt ID after OSC-first arrival with a missed SQLite frame'],
  ['sent-direct', 'V10-GATE-03-DELTA-GRAPH-SENT: Cito animates a distinct literal sent receipt without fallback'],
  ['sent-fallback', 'Cito animates a distinct literal inbound receipt after sent-only OSC fallback'],
]) test(name, (t) => {
  const target = setupDom(t);
  const clock = animationClock(t);
  const project = createCitoProjection();
  const panel = { host_id: 'workstation', block_id: 'one', meta: { sid: 'alice-session' }, callsign: 'Alice' };
  const original = { hub: 'work', signal_id: 'packet-fallback', listener_id: 'alice', from_listener_id: 'bob',
    from_title: 'Bob', ts: 59000, preview: 'Ready' };
  const literal = 'work:packet-fallback';
  const panels = [{ ...panel, detail: { cito_tx: { hub: 'work', sig: literal, to: 'bob' } } }];
  const key = '["work","packet-fallback"]', collision = '["work","work:packet-fallback"]';
  let insertions = 0;
  const draw = (signals, currentPanels, expected, total, { observe = true, sent } = {}) => {
    const model = project({ daemon: true, hostId: panel.host_id, nowMs: 59000, ...signals && { db_status: 'ok', db: {
      listeners: [{ hub: 'work', listener_id: 'alice', session_id: 'alice-session', title: 'Alice' }], signals, sent,
    } } }, currentPanels);
    assert.deepEqual(model.signals.map(({ source, id, receipt_aliases }) => [source, id, receipt_aliases]),
      expected.map((row) => row.slice(0, 3)));
    assert.deepEqual(model.signals.filter((row) => Object.hasOwn(row, 'provisional_id'))
      .map(({ id, provisional_id }) => [id, provisional_id]), expected.filter((row) => row[3]).map((row) => [row[1], true]));
    if (!observe) return;
    renderCito(target, model, false, false, { panels: currentPanels });
    if (target.querySelector('.packet')) insertions++;
    assert.equal(insertions, total);
    clock.step(0);
    clock.step(650);
    assert.equal(target.querySelector('.packet'), undefined);
  };
  const cold = entry === 'cold';
  const missed = entry === 'missed';
  const sentOnly = entry.startsWith('sent-');
  if (!cold) draw([], [panel], [], 0);
  const preFallback = cold ? 0 : 1;
  if (sentOnly) {
    const sent = { hub: 'work', signal_id: original.signal_id, to_listener_id: 'bob' };
    draw([], panels, [['osc', key, [collision]]], 1, { sent: [sent] });
    if (entry === 'sent-direct') {
      const sentRows = [sent, { ...sent, signal_id: literal }];
      for (let repeat = 0; repeat < 2; repeat++) {
        draw([], panels, [['osc', collision, undefined]], 2, { sent: sentRows });
      }
      return;
    }
  } else {
    if (entry === 'SQLite-first') draw([original], [panel], [['sqlite', key, undefined]], 1);
    else if (!cold) draw(undefined, panels, [['osc', collision, undefined]], 1);
    draw([original], panels, [['sqlite', key, [collision]]], preFallback, { observe: !cold && !missed });
  }
  const fallback = [['osc', collision, [key], true]];
  draw(undefined, panels, fallback, preFallback);
  draw(undefined, panels, fallback, preFallback);

  const distinct = { ...original, signal_id: literal, ts: 58000, preview: 'Distinct delivery' };
  const retained = cold || missed || sentOnly ? [distinct] : [original, distinct];
  const recovered = retained.map(({ signal_id }) => ['sqlite', JSON.stringify(['work', signal_id]), undefined]);
  draw(retained, panels, recovered, preFallback + 1);
  draw(retained, panels, recovered, preFallback + 1);
  if (cold || missed) {
    // Without an alias, the original can only be suppressed by its canonical history key.
    draw([original], [panel], [['sqlite', key, undefined]], preFallback + 1);
  }
});

test('Cito Telegraph rows have exactly three columns, namespace arrows and safe Markdown previews', (t) => {
  const target = setupDom(t);
  const { model, options } = mesh();
  const [sample] = model.signals;
  const signals = Array.from({ length: 33 }, (_, i) => ({ ...sample, id: `signal-${i}`, ts: i === 1 ? null : sample.ts,
    unread: i === 2, acknowledged: i !== 2, text: i ? `Signal ${i}` : '**Ready `build`** [docs](https://example.com) <b>literal</b>' }));
  const snapshot = { ...model, signals };
  const render = (extra = {}) => renderCito(target, snapshot, false, true, { ...options, ...extra });
  render();
  const rows = withClass(target, 'signal');
  assert.equal(rows.length, 2);
  const [age, route, preview] = rows[0].children;
  assert.equal(rows[0].children.length, 3);
  assert.equal(age.textContent, '59s ago');
  assert.deepEqual(withClass(route, 'peer-handle').map((handle) => handle.textContent), ['◇ Alice', '@Human']);
  assert.equal(route.getAttribute('role'), 'group');
  assert.equal(route.getAttribute('aria-label'), '◇ Alice to @Human');
  assert.equal(route.querySelector('.cito-arrow').children[0].getAttribute('viewBox'), '0 0 12 8');
  assert.equal(preview.textContent, 'Ready build docs <b>literal</b>');
  assert.equal(descendants(preview).find(({ tag }) => tag === 'strong').textContent, 'Ready build');
  assert.ok(!descendants(preview).some(({ tag }) => ['a', 'b'].includes(tag)));
  assert.equal(rows[1].querySelector('.signal-unread').textContent, '● ');
  assert.equal(rows[1].querySelector('.signal-unread').getAttribute('aria-label'), 'Unread');
  assert.match(rows[1].title, /Unread · Signal 2$/);
  assert.doesNotMatch(target.textContent, /[╌▶]/);
  assert.equal(rows[0].title, '59s ago · ◇ Alice → @Human · Ack · Ready build docs <b>literal</b>');
  render({ compact: true });
  assert.equal(withClass(target, 'signal').length, 1);
  render({ full: true });
  const feed = target.querySelector('.cito-signals');
  assert.equal(feed.children.length, 30);
  assert.match(feed.children[1].title, /^Age unknown/);
  assert.equal(feed.className, 'cito-signals', 'the owning view scrolls the ledger');
  assert.equal(feed.tabIndex, undefined);
  const first = feed.children[0];
  const svg = target.querySelector('.topology');
  updateCitoAges(target, 60000);
  assert.match(first.title, /^1m ago/);
  assert.equal(first.querySelector('.cito-age').textContent, '1m');
  assert.equal(feed.children[1].querySelector('.cito-age').textContent, '—');
  assert.equal(first.getAttribute('style'), undefined);
  renderCito(target, { ...snapshot, now_ms: 61000 }, false, true, { ...options, full: true });
  assert.equal(target.querySelector('.cito-signals'), feed);
  assert.equal(feed.children[0], first);
  assert.equal(target.querySelector('.topology'), svg);
  updateCitoAges(target, 12 * 60_000);
  assert.equal(first.querySelector('.cito-age').textContent, '12m');
  updateCitoAges(target, 6 * 3_600_000);
  assert.equal(first.querySelector('.cito-age').textContent, '6h');
  assert.match(first.title, /^6h ago/);
  setGlobal(t, 'window', { innerWidth: 390, innerHeight: 844 });
  render({ full: true });
  assert.equal(feed.children[0], first, 'the responsive stylesheet does not require replacing ledger rows');
});

test('Cito preserves previews, Expand focus and caller-owned freshness', (t) => {
  const target = setupDom(t);
  const { model } = mesh();
  let clicks = 0;
  renderCito(target, model, false, false, { onExpand: () => clicks++ });
  const expand = target.querySelector('.cito-expand');
  const row = target.querySelector('.signal');
  assert.match(row.title, /Unread · \*\*Ready\*\*$/);
  assert.equal(row.children.length, 3);
  for (const icon of [createStatusIcon, undefined, () => null]) {
    renderCito(target, { ...model, unread_count: 0 }, false, false, { createStatusIcon: icon, onExpand: () => clicks++ });
    const arrow = target.querySelector('.signal').querySelector('.cito-arrow');
    if (icon === createStatusIcon) {
      assert.deepEqual([arrow.tag, arrow.className], ['span', 'ico cito-arrow']);
      const [svg] = arrow.children;
      assert.deepEqual([svg.tag, svg.getAttribute('viewBox')], ['svg', '0 0 12 8']);
      assert.deepEqual(svg.children.map(({ tag }) => tag), ['path']);
    } else assert.deepEqual([arrow.tag, arrow.className, arrow.textContent], ['span', 'cito-arrow', '→']);
  }
  expand.focus();
  renderCito(target, { ...model, db_status: 'stale' }, false, false, { onExpand: () => clicks += 2 });
  assert.equal(target.querySelector('.cito-status'), undefined, 'freshness is not inferred from the model');
  assert.equal(document.activeElement, expand);
  expand.click();
  assert.equal(clicks, 2);
  const edge = target.querySelector('.edge');
  renderCito(target, model, false, false, { citoUncertain: true });
  assert.equal(target.querySelector('.cito-status').textContent, 'STALE');
  assert.equal(target.querySelector('.cito-expand'), undefined);
  const svg = target.querySelector('.topology');
  assert.ok(hasClass(svg, 'stale'));
  assert.equal(svg.querySelector('.edge'), edge);
  assert.ok([...withClass(svg, 'edge'), ...withClass(svg, 'edge-underlay')].every((path) => path.getAttribute('style') === undefined));
  renderCito(target, model, false, false);
  assert.equal(hasClass(svg, 'stale'), false);
  assert.equal(svg.querySelector('.edge'), edge);
});
