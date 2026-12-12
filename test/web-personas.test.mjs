import assert from 'node:assert/strict';
import test from 'node:test';
import { assignAgentCallsigns } from '../src/core/persona.mjs';
import * as personas from '../web/personas.mjs';
import { mountGuide } from '../web/guide.mjs';

const { avatar, portraitId, portraits, roleName, assignPortraitVariants } = personas;
const ids = [
  'vectl-orchestrator', 'vectl-planner', 'forgemaster', 'software-architect', 'archimedes', 'uiux-designer', 'general',
  'executor', 'software-engineer', 'frontend-engineer', 'devops-engineer', 'embedded-firmware-engineer',
  'senior-engineer', 'principal-engineer', 'pathway-auditor', 'structural-auditor', 'doc-reviewer', 'uiux-auditor',
  'integration-verifier', 'blind-tester', 'gate-reviewer',
];

// Minimal DOM used only for the SVG paths, guide controls and focus assertions.
class Element {
  children = [];
  attrs = new Map();
  classes = new Set();
  dataset = {};
  style = { setProperty(name, value) { this[name] = value; } };
  listeners = new Map();
  text = '';
  constructor(tag, ns) {
    this.tag = tag;
    this.namespaceURI = ns;
    this.ownerDocument = document;
  }
  set className(value) { this.classes = new Set(value.split(' ')); }
  get classList() {
    return {
      add: name => this.classes.add(name), remove: name => this.classes.delete(name),
      contains: name => this.classes.has(name),
      toggle: (name, value) => value ? this.classes.add(name) : this.classes.delete(name),
    };
  }
  set textContent(text) { this.children = []; this.text = text; this.writes = (this.writes || 0) + 1; }
  get textContent() { return this.text + this.children.map(child => child.textContent).join(''); }
  setAttribute(name, value) {
    if (name === 'class') this.className = value;
    this.attrs.set(name, String(value));
  }
  removeAttribute(name) { this.attrs.delete(name); }
  getAttribute(name) { return this.attrs.get(name); }
  append(...nodes) {
    for (const child of nodes) { child.parentElement = this; this.children.push(child); }
  }
  remove() { this.parentElement.children = this.parentElement.children.filter(child => child !== this); }
  cloneNode(deep) {
    const copy = new Element(this.tag, this.namespaceURI);
    for (const pair of this.attrs) copy.setAttribute(...pair);
    Object.assign(copy.style, this.style);
    if (deep) copy.append(...this.children.map(child => child.cloneNode(true)));
    return copy;
  }
  addEventListener(name, fn) { this.listeners.set(name, fn); }
  removeEventListener(name, fn) { if (this.listeners.get(name) === fn) this.listeners.delete(name); }
  focus() { document.activeElement = this; }
  click() { assert.ok(!this.disabled); this.focus(); this.onclick(); }
  matches(selector) {
    return selector.split(', ').some(part => {
      if (part.startsWith('.')) return this.classes.has(part.slice(1));
      const attr = /^\[([\w-]+)="([^"]+)"\]$/.exec(part);
      if (!attr) return this.tag === part;
      const key = attr[1].slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      return (attr[1].startsWith('data-') ? this.dataset[key] : this.getAttribute(attr[1])) === attr[2];
    });
  }
  querySelectorAll(selector) {
    return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0]; }
}
function setup(t) {
  const previous = globalThis.document;
  t.after(() => { if (previous === undefined) delete globalThis.document; else globalThis.document = previous; });
  globalThis.document = {
    createElement: tag => new Element(tag),
    createElementNS: (ns,tag) => {
      assert.equal(ns,'http://www.w3.org/2000/svg');
      return new Element(tag,ns);
    },
    createTextNode: text => Object.assign(new Element('#text'), {text}),
  };
  document.documentElement = new Element('html');
  return new Element('div');
}

