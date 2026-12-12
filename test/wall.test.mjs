import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWall, wallRows, wallCommand } from '../web/wall.mjs';
import * as focus from '../web/focus-controller.mjs';
import * as planTools from '../src/core/plan-history.mjs';
import * as persona from '../src/core/persona.mjs';
import * as graph from '../web/cito-graph.mjs';
import * as model from '../web/model.mjs';

const panel = (id, state = 'working', role = 'engineer') => ({
  panel_key: id, session_id: id, callsign: id, host_id: 'workstation', display_state: state, meta: { persona: role },
});

test('remote normalizes Samsung aliases and leaves hardware Exit and unrelated shortcuts alone', () => {
  for (const keyCode of [19, 415, 10252]) assert.equal(wallCommand({ keyCode }), 'MediaPlayPause');
  for (const key of ['MediaPlayPause', 'MediaPlay', 'MediaPause', ' ']) assert.equal(wallCommand({ key }), 'MediaPlayPause');
  for (const key of ['Escape', 'Backspace', 'Back']) assert.equal(wallCommand({ key }), 'Back');
  assert.equal(wallCommand({ keyCode: 10009 }), 'Back');
  assert.equal(wallCommand({ keyCode: 10135 }), 'Setup');
  assert.equal(wallCommand({ key: 'F2' }), 'Setup');
  assert.equal(wallCommand({ keyCode: 428 }), 'ChannelDown');
  assert.equal(wallCommand({ keyCode: 427 }), 'ChannelUp');
  assert.equal(wallCommand({ keyCode: 10182, key: 'Escape' }), undefined);
  assert.equal(wallCommand({ key: 'Exit' }), undefined);
  assert.equal(wallCommand({ key: 't', metaKey: true }), undefined);
});

test('group membership uses persona IDs and host-scoped sessions, respects idle exceptions and filters', () => {
  const sleeping = { ...panel('a', 'idle'), age_sec: 1200 };
  const dozing = { ...panel('b', 'idle'), age_sec: 1200 };
  const first = { ...panel('c', 'working', 'architect'), session_id: 'shared' };
  const second = { ...panel('d', 'working', 'planner'), host_id: 'buildbox', session_id: 'shared' };
  const third = { ...panel('e', 'error', 'planner'), session_id: 'shared' };
  const data = { panels: [sleeping, dozing, first, second, third] };
  const ids = (by, show = 'all', host = 'all') => wallRows(data, by, show, host, p => p === dozing ? 1 : 0).map(p => p.panel_key);
  assert.deepEqual(ids('persona'), ['b', 'c', 'e', 'd', 'a']);
  assert.deepEqual(ids('session', 'active'), ['e', 'c', 'd']);
  assert.deepEqual(ids('host', 'working', 'buildbox'), ['d']);
  assert.deepEqual(ids('urgency'), ['e', 'c', 'd', 'b', 'a']);
  assert.deepEqual(ids('persona', 'urgent', 'buildbox'), []);
  data.omitted_sections = ['cito'];
  assert.deepEqual(ids('persona'), ['a', 'b', 'c', 'e', 'd']);
});

// Minimal browser surface to exercise the production remote dispatcher and
// actual DOM focus restoration without introducing a dependency on a TV SDK.
class Element extends EventTarget {
  constructor(tag) {
    super();
    this.tag = tag;
    this.className = '';
    this.style = {};
    this.attrs = new Map();
    this.children = [];
    this.text = '';
    this.scrollTop = 0;
    this.clientHeight = 500;
    this.scrollHeight = 1000;
    this.classList = {
      add: name => this.classList.toggle(name, true), remove: name => this.classList.toggle(name, false),
      toggle: (name, active) => {
        const tokens = new Set(this.className.split(' ').filter(Boolean));
        if (active) tokens.add(name);
        else tokens.delete(name);
        this.className = [...tokens].join(' ');
      },
    };
  }
  setAttribute(name, value) { this.attrs.set(name, value); }
  removeAttribute(name) { this.attrs.delete(name); }
  append(...children) { for (const el of children) { el.parentNode = this; this.children.push(el); } }
  remove() {
    this.parentNode.children = this.parentNode.children.filter(el => el !== this);
    this.parentNode = null;
  }
  replaceWith(next) {
    this.parentNode.children[this.parentNode.children.indexOf(this)] = next;
    next.parentNode = this.parentNode;
    this.parentNode = null;
  }
  get textContent() { return this.text + this.children.map(el => el.textContent).join(''); }
  set textContent(text) { this.text = String(text); this.children.forEach(el => { el.parentNode = null; }); this.children = []; }
  get firstChild() { return this.children[0]; }
  contains(el) { return this === el || this.children.some(child => child.contains(el)); }
  querySelectorAll(query) {
    return this.children.flatMap(el => [...(el.className.split(' ').includes(query.slice(1)) ? [el] : []), ...el.querySelectorAll(query)]);
  }
  querySelector(query) { return query.split(' ').reduce((base, token) => base?.querySelectorAll(token)[0], this); }
  focus() { document.activeElement = this; }
  blur() { document.activeElement = null; }
  click() { this.onclick(); }
}

