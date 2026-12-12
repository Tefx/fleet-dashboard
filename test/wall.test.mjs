import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWall, wallRows, wallCommand } from '../web/wall.mjs';
import * as focus from '../web/focus-controller.mjs';
import * as planTools from '../src/core/plan-history.mjs';
import * as persona from '../src/core/persona.mjs';
import * as graph from '../web/cito-graph.mjs';
import * as board from '../web/board.mjs';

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
  const draws = [];
  const network = { createNetwork(input) {
    const node = new Element('div');
    node.className = 'fleet-network';
    node.draw = () => {
      assert.ok(root.contains(node));
      draws.push(input);
    };
    return node;
  } };
  let offset = 0;
  const advance = ms => { offset += ms; };
  t.mock.method(performance, 'now', () => offset);
  const controller = createWall({ root, ico: fake, avatar: fake, planFor: p => p?.plan, recentFor: p => p.plan.recent_phases || [], roleName: id => id,
    focus, board, network, widgets, persona, planTools, graph, markdown: { renderMarkdownInline: s => s }, exit() { messages.push('desktop'); } });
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
  return { controller, key, send, messages, view, doc, win, parent, advance, draws };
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

test('the overview keeps the whole fleet visible while selection changes and opens detail on demand', t => {
  const { controller, key, view, doc, advance, draws } = setup(t);
  const data = fleet();
  data.panels[0].message = 'Review needed';
  data.panels[1].display_state = 'blocked';
  data.panels[0].plan.pipeline = [{ id: 'P3' }, { id: 'P4', name: 'Release', total: 2 }];
  data.panels[0].plan.phases = [{ id: 'P1', name: 'Old completion', status: 'done' }];
  data.panels[0].plan.recent_phases = [{ id: 'P2', name: 'Just finished', ts: 95 }];
  for (const i of [2, 3]) data.panels[i].plan = { project: 'project-' + i, complete: true, total_phases: 10, done_phases: 10 };
  data.cito = { lifecycle: 'running', unread_count: 1,
    actors: Array.from({ length: 14 }, (_, i) => ({ id: 'actor-' + i })),
    routes: Array.from({ length: 10 }, (_, i) => ({ from: 'actor-' + i, to: 'actor-' + (i + 1) })),
    signals: [{ unread: true, from_label: 'Alice', toActor: 'actor-0', to_label: 'Bob', text: 'Check changes', ts: 70 }] };
  data.cito.actors[0].panel_key = 'agent-0';
  data.events = [{ ts: 98, actor: 'Builder', action: 'Tests passed' }];
  controller.update(data);
  assert.equal(view('.wstage').querySelectorAll('.wrow').length, 8);
  assert.equal(view('.wboard').querySelectorAll('.wproject-row').length, 4);
  assert.match(view('.wsummary').textContent, /Hosts1\/1Larva1Nunc1/);
  assert.match(view('.wboard').textContent, /project-0.*Validate.*Release.*Just finished.*project-1.*project-2.*project-3/);
  assert.doesNotMatch(view('.wboard').textContent, /Old completion/);
  assert.match(view('.wnetwork').textContent, /14 actors.*10 routes.*1 unread/);
  assert.match(view('.wactivity').textContent, /Review needed.*Alice → agent-0.*Check changes.*Tests passed/);
  assert.doesNotMatch(view('.wactivity').textContent, /Bob/);
  assert.match(view('.wproject-row').textContent, /Needs input · agent-0/);
  assert.equal(draws.length, 1);
  assert.ok(draws[0].compact && draws[0].tv);
  assert.equal(draws[0].cito, data.cito);
  const first = view('.wproject-row');
  advance(11000);
  controller.update(data);
  assert.match(view('.chosen').textContent, /agent-1/);
  assert.equal(view('.wproject-row'), first);
  assert.equal(draws.length, 1);
  key('ArrowDown');
  assert.ok(view('.woverview'));
  key('ArrowRight');
  assert.equal(doc.activeElement, view('.wbench'));
  assert.match(view('.wside').textContent, /Alice → agent-0/);
  assert.match(view('.wproject').textContent, /project-2/);
  key('ArrowLeft');
  assert.ok(view('.woverview'));
  assert.equal(draws.length, 2);
  controller.update({ ...data, omitted_sections: ['cito'] });
  assert.ok(!view('.fleet-network'));
  assert.match(view('.wnetwork').textContent, /Cito omitted.*workstation/);
  assert.doesNotMatch(view('.wactivity').textContent, /Check changes/);
});

test('compact overview keeps nine projects on screen, with scoped names and detailed plans on Right', t => {
  const { controller, view, key, advance } = setup(t);
  const data = fleet();
  data.panels.push(panel('agent-8'));
  const sample = data.panels[0].plan;
  for (const [i, p] of data.panels.entries()) {
    p.plan = { ...sample, project: i < 2 ? 'Build' : 'Service ' + i };
    p.repo_name = 'repo-' + i;
  }
  controller.update(data);
  assert.equal(view('.wbanks').querySelectorAll('.wproject-row').length, 9);
  assert.match(view('.wboard').textContent, /Build.*repo-0.*Build.*repo-1/);
  const first = view('.wproject-row');
  advance(21000);
  controller.update(data);
  assert.equal(view('.wproject-row'), first);
  assert.match(view('.wboard').textContent, /Service 8/);
  key('ArrowRight');
  for (let i = 0; i < 7; i++) key('Enter');
  assert.match(view('.wproject').textContent, /Service 7/);
  advance(91000);
  controller.update(data);
  assert.ok(view('.woverview'));
  assert.ok(!view('.wbench'));
  for (const p of data.panels) p.plan = null;
  controller.update(data);
  assert.match(view('.wboard').textContent, /Sessions/);
  assert.doesNotMatch(view('.woverview').textContent, /Vectl|Service 7|No Cito/);
});

test('passive overview visits every project above ten, and freezes the board on pause', t => {
  const { controller, view, key, advance } = setup(t);
  const data = fleet();
  data.panels = Array.from({ length: 13 }, (_, i) => ({ ...panel('worker-' + i),
    plan: { ...data.panels[0].plan, project: 'Build ' + (100 + i) } }));
  controller.update(data);
  const names = () => view('.wboard').querySelectorAll('.wstrong').map(node => node.textContent);
  const start = names();
  assert.equal(start.length, 7);
  advance(21000);
  controller.update(data);
  const end = names();
  assert.deepEqual([...start, ...end], data.panels.map(p => p.plan.project));
  key('Enter');
  advance(21000);
  controller.update(data);
  assert.deepEqual(names(), end);
  key('Back');
  advance(21000);
  controller.update(data);
  assert.deepEqual(names(), start);
});

test('television keeps a remote pin across fresh snapshots and pages without wrapping', t => {
  const { controller, key, view, doc, messages } = setup(t);
  const data = fleet();
  data.panels.push(panel('agent-8'), panel('agent-9'), panel('agent-10'));
  controller.update(data);
  assert.equal(view('.wmode').textContent, 'Attention');
  assert.equal(view('.wstage').querySelectorAll('.wrow').length, 9);
  key('ArrowRight');
  assert.match(view('.wside').textContent, /Larva.*reviewer.*Nunc.*Preview/);
  assert.equal(view('.wproject').textContent, 'project-0');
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
  assert.match(doc.activeElement.textContent, /agent-9/);
  key('ChannelDown');
  assert.match(doc.activeElement.textContent, /agent-9/);
  key('ArrowDown');
  key('ArrowDown');
  assert.match(doc.activeElement.textContent, /agent-10/);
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