test('all 21 role IDs have distinct drawings, readable labels and safe fallback identities', t => {
  setup(t);
  assert.deepEqual(portraits.map(role => role.id), ids);
  const shapes = new Set();
  for (const role of portraits) {
    const panel = { meta: { persona: role.id }, avatar: 'engineer' };
    assert.equal(portraitId(panel), role.id);
    assert.equal(roleName(role.id), role.title);
    const svg = avatar(panel);
    assert.equal(svg.getAttribute('aria-hidden'), 'true');
    assert.equal(svg.getAttribute('focusable'), 'false');
    assert.ok(svg.classList.contains('cast-' + role.id));
    shapes.add(svg.querySelectorAll('path').map(path => path.getAttribute('d')).join('|'));
  }
  assert.equal(shapes.size, 21);
  assert.equal(portraitId({persona:'caller -> FRONTEND-ENGINEER.md'}), 'frontend-engineer');
  assert.equal(portraitId({avatar:'commander'}), 'vectl-orchestrator');
  assert.equal(portraitId({archetype:'crab'}), 'executor');
  assert.equal(portraitId({kind:'shell', persona:'executor'}), 'shell');
  assert.equal(portraitId({human:true}), 'human');
  assert.equal(portraitId({kind:'human'}), 'human');
  assert.equal(portraitId({callsign:'Aurelius'}), 'unassigned');
  assert.equal(portraitId({persona:'constructor'}), 'unassigned');
  assert.equal(portraitId(null), 'unassigned');
  assert.equal(roleName('orchestrator'), 'Orchestrator');
  assert.equal(roleName('custom-role'), 'custom-role');
  assert.equal(roleName(), 'Agent');
});

test('Delegated personas use the final filename for both the role label and drawing', () => {
  for (const [input, id, title] of [
    ['agent -> roles/VECTL-ORCHESTRATOR.md', 'vectl-orchestrator', 'Orchestrator'],
    ['vectl-orchestrator -> roles/architect.md', 'software-architect', 'Architect'],
    ['roles\\FORGEMASTER.MD', 'forgemaster', 'Forgemaster'],
    ['roles/agent -> roles/general.md', 'general', 'General'],
  ]) {
    assert.equal(portraitId({ meta: { persona: input } }), id);
    assert.equal(roleName(input), title);
  }
  assert.equal(portraitId({ persona: 'roles/architect.md.backup' }), 'unassigned');
});

test('portraits follow display state, legacy state, subagent thinking, staleness and explicit previews', t => {
  setup(t);
  const pose = (panel, override) => avatar(panel, 'large', override).getAttribute('data-pose');
  for (const [state, expected] of Object.entries({
    blocked:'alert', error:'alert', unattended:'alert', sub_wait:'listen', rem_wait:'listen',
    working:'work', done:'done', idle:'idle',
  })) {
    assert.equal(pose({display_state:state,effective_state:'idle'}),expected);
    assert.equal(pose({effective_state:state}),expected);
    assert.equal(pose({display_state:state,stale:true}), 'sleep');
  }
  assert.equal(pose({status:'running',thinking:true}), 'think');
  assert.equal(pose({status:'failed',thinking:true}), 'alert');
  assert.equal(pose({status:'running',thinking:true},'working'), 'work');
  assert.equal(pose({state:'idle'}, 'standby'), 'sleep');
});

test('paired eyes stay level through preview poses and tiny artwork keeps both glints', t => {
  setup(t);
  const translate = /^translate\(([\d.]+) ([\d.]+)\) scale\((-?1) 1\)$/;
  for (const persona of ids) {
    for (const kind of ['hero','child']) {
      for (const pose of ['working','thinking','sub_wait','blocked','done','sleep']) {
        const svg = avatar({persona},kind,pose);
        const sockets = svg.querySelectorAll('.eye-socket');
        assert.equal(sockets.length,2,persona);
        if (persona === 'blind-tester') {
          assert.equal(sockets[0].children[0].getAttribute('d'), 'M33 48 L41 49');
          assert.equal(sockets[1].parentElement.getAttribute('transform'), 'translate(100 0) scale(-1 1)');
          continue;
        }
        const [[x1,y1,k1],[x2,y2,k2]] = sockets.map(socket => translate.exec(socket.getAttribute('transform')).slice(1).map(Number));
        assert.equal(x1 + x2,100,persona);
        assert.equal(y1,y2,persona);
        assert.equal(y1,pose === 'blocked' ? 51 : 50,persona);
        assert.deepEqual([k1,k2],[1,-1]);
        const eyes = svg.querySelectorAll('.blink');
        assert.equal(eyes.length, ['sleep','done'].includes(pose) ? 0 : 2);
        if (!eyes.length) continue;
        const [left,right] = eyes.map(eye => Number(eye.children[0].getAttribute('cx')));
        assert.ok(k1 * left === k2 * right, 'both pupils look in the same direction');
        for (const eye of eyes) {
          const glint = eye.children.find(child => child.getAttribute('fill') === '#fffdf4');
          assert.equal(Number(glint.getAttribute('rx')),kind === 'child' ? 2.25 : 1.65);
        }
      }
    }
  }
  const visor = avatar({persona:'uiux-auditor'}).querySelectorAll('.visor-eye');
  assert.deepEqual(visor.map(eye=> eye.children[0].getAttribute('cy')),['50','50']);
  const dial = avatar({persona:'embedded-firmware-engineer'}).querySelector('.dial');
  assert.match(dial.children[0].getAttribute('d'), /M51 50 A12 12/, 'the eyepiece has a transparent aperture');
});

