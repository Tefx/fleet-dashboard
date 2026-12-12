#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { createRexCollector, discoverRexServers, parseHostsSpec } from '../src/collectors/rex-collector.mjs';
import { createCitoCollector, projectCitoForPanels } from '../src/collectors/cito-collector.mjs';
import { assignAgentCallsigns } from '../src/core/persona.mjs';
import { createPlanHistory } from '../src/core/plan-history.mjs';
import { applyKeyEvent, applyMouseEvent, createInitialUiState, parseStdinEvents, selectPanel } from '../src/tui/input.mjs';
import { buildKittyPlacePayload, buildKittyTransmitPayload, chooseAnimationIntervalMs, encodeKittySpriteRgbaZlib, KITTY_CLEAR } from '../src/tui/kitty.mjs';
import { renderCockpit } from '../src/tui/render.mjs';
import { emitFleetRootOsc7501, fleetControl, jumpToPanel, openOrFocusVectlTop, reconcilePendingSplits, resolveRexBin } from '../src/tui/rex-actuate.mjs';

const help = `Usage: fleet-tui [options]

Single-pane terminal cockpit for Rex agents, Vectl plans, and Cito.
  --hosts <auto|id=endpoint,...>  Local plus registered Rex hosts (default: auto)
  --names <path>                 JSON callsign overrides (default: XDG config)
  --cito-db <auto|off|path>      Cito state database (default: auto)
  --cito-port <port>             Cito health port
  --cito-host <id>               Host where Cito runs (default: local)
  --rex-bin <path>               Rex CLI executable
  --once                         Print one snapshot without using raw TTY mode
  --json                         Emit JSON with --once
  -v, --version                  Print version
  -h, --help                     Show help

Keys: j/k or arrows move; PgUp/PgDn page; Tab/[ / ] switch views;
      d or Right inspects; p shows Plan; Left selects Stage; ? shows help;
      1–9 open visible agents on Stage; 1–3 select tabs in the Workbench;
      Enter opens the selection; z toggles Zen; s groups; h filters hosts;
      a toggles shells; c toggles Cito; l toggles locked steps; v opens Vectl;
      w opens a window; r refreshes; Esc backs out; q returns; Ctrl+C exits.
`;
const strings = ['hosts', 'names', 'cito-db', 'cito-port', 'cito-host', 'rex-bin'];
const options = {
  ...Object.fromEntries(strings.map((flag) => [flag, { type: 'string' }])),
  once: { type: 'boolean' }, json: { type: 'boolean' },
  version: { type: 'boolean', short: 'v' }, help: { type: 'boolean', short: 'h' },
};
const enterScreen = '\x1b[?1049h\x1b[?25l\x1b[?1000h\x1b[?1006h\x1b[2J\x1b[16t';
const leaveScreen = `${KITTY_CLEAR}\x1b[0m\x1b[?1006l\x1b[?1000l\x1b[?25h\x1b[?1049l`;
const write = (text) => process.stdout.write(text);

async function loadHosts(value, rexBin) {
  if (value !== 'auto') return parseHostsSpec(value);
  const labels = new Set(await discoverRexServers({ rexBin }));
  labels.delete('local');
  const hosts = parseHostsSpec();
  const taken = new Set(hosts.map(({ host_id }) => host_id));
  for (const label of [...labels].sort()) {
    const stem = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(label) ? label : `host-${label.replace(/[^a-z0-9_.-]/gi, '-')}`;
    let id = stem;
    for (let n = 2; taken.has(id); n++) id = `${stem}-${n}`;
    taken.add(id);
    hosts.push({ host_id: id, endpoint: label });
  }
  return hosts;
}

async function loadNames(path) {
  try {
    const names = JSON.parse(await readFile(path ?? join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'rex', 'fleet-names.json'), 'utf8'));
    if (!names || typeof names !== 'object' || Array.isArray(names) || Object.values(names).some((name) => typeof name !== 'string')) {
      throw new Error('Callsigns must be a JSON object mapping names to strings');
    }
    return names;
  } catch (error) { if (path !== undefined) throw error; return null; }
}

