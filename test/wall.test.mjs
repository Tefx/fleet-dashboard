import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as layout from '../web/frame-layout.mjs';
import * as cast from '../web/frame-cast.mjs';
const { stageLayout } = layout;
import { createWall, wallCommand } from '../web/wall.mjs';
import * as focus from '../web/focus-controller.mjs';
import * as planTools from '../src/core/plan-history.mjs';
import * as persona from '../src/core/persona.mjs';
import * as graph from '../web/cito-graph.mjs';
import * as board from '../web/board.mjs';
import { hostSensorReadings } from '../web/canvas-widgets.mjs';
import * as stability from '../web/stage-stability.mjs';
import * as workshopScroll from '../web/workshop-scroll.mjs';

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
  const ids = (by, show = 'all', host = '') =>
    board.wallGroups(data, by, show, host).flatMap(([, rows]) => rows.map(p => p.panel_key));
  assert.deepEqual(ids('persona'), ['c', 'a', 'b', 'e', 'd']);
  assert.deepEqual(ids('session', 'active'), ['d', 'e', 'c']);
  assert.deepEqual(ids('host', 'working', 'buildbox'), ['d']);
  assert.deepEqual(ids('urgency'), ['e', 'c', 'd', 'a', 'b']);
  assert.deepEqual(ids('persona', 'urgent', 'buildbox'), []);
  assert.deepEqual(ids('persona', 'idle'), ['a', 'b']);
  assert.equal(board.isResting(sleeping, 0), true);
  assert.equal(board.isResting(dozing, 1), false);
  data.panels.push(panel('lead', 'working', 'vectl-orchestrator'));
  assert.deepEqual(ids('persona').slice(0, 2), ['c', 'lead']);
});

