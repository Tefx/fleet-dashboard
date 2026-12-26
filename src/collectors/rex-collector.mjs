import { spawn } from 'node:child_process';
import { setMaxListeners } from 'node:events';
import { posix } from 'node:path';
import { performance } from 'node:perf_hooks';
import { stripVTControlCharacters } from 'node:util';
import { preview, stripLegacyToolEmoji } from '../core/c7-redact.mjs';
import { projectHostSensors, validHostSys } from '../core/host-sys.mjs';
import { deltaEvents, effectivePanelState, normalizeFleetSnapshot, normalizePlan, subagentCount } from '../core/normalize.mjs';
import { HostHistoryRing } from '../core/ring-buffer.mjs';
import { createHostSysSampler } from './host-sys.mjs';
import { createReadingProjection } from './fleet-host-sampler.mjs';

const HOST_ID = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/;
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const hudSession = (label) => label === '🐾 Fleet' || label?.startsWith?.('🐾 Fleet · Mobile ');
const hudBlock = (label) => label?.startsWith?.('rex-pi-hud') || label === 'rex-pi-btw';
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
-- Project process fields, never argv lists or the full process RPC payload.
local function process_fields(proc)
  if type(proc) ~= "table" then return nil end
  return {
    cwd = proc.cwd, pid = proc.pid, name = proc.name,
    argv0 = proc.argv0 == "pi" and "pi" or nil,
    script_name = type(proc.script) == "string" and string.match(proc.script, "/([^/]+)$") or nil
  }
