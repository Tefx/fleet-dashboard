import assert from 'node:assert/strict';
import test from 'node:test';
import * as planTools from '../src/core/plan-history.mjs';
import { projects } from '../web/board.mjs';
import { createOverview, stageGrid } from '../web/overview.mjs';
import { createPlanView } from '../web/plan-view.mjs';
import { createWorkbench } from '../web/workbench.mjs';
import * as ui from '../web/ui.mjs';

// Exercise the real UI builders without loading a browser.
class Element {
  children = [];
  dataset = {};
  attributes = {};
  className = '';
  classList = { add: (name) => { this.className += ' ' + name; }, toggle() {} };
  style = { getPropertyValue: () => '', setProperty() {} };
  parentNode = null;
  get childNodes() { return this.children; }
  get firstChild() { return this.children[0] || null; }
  get nextSibling() { return this.parentNode?.children[this.parentNode.children.indexOf(this) + 1] || null; }
  append(...items) { for (const item of items) if (item instanceof Element) this.insertBefore(item, null); }
  prepend(...items) { this.children.unshift(...items); }
  insertBefore(item, before) {
    item.remove();
    item.parentNode = this;
    this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, item);
  }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1);
    this.parentNode = null;
  }
  getAttribute(name) { return this.attributes[name] ?? null; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  querySelector(selector) { return this.all(selector.slice(1))[0] || null; }
  all(cls) {
    return this.children.flatMap((n) => n.className.split(' ').includes(cls) ? [n] : n.all(cls));
  }
  get text() { return this.textContent || this.children.map((n) => n.text).join(' '); }
}

const node = () => new Element();
function installDOM(t) {
  for (const [key, value] of Object.entries({
    Node: Element,
    document: { createElement: node, createElementNS: node, createTextNode: node, createDocumentFragment: node },
  })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    globalThis[key] = value;
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key]);
  }
}

function fixture(t, override = {}) {
  installDOM(t);
  const active = {
    id: 'P1', name: 'Build', status: 'in_progress', done: 1, total: 5,
    steps: [{ id: 'S1', name: 'Compile', status: 'claimed' }, { id: 'S2', status: 'locked', locked: true }],
  };
  const verify = { id: 'P2', name: 'Verify', status: 'in_progress', done: 4, total: 7 };
  const plan = {
    project: 'Service', active,
    pipeline: [active, verify, { id: 'P3', name: 'Metrics', claimed: 1, done: 0, total: 3 },
      { id: 'P4', name: 'Deploy', status: 'pending' }],
    parallel: [verify, { id: 'P5', name: 'Docs', status: 'active', done: 3, total: 6 }],
    phases: [{ id: 'P0', name: 'Legacy', status: 'done' }], more_phases: 1, ...override,
  };
  const owner = {
    panel_key: 'owner', callsign: 'Alice', roleClass: 'orchestrator', host_id: 'workstation',
    cwd: '/work/service', meta: {}, display_state: 'working', detail: { in_flight: [] }, plan,
  };
  const observer = { ...owner, panel_key: 'observer', roleClass: 'architect', callsign: 'Bob' };
  const panels = [observer, owner];
  const [row] = projects(panels, planTools, () => []);
  const state = {
    panels, group: 'persona', selected: owner, snapshot: {}, windowMinutes: 5, previewKey: row.key,
  };
  const props = {
    ...planTools, ui, state, projectOf: () => row, sessionKey: (p) => p.panel_key,
    recentFor: () => [], reportedPlans: () => [owner], tracked: () => owner,
    observers: () => panels, samePlan: () => true, increment: () => 0,
    avatar: node, ageTag: node, role: (p) => p.roleClass, prose: (s) => s,
    companions: () => ({ count: 0, roles: [], unknown: 0 }), auxModel: () => ({ actors: [] }), nUnread: () => 0,
  };
  return { props, owner, observer };
}

