import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stripVTControlCharacters as plain } from 'node:util';
import { normalizeFleetSnapshot, deltaEvents } from '../src/core/normalize.mjs';
import { createPlanHistory } from '../src/core/plan-history.mjs';
import { applyKeyEvent, applyMouseEvent, createInitialUiState, parseStdinEvents } from '../src/tui/input.mjs';
import { renderCockpit, visibleWidth } from '../src/tui/render.mjs';
import { getKittySpriteSpec, renderHalfBlockSprite } from '../src/tui/kitty.mjs';

const now = 1_800_000_000_000;
const screen = { cols: 160, rows: 40 };
const host = { host_id: 'workstation', reachable: true, complete_inventory: true };
const panel = (block_id, persona, extra) => ({
  block_id, host_id: host.host_id, session_id: 'session-' + block_id, cwd: '/workspace/atlas',
  repo_name: 'atlas', meta: { persona, ctx: 42, model: 'model', rem: 0 }, state: 'working', ...extra,
});
const current = { id: 'P3', name: 'Migration preview', status: 'in_progress', done: 5, claimed: 1, total: 8 };
const next = { id: 'P4', name: 'Verification', status: 'pending', done: 0, total: 3 };
function project(finished) {
  const prior = { id: 'P2', name: 'Dry run', status: 'in_progress', done: 3, total: 5 };
  return { project: 'atlas', complete: false, total_phases: 4, done_phases: finished ? 2 : 1,
    done_steps: finished ? 14 : 11, total_steps: 20, pipeline: finished ? [current, next] : [prior, current, next],
    phases: [
      { id: 'P1', status: 'done', done_steps: 4, total_steps: 4 },
      { id: 'P2', status: finished ? 'done' : 'in_progress', done_steps: finished ? 5 : 3, total_steps: 5 },
    ],
    active: finished ? { ...current, steps: [
      { id: 'P3.6', status: 'claimed', name: 'Confirm scope', agent: 'vectl-orchestrator', depends_on: ['P3.5'] },
      { id: 'P3.7', status: 'pending', locked: true, name: 'Generate SQL', agent: 'software-architect', depends_on: ['P3.6'] },
      { id: 'P3.8', status: 'locked', name: 'Review rollback', depends_on: ['P3.6', 'P3.7'] },
    ] } : prior };
}
function observe(finished, previous) {
  const ts = finished ? now : now - 60_000;
  const panels = [
    panel('work', 'executor'),
    panel('lead', 'vectl-orchestrator', { state: 'blocked', message: 'Preview only the billing tables?',
      plan: project(finished), nunc: { count: 1, slots: [{ id: 'scope', head: 'Preview only.' }] },
      detail: { subagents: [{ id: 'run-1', persona: 'pathway-auditor', status: 'running', age_s: 68 }] } }),
    panel('check', 'software-architect', { plan: project(finished) }),
  ];
  const events = previous ? deltaEvents(previous.panels, panels, [], ts) : [];
  return normalizeFleetSnapshot({ generated_at_ms: ts, panels, hosts: [host], events });
}
const frameText = (frame) => frame.lines.map(plain).join('\n');
function click(frame, ui, region) {
  return applyMouseEvent(ui, { type: 'click', row: region.row, col: region.col }, frame);
}

test('Plan shows only observed completions, a shared project increment, active dependencies and the selected session', () => {
  const initial = observe(false);
  const latest = observe(true, initial);
  const ui = createInitialUiState(latest.panels);
  const history = createPlanHistory();
  assert.equal(ui.selected, latest.panels[1].panel_key);
  assert.equal(ui.tab, 'plan');
  const render = (state = ui, nowMs = now) => renderCockpit(latest, state, screen, '', { history, nowMs });
  const fresh = frameText(render());
  assert.doesNotMatch(fresh, /P1|P2|14\/20|2\/4 phases/);
  history.observe(initial);
  history.observe(latest);
  history.observe(latest);
  const frame = render(ui, now + 600_000);
  const text = frameText(frame);
  assert.match(text, /VECTL \/ atlas.*\+3 in 15m/);
  assert.match(text, /Done\s+P2\s+Dry run.*5\/5 · 10m ago/);
  assert.equal(text.match(/Dry run/g).length, 1);
  assert.match(text, /Current P3\s+Migration preview.*5\/8 done.*1 claimed/);
  assert.match(text, /Next\s+P4\s+Verification/);
  assert.match(text, /P3\.6 Confirm scope.*Claimed/);
  assert.match(text, /P3\.8 Review rollback.*Locked.*\n.*After P3\.6, P3\.7/);
  assert.match(text, /SESSION[\s\S]*Waiting for input[\s\S]*billing tables\?/);
  assert.match(text, /LARVA[\s\S]*Pathway auditor[\s\S]*NUNC MEMORY[\s\S]*Preview only/);
  assert.doesNotMatch(text, /P1|14\/20|2\/4 phases/);
  assert.doesNotMatch(frameText(render(ui, now + 900_001)), /Dry run|\+3 in 15m/);
  const button = frame.regions.find((r) => r.type === 'locked');
  const hidden = click(frame, ui, button).state;
  assert.equal(hidden.locked, false);
  assert.doesNotMatch(frameText(render(hidden)), /Generate SQL|Review rollback/);
  assert.match(frameText(render(hidden)), /2 locked · l Show/);
});

