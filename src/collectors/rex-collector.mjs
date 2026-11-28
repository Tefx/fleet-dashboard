import { spawn } from 'node:child_process';
import { setMaxListeners } from 'node:events';
import { performance } from 'node:perf_hooks';
import { validHostSys } from '../core/host-sys.mjs';
import { deltaEvents, effectivePanelState, normalizeFleetSnapshot } from '../core/normalize.mjs';
import { HostHistoryRing } from '../core/ring-buffer.mjs';
import { createHostSysSampler } from './host-sys.mjs';

const HOST_ID = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/;
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const hudSession = (label) => label === '🐾 Fleet' || label?.startsWith?.('🐾 Fleet · Mobile ');
const hudBlock = (label) => label?.startsWith?.('rex-pi-hud');
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const identifier = (value) => typeof value === 'string' && value.length > 0;

/** Syntax validation only; Rex resolves registered labels. No raw SSH, HTTP, or host:port. */
export function validateHostSpec(endpoint) {
  if (typeof endpoint !== 'string' || /[\x00-\x1f\x7f\\,]/u.test(endpoint) || endpoint.trim() !== endpoint) return false;
  // Registered labels may contain spaces and Unicode. Exclude syntax Rex can
  // interpret as an address instead of a label (including bare host:port).
  if (/^[\p{L}\p{N}_][\p{L}\p{N}\p{M}_. -]{0,63}$/u.test(endpoint)) return true;
  if (/\s/u.test(endpoint)) return false;
  if (/^unix:\/\/\/[^/?#][^?#]*$/u.test(endpoint)) return true;
  if (!endpoint.startsWith('https://')) return false;
  try {
    const url = new URL(endpoint);
    return Boolean(url.hostname && !url.username && !url.password && !url.hash && !url.search &&
      /^https:\/\/[^/@]+(?:\/|$)/u.test(endpoint));
  } catch { return false; }
}

function validateHosts(hosts) {
  const seen = new Set();
  if (!hosts.length) throw new TypeError('At least one Rex host is required');
  for (const { host_id, endpoint } of hosts) {
    if (typeof host_id !== 'string' || !HOST_ID.test(host_id) || seen.has(host_id) || !validateHostSpec(endpoint)) {
      throw new TypeError('Invalid or duplicate Rex host specification');
    }
    seen.add(host_id);
  }
  return hosts;
}

/** Parse the CLI's `id=endpoint,...` into collector host objects. */
export function parseHostsSpec(spec = 'local=local') {
  return validateHosts(spec.split(',').map((entry) => {
    const at = entry.indexOf('=');
    return { host_id: at < 0 ? '' : entry.slice(0, at).trim(), endpoint: entry.slice(at + 1).trim() };
  }));
}

// Use only observation RPCs. Attach is connection-scoped and supplies the view.
// Rex can return nil,error as well as throw; pcall alone does not imply success.
const COLLECT_LUA = `
local terminal = "com.superlogical.terminal"
local mobile = "🐾 Fleet · Mobile "
local function list(value)
  if type(value) == "table" then return value end
  return {}
end
local function observe(method, args)
  local ok, value = pcall(rex.call, method, args)
  if ok and type(value) == "table" then return value end
end
local inventory = observe("session.list", {})
if not inventory or type(inventory.sessions) ~= "table" then error("session inventory unavailable") end
local out = { complete_inventory = true, panels = {} }
for _, session in ipairs(inventory.sessions) do
  local label = session.label or ""
  if label ~= "🐾 Fleet" and string.sub(label, 1, #mobile) ~= mobile then
    local att = observe("session.attach", { session_id = session.session_id })
    local view = att and att.view
    if type(view) ~= "table" then
      out.complete_inventory = false
    else
      for _, window in ipairs(list(view.windows)) do
        for _, layer in ipairs(list(window.layers)) do
          for _, block in ipairs(list(layer.blocks)) do
            if block.creator_name == terminal and string.sub(block.label or "", 1, #"rex-pi-hud") ~= "rex-pi-hud" then
              local args = { session_id = session.session_id, block_id = block.block_id, args = {} }
              local status = observe(terminal .. ".program_status", args)
              local process = observe(terminal .. ".process", args)
              local records = status and status.records
              local observed = type(records) == "table"
              local pi = {}
              for _, record in ipairs(list(records)) do
                local id = record.id or ""
                if (id == "" and record.app == "pi") or id == "pi/meta" or id == "pi/detail" or
                    id == "pi/nunc" or id == "vectl/plan" then
                  table.insert(pi, record)
                end
              end
              local panel = {
                session_id = session.session_id, session_label = label,
                window_id = window.window_id, window_label = window.label, block_label = block.label,
                focused = window.window_id == view.active_window_id and window.focused_block_id == block.block_id,
                program_status_ok = observed, process_ok = process ~= nil,
                records = pi, pid = process and type(process.foreground) == "table" and process.foreground.pid or nil
              }
              out.panels[block.block_id] = panel
            end
          end
        end
      end
    end
  end
end
return out
`;

function metadata(record) {
  if (typeof record?.msg !== 'string' || Buffer.byteLength(record.msg) > 1_800) return null;
  try {
    const payload = JSON.parse(record.msg);
    return object(payload) && payload.v === 1 ? payload : null;
  } catch { return null; }
}

function panelFrom(hostId, blockId, row, wallMs) {
  const records = Array.isArray(row.records) ? row.records.filter(object) : [];
  const root = records.find((r) => !r.id && r.app === 'pi');
  const meta = metadata(records.find((r) => r.id === 'pi/meta'));
  if (!root && !meta) return null;
  const updated = Date.parse(root?.updated_at);
  const plan = metadata(records.find((r) => r.id === 'vectl/plan'));
  const { session_id, session_label, window_id, window_label, block_label, focused, pid } = row;
  return { host_id: hostId, block_id: blockId, session_id, session_label, window_id, window_label, block_label,
    focused: focused === true, pid: [root?.owner?.pid, pid].find((value) => Number.isSafeInteger(value) && value > 0) ?? null,
    state: root?.state ?? 'idle', age_sec: Number.isFinite(updated) ? Math.max(0, (wallMs - updated) / 1_000) : null,
    title: root?.title, message: root?.msg, kind: root?.kind, progress: root?.progress, meta,
    detail: metadata(records.find((r) => r.id === 'pi/detail')),
    nunc: metadata(records.find((r) => r.id === 'pi/nunc')),
    plan: plan && { ...plan, complete: plan.complete ?? (Number.isSafeInteger(plan.rem_total_steps) &&
      plan.rem_done_steps === plan.rem_total_steps) },
    program_status_ok: true, process_ok: true, stale: false };
}

// Compare only confirmed observations. Missing panels on an incomplete host
// inventory are not removals; a block with either failed RPC keeps its preimage.
function reconcile(host, result, wallMs) {
  if (!object(result) || !object(result.panels) || typeof result.complete_inventory !== 'boolean') return null;
  const panels = new Map();
  let complete = result.complete_inventory;
  for (const [id, row] of Object.entries(result.panels)) {
    if (!identifier(id) || !object(row) || typeof row.program_status_ok !== 'boolean' || typeof row.process_ok !== 'boolean' ||
        (row.program_status_ok && !Array.isArray(row.records) && !(object(row.records) && !Object.keys(row.records).length))) return null;
    if (hudSession(row.session_label) || hudBlock(row.block_label)) continue;
    if (!row.program_status_ok || !row.process_ok) {
      complete = false;
      const previous = host.panels.get(id);
      if (previous) panels.set(id, { ...previous, program_status_ok: row.program_status_ok,
        process_ok: row.process_ok, stale: true });
    } else {
      const panel = panelFrom(host.host_id, id, row, wallMs);
      if (panel) panels.set(id, panel);
    }
  }
  if (!complete) {
    for (const [id, panel] of host.panels) {
      if (!panels.has(id)) panels.set(id, { ...panel, stale: true });
    }
  }
  return { panels, complete };
}

function eventDelay(event, focusMs, statusMs) {
  let type = event?.type;
  let payload = event?.payload;
  if (type === 'session_event') {
    if (hudSession(payload?.label)) return null;
    type = payload?.event?.type;
    payload = payload?.event?.payload;
  }
  if (type === 'block_event') {
    if (payload?.creator_name !== 'com.superlogical.terminal') return null;
    type = payload.name;
  }
  // Joining/leaving CLI connections include our own polls; treating those as
  // refreshes would turn every poll into an infinite feedback loop.
  if ((type === 'client_changed' && payload?.client?.info?.kind !== 'cli') ||
      (type === 'client_joined' && payload?.client?.info?.kind === 'app') ||
      ['active_window_changed', 'focused_block_changed', 'block_focused'].includes(type)) return focusMs;
  if (['session_created', 'session_destroyed', 'session_label_changed', 'session_view_changed', 'window_created',
    'window_closed', 'window_label_changed', 'block_created', 'block_closed', 'program_status_changed', 'program_status_removed',
    'process_changed', 'child_exited'].includes(type)) return statusMs;
  return null;
}

function launch(bin, args, env, { signal, termMs, killMs, onData }) {
  const child = spawn(bin, args, { env, stdio: ['ignore', 'pipe', 'ignore'] });
  let error = null;
  const terminate = () => child.kill('SIGTERM');
  const kill = () => child.kill('SIGKILL');
  const deadline = termMs === undefined ? Infinity : performance.now() + killMs;
  const softTimer = termMs === undefined ? null : setTimeout(terminate, termMs);
  let hardTimer = termMs === undefined ? null : setTimeout(kill, killMs);
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    clearTimeout(softTimer);
    clearTimeout(hardTimer);
    terminate();
    hardTimer = setTimeout(kill, Math.max(0, Math.min(250, killMs, deadline - performance.now())));
  };
  child.stdout.on('data', (chunk) => { if (!stopping) onData(chunk, stop); });
  child.on('error', (cause) => { error = cause; });
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) stop();
  return new Promise((resolve) => child.once('close', (code) => {
    clearTimeout(softTimer);
    clearTimeout(hardTimer);
    signal.removeEventListener('abort', stop);
    resolve({ code, error });
  }));
}