test('One project control shows parallel progress, compresses by height and expands on the phone', (t) => {
  const { props, owner, observer } = fixture(t);
  const page = createOverview(props);
  page.prepare();
  assert.equal(page.agent(observer, false).all('ov-project').length, 0);
  for (const [height, expected] of [[540, 2], [222, 1], [108, 0]]) {
    const { parallelRows } = stageGrid(3, 960, height);
    const card = page.agent(owner, true, '', false, 1, '', parallelRows);
    const [button] = card.all('ov-project');
    assert.equal(button.all('ov-parallel').length, expected);
    assert.equal(button.all('ov-parallel-more')[0].text, '+' + (3 - expected));
    assert.match(button.attributes['aria-label'], /P2 · Verify · 4\/7.*P3 · Metrics · 0\/3.*P5 · Docs · 3\/6/);
    assert.match(button.all('ov-next')[0].text, /Next.*P4 · Deploy/);
    assert.doesNotMatch(button.text, /P0|Legacy/);
  }
  const expanded = page.agent(owner, false);
  assert.equal(expanded.all('ov-project')[0].attributes['aria-controls'], 'project-preview');
  const [parallel, upcoming] = expanded.all('ov-upcoming');
  assert.match(parallel.text, /In parallel.*Verify.*4\/7.*Metrics.*0\/3.*Docs.*3\/6/);
  assert.match(upcoming.text, /Up next.*Deploy/);
  assert.doesNotMatch(upcoming.text, /Verify|Metrics|Docs/);
});

test('A live telemetry update preserves the seated identity and untouched plan controls', (t) => {
  const { props, owner } = fixture(t);
  const page = createOverview(props);
  page.prepare();
  const before = page.agent(owner, true, 'Orchestrator', false, 1, 'orchestrator');
  const [identity] = before.all('ov-ident');
  const [project] = before.all('ov-project');
  const [resources] = before.all('ov-resources');
  owner.meta.ctx = 35;
  page.prepare();
  const after = page.agent(owner, true, 'Orchestrator', false, 1, 'orchestrator');
  assert.equal(after, before);
  assert.equal(after.all('ov-ident')[0], identity);
  assert.equal(after.all('ov-project')[0], project);
  assert.equal(after.all('ov-resources')[0], resources);
  assert.equal(resources.all('ov-ctx')[0].text, 'CTX 35%');
});

test('Vectl keeps each concurrent phase out of Next and attaches steps only to the lead phase', (t) => {
  const { props } = fixture(t);
  const sheet = createPlanView(props).home();
  assert.deepEqual(sheet.all('parallel-row').map((row) => row.all('parallel-count')[0].text.trim()),
    ['4/7', '1 claimed 0/3', '3/6']);
  assert.deepEqual(sheet.all('steps').map((bar) => bar.attributes['aria-label']),
    ['Build', 'Verify', 'Metrics', 'Docs']);
  assert.equal(sheet.all('task-line').length, 1);
  assert.match(sheet.all('task-line')[0].text, /Compile/);
  assert.equal(sheet.all('plain-link')[0].attributes['aria-controls'], 'step-list');
  assert.equal(sheet.all('next-row').length, 1);
  assert.match(sheet.all('phase-jump')[0].text, /Next Deploy/);
  assert.doesNotMatch(sheet.text, /Legacy|outside the reported pipeline/);
});

test('A trimmed snapshot with only concurrent phases invents neither a next phase nor detailed steps', (t) => {
  const { props, owner } = fixture(t);
  const row = props.projectOf(owner);
  const plan = { project: 'Service', parallel: owner.plan.parallel, more_phases: 2 };
  owner.plan = plan;
  Object.assign(row, { plan }, planTools.phaseHorizon(plan));
  const page = createOverview(props);
  page.prepare();
  const card = page.agent(owner, false);
  assert.equal(card.all('ov-parallel').length, 2);
  assert.equal(card.all('ov-next').length, 0);
  assert.doesNotMatch(card.text, /No current phase|Up next|outside the reported pipeline/);
  const sheet = createPlanView(props).home();
  assert.equal(sheet.all('parallel-row').length, 2);
  assert.equal(sheet.all('phase-jump').length, 0);
  assert.equal(sheet.all('next').length, 0);
  assert.equal(sheet.all('step-list').length, 0);
});

test('The overflow combines named phases outside the card with concurrent phases missing from the snapshot', (t) => {
  const { props, owner } = fixture(t, { parallel_count: 6, more_phases: 4 });
  const page = createOverview(props);
  page.prepare();
  const card = page.agent(owner, false);
  assert.equal(card.all('ov-parallel-more')[0].text, '+4');
  assert.match(card.all('ov-upcoming')[0].text, /Docs.*\+3 in progress · Details omitted/);
  const dense = page.agent(owner, true, '', false, 1, '', 0);
  assert.equal(dense.all('ov-parallel-more')[0].text, '+6');
  const sheet = createPlanView(props).home();
  assert.match(sheet.all('parallel-phases')[0].text, /\+3 in progress · Details omitted/);
  assert.doesNotMatch(sheet.all('next')[0].text, /omitted|outside the reported pipeline/);
});