test('The terminal lists concurrent phases once and keeps the first queued phase next', () => {
  const s = observe(false);
  const ui = createInitialUiState(s.panels);
  const text = frameText(renderCockpit(s, ui, screen));
  assert.match(text, /Current\s+P2\s+Dry run/);
  assert.match(text, /Parallel\s+P3\s+Migration preview.*5\/8.*1 claimed/);
  assert.match(text, /Next\s+P4\s+Verification/);
  assert.doesNotMatch(text, /(?:Next|Other|Later)\s+P3/);
  assert.equal(text.match(/Parallel\s+P3/g).length, 1);
  s.panels[1].plan.parallel_count = 4;
  s.panels[1].plan.more_phases = 5;
  const clipped = frameText(renderCockpit(s, ui, screen));
  assert.match(clipped, /\+3 running phases · details omitted/);
  assert.match(clipped, /\+2 phases omitted/);
  assert.match(clipped, /Next\s+P4/);
  s.panels[1].plan.active = null;
  const sparse = frameText(renderCockpit(s, ui, screen));
  assert.match(sparse, /Current\s+P2\s+Dry run/);
  assert.match(sparse, /Parallel\s+P3\s+Migration preview/);
  assert.doesNotMatch(sparse, /Current phase unavailable|Next\s+P4/);
});

test('Partial telemetry keeps missing phases separate from steps and avoids inferring a next phase', () => {
  const s = observe(true);
  const ui = createInitialUiState(s.panels);
  const plan = s.panels[1].plan;
  plan.pipeline = [{ id: 'B1', name: 'Parallel work', status: 'pending', total: 2, done: 0 }];
  plan.omitted = 4;
  plan.more_phases = 3;
  plan.active.omitted_steps = 2;
  const text = frameText(renderCockpit(s, ui, screen));
  assert.match(text, /Other\s+B1\s+Parallel work/);
  assert.doesNotMatch(text, /Next\s+B1|P1|P2/);
  assert.match(text, /2 steps omitted/);
  assert.match(text, /2 phases omitted/);
  assert.match(text, /4 phases missing from history/);
  plan.complete = true;
  plan.active = null;
  const closed = frameText(renderCockpit(s, ui, screen));
  assert.match(closed, /Plan complete/);
  assert.doesNotMatch(closed, /Next\s+B1|OPEN STEPS|14\/20/);
});

test('Help isolates keyboard and pointer actions, and direct Plan navigation retains selection', () => {
  const s = observe(true);
  const ui = createInitialUiState();
  const home = renderCockpit(s, ui, screen);
  const grouped = click(home, ui, home.regions.find((r) => r.type === 'group' && r.value === 'attention')).state;
  assert.equal(grouped.grouping, 'attention');
  const help = applyKeyEvent(ui, parseStdinEvents('?').events[0], home).state;
  const overlay = renderCockpit(s, help, screen, '', { useKitty: true });
  assert.match(frameText(overlay), /KEYBOARD SHORTCUTS/);
  assert.equal(overlay.kittyPlacements.length, 0);
  for (const key of ['v', 'w', '1', 'enter']) assert.equal(applyKeyEvent(help, { key }, overlay).effect, null);
  assert.equal(applyKeyEvent(help, { key: 'ctrl+c' }, overlay).effect.type, 'exit');
  assert.deepEqual(applyKeyEvent(help, { key: 'esc' }, overlay).state, ui);
  const small = renderCockpit(s, help, { cols: 32, rows: 12 });
  const scrolled = applyKeyEvent(help, { key: 'pagedown' }, small).state;
  assert.ok(scrolled.helpScroll > 0);
  assert.deepEqual(applyKeyEvent(scrolled, { key: 'esc' }, small).state, ui);
  const active = applyKeyEvent(ui, { key: 'p' }, home).state;
  assert.equal(active.tab, 'plan');
  assert.equal(active.focus, 'workbench');
  assert.equal(active.selected, ui.selected);
});