test('attention, waiting and freshness remain distinct on a still portrait', t => {
  setup(t);
  const panel = { persona: 'vectl-orchestrator', display_state: 'working', meta: { think: 'high' } };
  const cues = new Set(), drawings = new Set();
  for (const [display_state, cue] of Object.entries({
    working: 'work', thinking: 'think', sub_wait: 'wait', rem_wait: 'reminder', blocked: 'input',
    error: 'error', unattended: 'unattended', done: 'done', idle: 'idle', stale: 'stale',
  })) {
    const svg = avatar({ ...panel, display_state, stale: display_state === 'stale' }, 'hero');
    assert.equal(svg.getAttribute('data-cue'), cue);
    assert.equal(Boolean(svg.querySelector('.raise-hand')), cue === 'input');
    assert.equal(Boolean(svg.querySelector('.act-command')), cue === 'work');
    if (cue !== 'work') assert.ok(svg.querySelector('.cue-mark'));
    cues.add(svg.getAttribute('data-cue'));
    drawings.add(svg.querySelectorAll('path').map(path => path.getAttribute('d')).join('|'));
  }
  assert.equal(cues.size, 10);
  assert.equal(drawings.size, 10);
  assert.equal(avatar({ ...panel, stale: true, thinking: true }).getAttribute('data-cue'), 'stale');
  assert.equal(avatar(panel, 'child', 'portrait').getAttribute('data-cue'), 'none');
  assert.equal(avatar(panel, 'child', 'portrait').querySelectorAll('.blink').length, 2);
});

test('cached artwork keeps moving across refreshes without synchronizing sessions', t => {
  setup(t);
  let now = 5000;
  t.mock.method(performance, 'now', () => now);
  const panel = { panel_key: 'alice', persona: 'forgemaster', display_state: 'working' };
  const beat = p => parseFloat(avatar(p, 'hero').style['--portrait-beat']);
  const first = beat(panel);
  assert.notEqual(first, beat({ ...panel, panel_key: 'bob' }));
  now += 2500;
  assert.ok(Math.abs(beat(panel) - first + 2.5) < 1e-6);
  assert.equal(avatar(panel, 'hero', 'waiting').querySelector('.act-strike'), undefined);
  assert.ok(avatar(panel, 'hero').querySelector('.act-strike'));
});

test('session variants are independent of sort, status, callsign changes and mutations to returned SVG', t => {
  setup(t);
  const original = assignAgentCallsigns(['b','a','c'].map(block_id =>
    ({ block_id, host_id:'workstation', repo_name:'alice', meta:{persona:'executor'} })));
  const reversed = original.map(panel=>({...panel,display_state:'blocked',callsign:'custom'})).reverse();
  assert.equal(assignPortraitVariants(original),original);
  assignPortraitVariants(reversed);
  assert.deepEqual(original.map(p=>p.portraitVariant),[1,0,2]);
  assert.deepEqual(reversed.reverse().map(p=>p.portraitVariant),[1,0,2]);
  assert.match(original[0].callsign,/ II$/);
  const alternate = avatar(original[0]);
  assert.equal(alternate.children[0].getAttribute('transform'),'translate(100 0) scale(-1 1)');
  assert.ok(alternate.querySelector('[fill="#229ed0"]'));
  alternate.textContent = 'modified';
  assert.ok(avatar(original[0]).querySelector('.agent-face'));
  assert.ok(avatar(original[1]).querySelector('[fill="#f44136"]'));
  assert.ok(avatar(original[2]).querySelector('.bust').children[0].getAttribute('fill').startsWith('hsl('));
});