// Minimal browser surface to exercise the production remote dispatcher and
// actual DOM focus restoration without introducing a dependency on a TV SDK.
class Element extends EventTarget {
  constructor(tag) {
    super();
    this.tag = tag;
    this.className = '';
    this.dataset = {};
    this.style = { setProperty(name, value) { this[name] = value; } };
    this.attrs = new Map();
    this.children = [];
    this.text = '';
    this.scrollTop = 0;
    this.clientHeight = 500;
    this.scrollHeight = 1000;
    this.classList = {
      contains: name => this.className.split(' ').includes(name),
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
  append(...children) { for (const el of children) this.insertBefore(el, null); }
  insertBefore(el, reference) {
    if (el === reference) return;
    if (el.parentNode) el.remove();
    el.parentNode = this;
    this.children.splice(reference ? this.children.indexOf(reference) : this.children.length, 0, el);
  }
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
  getBoundingClientRect() { return { height: this.clientHeight, bottom: this.clientHeight }; }
  contains(el) { return this === el || this.children.some(child => child.contains(el)); }
  querySelectorAll(query) {
    return this.children.flatMap(el => [...(el.className.split(' ').includes(query.slice(1)) ? [el] : []), ...el.querySelectorAll(query)]);
  }
  querySelector(query) { return query.split(' ').reduce((base, token) => base?.querySelectorAll(token)[0], this); }
  focus() { document.activeElement = this; }
  blur() { document.activeElement = null; }
  click() { this.onclick(); }
}

function setup(t, embedded = false, options = '') {
  const root = new Element('div');
  const messages = [];
  const doc = Object.assign(new EventTarget(), { activeElement: null, hidden: false, documentElement: new Element('html'),
    createElement: tag => new Element(tag), createElementNS: (_, tag) => new Element(tag),
    createTextNode: () => new Element('text'), querySelector: () => null });
  const parent = { postMessage: data => messages.push(data) };
  const win = Object.assign(new EventTarget(), { matchMedia: () => ({ matches: false }), parent, innerWidth: 1920, innerHeight: 1080 });
  Object.assign(globalThis, { document: doc, window: win, location: { search: (embedded ? '?embed=tizen&mount=test' : '?theme=light') + options },
    getComputedStyle: () => ({ rowGap: '10px', paddingBottom: '6px' }),
    cancelAnimationFrame: () => {} });
  const fake = () => new Element('svg');
  const widgets = { hostSensorReadings, paintHistory() {}, paintHostRack() {}, paintSeismograph() {} };
  const draws = [];
  const workshops = [];
  const network = { drawWorkshop(stage, model, selected) {
    assert.ok(root.contains(stage));
    workshops.push({ stage, model, selected });
    if (!stage.querySelector('.workshop-lines')) {
      const lines = new Element('svg');
      lines.className = 'workshop-lines';
      stage.append(lines);
    }
  }, createNetwork(input) {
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
  const controller = createWall({ root, layout, cast, personas: { portraitId: p => p.meta?.persona || 'general' }, ico: fake, avatar: fake, planFor: p => p?.plan, recentFor: p => p.plan.recent_phases || [], roleName: id => id,
    focus, board, network, widgets, persona, planTools, graph, stability, workshopScroll,
    markdown: { renderMarkdownInline: s => s }, exit() { messages.push('desktop'); } });
  t.after(() => {
    controller.destroy();
    for (const name of ['window', 'document', 'location', 'cancelAnimationFrame', 'getComputedStyle']) delete globalThis[name];
  });
  const fire = (target, type, attrs) => {
    const event = Object.assign(new Event(type, { cancelable: true }), attrs);
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const key = (key, attrs = {}) => fire(doc, 'keydown', { key, ...attrs });
  const send = (data, source = parent, mountId = 'test') => fire(win, 'message', { source, data: { mountId, ...data } });
  const view = query => root.querySelector(query);
  return { controller, key, send, messages, view, doc, win, parent, advance, draws, workshops };
}

function fleet() {
  const panels = Array.from({ length: 8 }, (_, i) => panel('agent-' + i));
  for (const p of panels.slice(0, 4)) p.meta.persona = 'orchestrator';
  panels[0].display_state = 'blocked';
  for (const i of [0, 1]) panels[i].plan = { project: 'project-' + i, total_phases: 1, done_phases: 0, complete: false,
    active: { id: 'P3', name: 'Validate', done: 1, claimed: 1, total: 2, steps: [{ id: 'P3.2', name: 'Verify', status: 'claimed' }] } };
  panels[0].detail = { subagents: [{ id: 'run', persona: 'reviewer', status: 'working' }] };
  panels[0].nunc = { count: 1, slots: [{ id: 'scope', head: 'Preview' }] };
  return { generated_at_ms: 100, summary: { complete_inventory: true, working: 1 }, panels,
    bootstrapping: false, stale: false, hosts: [{ host_id: 'workstation', reachable: true }] };
}

test('the overview keeps the whole fleet visible while selection changes and opens detail on demand', t => {
  const { controller, key, view, doc, advance, draws } = setup(t, false, '&layout=standard');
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
  assert.deepEqual(view('.wstage').querySelectorAll('.wstation').map(card => card.style.gridColumn),
    ['span 2', 'span 2', 'span 2', 'span 2', 'span 2', 'span 2', 'span 3', 'span 3']);
  assert.ok(!view('.wkeys'));
  assert.match(view('.wfoot').textContent, /2 need attention/);
  assert.equal(view('.wstage').querySelectorAll('.winline-plan').length, 4);
  assert.match(view('.wsummary').textContent, /Hosts1\/1Larva1Nunc1/);
  assert.match(view('.wstage').textContent, /project-0.*Validate.*Release.*Just finished.*project-1.*project-2.*project-3/);
  assert.doesNotMatch(view('.wstage').textContent, /Old completion/);
  assert.match(view('.wnetwork').textContent, /14 actors.*10 routes.*1 unread/);
  assert.match(view('.wactivity').textContent, /Review needed.*Alice → agent-0.*Check changes.*Tests passed/);
  assert.doesNotMatch(view('.wactivity').textContent, /Bob/);
  assert.match(view('.chosen').textContent, /agent-0.*Needs input.*Vectl.*project-0/);
  assert.equal(draws.length, 1);
  assert.ok(draws[0].compact && draws[0].tv);
  assert.equal(draws[0].cito, data.cito);
  const first = view('.winline-plan');
  advance(11000);
  controller.update(data);
  assert.match(view('.chosen').textContent, /agent-1/);
  assert.equal(view('.winline-plan'), first);
  assert.equal(draws.length, 1);
  key('ArrowRight');
  assert.match(view('.wfoot').textContent, /Move.*OKDetails.*Pause.*Controls/);
  assert.ok(view('.woverview'));
  key('Enter');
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

test('TV station badges and routes follow canonical bindings, selection and Cito availability', t => {
  const { controller, key, view, workshops } = setup(t);
  const data = fleet();
  data.cito = {
    lifecycle: 'running', unread_count: 3, panel_bindings: { 'agent-0': [{ unread_count: 2 }, { unread_count: 1 }] },
    actors: [{ id: 'one', panel_key: 'agent-0' }, { id: 'two', panel_key: 'agent-1' }],
    routes: [{ from: 'one', to: 'two' }],
  };
  controller.update(data);
  assert.equal(view('.workshop'), view('.wstage'));
  assert.equal(view('.station').dataset.panelKey, 'agent-0');
  assert.equal(view('.station').dataset.state, 'blocked');
  assert.equal(view('.station-pilot .station-mail').textContent, '3');
  assert.equal(view('.workshop').querySelectorAll('.station-mail').length, 1);
  assert.equal(workshops[0].selected.panel_key, 'agent-0');
  assert.equal(workshops[0].model, data.cito);
  controller.update(data);
  assert.equal(workshops.length, 1);
  key('ArrowRight');
  assert.equal(workshops[1].selected.panel_key, 'agent-1');
  key('Enter');
  assert.ok(!view('.workshop-lines'));
  key('ArrowLeft');
  assert.ok(view('.workshop-lines'));
  controller.update({ ...data, omitted_sections: ['cito'] });
  assert.ok(!view('.workshop-lines'));
  assert.ok(!view('.station-mail'));
});

test('twenty TV seats retain independent rows and Cito geometry during live task updates', t => {
  const { controller, key, view, draws, workshops, doc } = setup(t);
  const data = fleet();
  while (data.panels.length < 20) data.panels.push(panel('agent-' + data.panels.length));
  data.panels.forEach(p => { p.age_sec = 1; });
  data.cito = {
    lifecycle: 'running', unread_count: 0,
    actors: [{ id: 'a', panel_key: 'agent-0' }, { id: 'b', panel_key: 'agent-1' }, { id: 'h', kind: 'human' }],
    routes: [{ from: 'a', to: 'b' }, { from: 'a', to: 'h' }], signals: [],
  };
  controller.update(data);
  key('ArrowRight');
  const selected = view('.chosen'), stage = view('.wstage');
  const rows = () => stage.querySelectorAll('.wrow');
  const initialDraws = draws.length, initialLines = workshops.length;
  let replacements = 0;
  for (let i = 1; i <= 10; i++) {
    const before = rows();
    data.panels.forEach(p => { p.age_sec++; });
    data.panels[15].message = 'Current task ' + i;
    data.cito.signals.push({ fromActor: 'a', toActor: 'b', text: 'Progress ' + i });
    controller.update(data);
    const after = rows();
    replacements += after.filter((row, index) => row !== before[index]).length;
    assert.equal(after.length, 20);
    assert.match(after.find(row => row.dataset.panelKey === 'agent-15').textContent, new RegExp('Current task ' + i));
    assert.equal(view('.wage').textContent, (i + 1) + 's');
  }
  t.diagnostic('Changed rows ' + replacements + '/200, rail draws ' + (draws.length - initialDraws) +
    ', route draws ' + (workshops.length - initialLines));
  assert.ok(replacements <= 10);
  assert.equal(draws.length, initialDraws);
  assert.equal(workshops.length, initialLines);
  assert.equal(view('.chosen'), selected);
  assert.equal(doc.activeElement, selected);

  data.cito.signals.push({ fromActor: 'a', toActor: 'h', text: 'Please review' });
  controller.update(data);
  assert.equal(draws.length, initialDraws + 1);
  assert.equal(workshops.length, initialLines);
  data.cito.routes[0].bidirectional = true;
  controller.update(data);
  assert.equal(workshops.length, initialLines + 1);
  data.cito.lifecycle = 'stale';
  controller.update(data);
  assert.equal(workshops.length, initialLines + 2);
  assert.equal(workshops[workshops.length - 1].model.stale, true);
});

test('changes in letter width and task copy keep the featured portrait and its station mounted', t => {
  const { controller, view, workshops, key, doc } = setup(t);
  const data = fleet();
  data.panels = data.panels.slice(0, 3);
  data.cito = {
    lifecycle: 'running',
    actors: [{ id: 'a', panel_key: 'agent-0' }, { id: 'b', panel_key: 'agent-1' }],
    routes: [{ from: 'a', to: 'b', unread: 1 }], panel_bindings: { 'agent-1': { unread_count: 1 } },
  };
  controller.update(data);
  assert.equal(view('.station-mail').textContent, '1');
  key('ArrowRight');
  const first = workshops.length;
  const scene = view('.wmural'), selected = view('.lifted');
  assert.ok(scene && selected);
  data.cito.panel_bindings['agent-1'].unread_count = 12;
  controller.update(data);
  assert.equal(view('.station-mail').textContent, '12');
  assert.equal(workshops.length, first + 1);
  data.panels[2].message = 'Updated task';
  controller.update(data);
  assert.match(view('.wstage').textContent, /Updated task/);
  assert.equal(view('.wmural'), scene);
  assert.equal(view('.lifted'), selected);
  assert.equal(view('.chosen'), doc.activeElement);
});

test('the owner shows concurrent phases once and keeps the actual next phase separate', t => {
  const { controller, key, view } = setup(t);
  const data = fleet();
  data.panels = data.panels.slice(0, 3);
  data.panels[0].plan.pipeline = [
    { id: 'P3', status: 'active' },
    { id: 'P4', name: 'Release', status: 'pending' },
    { id: 'P5', name: 'Package', status: 'active', done: 1, total: 6 },
    { id: 'P6', name: 'Migrate', claimed: 1, done: 3, total: 7 },
    { id: 'P6', name: 'Migrate', claimed: 1, done: 3, total: 7 },
  ];
  controller.update(data);
  const owner = view('.chosen');
  assert.equal(owner.querySelectorAll('.wbranch').length, 2);
  assert.match(owner.querySelector('.wparallel').textContent, /P5.*Package.*1\/6.*P6.*Migrate.*3\/7/);
  assert.match(owner.querySelector('.wnext').textContent, /P4.*Release/);
  key('Enter');
  assert.match(view('.wplan').textContent, /Also in progress.*Package.*Migrate.*Validate.*Up next.*Release/);
});

test('the TV distinguishes missing parallel details from queued phases and a missing lead', t => {
  const { controller, key, view } = setup(t);
  const data = fleet();
  data.panels = data.panels.slice(0, 2);
  data.panels[0].plan = {
    project: 'Service', parallel_count: 4, more_phases: 4,
    parallel: [
      { id: 'P1', status: 'active', name: 'Review', done: 2, total: 3 },
      { id: 'P2', status: 'in_progress', name: 'Audit', done: 3, total: 4 },
    ],
  };
  controller.update(data);
  assert.match(view('.chosen').textContent, /P1.*Review.*2\/3.*P2.*Audit.*3\/4.*\+2/);
  key('Enter');
  assert.match(view('.wplan').textContent, /In progress.*4 phases.*Review.*Audit.*\+2 running phases without details/);
  assert.doesNotMatch(view('.wplan').textContent, /unavailable|Up next|other open phase/i);
});

test('a legacy counter reports steps outside the lead without claiming a phase count', t => {
  const { controller, key, view } = setup(t);
  const data = fleet();
  data.panels = data.panels.slice(0, 2);
  const plan = data.panels[0].plan;
  Object.assign(plan, { total_phases: 3, pipeline: [plan.active], more_phases: 2, rem_claimed_steps: 4 });
  controller.update(data);
  assert.match(view('.chosen').textContent, /3 claims elsewhere/);
  key('Enter');
  assert.match(view('.wplan').textContent, /3 steps claimed in other phases/);
  assert.match(view('.wplan').textContent, /\+2 open phases not shown/);
  assert.doesNotMatch(view('.wplan').textContent, /Also in progress|3 running phases/);
});

test('compact overview keeps nine projects on screen, with scoped names and detailed plans on OK', t => {
  const { controller, view, key, advance } = setup(t);
  const data = fleet();
  data.panels.push(panel('agent-8'));
  const sample = data.panels[0].plan;
  for (const [i, p] of data.panels.entries()) {
    p.meta.persona = 'vectl-orchestrator';
    p.plan = { ...sample, project: i < 2 ? 'Build' : 'Service ' + i };
    p.repo_name = 'repo-' + i;
  }
  controller.update(data);
  assert.equal(view('.wstage').querySelectorAll('.winline-plan').length, 9);
  assert.equal(view('.wstage').querySelectorAll('.wstation').filter(card => card.style.gridColumn === 'span 2').length, 9);
  assert.match(view('.wstage').textContent, /Build.*repo-0.*Build.*repo-1/);
  const first = view('.winline-plan');
  advance(21000);
  controller.update(data);
  assert.equal(view('.winline-plan'), first);
  assert.match(view('.wstage').textContent, /Service 8/);
  key('Enter');
  for (let i = 0; i < 7; i++) key('Enter');
  assert.match(view('.wproject').textContent, /Service 7/);
  advance(91000);
  controller.update(data);
  assert.ok(view('.woverview'));
  assert.ok(!view('.wbench'));
  for (const p of data.panels) p.plan = null;
  controller.update(data);
  assert.ok(!view('.winline-plan'));
  assert.doesNotMatch(view('.woverview').textContent, /Vectl|Service 7|No Cito/);
});

test('only owners show Vectl progress, while linked agents and unowned reports retain their details', t => {
  const { controller, view, key } = setup(t, false, '&layout=standard');
  const data = fleet();
  const owner = data.panels[0];
  owner.cwd = '/workspace/example';
  const worker = { ...panel('worker'), cwd: owner.cwd, plan: { ...owner.plan, done_steps: 40 } };
  const orphan = { ...panel('reporter'), plan: { ...owner.plan, project: 'Unassigned' } };
  data.panels = [owner, worker, orphan, panel('other')];
  controller.update(data);
  const roster = view('.wstage');
  assert.equal(roster.querySelectorAll('.winline-plan').length, 1);
  assert.match(roster.textContent, /Following agent-0/);
  key('ArrowRight');
  assert.ok(!view('.chosen').querySelector('.winline-plan'));
  key('Enter');
  assert.match(view('.wproject').textContent, /project-0.*agent-0/);
  assert.match(view('.wside').textContent, /agent-0/);
  assert.match(view('.wchange').textContent, /2 projects/);
  key('ArrowLeft');
  assert.match(view('.chosen').textContent, /worker/);
  key('ArrowDown');
  key('ArrowLeft');
  key('Enter');
  assert.match(view('.wproject').textContent, /Unassigned.*Reported by reporter/);
  key('ArrowLeft');
  key('ArrowRight');
  key('Enter');
  assert.match(view('.wbench').textContent, /Session.*other/);
});

test('host telemetry survives navigation, stale readings, duplicate labels and absent samples', t => {
  const { controller, view } = setup(t);
  const data = fleet();
  const host = data.hosts[0];
  host.sys = { cpu_pct: 31, mem_pct: 65, load1: 2.34, cpu_temp_c: 47.5, fan_rpm: 0 };
  host.active_agents = 3;
  data.hosts.push({ host_id: 'workstation', reachable: true, eco: true, active_agents: 0 },
    { host_id: 'runner', reachable: false, active_agents: null });
  controller.update(data);
  const loads = view('.whosts');
  const cards = loads.querySelectorAll('.whost-load');
  assert.deepEqual(cards.map((card) => card.querySelector('.host-active-count').textContent), ['3', '0', '—']);
  assert.match(cards[0].attrs.get('aria-label'), /3 active agents/);
  assert.match(cards[0].textContent, /CPU 31%RAM 65%Load 2.3/);
  assert.match(cards[1].textContent, /workstation #2.*CPU —RAM —Load —/);
  assert.match(loads.textContent, /runnerOffline/);
  assert.match(cards[0].attrs.get('aria-label'), /CPU temp 47\.5 °C · Fastest fan 0 RPM/);
  assert.doesNotMatch(cards[1].attrs.get('aria-label'), /temp|RPM/);
  cards[0].click();
  const details = view('.wbench').querySelectorAll('.whost');
  assert.match(details[0].textContent, /CPU temp 47\.5 °CFastest fan 0 RPM/);
  assert.doesNotMatch(details[1].textContent, /temp|RPM/);
  assert.equal(view('.whosts'), loads);
  controller.update({ ...data, stale: true });
  assert.match(loads.textContent, /workstationStale/);
});

test('TV balances every row through 24 stations and adds session context on small stages', t => {
  const { controller, view } = setup(t, false, '&layout=standard');
  const data = fleet();
  data.panels[0].detail.intent = 'Review the handoff';
  data.panels.push(...Array.from({ length: 16 }, (_, i) => panel('agent-' + (i + 8))));
  for (let n = 1; n <= 24; n++) {
    const layout = stageLayout(n);
    assert.equal(layout.lines, n <= 3 ? 1 : n <= 6 ? 2 : n <= 12 ? 3 : 4);
    assert.equal(layout.columns, Math.ceil(n / layout.lines));
    assert.equal(layout.spans.length, n);
    let width = 0;
    for (const span of layout.spans) {
      assert.ok(Number.isInteger(span) && span > 0);
      width += span;
      assert.ok(width <= layout.tracks);
      if (width === layout.tracks) width = 0;
    }
    assert.equal(width, 0);
    controller.update({ ...data, panels: data.panels.slice(0, n) });
    const stage = view('.wstage');
    assert.equal(stage.querySelectorAll('.wstation').length, n);
    assert.equal(stage.querySelectorAll('.wcontext').length, n <= 3 ? n : 0);
    if (n <= 3) assert.match(view('.wcontext').textContent, /Review the handoff.*reviewer.*Preview.*workstation/);
    assert.equal(stage.querySelectorAll('.wpage').length, 0);
    assert.equal(stage.querySelectorAll('.winline-plan').length, Math.min(n, 2));
  }
});

test('arrows navigate the actual seats, retaining a column across a narrower last row', t => {
  const { controller, key, view, doc } = setup(t, false, '&layout=standard');
  const data = fleet();
  controller.update(data);
  function move(direction, id) {
    key('Arrow' + direction);
    assert.equal(view('.chosen').dataset.panelKey, 'agent-' + id);
    assert.equal(doc.activeElement, view('.chosen'));
  }
  move('Left', 0);
  move('Right', 1);
  move('Down', 4);
  move('Down', 7);
  controller.update(data);
  move('Up', 4);
  move('Right', 5);
  move('Right', 5);
  move('Down', 7);
  move('Left', 6);
  move('Down', 6);
  move('Up', 3);
  key('Enter');
  assert.equal(doc.activeElement, view('.wbench'));
  key('Escape');
  assert.equal(doc.activeElement, view('.chosen'));
  assert.equal(doc.activeElement.dataset.panelKey, 'agent-3');
  move('Up', 0);
  key('ArrowUp');
  assert.match(doc.activeElement.textContent, /Group/);
});

test('a remote without media keys can cancel a menu, recover an empty filter and pause or resume rotation', t => {
  const { controller, key, view, doc, advance } = setup(t);
  controller.update(fleet());
  key('ArrowUp');
  key('Enter');
  assert.match(doc.activeElement.textContent, /Persona/);
  key('ArrowDown');
  key('Escape');
  assert.match(doc.activeElement.textContent, /GroupPersona/);
  key('ArrowRight');
  key('Enter');
  for (let i = 0; i < 5; i++) key('ArrowDown');
  key('Enter');
  assert.match(view('.wempty').textContent, /No agents match/);
  assert.match(doc.activeElement.textContent, /ShowIdle/);
  key('Enter');
  for (let i = 0; i < 5; i++) key('ArrowUp');
  key('Enter');
  assert.match(doc.activeElement.textContent, /ShowAll/);
  key('ArrowRight');
  key('ArrowRight');
  key('Enter');
  advance(100000);
  controller.update(fleet());
  assert.equal(view('.wmode').textContent, 'Paused');
  assert.equal(view('.wpause').textContent, 'Resume');
  key('ArrowUp');
  for (let i = 0; i < 3; i++) key('ArrowRight');
  key('Enter');
  assert.equal(view('.wmode').textContent, 'Attention');
  assert.equal(view('.wpause').textContent, 'Pause');
});

test('small companions expose counts and roles on the stage and retain run details in Inspect', t => {
  const { controller, key, view } = setup(t);
  const data = fleet();
  const owner = data.panels[0];
  owner.meta.sub = 4;
  owner.detail.subagents = [
    { id: 'private-run', persona: 'reviewer', active_tool: 'test-tool', phase: 'test-phase', model: 'test-model' },
    { persona: 'reviewer' }, { persona: 'planner' },
  ];
  controller.update(data);
  assert.equal(view('.wcompanions').querySelectorAll('.frame-child').length, 2);
  assert.match(view('.wspot').textContent, /Larva 4.*2× reviewer.*planner.*\+1/);
  assert.doesNotMatch(view('.wmain').textContent, /private-run|test-tool|test-phase|test-model/);
  key('ArrowRight');
  assert.match(view('.wactivity').textContent, /Larva 4.*2× reviewer.*planner/);
  assert.doesNotMatch(view('.wmain').textContent, /private-run|test-tool|test-phase|test-model/);
  key('ArrowLeft');
  key('Enter');
  assert.doesNotMatch(view('.wside').textContent, /private-run|test-tool|test-phase|test-model/);
  key('ArrowRight');
  assert.match(view('.wscroll').textContent, /private-run.*test-phase.*test-model.*test-tool/);
});

test('the idle strip keeps active agents together and returns to the prior seat with Back', t => {
  const { controller, key, view, doc } = setup(t, false, '&layout=standard');
  const data = fleet();
  data.panels.push(...Array.from({ length: 20 }, (_, i) => panel('agent-' + (i + 8), 'idle')));
  controller.update(data);
  assert.equal(view('.wstage').querySelectorAll('.wstation').length, 8);
  assert.match(view('.widle').textContent, /Idle 20/);
  key('ArrowDown');
  key('ArrowDown');
  const selected = view('.chosen').textContent;
  key('ArrowDown');
  assert.equal(doc.activeElement, view('.widle'));
  key('Enter');
  assert.equal(view('.wstage').querySelectorAll('.wstation').length, 20);
  assert.ok(!view('.widle'));
  key('Back');
  assert.equal(view('.chosen').textContent, selected);
  assert.match(view('.widle').textContent, /Idle 20/);
  data.panels[8].display_state = 'working';
  controller.update(data);
  assert.match(view('.widle').textContent, /Idle 19/);
  assert.equal(view('.wstage').querySelectorAll('.wstation').length, 9);
});

test('temporary idle browsing returns to active work after the remote pin expires', t => {
  const { controller, key, view, advance } = setup(t);
  const data = fleet();
  data.panels.push(panel('rest', 'idle'), { ...panel('reminder', 'idle'), meta: { rem: 1 } });
  controller.update(data);
  assert.match(view('.widle').textContent, /Idle 1/);
  key('ArrowDown');
  key('ArrowDown');
  key('ArrowDown');
  key('Enter');
  assert.equal(view('.wstage').querySelectorAll('.wstation').length, 1);
  assert.match(view('.chosen').textContent, /rest/);
  advance(91_000);
  controller.update(data);
  assert.equal(view('.wstage').querySelectorAll('.wstation').length, 9);
  assert.match(view('.chosen').textContent, /agent-0/);
});

test('large fleets turn pages without input and pause freezes even an idle page with uncertain mail', t => {
  const { controller, key, view, advance } = setup(t);
  const data = fleet();
  data.cito = { lifecycle: 'degraded' };
  data.panels.push(...Array.from({ length: 20 }, (_, i) => panel('agent-' + (i + 8), 'idle')));
  controller.update(data);
  assert.match(view('.wstage-top').textContent, /1 \/ 2/);
  advance(21000);
  controller.update(data);
  assert.match(view('.wstage-top').textContent, /2 \/ 2/);
  assert.match(view('.chosen').textContent, /agent-14/);
  assert.match(view('.wfoot').textContent, /needs attention/);
  key('MediaPlayPause');
  advance(95000);
  controller.update(data);
  assert.match(view('.chosen').textContent, /agent-14/);
  key('Escape');
  assert.match(view('.chosen').textContent, /agent-0/);
});

test('a manual Scroll pans through twenty seats with a bounded painting window and persistent selection', t => {
  const { controller, key, view, win, advance } = setup(t);
  win.innerHeight = 1080;
  const data = fleet();
  data.panels.push(...Array.from({ length: 12 }, (_, i) => panel('extra-' + i)));
  controller.update(data);
  const seats = () => view('.wstage').querySelectorAll('.wstation').filter(s => s.dataset.inView !== 'false').map(s => s.dataset.panelKey);
  const all = seats();
  assert.equal(all.length, 20);
  const changeLayout = () => {
    for (const step of ['F2', 'ArrowDown', 'ArrowRight', 'Back']) key(step);
  };
  changeLayout();
  assert.equal(view('.wall').dataset.layout, 'scroll');
  assert.ok(view('.wmural'));
  assert.deepEqual(seats(), all.slice(0, 5));
  assert.equal(view('.wscroll-index').querySelectorAll('.windex-seat').length, 20);
  assert.ok(!view('.wpage'));
  key('Back');
  advance(45000);
  controller.update(data);
  assert.deepEqual(seats(), all.slice(0, 5));
  for (let step = 0; step < 8; step++) key('PageDown');
  assert.deepEqual(seats(), all.slice(15));
  const selected = view('.chosen').dataset.panelKey;
  key('Enter');
  key('Back');
  assert.equal(view('.chosen').dataset.panelKey, selected);
  changeLayout();
  assert.equal(view('.wall').dataset.layout, 'standard');
  assert.equal(view('.chosen').dataset.panelKey, selected);
  assert.deepEqual(seats(), all);
  assert.ok(!view('.wmural'));
});

test('embedded Display survives native theme replays, permits Setup and degrades to session preferences', t => {
  const { controller, key, send, view, doc, messages } = setup(t, true);
  controller.update(fleet());
  const nativeTheme = theme => send({ type: 'fleet:set-theme', theme });
  nativeTheme('light');
  for (const step of ['ArrowUp', 'ArrowLeft', 'Enter']) key(step);
  assert.equal(doc.activeElement.textContent, 'Day');
  key('ArrowRight');
  assert.equal(doc.activeElement.textContent, 'Night');
  assert.match(view('.wsheet').textContent, /session only/);
  nativeTheme('light');
  assert.ok(view('.wall').classList.contains('dark'));
  key('ArrowRight');
  assert.equal(doc.activeElement.textContent, 'Auto');
  nativeTheme('dark');
  assert.equal(doc.activeElement.textContent, 'Night');
  nativeTheme('light');
  assert.equal(doc.activeElement.textContent, 'Day');
  for (const step of ['ArrowDown', 'ArrowDown', 'ArrowLeft']) key(step);
  assert.equal(view('.wall').dataset.light, 'low');
  for (const step of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'Enter']) key(step);
  assert.equal(messages.pop().type, 'fleet:open-hub-setup');
  assert.ok(!view('.wsheet'));
});

test('television keeps a remote pin across fresh snapshots and pages without wrapping', t => {
  const { controller, key, view, doc, messages } = setup(t);
  const data = fleet();
  data.panels.push(...Array.from({ length: 18 }, (_, i) => panel('agent-' + (i + 8))));
  controller.update(data);
  assert.equal(view('.wmode').textContent, 'Attention');
  assert.equal(view('.wstage').querySelectorAll('.wrow').length, 13);
  key('Enter');
  assert.match(view('.wside').textContent, /Larva.*reviewer.*Nunc.*Preview/);
  assert.match(view('.wproject').textContent, /project-0.*agent-0/);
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
  assert.match(doc.activeElement.textContent, /agent-13/);
  key('ChannelDown');
  assert.match(doc.activeElement.textContent, /agent-13/);
  key('ArrowRight');
  key('ArrowRight');
  assert.match(doc.activeElement.textContent, /agent-15/);
  key('ChannelUp');
  assert.match(doc.activeElement.textContent, /agent-0/);
  key('ArrowUp');
  assert.match(doc.activeElement.className, /wpage/);
  key('Enter');
  assert.match(doc.activeElement.textContent, /agent-13/);
  key('ArrowUp');
  key('Enter');
  assert.match(doc.activeElement.textContent, /agent-0/);
  key('ArrowUp');
  key('ArrowUp');
  assert.match(doc.activeElement.textContent, /Group/);
  key('ArrowRight');
  key('Enter');
  assert.ok(view('.wmenu'));
  key('ArrowDown');
  key('Enter');
  assert.match(doc.activeElement.textContent, /ShowActive/);
  key('ArrowRight');
  key('ArrowRight');
  assert.equal(doc.activeElement, view('.wpause'));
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
  const { controller, key, view, send, messages, win, parent, doc } = setup(t, true, '&layout=standard');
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
  assert.match(view('.chosen').textContent, /agent-3/);
  send({ type: 'fleet:tizen-key', key: 'Enter', keyCode: 13 });
  assert.equal(doc.activeElement, view('.wbench'));
  send({ type: 'fleet:tizen-key', key: 'Back', keyCode: 10009 });
  assert.equal(doc.activeElement, view('.chosen'));
  key('MediaPlayPause');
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

test('Tizen shows contextual keys only for remote activity and keeps notices after timeout', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { controller, view, send, win, doc } = setup(t, true);
  const data = fleet();
  const press = (key, keyCode) => send({ type: 'fleet:tizen-key', key, keyCode });
  controller.update(data);
  assert.match(view('.wfoot').textContent, /needs attention/);
  assert.ok(!view('.wkeys'));
  press('ArrowRight', 39);
  assert.match(view('.wkeys').textContent, /Move.*OKDetails/);
  t.mock.timers.tick(4000);
  press('Enter', 13);
  assert.match(view('.wkeys').textContent, /Scroll/);
  const target = doc.activeElement;
  t.mock.timers.tick(4000);
  controller.update(data);
  assert.ok(view('.wkeys'));
  t.mock.timers.tick(1000);
  assert.ok(!view('.wkeys'));
  assert.match(view('.wfoot').textContent, /needs attention/);
  assert.equal(doc.activeElement, target);
  press('ArrowDown', 40);
  assert.ok(view('.wkeys'));
  controller.update(null, { lost: true, connected: false });
  t.mock.timers.tick(5000);
  assert.ok(!view('.wkeys'));
  assert.match(view('.wfoot').textContent, /Last update/);
  controller.update(data);
  press('ArrowLeft', 37);
  win.dispatchEvent(new Event('blur'));
  assert.ok(!view('.wkeys'));
  win.dispatchEvent(new Event('focus'));
  assert.ok(!view('.wkeys'));
});

test('quiet and dim require confirmed idle, tolerate absent Cito, and wake on remote activity', t => {
  const { controller, view, advance, key, messages } = setup(t, true);
  const data = { ...fleet(), summary: { complete_inventory: true, working: 0 }, panels: [panel('agent', 'idle')],
    cito: { source: 'disabled', unread_count: 0, actors: [], routes: [], signals: [], panel_bindings: {} } };
  controller.update(data);
  advance(181000);
  controller.update(data);
  assert.ok(view('.wambient'));
  data.panels[0].callsign = 'Daedalus';
  controller.update(data);
  assert.equal(view('.wambient .frame-portrait').dataset.cast, '4');
  data.panels[0].callsign = 'Sira';
  controller.update(data);
  assert.equal(view('.wambient .frame-portrait').dataset.cast, '35');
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

test('a paused TV pin matches both the Rex session and Pi session across reconnects and panel reuse', t => {
  const { controller, key, view } = setup(t);
  const data = fleet();
  const original = data.panels[0];
  original.cwd = '/workspace/service';
  original.meta.sid = 'first';
  controller.update(data);
  key('MediaPlayPause');
  key('Enter');
  assert.match(view('.wproject').textContent, /project-0/);
  for (const changed of [{ session_id: 'replacement' }, { meta: { ...original.meta, sid: 'second' } }]) {
    const replacement = { ...original, ...changed, callsign: 'Replacement' };
    assert.equal(planTools.planKey(replacement), planTools.planKey(original));
    controller.update({ ...data, panels: [replacement, ...data.panels.slice(1)] });
    assert.equal(view('.wmode').textContent, 'Paused');
    assert.ok(!view('.chosen'));
    assert.ok(!view('.wproject'));
    assert.match(view('.wscroll').textContent, /selected agent is unavailable/);
    assert.doesNotMatch(view('.wside').textContent, /Replacement|agent-1/);
    controller.update({ ...data, panels: data.panels.map(p => ({ ...p })) });
    assert.match(view('.chosen').textContent, /agent-0/);
    assert.match(view('.wproject').textContent, /project-0/);
  }
  controller.update({ ...data, panels: [], omitted_sections: ['inventory'] });
  assert.ok(!view('.wproject'));
  controller.update(data);
  assert.match(view('.wproject').textContent, /project-0/);
  controller.update({ ...data, panels: data.panels.slice(1) });
  key('Escape');
  assert.ok(!view('.chosen'));
  assert.match(view('.wspot').textContent, /Selected agent unavailable/);
  controller.update(data);
  assert.match(view('.chosen').textContent, /agent-0/);
});

test('TV only follows the original project until the viewer explicitly switches to an available one', t => {
  const { controller, key, view } = setup(t);
  const data = fleet();
  data.panels[1].cwd = '/workspace/other';
  controller.update(data);
  key('Enter');
  const changed = { ...data.panels[0], plan: { ...data.panels[0].plan, project: 'Different project' } };
  controller.update({ ...data, panels: [changed, ...data.panels.slice(1)] });
  assert.ok(!view('.wproject'));
  assert.match(view('.wscroll').textContent, /selected project is unavailable/);
  controller.update(data);
  assert.match(view('.wproject').textContent, /project-0/);
  key('Enter');
  assert.match(view('.wproject').textContent, /project-1/);
  const substitute = { ...data.panels[1], meta: { ...data.panels[1].meta, sid: 'replacement' } };
  assert.equal(planTools.planKey(substitute), planTools.planKey(data.panels[1]));
  controller.update({ ...data, panels: data.panels.map((p, i) => i === 1 ? substitute : p) });
  assert.ok(!view('.wproject'));
  assert.match(view('.wscroll').textContent, /selected project is unavailable/);
  controller.update({ ...data, panels: data.panels.filter(p => p !== data.panels[1]) });
  assert.ok(!view('.wproject'));
  assert.match(view('.wscroll').textContent, /selected project is unavailable/);
  assert.match(view('.wfoot').textContent, /Switch plan/);
  key('Enter');
  assert.match(view('.wproject').textContent, /project-0/);
});

test('an agent with no plan opens Inspect and can deliberately browse Vectl projects', t => {
  const { controller, key, view } = setup(t);
  const data = fleet();
  controller.update(data);
  key('ArrowRight');
  key('ArrowRight');
  key('Enter');
  assert.match(view('.wscroll').textContent, /Session.*agent-2/);
  for (let i = 0; i < 4; i++) key('ArrowRight');
  assert.match(view('.wproject').textContent, /project-0/);
  key('Enter');
  assert.match(view('.wproject').textContent, /project-1/);
  key('Escape');
  assert.match(view('.chosen').textContent, /agent-2/);
});

test('panoramic seats use the same remote order and preserve artwork across age-only updates', t => {
  const { controller, key, view, win } = setup(t);
  win.innerHeight = 1080;
  const data = fleet();
  data.panels = data.panels.slice(0, 5);
  data.panels.forEach(p => { p.age_sec = 3; });
  controller.update(data);
  const stage = view('.wfeatured');
  assert.ok(stage);
  assert.equal(stage.dataset.size, '5');
  const seats = stage.querySelectorAll('.wstation');
  const art = view('.frame-portrait');
  data.panels.forEach(p => { p.age_sec++; });
  controller.update(data);
  assert.equal(view('.frame-portrait'), art);
  assert.equal(view('.wage').textContent, '4s');
  for (let i = 1; i < seats.length; i++) {
    key('ArrowRight');
    assert.equal(view('.chosen').dataset.panelKey, seats[i].dataset.panelKey);
  }
  key('ArrowLeft');
  assert.equal(view('.chosen').dataset.panelKey, seats[3].dataset.panelKey);
  data.panels[0].callsign = 'A much longer custom callsign';
  controller.update(data);
  assert.equal(view('.wfeatured'), stage);
  assert.equal(view('.wstage').dataset.lines, '1');
  assert.equal(view('.chosen').dataset.panelKey, seats[3].dataset.panelKey);
});

test('a sustained thinking signal takes precedence over an instrument, with immediate attention and stale data', t => {
  const { controller, view, advance } = setup(t);
  const data = fleet();
  const p = panel('sample', 'working', 'forgemaster');
  data.panels = [p];
  p.meta.think = 'high';
  controller.update(data);
  assert.equal(view('.wseal').title, 'Working');
  p.thinking = true;
  controller.update(data);
  assert.equal(view('.wseal').title, 'Working');
  advance(1200);
  controller.update(data);
  assert.equal(view('.wseal').title, 'Thinking');
  assert.ok(view('.station').classList.contains('wthinking'));
  p.display_state = 'blocked';
  controller.update(data);
  assert.equal(view('.wseal').title, 'Needs input');
  assert.ok(!view('.station').classList.contains('wthinking'));
  p.display_state = 'working';
  p.stale = true;
  controller.update(data);
  assert.equal(view('.wseal').title, 'Stale');
  assert.ok(!view('.station').classList.contains('wthinking'));
});

test('rapid launches update the Larva count without changing seats, portrait nodes or the scroll', t => {
  const { controller, key, view, advance } = setup(t, false, '&layout=scroll');
  const data = fleet();
  const p = data.panels[0];
  p.display_state = 'working';
  p.meta.sub = 0;
  p.detail.subagents = [];
  controller.update(data);
  key('ArrowRight');
  key('ArrowLeft');
  const scene = view('.wmural');
  const initial = view('.wstage').querySelectorAll('.wstation');
  const figures = scene.querySelectorAll('.wfigure');
  for (let i = 1; i <= 10; i++) {
    advance(140);
    p.meta.tool = 'larva_subagent';
    p.display_state = 'working';
    controller.update(data);
    advance(140);
    p.display_state = 'sub_wait';
    p.meta.sub = i;
    p.meta.tool = 'larva_subagent_wait';
    controller.update(data);
    assert.equal(view('.wseal').title, 'Delegating');
    assert.equal(view('.wcrew-overflow').textContent, String(i));
    assert.deepEqual(view('.wstage').querySelectorAll('.wstation'), initial);
    assert.deepEqual(scene.querySelectorAll('.wfigure'), figures);
    assert.equal(view('.chosen'), initial[0]);
  }
  advance(3100);
  controller.update(data);
  assert.equal(view('.wseal').title, 'Waiting');
  p.display_state = 'error';
  controller.update(data);
  assert.equal(view('.wseal').title, 'Failed');
  assert.equal(view('.chosen'), initial[0]);
});

test('the Scroll index updates the same seat when a zero-progress plan completes and reopens', t => {
  const { controller, view } = setup(t, false, '&layout=scroll');
  const data = fleet();
  const owner = data.panels[0];
  const active = { ...owner.plan.active, done: 0 };
  owner.plan = { ...owner.plan, active };
  controller.update(data);
  const seat = view('.windex-seat');
  const width = () => seat.querySelector('.windex-progress')?.firstChild.style.width;
  assert.equal(width(), '0%');

  owner.plan = { ...owner.plan, active: null, complete: true, done_phases: 1 };
  controller.update(data);
  assert.equal(width(), '100%');

  owner.plan = { ...owner.plan, active, complete: false, done_phases: 0 };
  controller.update(data);
  assert.equal(width(), '0%');

  owner.plan = null;
  controller.update(data);
  assert.equal(width(), undefined);
});

test('Auto waits out a count burst while manual Scroll reveals distant seats directly from the index', t => {
  const { controller, key, view, doc, advance } = setup(t);
  const data = fleet();
  controller.update(data);
  assert.ok(view('.wscroll-viewport'));
  data.panels.push(panel('joining'));
  controller.update(data);
  assert.ok(view('.wscroll-viewport'));
  assert.equal(view('.wscroll-index').querySelectorAll('.windex-seat').length, 9);
  const added = data.panels.pop();
  advance(3000);
  controller.update(data);
  assert.ok(view('.wscroll-viewport'));
  key('ArrowDown');
  key('ArrowRight');
  key('ArrowRight');
  assert.equal(doc.activeElement, view('.wscroll-index').querySelectorAll('.windex-seat')[2]);
  key('Enter');
  const selected = view('.chosen');
  data.panels.push(added);
  controller.update(data);
  advance(4000);
  controller.update(data);
  assert.ok(!view('.wscroll-viewport'));
  assert.equal(view('.chosen'), selected);
  data.panels.pop();
  controller.update(data);
  advance(15000);
  controller.update(data);
  assert.ok(view('.wscroll-viewport'));
  assert.equal(view('.chosen'), selected);
});