test('Terminal portraits use different uniforms for shared archetypes and retain a two-row text fallback', () => {
  const specs = ['frontend-engineer', 'devops-engineer', 'software-engineer'].map((role) =>
    getKittySpriteSpec(panel('example', role)));
  assert.equal(new Set(specs.map((s) => s.key)).size, 3);
  assert.equal(new Set(specs.map((s) => s.grid.join(''))).size, 3);
  for (const sprite of specs) assert.deepEqual(renderHalfBlockSprite(sprite.grid, '', true).map(visibleWidth), [4, 4]);
});

test('Cito signal clicks inspect an exact binding, never another host or a matching display name', () => {
  const s = observe(true);
  const target = s.panels[2];
  const ui = { ...createInitialUiState(s.panels), tab: 'cito', focus: 'workbench' };
  const signal = { fromActor: 'node', toActor: 'peer', text: 'Ready' };
  s.cito = { source: 'sqlite', lifecycle: 'active', unread_count: null, signals: [signal],
    actors: [{ id: 'node', panel_key: target.panel_key, label: 'Agent' }, { id: 'peer', label: 'Agent' }] };
  const frame = renderCockpit(s, ui, screen);
  assert.match(frameText(frame), /— unread/);
  const link = frame.regions.find((r) => r.type === 'inspect_panel' && r.value === target.panel_key);
  const response = click(frame, ui, link);
  assert.equal(response.effect, null);
  assert.equal(response.state.selected, target.panel_key);
  assert.equal(response.state.tab, 'inspect');
  const unavailable = { ...frame, panels: frame.panels.filter((p) => p !== target) };
  assert.equal(click(unavailable, ui, link).state, ui);
});

test('Dense roster keeps the selected session visible, every cell and hit in bounds, and host history gaps blank', () => {
  const panels = Array.from({ length: 14 }, (_, i) => panel('agent-' + i, ['executor', 'vectl-planner', 'devops-engineer'][i % 3],
    { state: i < 9 ? 'working' : 'idle', age_sec: i < 9 ? 70 : 2000, message: 'Review 提交 👩🏽‍💻' }));
  const sys = { ts: now, cpu_pct: 32, mem_pct: 56, load1: 2.1, swap_gb: 0.2,
    cpu_temp_c: 48.5, gpu_temp_c: 41, battery_temp_c: 29.1, fan_rpm: 0 };
  const hosts = [{ ...host, sys, history: Array.from({ length: 60 }, (_, n) => n < 12 ? null : sys) }];
  const s = normalizeFleetSnapshot({ generated_at_ms: now, panels, hosts });
  for (const size of [screen, { cols: 112, rows: 24 }, { cols: 40, rows: 13 }, { cols: 32, rows: 9 }]) {
    for (const selected of s.panels) {
      const ui = { ...createInitialUiState(), selected: selected.panel_key };
      const frame = renderCockpit(s, ui, size, '', { useKitty: true });
      assert.ok(frame.visible.includes(selected));
      assert.equal(frame.lines.length, size.rows);
      assert.ok(frame.lines.every((line) => visibleWidth(line) <= size.cols));
      assert.ok(frame.regions.every((r) => r.col >= 1 && r.end <= size.cols && r.row >= 1 && (r.bottom ?? r.row) <= size.rows));
      assert.ok(frame.kittyPlacements.every((p) => p.rows === 2 && p.cols === 4 && p.row + p.rows <= size.rows));
      for (let index = 0; index < Math.min(frame.visible.length, 9); index++) {
        assert.equal(applyKeyEvent(ui, { key: String(index + 1) }, frame).effect.panel, frame.visible[index]);
      }
      if (size === screen) {
        const text = frameText(frame);
        assert.match(text, /CPU\s+32%\s{6,}▃+.*Load 2.1/);
        assert.match(text, /RAM\s+56%\s{6,}▅+.*Swap 0.2 GB/);
        assert.match(text, /CPU 48\.5°C · GPU 41°C · Battery 29\.1°C · Fan 0 RPM/);
      }
    }
  }
});