/** Data-only Rex collector. Snapshots are read-only by convention; stop waits for child reaping. */
export function createRexCollector({ hosts = parseHostsSpec(), rexBin = 'rex', env = process.env,
  clock = () => performance.timeOrigin + performance.now(), wallClock = Date.now,
  hostSysSampler = createHostSysSampler({ clock }),
  pollMs = 5_000, idleMs = 30_000, wakeMs = 2_500, focusMs = 100, statusMs = 220,
  hardKillMs = 5_000,
} = {}) {
  const childEnv = { ...env };
  for (const key of ['REX_SESSION', 'REX_WINDOW', 'REX_BLOCK', 'REX_SERVER', 'REX_CLIENT']) delete childEnv[key];
  const entries = validateHosts(hosts).map(({ host_id, endpoint }) => ({
    host_id, endpoint, panels: new Map(), history: new HostHistoryRing(), reachable: false, complete: false,
    sys: null, eco: false, lastRemoteSample: null,
    cliAvailable: null, args: ['--autostart=false', ...(endpoint === 'local' ? [] : ['-S', endpoint])],
    poll: null, stream: null, timers: new Map(), queued: false,
  }));
  const subscribers = new Set();
  let mode = 'stopped';
  let clients = 0;
  let generation = null;
  let drain = Promise.resolve();
  let activation = null;
  let wakeWait = null;
  let idle = null;
  let periodic = null;
  let events = [];
  let rexAvailable = false;
  let snapshot = normalizeFleetSnapshot({ bootstrapping: true, collector_mode: mode,
    hosts: entries.map(({ host_id }) => ({ host_id, reachable: false, complete_inventory: false })) });

  function publish() {
    const now = clock();
    rexAvailable = entries.some((host) => host.cliAvailable === true);
    snapshot = normalizeFleetSnapshot({ seq: snapshot.seq + 1, generated_at_ms: now,
      bootstrapping: entries.some((host) => host.cliAvailable === null), collector_mode: mode,
      stale: mode !== 'active' || entries.some((host) => !host.complete), events,
      hosts: entries.map(({ host_id, reachable, complete, history, sys, eco }) => ({ host_id, reachable,
        complete_inventory: mode === 'active' && complete, sys: mode === 'active' ? sys : null,
        eco: mode === 'active' && eco, history: history.series(now) })),
      panels: entries.flatMap(({ panels }) => [...panels.values()].map((p) => mode === 'active' ? p : { ...p, stale: true })),
    });
    for (const listener of subscribers) {
      try { listener(snapshot); } catch { /* A viewer cannot break collection. */ }
    }
  }

  function remoteSys(host, producers, now, wallMs) {
    let newest = null;
    for (const panel of producers) {
      let sample = panel.meta?.sys;
      if (!object(sample) || sample.eco === true) continue;
      if (!('cpu_pct' in sample || 'mem_pct' in sample) && ('cpu' in sample || 'ram_pct' in sample)) {
        sample = { ts: sample.ts, cpu_pct: sample.cpu ?? null, mem_pct: sample.ram_pct ?? null };
      }
      if (!validHostSys(sample)) continue;
      // Both clocks look like epoch milliseconds, but they can diverge after sleep.
      const monoAge = now - sample.ts;
      const wallAge = wallMs - sample.ts;
      const wall = Math.abs(wallAge) < Math.abs(monoAge);
      const age = wall ? wallAge : monoAge;
      if (age < (wall ? -15_000 : -5_000) || age > 45_000 || (newest && age >= newest.age)) continue;
      newest = { sample, age, wall };
    }
    if (!newest) return null;
    const { sample, age, wall } = newest;
    const previous = host.lastRemoteSample;
    let ts = wall ? Math.max(1, now - Math.max(0, age)) : sample.ts;
    // Re-polling the same OSC record must not create a second history point.
    if (sample.ts === previous?.rawTs) return { ...sample, ts: previous.ts };
    if (previous && ts <= previous.ts) {
      if (sample.ts < previous.rawTs || now <= previous.ts) return { ...sample, ts: previous.ts };
      // Sleep or clock correction can move a newer raw sample's projection back.
      ts = Math.min(now, previous.ts + 1);
    }
    host.lastRemoteSample = { rawTs: sample.ts, ts };
    return { ...sample, ts };
  }

  function updateHistory(host, now, wallMs) {
    host.sys = null;
    host.eco = false;
    const local = host.endpoint === 'local';
    if (!host.reachable) {
      host.history.markGap('offline', now);
      if (local) hostSysSampler.resetBaseline();
      return;
    }
    const producers = [...host.panels.values()].filter((p) => !p.stale);
    const explicitEco = producers.length > 0 && producers.every((p) => p.meta?.sys?.eco === true);
    const sys = explicitEco ? null : local ? hostSysSampler.sample(now) : remoteSys(host, producers, now, wallMs);
    host.eco = explicitEco || (!local && !sys && producers.length > 0 && producers.every((p) => {
      const state = effectivePanelState(p);
      return (state === 'idle' || state === 'done') && !(p.meta?.sub > 0);
    }));
    host.sys = validHostSys(sys) ? sys : null;
    host.history.markGap(host.eco ? 'eco' : null, now);
    if (host.eco && local) hostSysSampler.resetBaseline();
    if (host.sys) host.history.push(host.sys, now);
  }

  function poll(host, signal) {
    if (signal.aborted) return;
    if (host.poll) return host.poll;
    for (const timer of host.timers.values()) clearTimeout(timer);
    host.timers.clear();
    host.queued = false;
    let bytes = 0;
    const chunks = [];
    host.poll = launch(rexBin, [...host.args, '--timeout', '4s', 'do', '--json', '-e', COLLECT_LUA], childEnv, {
      signal, termMs: Math.max(0, hardKillMs - 500), killMs: hardKillMs,
      onData(chunk, stop) {
        if (bytes > MAX_OUTPUT_BYTES) return;
        bytes += chunk.length;
        if (bytes > MAX_OUTPUT_BYTES) stop();
        else chunks.push(chunk);
      },
    }).then(({ code, error }) => {
      if (signal.aborted) return;
      host.cliAvailable = error === null;
      const wallMs = wallClock();
      let next = null;
      if (code === 0 && bytes <= MAX_OUTPUT_BYTES) {
        try { next = reconcile(host, JSON.parse(Buffer.concat(chunks).toString('utf8')), wallMs); }
        catch { /* Invalid or truncated output is not an empty inventory. */ }
      }
      const now = clock();
      host.reachable = next !== null;
      host.complete = next?.complete === true;
      if (next) {
        const before = [...host.panels.values()].filter((p) => next.complete || next.panels.get(p.block_id)?.stale === false);
        const after = [...next.panels.values()].filter((p) => !p.stale);
        events = deltaEvents(before, after, events, now);
        host.panels = next.panels;
      } else {
        host.panels = new Map([...host.panels].map(([id, p]) => [id, { ...p, stale: true }]));
      }
      updateHistory(host, now, wallMs);
      publish();
    }).finally(() => {
      host.poll = null;
      if (host.queued) poll(host, signal);
    });
    return host.poll;
  }

  function watch(host, signal) {
    if (host.stream || signal.aborted) return;
    let pending = Buffer.alloc(0);
    host.stream = launch(rexBin, [...host.args, 'events', '--all', '--json'], childEnv, {
      signal, killMs: hardKillMs,
      onData(chunk, stop) {
        if (signal.aborted) return;
        let start = 0;
        for (let end; (end = chunk.indexOf(10, start)) !== -1; start = end + 1) {
          if (pending.length + end - start > MAX_OUTPUT_BYTES) { stop(); return; }
          const line = Buffer.concat([pending, chunk.subarray(start, end)]).toString('utf8');
          pending = Buffer.alloc(0);
          let event;
          try { event = JSON.parse(line); } catch { continue; }
          const delay = eventDelay(event, focusMs, statusMs);
          if (delay === null) continue;
          clearTimeout(host.timers.get(delay));
          host.timers.set(delay, setTimeout(() => {
            host.timers.delete(delay);
            if (host.poll) host.queued = true;
            else poll(host, signal);
          }, delay));
        }
        if (pending.length + chunk.length - start > MAX_OUTPUT_BYTES) { stop(); return; }
        pending = Buffer.concat([pending, chunk.subarray(start)]);
      },
    }).finally(() => { host.stream = null; });
  }

  function deactivate(nextMode) {
    clearTimeout(idle);
    clearInterval(periodic);
    mode = nextMode;
    generation?.abort();
    generation = null;
    activation = null;
    drain = Promise.all([drain, ...entries.flatMap((host) => {
      for (const timer of host.timers.values()) clearTimeout(timer);
      host.timers.clear();
      host.queued = false;
      host.history.markGap('sleep', clock());
      return [host.poll, host.stream];
    })]).then(() => {});
    hostSysSampler.resetBaseline();
    publish();
    return drain;
  }

  function armIdle() {
    clearTimeout(idle);
    if (mode === 'active' && clients === 0) idle = setTimeout(() => deactivate('idle_sleep'), idleMs);
  }

  function activate() {
    mode = 'active';
    generation = new AbortController();
    const { signal } = generation;
    setMaxListeners(2 * entries.length, signal);
    activation = drain.then(async () => {
      if (signal.aborted) return;
      const tick = () => {
        for (const host of entries) {
          watch(host, signal);
          poll(host, signal);
        }
      };
      const first = entries.map((host) => {
        watch(host, signal);
        return poll(host, signal);
      });
      periodic = setInterval(tick, pollMs);
      await Promise.all(first);
    });
    armIdle();
    return activation;
  }

  function start() {
    if (mode === 'stopped') wakeWait = null;
    return mode === 'active' ? activation : activate();
  }

  function stop() {
    return mode === 'stopped' ? drain : deactivate('stopped');
  }

  /** Wait at most wakeMs, without aborting the refresh or creating a second poll. */
  function wake() {
    if (mode === 'stopped') return Promise.resolve(snapshot);
    if (mode === 'idle_sleep') { wakeWait = null; activate(); }
    armIdle();
    if (wakeWait) return wakeWait;
    let timer;
    const wait = Promise.race([activation, new Promise((resolve) => { timer = setTimeout(resolve, wakeMs); })])
      .then(() => snapshot).finally(() => {
        clearTimeout(timer);
        if (wakeWait === wait) wakeWait = null;
      });
    wakeWait = wait;
    return wait;
  }

  function setConnectedClients(count) {
    if (!Number.isSafeInteger(count) || count < 0) throw new TypeError('Invalid connected client count');
    if (count === clients) return;
    clients = count;
    if (count > 0 && mode === 'idle_sleep') void wake();
    else armIdle();
  }

  function getHealthMetrics() {
    return { collector_mode: mode, bootstrapping: snapshot.bootstrapping, connected_clients: clients,
      hosts_reachable: snapshot.summary.hosts_reachable, hosts_total: entries.length,
      rex_available: rexAvailable };
  }

  function subscribe(listener) {
    subscribers.add(listener);
    return () => subscribers.delete(listener);
  }

  return { start, stop, wake, setConnectedClients, getSnapshot: () => snapshot, getHealthMetrics, subscribe };
}