function setup(t, embedded = false) {
  const root = new Element('div');
  const messages = [];
  const doc = Object.assign(new EventTarget(), { activeElement: null, hidden: false, documentElement: new Element('html'),
    createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag),
    createTextNode: () => new Element('text'), querySelector: () => null });
  const parent = { postMessage: data => messages.push(data) };
  const win = Object.assign(new EventTarget(), { matchMedia: () => ({ matches: false }), parent, innerWidth: 1920 });
  Object.assign(globalThis, { document: doc, window: win, location: { search: embedded ? '?embed=tizen&mount=test' : '?theme=light' },
    cancelAnimationFrame: () => {} });
  const fake = () => new Element('svg');
  const widgets = { paintHistory() {}, paintHostRack() {}, paintSeismograph() {} };
  let offset = 0;
  const advance = ms => { offset += ms; };
  const timed = { ...focus, updateFocus: (state, input) => focus.updateFocus(state, { ...input, now: input.now + offset }) };
  const controller = createWall({ root, ico: fake, avatar: fake, planFor: p => p?.plan, recentFor: () => [], roleName: id => id,
    focus: timed, model, widgets, persona, planTools, graph, markdown: { renderMarkdownInline: s => s }, exit() { messages.push('desktop'); } });
  t.after(() => {
    controller.destroy();
    for (const name of ['window', 'document', 'location', 'cancelAnimationFrame']) delete globalThis[name];
  });
  const fire = (target, type, attrs) => {
    const event = Object.assign(new Event(type, { cancelable: true }), attrs);
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const key = (key, attrs = {}) => fire(doc, 'keydown', { key, ...attrs });
  const send = (data, source = parent, mountId = 'test') => fire(win, 'message', { source, data: { mountId, ...data } });
  const view = query => root.querySelector(query);
  return { controller, key, send, messages, view, doc, win, parent, advance };
}

function fleet() {
  const panels = Array.from({ length: 8 }, (_, i) => panel('agent-' + i));
  panels[0].display_state = 'blocked';
  for (const i of [0, 1]) panels[i].plan = { project: 'project-' + i, total_phases: 1, done_phases: 0, complete: false,
    active: { id: 'P3', name: 'Validate', done: 1, claimed: 1, total: 2, steps: [{ id: 'P3.2', name: 'Verify', status: 'claimed' }] } };
  panels[0].detail = { subagents: [{ id: 'run', persona: 'reviewer', status: 'working' }] };
  panels[0].nunc = { count: 1, slots: [{ id: 'scope', head: 'Preview' }] };
  return { generated_at_ms: 100, summary: { complete_inventory: true, working: 1 }, panels,
    bootstrapping: false, stale: false, hosts: [{ host_id: 'workstation', reachable: true }] };
}