function printOnce(snapshot, json) {
  if (json) { write(`${JSON.stringify(snapshot)}\n`); return; }
  const frame = renderCockpit(snapshot, createInitialUiState(snapshot.panels), { cols: process.stdout.columns || 80, rows: process.stdout.rows || 24 });
  const escape = /\x1b\[[0-9;:]*m/g;
  write(`${frame.lines.map((line) => line.replace(escape, '').trimEnd()).join('\n')}\n`);
}

async function main() {
  const { values } = parseArgs({ options });
  if (values.help) { write(help); return; }
  if (values.version) {
    const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
    write(`${manifest.version}\n`);
    return;
  }
  if (values.json && !values.once) throw new Error('--json requires --once');
  if (!values.once && (!process.stdin.isTTY || !process.stdout.isTTY)) throw new Error('A terminal is required; use --once --json for a pipe');
  const port = values['cito-port'];
  if (port !== undefined && (!/^\d+$/.test(port) || +port < 1 || +port > 65535)) throw new Error('--cito-port must be in 1..65535');
  const rexBin = resolveRexBin(values['rex-bin']);
  const { stdin, stdout, env } = process;
  const viewer = { client_id: env.REX_CLIENT, session_id: env.REX_SESSION, block_id: env.REX_BLOCK };
  const useKitty = env.REX_HUD_NO_KITTY !== '1' && Boolean(stdout.isTTY);
  const reduceMotion = env.REX_HUD_REDUCE_MOTION === '1';
  const cancel = new AbortController();
  const { signal } = cancel;
  let finish;
  const finished = new Promise((resolve) => { finish = resolve; });
  const stop = () => { cancel.abort(); finish(); };
  const interrupt = () => { process.exitCode = 130; stop(); };
  const terminate = () => { process.exitCode = 143; stop(); };
  let rex, subscription, pollTimer, animTimer, escapeTimer, resizeTimer, citoFlight, action, tty = false, rawBefore;
  let citoObs, previous = [], osc = '', ui = createInitialUiState(), frame, notice = '', rest = '';
  let cellW = 0, cellH = 0, currentAnimMs = 0, hadKitty = false, lastKittySig = '';
  const transmittedKitty = new Map();
  let nextKittyImageId = 100;
  const pendingByTarget = new Map();
  const history = createPlanHistory();
  let initialView = true, observedAt = performance.now();
  let names, cito, hostMap;
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', terminate);

  function snapshot() {
    const base = rex.getSnapshot();
    const panels = names ? assignAgentCallsigns(base.panels.map((panel) => ({ ...panel })), names) : base.panels;
    return { ...base, panels, cito: projectCitoForPanels(citoObs, panels) };
  }

  function rescheduleAnim(data) {
    if (!tty || signal.aborted) return;
    const citoLive = data.cito?.lifecycle === 'active' || data.cito?.lifecycle === 'degraded';
    const nextMs = chooseAnimationIntervalMs(data.panels, citoLive, reduceMotion);
    if (nextMs === currentAnimMs) return;
    currentAnimMs = nextMs;
    clearInterval(animTimer);
    animTimer = null;
    if (nextMs > 0) {
      animTimer = setInterval(() => {
        ui = { ...ui, tick: (ui.tick + 1) % 10000 };
        draw();
      }, nextMs);
    }
  }

  function buildKittyChunk(placements) {
    if (!useKitty) return '';
    const sig = placements.map((p) => `${p.key}@${p.row},${p.col}`).join('|');
    if (sig === lastKittySig) return '';
    lastKittySig = sig;
    let out = hadKitty || placements.length ? KITTY_CLEAR : '';
    for (const p of placements) {
      const cacheKey = `${p.key}:${cellW * p.cols}x${cellH * p.rows}`;
      let imageId = transmittedKitty.get(cacheKey);
      if (!imageId) {
        imageId = nextKittyImageId++;
        transmittedKitty.set(cacheKey, imageId);
        out += buildKittyTransmitPayload(imageId, encodeKittySpriteRgbaZlib(p.grid, 7, cellW, cellH, p.cols, p.rows));
      }
      out += buildKittyPlacePayload(imageId, p.row, p.col, p.cols, p.rows);
    }
    hadKitty = placements.length > 0;
    return out;
  }

  function draw() {
    if (!tty || signal.aborted) return;
    const view = { cols: stdout.columns || 80, rows: stdout.rows || 24 };
    const data = snapshot();
    rescheduleAnim(data);
    if (initialView && data.panels.length && !data.bootstrapping) {
      initialView = false;
      ui = createInitialUiState(data.panels);
    }
    const nowMs = data.generated_at_ms + (performance.now() - observedAt);
    const options = { useKitty, history, nowMs };
    frame = renderCockpit(data, ui, view, notice, options);
    const next = selectPanel(ui, frame.selected);
    if (next !== ui) { ui = next; frame = renderCockpit(data, ui, view, notice, options); }
    const root = emitFleetRootOsc7501(data.panels);
    let diff = root === osc ? '' : root;
    osc = root;
    let textDiff = '';
    for (let i = 0; i < frame.lines.length; i++) {
      if (frame.lines[i] !== previous[i]) textDiff += `\x1b[${i + 1};1H\x1b[2K${frame.lines[i]}`;
    }
    previous = frame.lines;
    const kittyDiff = buildKittyChunk(frame.kittyPlacements ?? []);
    if (diff || textDiff || kittyDiff) {
      write(`\x1b[?2026h${diff}${textDiff}${kittyDiff}\x1b[?2026l`);
    }
  }

  function redrawOnResize() {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      previous = [];
      lastKittySig = '';
      if (!signal.aborted) {
        write(`${KITTY_CLEAR}\x1b[2J\x1b[16t`);
        hadKitty = false;
        draw();
      }
    }, 0);
  }

  function pollCito() {
    return citoFlight ??= cito.observe().then((value) => { citoObs = value; draw(); }, () => {
      citoObs = { db_status: citoObs ? 'stale' : 'degraded', db: citoObs?.db, hostId: values['cito-host'] ?? 'local' };
      draw();
    }).finally(() => { citoFlight = null; });
  }

  async function perform({ type, panel }, actionSignal) {
    actionSignal.throwIfAborted();
    if (type === 'refresh') { await Promise.all([rex.refresh(), pollCito()]); return; }
    const opts = { rexBin, viewer, signal: actionSignal };
    if (type === 'window' || type === 'return') { await fleetControl({ ...opts, mode: type }); return; }
    const endpoint = hostMap.get(panel.host_id);
    const route = { ...opts, endpoint, isLocal: endpoint === 'local', panel };
    if (type === 'jump') await jumpToPanel(route);
    else {
      const reply = await openOrFocusVectlTop({ ...route, pendingByTarget, panels: rex.getSnapshot().panels });
      actionSignal.throwIfAborted();
      if (reply.pending) notice = 'Waiting for Vectl pane…';
      else if (!reply.existing) notice = 'Opened Vectl in a background split';
      await rex.refresh();
    }
  }

  function dispatch(effect) {
    if (!effect) return;
    const returning = effect.type === 'return';
    if (effect.type === 'exit' || (returning && !viewer.session_id && !viewer.block_id && !viewer.client_id)) { stop(); return; }
    if (signal.aborted || (action && (!returning || action.type === 'return'))) return;
    const previousAction = action;
    previousAction?.controller.abort();
    const controller = new AbortController();
    const actionSignal = AbortSignal.any([signal, controller.signal]);
    const current = { type: effect.type, controller, settled: null };
    action = current;
    notice = '';
    const work = perform(effect, actionSignal).catch((error) => {
      if (actionSignal.aborted) return;
      notice = error.stderr?.trim().split('\n').find(Boolean) || (error.cmd ? 'Rex command failed' : error.message);
    }).finally(() => draw());
    current.settled = Promise.allSettled([previousAction?.settled, work]).then(() => {
      if (action === current) action = null;
    });
  }

  function receive(chunk, flushEsc = false) {
    clearTimeout(escapeTimer);
    const parsed = parseStdinEvents(rest + chunk, { flushEsc });
    rest = parsed.rest;
    for (const event of parsed.events) {
      if (signal.aborted) break;
      if (event.type === 'cell_size') {
        if (event.cellW !== cellW || event.cellH !== cellH) {
          cellW = event.cellW;
          cellH = event.cellH;
          lastKittySig = '';
          draw();
        }
        continue;
      }
      initialView = false;
      const changed = event.type === 'key' ? applyKeyEvent(ui, event, frame) : applyMouseEvent(ui, event, frame);
      ui = changed.state;
      dispatch(changed.effect);
      draw();
    }
    if (rest && !signal.aborted) escapeTimer = setTimeout(() => receive('', true), 45);
  }

  try {
    const [hosts, callsigns] = await Promise.all([loadHosts(values.hosts ?? 'auto', rexBin), loadNames(values.names)]);
    if (signal.aborted) return;
    names = callsigns;
    hostMap = new Map(hosts.map(({ host_id, endpoint }) => [host_id, endpoint]));
    rex = createRexCollector({ hosts, rexBin });
    cito = createCitoCollector({ citoPort: port === undefined ? undefined : +port, citoDb: values['cito-db'], citoHostId: values['cito-host'] });
    rex.setConnectedClients(1);
    if (values.once) {
      const initial = Promise.all([rex.start(), pollCito()]);
      await Promise.race([initial, finished]);
      if (!signal.aborted) printOnce(snapshot(), values.json);
      return;
    }
    rawBefore = stdin.isRaw;
    stdin.setRawMode(true);
    tty = true;
    write(enterScreen);
    draw();
    stdin.on('data', receive);
    stdin.once('end', stop);
    stdin.resume();
    stdout.on('resize', redrawOnResize);
    process.on('SIGWINCH', redrawOnResize);
    subscription = rex.subscribe((data) => {
      reconcilePendingSplits(pendingByTarget, data.panels);
      observedAt = performance.now();
      history.observe(data);
      draw();
    });
    pollTimer = setInterval(pollCito, 5000);
    pollCito();
    const initial = rex.start();
    await Promise.race([initial, finished]);
    await finished;
  } finally {
    stop();
    clearInterval(pollTimer);
    clearInterval(animTimer);
    clearTimeout(escapeTimer);
    clearTimeout(resizeTimer);
    subscription?.();
    const settled = Promise.allSettled([rex?.stop(), citoFlight, action?.settled]);
    try {
      if (tty) {
        stdout.off('resize', redrawOnResize);
        process.off('SIGWINCH', redrawOnResize);
        stdin.off('data', receive);
        stdin.off('end', stop);
        stdin.pause();
        try { stdin.setRawMode(Boolean(rawBefore)); }
        finally { write(leaveScreen + emitFleetRootOsc7501([])); }
      }
    } finally {
      await settled;
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', terminate);
    }
  }
}

main().catch((error) => { process.stderr.write(`fleet-tui: ${error.message}\n`); process.exitCode = 1; });