end
local inventory = observe("session.list", {})
if not inventory or type(inventory.sessions) ~= "table" then error("session inventory unavailable") end
local out = { enumeration_complete = true, panels = {}, excluded_sessions = {}, excluded_blocks = {} }
for _, session in ipairs(inventory.sessions) do
  local label = session.label or ""
  if label == "🐾 Fleet" or string.sub(label, 1, #mobile) == mobile then
    if type(session.session_id) == "string" and session.session_id ~= "" then
      out.excluded_sessions[session.session_id] = true
    end
  else
    local att = observe("session.attach", { session_id = session.session_id })
    local view = att and att.view
    local windows = type(view) == "table" and view.windows
    -- Rex omits windows on a valid windowless session. A partial attach is still unknown.
    if windows == nil or (type(windows) == "table" and next(windows) == nil) then
      local complete_empty = type(session.session_id) == "string" and session.session_id ~= "" and
        view.session_id == session.session_id and type(view.revision) == "number" and
        view.revision >= 0 and view.revision % 1 == 0 and view.active_window_id == nil
      windows = complete_empty and {} or nil
    end
    if type(windows) ~= "table" or (#windows == 0 and next(windows) ~= nil) then
      out.enumeration_complete = false
    else
      local active_seen = view.active_window_id == nil
      for window_index, window in ipairs(windows) do
        active_seen = active_seen or window.window_id == view.active_window_id
        if type(window.layers) ~= "table" then out.enumeration_complete = false end
        for _, layer in ipairs(list(window.layers)) do
          if type(layer.blocks) ~= "table" then out.enumeration_complete = false end
          for _, block in ipairs(list(layer.blocks)) do
            if block.creator_name == terminal and
                (string.sub(block.label or "", 1, #"rex-pi-hud") == "rex-pi-hud" or block.label == "rex-pi-btw") then
              if type(block.block_id) == "string" and block.block_id ~= "" then
                out.excluded_blocks[block.block_id] = true
              end
            elseif block.creator_name == terminal then
              local args = { session_id = session.session_id, block_id = block.block_id, args = {} }
              local status = observe(terminal .. ".program_status", args)
              local process = observe(terminal .. ".process", args)
              local records = status and status.records
              local observed = type(records) == "table"
              local pi = {}
              local has_agent_record = false
              for _, record in ipairs(list(records)) do
                local id = record.id or ""
                local agent_record = (id == "" and record.app == "pi") or id == "pi/meta"
                has_agent_record = has_agent_record or agent_record
                if agent_record or id == "pi/detail" or id == "pi/nunc" or id == "vectl/plan" then
                  table.insert(pi, record)
                end
              end
              local foreground = process and process_fields(process.foreground)
              local pi_ancestor
              for _, proc in ipairs(list(process and process.ancestors)) do
                local fields = process_fields(proc)
                if fields and (fields.argv0 == "pi" or fields.script_name == "pi") then
                  pi_ancestor = fields
                  break
                end
              end
              -- A companion can advertise vectl top by title instead of script.
              local title, title_ok = nil, true
              if observed and process and not has_agent_record and not pi_ancestor and
                  (not foreground or (foreground.script_name ~= "vectl" and foreground.script_name ~= "pi" and foreground.argv0 ~= "pi")) then
                local observation = observe(terminal .. ".title", args)
                title_ok = observation ~= nil
                title = observation and observation.title
              end
              out.panels[block.block_id] = {
                session_id = session.session_id, session_label = label,
                window_id = window.window_id, window_label = window.label, window_index = window_index, block_label = block.label,
                focused = window.window_id == view.active_window_id and window.focused_block_id == block.block_id,
                program_status_ok = observed, process_ok = process ~= nil, title_ok = title_ok,
                records = pi, foreground = foreground, pi_ancestor = pi_ancestor, title = title
              }
            end
          end
        end
      end
      if not active_seen then out.enumeration_complete = false end
    end
  end
end
return out
`;

// The action is optional on remote hosts. Use the same Rex connection as inventory.
const REMOTE_COLLECT_LUA = COLLECT_LUA.replace('return out', `
local observation = observe("client.action", { action = "fleet_host_sample" })
out.host_sample = observation and observation.result or nil
return out`);

function metadata(record, project) {
  if (typeof record?.msg !== 'string' || Buffer.byteLength(record.msg) > 1_800) return null;
  let payload;
  try { payload = JSON.parse(record.msg); } catch { return null; }
  if (!object(payload) || payload.v !== 1) return null;
  const fields = project(payload);
  return fields ? { v: 1, ...fields } : null;
}

const clean = (value) => typeof value === 'string' ? preview(stripVTControlCharacters(value)) : undefined;
const activity = (value) => {
  const text = clean(value);
  return text === undefined ? undefined : stripLegacyToolEmoji(text);
};
// IDs used for joins must survive sanitization unchanged, not coalesce into a redacted ID.
const identity = (value) => identifier(value) && clean(value) === value ? value : undefined;
const number = (value) => Number.isFinite(value) ? value : undefined;
const bool = (value) => typeof value === 'boolean' ? value : undefined;

// Only declared keys are read. Failed conversions reject an atomic row; independent
// optional fields (e.g. a meta badge or a detail section) can instead be omitted.
function pick(value, schema, loose = false) {
  if (!object(value)) return null;
  const result = {};
  for (const [key, convert] of Object.entries(schema)) {
    if (!Object.hasOwn(value, key)) continue;
    const raw = value[key];
    const projected = raw === null ? null : convert(raw);
    if (projected === undefined) {
      if (!loose) return null;
    } else result[key] = projected;
  }
  return result;
}

const rowOf = (schema) => (value) => pick(value, schema) ?? undefined;
const rowsOf = (convert) => (value) => {
  if (!Array.isArray(value)) return undefined;
  const rows = value.map(convert);
  return rows.includes(undefined) ? undefined : rows;
};
const filterRows = (convert) => (value) => Array.isArray(value)
  ? value.map(convert).filter((row) => row !== undefined) : undefined;

const sysFields = { ts: number, cpu_pct: number, mem_pct: number, mem_used_bytes: number, mem_total_bytes: number,
  load_avg: rowsOf(number), load1: number, cores: number, swap_gb: number, pressure: clean, eco: bool,
  cpu: number, ram_pct: number, ram_used_gb: number, ram_total_gb: number };
function projectSys(value) {
  const base = pick(value, sysFields);
  return base ? { ...base, ...projectHostSensors(value) } : undefined;
}
const metaFields = { sid: identity, sid_truncated: bool, blocked_kind: clean, persona: clean, larva: bool,
  sub: number, rem: number, mesh: clean, sys: projectSys, nunc: clean, nunc_count: number,
  ctx: number, win: clean, cache: number, cost: number, model: clean, provider: clean, think: clean,
  branch: clean, tool: activity, last: activity };

function projectMeta(value) {
  const meta = pick(value, metaFields, true);
  if (typeof meta.mesh !== 'string') delete meta.mesh;
  if (identifier(value.sid) && meta.sid === undefined) meta.sid_truncated = true;
  return meta;
}
const ISO_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

function startedAt(value) {
  if (typeof value !== 'string') return value;
  const match = ISO_TIME.exec(value);
  if (!match) return NaN;
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number);
  // Date.UTC maps years 0..99 to 1900..1999. Use an equivalent Gregorian cycle.
  const calendarYear = year < 100 ? year + 400 : year;
  const date = new Date(Date.UTC(calendarYear, month - 1, day, hour, minute, second));
  if (date.getUTCFullYear() !== calendarYear || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day ||
      date.getUTCHours() !== hour || date.getUTCMinutes() !== minute || date.getUTCSeconds() !== second) return NaN;
  return Date.parse(value);
}
const time = (value) => Number.isFinite(startedAt(value)) ? value : undefined;
const toolFields = { id: identity, name: activity, summary: activity, ms: number, err: bool, is_error: bool };
const citoHint = rowOf({ to: identity, sig: identity, id: identity, hub: identity, preview: clean, ts: time });
const citoHints = filterRows(citoHint);
const detailFields = {
  intent: clean,
  git: rowOf({ dirty: number, ins: number, del: number, branch: clean, wt: bool }),
  usage: rowOf({ turns: number, ctx_tok: number, win_tok: number, in_tok: number, out_tok: number, cache_tok: number,
    input: number, output: number, cacheRead: number, cacheWrite: number, ctx: number, win: number, cache: number, cost: number }),
  tools: filterRows(rowOf(toolFields)),
  in_flight: filterRows(rowOf({ ...toolFields, started_at: time })),
  subagents: filterRows(rowOf({ id: identity, persona: clean, status: clean, phase: clean,
    started_at: number, updated_at: number, tool_call_count: number, model: clean, thinking_level: clean,
    active_tool: activity, age_s: number, thinking: bool })),
  // Older Cito producers emitted a single hint instead of an array.
  cito_tx: (value) => Array.isArray(value) ? citoHints(value) : citoHint(value),
};

function detailAt(value, wallMs) {
  if (value.intent != null && typeof value.intent !== 'string') return null;
  const detail = pick(value, detailFields, true);
  for (const tool of detail.in_flight ?? []) {
    tool.elapsed_ms = tool.started_at == null ? null : Math.max(0, wallMs - startedAt(tool.started_at));
  }
  return detail;
}

const phaseFields = { id: identity, name: clean, status: clean, done: number, claimed: number, total: number,
  done_steps: number, total_steps: number, omitted_steps: number };
const step = rowOf({ id: identity, name: clean, status: clean, agent: clean, locked: bool, depends_on: rowsOf(identity) });
const projectPlan = rowOf({ project: clean, complete: bool, done_steps: number, total_steps: number,
  done_phases: number, total_phases: number, more_phases: number, omitted: number,
  rem_done_steps: number, rem_total_steps: number, rem_claimed_steps: number,
  phases: rowsOf(rowOf(phaseFields)), pipeline: rowsOf(rowOf(phaseFields)), last_phase: rowOf(phaseFields),
  parallel: rowsOf(rowOf(phaseFields)),
  parallel_count: (value) => Number.isSafeInteger(value) && value >= 0 ? value : undefined,
  active: rowOf({ ...phaseFields, steps: rowsOf((value) => value?.depends_on === null ? undefined : step(value)) }),
});
const projectNunc = rowOf({ count: number, omitted: number, slots: rowsOf(rowOf({ id: identity, head: clean })) });

const repoName = (cwd, windowLabel) => clean(posix.basename(cwd)) || windowLabel || '';

function panelFrom(hostId, blockId, row, pi, wallMs) {
  const records = Array.isArray(row.records) ? row.records.filter(object) : [];
  const root = records.find((r) => !r.id && r.app === 'pi');
  const meta = metadata(records.find((r) => r.id === 'pi/meta'), projectMeta);
  if (!root && !meta) return null;
  const updated = Date.parse(root?.updated_at);
  const { session_id, window_id, window_index, focused } = row;
  const window_label = clean(row.window_label);
  const cwd = identifier(pi?.cwd) ? pi.cwd : identifier(row.foreground?.cwd) ? row.foreground.cwd : '';
  return { host_id: hostId, block_id: blockId, session_id: identifier(session_id) ? session_id : undefined,
    session_label: clean(row.session_label), window_id: identifier(window_id) ? window_id : undefined,
    window_label, block_label: clean(row.block_label),
    cwd, repo_name: repoName(cwd, window_label), companions: [],
    window_index: Number.isSafeInteger(window_index) && window_index > 0 ? window_index : null,
    focused: focused === true, pid: [root?.owner?.pid, pi?.pid, row.foreground?.pid, row.pid]
      .find((value) => Number.isSafeInteger(value) && value > 0) ?? null,
    state: clean(root?.state) ?? 'idle', age_sec: Number.isFinite(updated) ? Math.max(0, (wallMs - updated) / 1_000) : null,
    title: clean(root?.title), message: clean(root?.msg), kind: clean(root?.kind), progress: number(root?.progress), meta,
    detail: metadata(records.find((r) => r.id === 'pi/detail'), (value) => detailAt(value, wallMs)),
    nunc: metadata(records.find((r) => r.id === 'pi/nunc'), projectNunc),
    plan: normalizePlan(metadata(records.find((r) => r.id === 'vectl/plan'), projectPlan)),
    program_status_ok: true, process_ok: true, stale: false };
}

function windowKey(row) {
  return identifier(row?.session_id) && identifier(row?.window_id) ? JSON.stringify([row.session_id, row.window_id]) : null;
}

// Empty Lua tables can decode as arrays or plain objects; older polls omit the fields.
function exclusionIds(value) {
  if (value === undefined) return new Set();
  if (Array.isArray(value)) return new Set(value.filter(identifier));
  if (!object(value)) return null;
  const ids = new Set();
  for (const [id, excluded] of Object.entries(value)) {
    if (excluded === true && identifier(id)) ids.add(id);
  }
  return ids;
}

// Enumeration supplies layout even when RPC payloads fail. Only confirmed
// payloads can change a block's role or agent state.
function reconcile(host, result, wallMs, retainStale) {
  if (!object(result)) return null;
  // Accept the old enumeration field from wrappers around Rex as well.
  const enumerationComplete = result.enumeration_complete === undefined ? result.complete_inventory : result.enumeration_complete;
  if (typeof enumerationComplete !== 'boolean' ||
      !(object(result.panels) || (Array.isArray(result.panels) && result.panels.length === 0))) return null;
  const excludedSessions = exclusionIds(result.excluded_sessions);
  const excludedBlocks = exclusionIds(result.excluded_blocks);
  if (!excludedSessions || !excludedBlocks) return null;
  const rows = Object.entries(result.panels);
  // Resolve session-wide exclusions before processing any rows, regardless of order.
  for (const [id, row] of rows) {
    if (!identifier(id) || !object(row) || typeof row.program_status_ok !== 'boolean' || typeof row.process_ok !== 'boolean' ||
        (row.title_ok !== undefined && typeof row.title_ok !== 'boolean') ||
        (row.program_status_ok && !Array.isArray(row.records) && !(object(row.records) && !Object.keys(row.records).length))) return null;
    if (hudSession(row.session_label)) {
      excludedBlocks.add(id);
      if (identifier(row.session_id)) excludedSessions.add(row.session_id);
    } else if (hudBlock(row.block_label)) excludedBlocks.add(id);
  }
  const panels = new Map();
  const windows = new Map();
  function windowFor(key) {
    if (key === null) return null;
    if (!windows.has(key)) windows.set(key, { owners: [], companions: [] });
    return windows.get(key);
  }
  const enumeratedWindows = new Map();
  let complete = enumerationComplete;
  const observedBlocks = new Set();
  for (const [id, row] of rows) {
    if (excludedBlocks.has(id) || excludedSessions.has(row.session_id)) {
      excludedBlocks.add(id);
      continue;
    }
    const rowWin = windowKey(row);
    enumeratedWindows.set(id, rowWin);
    if (!row.program_status_ok || !row.process_ok || row.title_ok === false) {
      complete = false;
      const previous = host.panels.get(id);
      if (!previous) continue;
      const panel = retainStale(previous, { companions: [], program_status_ok: row.program_status_ok,
        process_ok: row.process_ok });
      if (rowWin !== null) {
        const sameWindow = windowKey(previous) === rowWin;
        const window_label = 'window_label' in row ? clean(row.window_label) : sameWindow ? previous.window_label : undefined;
        Object.assign(panel, {
          session_id: row.session_id, window_id: row.window_id,
          session_label: clean(row.session_label) ?? previous.session_label,
          window_label,
          window_index: Number.isSafeInteger(row.window_index) && row.window_index > 0 ? row.window_index :
            sameWindow ? previous.window_index : null,
          block_label: clean(row.block_label) ?? previous.block_label,
          focused: typeof row.focused === 'boolean' ? row.focused : sameWindow ? previous.focused : false,
          repo_name: repoName(previous.cwd, window_label),
        });
      }
      if (!excludedSessions.has(panel.session_id)) panels.set(id, panel);
    } else {
      observedBlocks.add(id);
      const { foreground, pi_ancestor, title } = row;
      const pi = foreground?.argv0 === 'pi' || foreground?.script_name === 'pi' ? foreground : pi_ancestor;
      const panel = panelFrom(host.host_id, id, row, pi, wallMs);
      if (panel) panels.set(id, panel);
      else if (!pi) {
        const window = windowFor(rowWin);
        if (!window) continue;
        const cwd = identifier(foreground?.cwd) ? foreground.cwd : '';
        const vectl = foreground?.script_name === 'vectl' || (typeof title === 'string' && title.includes('vectl top'));
        const shell = clean([foreground?.name, row.block_label].find(identifier)) || 'shell';
        const window_label = clean(row.window_label);
        window.companions.push({
          block_id: id, cwd, kind: vectl ? 'vectl-top' : 'shell', label: vectl ? 'vectl top' : shell,
          _meta: {
            host_id: host.host_id,
            session_id: identifier(row.session_id) ? row.session_id : undefined,
            session_label: clean(row.session_label),
            window_id: identifier(row.window_id) ? row.window_id : undefined,
            window_label,
            window_index: Number.isSafeInteger(row.window_index) && row.window_index > 0 ? row.window_index : null,
            block_label: clean(row.block_label),
            repo_name: repoName(cwd, window_label),
            title: clean(title) || (vectl ? 'vectl top' : shell),
          },
        });
      }
    }
  }
  // Failed reads leave enumeration intact; only an incomplete attach can hide a destination.
  const confirmedAbsent = (id, sessionId) => !enumeratedWindows.has(id) &&
    (enumerationComplete || excludedBlocks.has(id) || excludedSessions.has(sessionId));
  if (!enumerationComplete) {
    for (const [id, panel] of host.panels) {
      if (!panels.has(id) && !observedBlocks.has(id) && !confirmedAbsent(id, panel.session_id)) {
        panels.set(id, retainStale(panel, { companions: [] }));
      }
    }
  }
  const shells = [];
  for (const panel of panels.values()) windowFor(windowKey(panel))?.owners.push(panel);
  for (const [key, { owners, companions }] of windows) {
    for (const companion of companions) {
      const { _meta, ...cleanCompanion } = companion;
      // A stale owner can only keep a reconfirmed companion in the same window.
      const eligible = (panel) => {
        if (!panel.stale) return true;
        const previous = host.panels.get(panel.block_id);
        return windowKey(previous) === key && previous.companions.some(({ block_id }) => block_id === cleanCompanion.block_id);
      };
      // A shell without a cwd is unambiguous only when there is a single agent.
      const owner = cleanCompanion.cwd ?
        owners.find((panel) => !panel.stale && panel.cwd === cleanCompanion.cwd) ??
          owners.find((panel) => panel.cwd === cleanCompanion.cwd && eligible(panel)) :
        owners.length === 1 && cleanCompanion.kind === 'shell' && eligible(owners[0]) ? owners[0] : null;
      if (owner) owner.companions.push(cleanCompanion);
      else if (_meta) {
        shells.push({
          ..._meta, block_id: cleanCompanion.block_id,
          panel_key: JSON.stringify([_meta.host_id, cleanCompanion.block_id]),
          cwd: cleanCompanion.cwd, kind: cleanCompanion.kind, label: cleanCompanion.label,
          state: 'idle', effective_state: 'idle', display_state: 'idle', age_sec: null,
          meta: null, detail: null, nunc: null, plan: null, companions: [], stale: false,
        });
      }
    }
  }
  if (!complete) {
    for (const panel of panels.values()) {
      const prevPanel = host.panels.get(panel.block_id);
      const curWin = windowKey(panel);
      if (curWin === null || !prevPanel || windowKey(prevPanel) !== curWin) continue;
      for (const companion of prevPanel.companions) {
        const id = companion.block_id;
        if (observedBlocks.has(id) || confirmedAbsent(id, prevPanel.session_id)) continue;
        const compWin = enumeratedWindows.get(id);
        if (compWin == null || compWin === curWin) panel.companions.push({ ...companion, stale: true });
      }
    }
  }
  return { panels, shells, complete, observedBlocks, confirmedAbsent, hostSample: result.host_sample };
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

// Legacy OSC names use GiB (despite the _gb suffix). Native byte fields
// and percentages, including explicit nulls, take precedence over aliases.
function remoteSample(sys) {
  if (!object(sys)) return null;
  if (sys.eco === true) {
    const sensors = projectHostSensors(sys);
    if (!Object.keys(sensors).length) return null;
    const sample = { ts: sys.ts, cpu_pct: null, mem_pct: null, eco: true, ...sensors };
    return validHostSys(sample) ? sample : null;
  }
  const { cpu, ram_pct, ram_used_gb, ram_total_gb, ...sample } = sys;
  if (cpu !== undefined || ram_pct !== undefined || ram_used_gb != null || ram_total_gb != null) {
    if (sample.cpu_pct === undefined) sample.cpu_pct = cpu ?? null;
    if (sample.mem_pct === undefined) sample.mem_pct = ram_pct ?? null;
    for (const [field, gib] of [['mem_used_bytes', ram_used_gb], ['mem_total_bytes', ram_total_gb]]) {
      if (sample[field] === undefined && gib != null) {
        sample[field] = Number.isFinite(gib) && gib >= 0 ? Math.round(gib * 2 ** 30) : NaN;
      }
    }
  }
  return validHostSys(sample) ? sample : null;
}

function launch(bin, args, env, { signal, termMs, killMs, onData }) {
  const child = spawn(bin, args, { env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let error = null;
  let stopping = false;
  let hardTimer;
  const deadline = termMs === undefined ? Infinity : performance.now() + killMs;
  return new Promise((resolve) => {
    let closed = false;
    let exitCode = null;
    function signalGroup(sig) {
      if (!child.pid) return false; // Spawn failed; never signal the caller's group.
      try { process.kill(-child.pid, sig); return true; }
      catch (cause) {
        if (cause?.code !== 'ESRCH') error ??= cause;
        return false;
      }
    }
    function finish() {
      clearTimeout(softTimer);
      clearTimeout(hardTimer);
      signal.removeEventListener('abort', stop);
      resolve({ code: stopping ? null : exitCode, error });
    }
    function reapGroup(grace) {
      if (!signalGroup('SIGTERM') && closed) { finish(); return; }
      hardTimer = setTimeout(() => {
        hardTimer = undefined;
        signalGroup('SIGKILL');
        // Settle both pipe handles, even if an inherited descriptor outlives the group.
        child.stdout.destroy();
        child.stderr.destroy();
        if (closed) finish();
      }, Math.max(0, Math.min(grace, deadline - performance.now())));
    }
    const stopGrace = Math.min(250, killMs / 2);
    function terminate(grace) {
      if (stopping) return;
      stopping = true;
      clearTimeout(softTimer);
      if (!hardTimer) reapGroup(grace);
    }
    function stop() { terminate(stopGrace); }
    const softTimer = termMs === undefined ? null : setTimeout(() => terminate(killMs - termMs), termMs);
    child.stdout.on('data', (chunk) => { if (!stopping) onData(chunk, stop); });
    child.stderr.resume();
    child.on('error', (cause) => { error = cause; });
    child.once('close', (code) => {
      closed = true;
      exitCode = code;
      clearTimeout(softTimer);
      // Even a clean close can leave a group alive when descendants redirect
      // both pipes. Keep the launch tracked until that group has been handled.
      if (!hardTimer && !stopping) reapGroup(stopGrace);
      else if (!hardTimer || !signalGroup(0)) finish();
    });
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
  });
}

/** Discover locally registered Rex hosts without starting a server or inheriting Rex scope. */
export async function discoverRexServers({ rexBin = 'rex', timeoutMs = 4_000 } = {}) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return [];
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('REX_')));
  const chunks = [];
  let bytes = 0;
  try {
    const { code, error } = await launch(rexBin, ['--autostart=false', '--timeout', '4s', 'do', '--json', '-e',
      'return rex.servers() or {}'], env, {
      signal: new AbortController().signal, termMs: timeoutMs - Math.min(250, timeoutMs / 2), killMs: timeoutMs,
      onData(chunk, stop) {
        bytes += chunk.length;
        if (bytes > MAX_OUTPUT_BYTES) stop();
        else chunks.push(chunk);
      },
    });
    if (code !== 0 || error) return [];
    const labels = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return Array.isArray(labels) ? labels.filter(validateHostSpec) : [];
  } catch { return []; }
}

/** Data-only Rex collector. Snapshots are read-only by convention; stop waits for child reaping. */
export function createRexCollector({ hosts = parseHostsSpec(), rexBin = 'rex', env = process.env,
  clock = () => performance.timeOrigin + performance.now(), wallClock = Date.now,
  hostSysSampler, monitorRex = false, probeReachability = false,
  pollMs = 5_000, idleMs = 30_000, wakeMs = 2_500, focusMs = 100, statusMs = 220,
  hardKillMs = 5_000,
} = {}) {
  const childEnv = { ...env };
  for (const key of ['REX_SESSION', 'REX_WINDOW', 'REX_BLOCK', 'REX_SERVER', 'REX_CLIENT']) delete childEnv[key];
  const entries = validateHosts(hosts).map(({ host_id, endpoint }) => ({
    host_id, endpoint, panels: new Map(), shells: [], history: new HostHistoryRing(), reachable: false, complete: false,
    sys: null, eco: false, remoteObservations: new Map(), projectReading: createReadingProjection(),
    sampler: endpoint === 'local' ? hostSysSampler ?? createHostSysSampler({ clock }) : null, samplingLocal: false,
    cliAvailable: null, args: ['--autostart=false', ...(endpoint === 'local' ? [] : ['-S', endpoint])],
    poll: null, stream: null, timers: new Map(), queued: false,
  }));
  const subscribers = new Set();
  // Layout can move on a failed read; event baselines remain bound to the last admitted payload.
  const observations = new WeakMap();
  function retainStale(panel, layout) {
    const stale = { ...panel, ...layout, stale: true };
    observations.set(stale, observations.get(panel) ?? panel);
    return stale;
  }
  let mode = 'stopped';
  let clients = 0;
  let displayUntil = -Infinity;
  let displayRefresh;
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
  snapshot.shells = [];

  function publish(probe) {
    const now = clock();
    rexAvailable = entries.some((host) => host.cliAvailable === true);
    snapshot = normalizeFleetSnapshot({ seq: snapshot.seq + 1, generated_at_ms: now,
      bootstrapping: entries.some((host) => host.cliAvailable === null), collector_mode: mode,
      stale: mode !== 'active' || entries.some((host) => !host.complete), events,
      hosts: entries.map(({ host_id, reachable, complete, history, sys, eco }) => ({ host_id, reachable,
        complete_inventory: complete, sys, eco, history: history.series(now) })),
      panels: entries.flatMap(({ panels }) => [...panels.values()]),
    });
    snapshot.shells = entries.flatMap(({ shells }) => shells ?? []);
    for (const listener of subscribers) {
      try { listener(snapshot, probe); } catch { /* A viewer cannot break collection. */ }
    }
  }

  function remoteSys(host, producers, now, wallMs) {
    let newest = null;
    let sensorReading = null;
    for (const panel of producers) {
      const sample = remoteSample(panel.meta?.sys);
      if (!sample) continue;
      // Both clocks look like epoch milliseconds, but they can diverge after sleep.
      const monoAge = now - sample.ts;
      const wallAge = wallMs - sample.ts;
      const monoValid = monoAge >= -5_000 && monoAge <= 45_000;
      const wallValid = wallAge >= -15_000 && wallAge <= 45_000;
      if (!monoValid && !wallValid) continue;
      const wall = wallValid && (!monoValid || Math.abs(wallAge) < Math.abs(monoAge));
      const age = wall ? wallAge : monoAge;
      const candidate = { id: panel.block_id, sample, age, wall };
      // Hardware and utilization can come from different Pi sessions on the same host.
      if (!sensorReading || age < sensorReading.age) {
        const sensors = projectHostSensors(sample);
        if (Object.keys(sensors).length) sensorReading = { ...candidate, sensors };
      }
      if (!sample.eco && (!newest || age < newest.age)) newest = candidate;
    }
    const reading = newest || sensorReading;
    if (!reading) return null;
    const { id, sample, age, wall } = reading;
    const previous = host.remoteObservations.get(id);
    // A projection belongs to a producer and its raw sample timestamp, not to the host.
    let ts = previous?.ts;
    if (sample.ts !== previous?.rawTs) {
      ts = wall ? Math.max(1, now - Math.max(0, age)) : sample.ts;
      // A wall-clock correction can project a newer sample from the same producer backwards.
      if (previous && sample.ts > previous.rawTs && ts <= previous.ts && now > previous.ts) {
        ts = Math.min(now, previous.ts + 1);
      }
      host.remoteObservations.set(id, { rawTs: sample.ts, ts });
    }
    return { ...sample, ...sensorReading?.sensors, ts };
  }

  function updateHistory(host, now, wallMs, producers, explicitEco, localSys, independentSys) {
    host.sys = null;
    host.eco = false;
    const { sampler } = host;
    if (host.reachable) {
      const sys = independentSys || (sampler ? localSys : remoteSys(host, producers, now, wallMs));
      host.eco = !independentSys && (explicitEco || (host.complete && !sampler && (!sys || sys.eco === true) && producers.length > 0 && producers.every((p) => {
        const state = effectivePanelState(p);
        return (state === 'idle' || state === 'done') && subagentCount(p) === 0;
      })));
      host.sys = validHostSys(sys) ? sys : null;
    }
    host.history.markGap(!host.reachable ? 'offline' : host.eco ? 'eco' : null, now);
    if (sampler && (!host.reachable || host.eco) && !entries.some((other) => other !== host &&
      other.sampler === sampler && ((other.reachable && !other.eco) || other.samplingLocal))) {
      const keepSensors = clients > 0 && entries.some(other => other.sampler === sampler && other.reachable && other.eco);
      sampler.resetBaseline({ keepSensors });
    }
    if (host.sys && !host.sys.eco && !host.eco) host.history.push(host.sys, now);
  }

  // A failing inventory script can still be served by a healthy Rex endpoint.
  async function verifyEndpoint(host, signal) {
    const result = await launch(rexBin, [...host.args, '--timeout', '2s', 'api', 'call', 'session.list', '{}'],
      childEnv, { signal, termMs: 2200, killMs: 2500, onData() {} });
    return result.error || signal.aborted ? null : result.code === 0;
  }

  function poll(host, signal) {
    if (signal.aborted) return;
    if (host.poll) return host.poll;
    for (const timer of host.timers.values()) clearTimeout(timer);
    host.timers.clear();
    host.queued = false;
    let bytes = 0;
    const chunks = [];
    // The recorder already acquires temperatures for unattended monitoring.
    const sampleDisplay = !monitorRex || clients > 0 || clock() < displayUntil;
    const script = !sampleDisplay || host.endpoint === 'local' ? COLLECT_LUA : REMOTE_COLLECT_LUA;
    host.poll = launch(rexBin, [...host.args, '--timeout', '4s', 'do', '--json', '-e', script], childEnv, {
      signal, termMs: hardKillMs - Math.min(500, hardKillMs / 2), killMs: hardKillMs,
      onData(chunk, stop) {
        if (bytes > MAX_OUTPUT_BYTES) return;
        bytes += chunk.length;
        if (bytes > MAX_OUTPUT_BYTES) stop();
        else chunks.push(chunk);
      },
    }).then(async ({ code, error }) => {
      if (signal.aborted) return;
      const wallMs = wallClock();
      let next = null;
      if (code === 0 && bytes <= MAX_OUTPUT_BYTES) {
        try { next = reconcile(host, JSON.parse(Buffer.concat(chunks).toString('utf8')), wallMs, retainStale); }
        catch { /* Invalid or truncated output is not an empty inventory. */ }
      }
      let reachable = next ? true : null;
      if (probeReachability && !next && code !== 0 && !error && bytes <= MAX_OUTPUT_BYTES) {
        reachable = await verifyEndpoint(host, signal);
        if (signal.aborted) return;
      }
      const now = clock();
      const producers = next ? [...next.panels.values()].filter((p) => !p.stale) : [];
      const explicitEco = next?.complete === true && producers.length > 0 && producers.every((p) => p.meta?.sys?.eco === true);
      let localSys = null;
      const { sampler } = host;
      if (sampleDisplay && next && sampler) {
        host.samplingLocal = true;
        try {
          if (explicitEco) {
            if (clients > 0) localSys = sampler.sampleSensors?.(now);
          } else {
            localSys = typeof sampler.sampleAsync === 'function' ? await sampler.sampleAsync(now) : sampler.sample(now);
          }
        } catch { /* Missing telemetry does not invalidate the Rex observation. */ }
        finally { host.samplingLocal = false; }
      }
      if (signal.aborted) return;
      host.cliAvailable = error === null;
      host.reachable = next !== null;
      host.complete = next?.complete === true;
      if (next) {
        const before = [...host.panels.values()].filter((p) => next.observedBlocks.has(p.block_id) ||
          next.confirmedAbsent(p.block_id, p.session_id)).map((p) => observations.get(p) ?? p);
        // Companion ownership can change without a terminal leaving the fleet.
        const departedCompanions = new Map();
        for (const panel of host.panels.values()) {
          for (const companion of panel.companions) {
            if (next.confirmedAbsent(companion.block_id, panel.session_id)) {
              departedCompanions.set(companion.block_id, { ...companion, host_id: host.host_id, title: companion.label });
            }
          }
        }
        const current = [...next.panels.values()].map((panel) => {
          const admitted = observations.get(panel);
          return admitted ? { ...admitted, stale: true } : panel;
        });
        events = deltaEvents([...before, ...departedCompanions.values()], current, events, now);
        host.panels = next.panels;
        host.shells = next.shells;
        for (const id of host.remoteObservations.keys()) {
          if (!host.panels.has(id)) host.remoteObservations.delete(id);
        }
      } else {
        host.panels = new Map([...host.panels].map(([id, p]) => [id, retainStale(p)]));
      }
      const sample = host.projectReading(next?.hostSample, wallMs);
      if (sample && host.lastActionTs !== sample.ts) {
        host.lastActionTs = sample.ts;
        host.actionSys = { ...sample, ts: now - Math.max(0, wallMs - sample.ts) };
      }
      const independentSys = sample && host.actionSys;
      if (sampleDisplay) updateHistory(host, now, wallMs, producers, explicitEco, localSys, independentSys);
      else { host.sys = null; host.eco = false; }
      publish({ host_id: host.host_id, reachable, observed_at_ms: Math.trunc(wallClock()) });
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
    const pendingWake = wakeWait;
    wakeWait = null;
    drain = Promise.all([drain, ...entries.flatMap((host) => {
      for (const timer of host.timers.values()) clearTimeout(timer);
      host.timers.clear();
      host.queued = false;
      host.complete = false;
      host.sys = null;
      host.eco = false;
      for (const [id, panel] of host.panels) {
        if (!panel.stale) host.panels.set(id, retainStale(panel));
      }
      host.history.markGap('sleep', clock());
      return [host.poll, host.stream];
    })]).then(() => {});
    for (const sampler of new Set(entries.map((host) => host.sampler).filter(Boolean))) sampler.resetBaseline();
    publish();
    pendingWake?.finish();
    return drain;
  }

  function armIdle() {
    clearTimeout(idle);
    if (!monitorRex && mode === 'active' && clients === 0) idle = setTimeout(() => deactivate('idle_sleep'), idleMs);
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
    const finishWake = () => {
      if (signal.aborted) return;
      activation = null;
      wakeWait?.finish();
    };
    activation.then(finishWake, finishWake);
    armIdle();
    return activation;
  }

  function start() {
    return mode === 'active' ? activation ?? Promise.resolve() : activate();
  }

  function stop() {
    return mode === 'stopped' ? drain : deactivate('stopped');
  }

  /** Concurrent callers share the first caller's deadline; timing out does not abort collection. */
  function wake(timeoutMs = wakeMs) {
    if (mode === 'stopped') return Promise.resolve(snapshot);
    if (monitorRex) {
      const cold = clock() >= displayUntil;
      displayUntil = clock() + idleMs;
      if (cold && !displayRefresh && mode === 'active') {
        const { signal } = generation;
        // In-flight monitor polls omit display sensors. Share one fresh read among viewers.
        displayRefresh = Promise.all(entries.map(async host => {
          await host.poll;
          if (!signal.aborted) await poll(host, signal);
        })).finally(() => { displayRefresh = undefined; });
      }
      if (displayRefresh) return new Promise(resolve => {
        const timer = setTimeout(() => resolve(snapshot), timeoutMs);
        const finish = () => { clearTimeout(timer); resolve(snapshot); };
        displayRefresh.then(finish, finish);
      });
    }
    if (mode === 'idle_sleep') activate();
    else armIdle();
    if (!activation) return Promise.resolve(snapshot);
    if (wakeWait) return wakeWait.promise;
    let resolve;
    const promise = new Promise((done) => { resolve = done; });
    const flight = { promise, finish };
    const timer = setTimeout(finish, timeoutMs);
    function finish() {
      clearTimeout(timer);
      if (wakeWait === flight) wakeWait = null;
      resolve(snapshot);
    }
    wakeWait = flight;
    return promise;
  }

  function setConnectedClients(count) {
    if (!Number.isSafeInteger(count) || count < 0) throw new TypeError('Invalid connected client count');
    if (count === clients) return;
    clients = count;
    if (monitorRex && count === 0) displayUntil = clock() + idleMs;
    if (count > 0 && mode === 'idle_sleep') activate();
    else armIdle();
  }

  /** Request a fresh poll without restarting streams or changing viewer count. */
  function refresh() {
    if (mode !== 'active') return Promise.resolve();
    return Promise.all(entries.map((host) => poll(host, generation.signal)));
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

  return { start, stop, wake, refresh, setConnectedClients, getSnapshot: () => snapshot, getHealthMetrics, subscribe };
}