test('a guide alias opens the canonical profile and refreshes live names without replacing controls', t => {
  const root = setup(t);
  const location = new URL('https://rex.example.com/?view=crew&portrait=architect&pose=working&token=sample%2Btoken');
  document.defaultView = {
    location,
    history: { replaceState(_state, _title, href) { location.href = href; } },
  };
  let panels = [];
  const cleanup = mountGuide({ root, personas, panels: () => panels, ico: () => new Element('svg') });
  const dialog = root.querySelector('.role-sheet5');
  assert.equal(dialog.getAttribute('aria-label'), 'Architect');
  assert.equal(location.searchParams.get('portrait'), 'software-architect');
  assert.equal(location.searchParams.get('token'), 'sample+token');
  assert.equal(location.searchParams.get('pose'), 'working');
  const list = dialog.querySelector('.guide-sessions');
  assert.equal(list.textContent, '');
  const pose = dialog.querySelector('[data-pose-choice="thinking"]');
  pose.click();
  const portrait = dialog.querySelector('.pilot');
  panels = [
    { callsign: 'Sira', meta: { persona: 'roles/software-architect.md' } },
    { callsign: 'Daedalus', meta: { persona: 'architect' } },
    { callsign: 'Cyrus', meta: { persona: 'orchestrator' } },
  ];
  cleanup.update();
  assert.equal(list.textContent, 'Fleet sessions · Daedalus, Sira');
  panels.reverse();
  cleanup.update();
  assert.equal(list.writes, 1);
  panels[1].callsign = '<alice>';
  cleanup.update();
  assert.equal(list.textContent, 'Fleet sessions · <alice>, Sira');
  assert.equal(list.children.length, 0);
  assert.equal(root.querySelector('.role-sheet5'), dialog);
  assert.equal(dialog.querySelector('.pilot'), portrait);
  assert.equal(document.activeElement, pose);
  assert.equal(location.searchParams.get('pose'), 'thinking');
  panels = [];
  cleanup.update();
  assert.equal(list.textContent, '');
  root.querySelector('[aria-label="Close profile"]').click();
  panels = [{ callsign: 'Sira', persona: 'architect' }];
  cleanup.update();
  assert.equal(list.textContent, '');
  assert.equal(document.activeElement.dataset.portrait, 'software-architect');
  assert.equal(location.searchParams.has('portrait'), false);
  cleanup();
  assert.equal(root.children.length, 0);
});

test('guide filters, dialog navigation, state changes, size comparisons and quiz work without a hub', t => {
  const root = setup(t);
  const html = document.documentElement;
  const controls = selector => root.querySelectorAll(selector);
  const first = selector => root.querySelector(selector);
  const press = label => controls('button').find(b=>b.textContent === label).click();
  const key = key => root.listeners.get('keydown')({key, preventDefault(){}, stopPropagation(){}});
  let exited = false;
  const cleanup = mountGuide({
    root, personas, theme:'dark', paused:false, exit:()=>{exited=true;},
    panels:()=>[{callsign:'<alice>',meta:{persona:'commander'}}], ico:()=>new Element('svg'),
  });
  assert.equal(controls('.lineup-item').length,21);
  first('.guide-motion').click();
  assert.ok(html.classList.contains('paused'));
  const select = first('.team5');
  select.value = 'vectl';
  select.onchange();
  assert.equal(controls('.lineup-item').length,2);
  first('.lineup-item').click();
  assert.match(first('.role-sheet5').textContent, /Fleet sessions · <alice>/);
  assert.equal(document.activeElement.getAttribute('aria-label'),'Close profile');
  key('ArrowRight');
  assert.equal(first('.role-sheet5').getAttribute('aria-label'),'Planner');
  first('.role-sheet5').querySelector('[data-pose-choice="thinking"]').click();
  assert.equal(first('.role-sheet5').querySelector('.pilot').getAttribute('data-pose'),'think');
  key('Escape');
  assert.equal(document.activeElement.dataset.portrait, 'vectl-planner');
  assert.equal(first('.role-sheet5'),undefined);
  press('Size check');
  assert.equal(controls('.size-cell').length,8);
  assert.deepEqual(controls('.size-cell').map(cell=>cell.children[0].style.width), ['64px','64px','40px','40px','24px','24px','16px','16px']);
  press('Silhouettes');
  assert.ok(html.classList.contains('mono-cast'));
  press('Recognition test');
  for(let step=0;step<2;step++){
    const target = portraits.find(role=>'Find the '+role.title === first('h2').textContent);
    const matches = cell=>cell.children[0].classList.contains('cast-'+target.id);
    if(!step) {
      const wrong = controls('.study-btn').find(cell=>!matches(cell));
      wrong.click();
      assert.equal(wrong.disabled,true);
      assert.notEqual(document.activeElement,wrong);
    }
    controls('.study-btn').find(matches).click();
  }
  assert.match(first('.study4').textContent,/1 extra choice needed/);
  press('Try again');
  assert.equal(controls('.study-btn').length,2);
  key('Escape');
  assert.ok(exited);
  cleanup();
  assert.equal(root.children.length,0);
  assert.equal(html.classes.size,0);
  assert.equal(root.listeners.size,0);
});