test('television keeps a remote pin across fresh snapshots and pages without wrapping', t => {
  const { controller, key, view, doc, messages } = setup(t);
  const data = fleet();
  controller.update(data);
  assert.equal(view('.wmode').textContent, 'Attention');
  assert.match(view('.wside').textContent, /Larva.*reviewer.*Nunc.*Preview/);
  assert.equal(view('.wproject').textContent, 'project-0');
  key('ArrowRight');
  assert.equal(doc.activeElement, view('.wbench'));
  key('ArrowDown');
  assert.equal(view('.wscroll').scrollTop, 120);
  controller.update(data);
  assert.equal(view('.wscroll').scrollTop, 120);
  key('Enter');
  assert.match(view('.wproject').textContent, /project-1/);
  assert.equal(view('.wscroll').scrollTop, 0);
  key('ArrowRight');
  assert.match(view('.wscroll').textContent, /Session/);
  key('ArrowRight');
  assert.match(view('.wscroll').textContent, /No Cito signals/);
  key('ArrowRight');
  assert.match(view('.wscroll').textContent, /Fleet Pulse/);
  key('ArrowRight');
  assert.match(view('.wscroll').textContent, /workstation.*CPU.*RAM/);
  key('ArrowLeft');
  assert.equal(doc.activeElement, view('.chosen'));
  key('ChannelDown');
  assert.match(doc.activeElement.textContent, /agent-6/);
  key('ChannelDown');
  assert.match(doc.activeElement.textContent, /agent-6/);
  key('ArrowDown');
  key('ArrowDown');
  assert.match(doc.activeElement.textContent, /agent-7/);
  key('ChannelUp');
  assert.match(doc.activeElement.textContent, /agent-0/);
  key('ArrowUp');
  assert.match(doc.activeElement.textContent, /Group/);
  key('ArrowRight');
  key('Enter');
  assert.match(doc.activeElement.textContent, /ShowActive/);
  key('ArrowDown');
  key('Enter');
  assert.equal(view('.wmode').textContent, 'Paused');
  key('F2');
  assert.match(view('.wsheet').textContent, /Display and remote/);
  key('Escape');
  assert.equal(view('.wmode').textContent, 'Paused');
  key('Escape');
  assert.equal(view('.wmode').textContent, 'Attention');
  key('Escape');
  assert.deepEqual(messages, ['desktop']);
});

test('Tizen checks mount and parent, preserves pause under overlays, reports loss and reannounces readiness', t => {
  const { controller, key, view, send, messages, win, parent, doc } = setup(t, true);
  const data = fleet();
  assert.deepEqual(messages, []);
  controller.update(data);
  const types = () => messages.map(m => m.type);
  assert.deepEqual(types(), ['fleet:ready', 'fleet:power-state']);
  const down = { type: 'fleet:tizen-key', key: 'ArrowDown', keyCode: 40 };
  send(down, {});
  send(down, parent, 'bad');
  assert.match(view('.chosen').textContent, /agent-0/);
  send(down);
  assert.match(view('.chosen').textContent, /agent-1/);
  key('Enter');
  key('F2');
  assert.equal(types().pop(), 'fleet:open-hub-setup');
  win.dispatchEvent(new Event('blur'));
  doc.activeElement = null;
  controller.update(data);
  assert.equal(doc.activeElement, null);
  send({ type: 'fleet:set-theme', theme: 'dark' });
  assert.match(view('.wall').className, /dark/);
  win.dispatchEvent(new Event('focus'));
  assert.equal(doc.activeElement, view('.chosen'));
  assert.equal(view('.wmode').textContent, 'Paused');
  assert.equal(key('Exit', { keyCode: 10182 }), false);
  key('Backspace');
  key('', { keyCode: 10009 });
  assert.equal(types().pop(), 'fleet:root-back');
  controller.update(data, { connected: false, lost: true });
  assert.equal(types().pop(), 'fleet:hub-lost');
  controller.update(data);
  assert.deepEqual(types().slice(-2), ['fleet:ready', 'fleet:power-state']);
  controller.update(null, { authRequired: true });
  assert.deepEqual(messages.pop(), { type: 'fleet:hub-lost', authRequired: true, mountId: 'test' });
});

test('quiet and dim require confirmed idle, tolerate absent Cito, and wake on remote activity', t => {
  const { controller, view, advance, key, messages } = setup(t, true);
  const data = { ...fleet(), summary: { complete_inventory: true, working: 0 }, panels: [panel('agent', 'idle')],
    cito: { source: 'disabled', unread_count: 0, actors: [], routes: [], signals: [], panel_bindings: {} } };
  controller.update(data);
  advance(181000);
  controller.update(data);
  assert.ok(view('.wambient'));
  advance(420000);
  controller.update(data);
  assert.match(view('.wall').className, /wall-dim/);
  assert.equal(messages[messages.length - 1].dim, true);
  key('ArrowDown');
  assert.ok(!view('.wambient'));
  assert.equal(messages[messages.length - 1].dim, false);
  const partial = { ...data, omitted_sections: ['cito'] };
  controller.update(partial);
  advance(601000);
  controller.update(partial);
  assert.ok(!view('.wambient'));
  assert.doesNotMatch(view('.wall').className, /wall-dim/);
});