test('A count-only report still marks a parallel workload without fake names or progress bars', (t) => {
  const { props, owner } = fixture(t, { parallel_count: 4, more_phases: 5, pipeline: [], parallel: [] });
  const page = createOverview(props);
  page.prepare();
  const card = page.agent(owner, false);
  assert.equal(card.all('ov-parallel-more')[0].text, '+4');
  assert.match(card.all('ov-project')[0].attributes['aria-label'], /In parallel.*\+4 omitted/);
  const sheet = createPlanView(props).home();
  assert.equal(sheet.all('steps').length, 1);
  assert.match(sheet.all('parallel-phases')[0].text, /\+4 in progress · Details omitted/);
  assert.equal(sheet.all('next').length, 0);
});

test('A legacy aggregate counts claims, never phases, on the stage, phone preview and detail', (t) => {
  const active = { id: 'P1', name: 'Build', status: 'active', done: 2, claimed: 1, total: 5, steps: [] };
  const { props, owner } = fixture(t, {
    active, pipeline: [active], parallel: [], more_phases: 2, rem_claimed_steps: 4,
  });
  const page = createOverview(props);
  page.prepare();
  const card = page.agent(owner, false);
  const [control] = card.all('ov-project');
  assert.equal(control.all('ov-parallel-more').length, 0);
  assert.match(control.text, /3 claims elsewhere/);
  assert.match(control.attributes['aria-label'], /3 steps claimed in other phases/);
  assert.match(card.all('ov-step-preview')[0].text, /3 steps claimed in other phases/);
  const dense = page.agent(owner, true, '', false, 1, '', 0);
  assert.equal(dense.all('ov-claims-compact')[0].text, '+3 claims');
  const sheet = createPlanView(props).home();
  assert.match(sheet.all('phase-claims')[0].text, /3 steps claimed in other phases/);
  assert.equal(sheet.all('steps').length, 1);
  assert.equal(sheet.all('parallel-row').length, 0);
  assert.equal(sheet.all('phase-jump').length, 0);
  assert.match(sheet.all('next')[0].text, /2 unfinished phases/);
  assert.doesNotMatch(sheet.text, /3 phases|3 in progress|In parallel|Up next/);
});

test('Classic retains original active labels across legacy plan updates and excludes omitted work from Next', (t) => {
  installDOM(t);
  const panel = new Element();
  const subject = createWorkbench({
    tv: true, persona: {}, canvasWidgets: {}, panelLabels: {}, phaseHorizon: planTools.phaseHorizon,
    ui: {
      get: () => panel,
      element: (tag, text, cls) => ui.el(tag, cls, text),
      replace: (node, ...items) => { node.children = items; },
      setText: (node, value) => { node.textContent = value; },
      record: (value) => value && typeof value === 'object',
      records: (value) => value || [],
      cleanStatus: (status) => status,
      amount: (n) => n || 0,
      wasOmitted: () => false,
    },
  });
  const render = (plan) => subject.render({ view: 'plan', panel: { plan }, snapshot: {} });
  const delivery = { id: 'v1', name: 'Delivery', status: 'active', done: 2, claimed: 1, total: 3 };
  render({ phases: [], pipeline: [delivery] });
  assert.match(panel.text, /v1: Delivery · active · 2\/3 steps/);
  render({
    phases: [{ id: 'v3', name: 'Release', status: 'active', done_steps: 0, total_steps: 1 }],
    pipeline: [{ ...delivery, status: 'done' }],
  });
  assert.match(panel.text, /v3: Release · active · 0\/1 steps/);
  assert.doesNotMatch(panel.text, /v1: Delivery/);
  const plan = { active: delivery, pipeline: [delivery], parallel_count: 3, more_phases: 3 };
  render(plan);
  assert.match(subject.planProgress(plan, 'working')[3], /\+3 parallel/);
  assert.match(panel.text, /\+3 in progress · Details omitted/);
  assert.doesNotMatch(panel.text, /ahead/);
});
