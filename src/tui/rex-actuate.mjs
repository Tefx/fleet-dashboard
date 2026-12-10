import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { accessSync, constants, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { validateHostSpec } from '../collectors/rex-collector.mjs';

const exec = promisify(execFile);

/** With no installed CLI, keep the default name so passive collection can degrade. */
export function resolveRexBin(override) {
  const lookup = (name) => name.includes('/') ? [resolve(name)] :
    (process.env.PATH ?? '').split(delimiter).filter(Boolean).map((dir) => resolve(dir, name));
  const executable = (path) => {
    try { accessSync(path, constants.X_OK); return statSync(path).isFile(); }
    catch { return false; }
  };
  const candidates = override === undefined ? [...lookup('rex'), ...(process.platform === 'darwin' ?
    ['/Applications', join(homedir(), 'Applications')].flatMap((dir) => [
      join(dir, 'Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex'), join(dir, 'Rex.app/Contents/MacOS/rex'),
    ]) : [])] : lookup(override);
  const found = candidates.find(executable);
  if (!found && override !== undefined) throw new Error('--rex-bin is not an executable file');
  return found ?? 'rex';
}

function assertRoute({ endpoint, isLocal }) {
  if (!validateHostSpec(endpoint) || isLocal !== (endpoint === 'local')) throw new Error('No authorized Rex route for this panel');
}

async function run({ rexBin, endpoint = 'local', isLocal = true, signal }, args) {
  assertRoute({ endpoint, isLocal });
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !['REX_SESSION', 'REX_WINDOW',
    'REX_BLOCK', 'REX_SERVER', 'REX_CLIENT'].includes(name)));
  const { stdout } = await exec(rexBin, ['--autostart=false', '--timeout', '5s', ...(isLocal ? [] : ['-S', endpoint]),
    'do', '--json', ...args], { env, signal, timeout: 6000, killSignal: 'SIGKILL', maxBuffer: 256 * 1024 });
  return stdout.trim() ? JSON.parse(stdout) : null;
}

const lua = (route, script, args) => run(route, ['-e', script, '--args', JSON.stringify(args)]);

// Data travel separately in rex.args. Never interpolate panel IDs, paths or host labels into Lua.
const helpers = `
local a = rex.args
local function call(method, args)
  local value, err = rex.call(method, args)
  if not value then error(method .. ": " .. tostring(err)) end
  return value
end
local function view(session_id)
  return call("session.attach", {session_id = session_id}).view
end
local function locate(v, block_id)
  for _, window in ipairs(v.windows or {}) do
    for _, layer in ipairs(window.layers or {}) do
      for _, block in ipairs(layer.blocks or {}) do
        if block.block_id == block_id then return window, layer, block end
      end
    end
  end
end
local function apps()
  local result = {}
  for _, client in ipairs(call("client.list", {kinds = {"app"}}).clients or {}) do
    if client.connection_state ~= "lost" then table.insert(result, client) end
  end
  return result
end
local function one(clients, matches)
  local result
  for _, client in ipairs(clients) do
    if matches(client) then
      if result then error("Multiple Rex apps match this viewer") end
      result = client
    end
  end
  return result
end
local function present(window_id)
  local clients = apps()
  local client = one(clients, function(c) return c.client_id == a.client_id end)
  if not client and a.client_label then
    client = one(clients, function(c) return c.info and c.info.label == a.client_label end)
  end
  if not client and not a.client_id and not a.client_label and #clients == 1 then client = clients[1] end
  if not client then error("No unambiguous connected Rex app for this viewer") end
  call("session.focus_block", {session_id = a.session_id, block_id = a.block_id})
  return call("client.perform", {client_id = client.client_id, action = "session.select", origin = "cli",
    args = {session_id = a.session_id, window_id = window_id}})
end
`;

const viewerScript = helpers + `
local _, layer, block
if a.block_id then
  local found = call("target.resolve", {kinds = {"session"}, queries = {a.block_id}}).results[1]
  a.session_id = found.status == "resolved" and found.target.session_id or nil
  if a.session_id then _, layer, block = locate(view(a.session_id), a.block_id) end
end
if a.minimize then
  if layer and layer.kind == "floating" and layer.state ~= "minimized" and
    string.sub(block.label or "", 1, #"rex-pi-hud") == "rex-pi-hud" then
    call("session.set_layer_state", {session_id = a.session_id, layer_id = layer.layer_id, state = "minimized"})
  end
  return {}
end
local owner = a.client_id or (block and block.owner)
local clients = apps()
local client = one(clients, function(c)
  return c.client_id == owner or (a.client_id and c.info and c.info.label == a.client_id)
end)
if not client and not a.client_id and a.session_id then
  client = one(clients, function(c)
    for _, id in ipairs(c.session_ids or {}) do if id == a.session_id then return true end end
    return false
  end)
end
return client and {client_id = client.client_id, client_label = client.info and client.info.label} or {}
`;

const jumpScript = helpers + `
local window = locate(view(a.session_id), a.block_id)
if not window then error("The target pane has closed or moved sessions") end
return present(window.window_id)
`;

const vectlScript = helpers + `
local v = view(a.session_id)
local window = locate(v, a.block_id)
if not window or window.window_id ~= a.window_id then error("The target pane has closed or moved") end
local terminal = "com.superlogical.terminal"
local function process(block_id)
  return call(terminal .. ".process", {session_id = a.session_id, block_id = block_id, args = {}})
end
local anchor = process(a.block_id)
local current = anchor.foreground and anchor.foreground.cwd == a.cwd
for _, proc in ipairs(anchor.ancestors or {}) do
  if (proc.argv0 == "pi" or string.match(proc.script or "", "/pi$")) and proc.cwd == a.cwd then current = true end
end
if anchor.last_exit or not current then error("The target pane has left this workspace") end
for _, candidate in ipairs(v.windows or {}) do
  for _, layer in ipairs(candidate.layers or {}) do
    for _, block in ipairs(layer.blocks or {}) do
      if block.creator_name == terminal and block.block_id ~= a.block_id then
        local labeled = block.label == "vectl top" or block.label == "vectl-top"
        local known = a.known[block.block_id]
        -- Require fresh liveness and cwd; use labels only to recognize startup in progress.
        local proc = process(block.block_id)
        local fg = proc.foreground
        if not proc.last_exit and fg and fg.cwd == a.cwd then
          if string.match(fg.script or "", "/vectl$") or (labeled or known) and fg.name == "vectl" then
            return {block_id = block.block_id, window_id = candidate.window_id, existing = true}
          end
          if known then
            local title = call(terminal .. ".title", {session_id = a.session_id, block_id = block.block_id, args = {}})
            if string.find(title.title or "", "vectl top", 1, true) then
              return {block_id = block.block_id, window_id = candidate.window_id, existing = true}
            end
          end
          if labeled and (fg.name == "uvx" or fg.name == "uv") then return {pending = true} end
        end
        if labeled and not proc.last_exit and not fg and (not proc.child or proc.child.cwd == a.cwd) then
          return {pending = true}
        end
      end
    end
  end
end
local split = call("session.new_split", {session_id = a.session_id, anchor_id = a.block_id,
  direction = "horizontal", side = "after", focus = false, ratio = 0.62, idempotency_key = a.request_id,
  layout = {block = {flavor = terminal .. ".shell", label = "vectl top",
    options = {cwd = a.cwd, command = {"uvx", "vectl", "top"}}}}})
return {block_id = split.block_ids[1], window_id = window.window_id, existing = false}
`;

const viewerArgs = (viewer) => ({ session_id: viewer?.session_id, block_id: viewer?.block_id, client_id: viewer?.client_id });
const localRoute = (route) => ({ rexBin: route.rexBin, signal: route.signal });
const workspace = (panel) => JSON.stringify([panel.host_id, panel.session_id, panel.cwd]);
const companions = (panel) => (panel.companions ?? []).filter((c) => c.kind === 'vectl-top' && !c.stale && c.cwd === panel.cwd);
const knownInWorkspace = (panel, panels) => panels.filter((p) => !p.stale && workspace(panel) === workspace(p)).flatMap(companions);

export async function jumpToPanel({ panel, viewer, ...route }) {
  assertRoute(route);
  if (!panel.session_id || !panel.block_id || panel.stale) throw new Error('Select a live Rex pane');
  const scope = viewerArgs(viewer);
  const identity = scope.session_id || scope.block_id || scope.client_id ? await lua(localRoute(route), viewerScript, scope) : {};
  const reply = await lua(route, jumpScript, { session_id: panel.session_id, block_id: panel.block_id,
    client_id: identity?.client_id ?? (route.isLocal ? scope.client_id : undefined),
    client_label: identity?.client_label ?? (!route.isLocal ? scope.client_id : undefined) });
  if (scope.block_id) await lua(localRoute(route), viewerScript, { ...scope, minimize: true });
  return reply;
}

/** Expire bounded handoff records or reconcile only against confirmed companions. */
export function reconcilePendingSplits(pending, panels, now = Date.now()) {
  for (const [key, entry] of pending) {
    if (!entry.inFlight && (entry.expires <= now || panels.some((panel) => !panel.stale && workspace(panel) === key &&
      companions(panel).some((companion) => !entry.id || companion.block_id === entry.id)))) pending.delete(key);
  }
}

export async function openOrFocusVectlTop({ panel, viewer, pendingByTarget, panels = [panel], ...route }) {
  assertRoute(route);
  if (panel.stale || !panel.session_id || !panel.window_id || !panel.block_id || !panel.cwd?.startsWith('/')) {
    throw new Error('Select a live pane with a workspace');
  }
  reconcilePendingSplits(pendingByTarget, panels);
  const key = workspace(panel);
  if (pendingByTarget.has(key)) return { pending: true };
  const entry = { inFlight: true, expires: Date.now() + 15_000 };
  let existing = false;
  pendingByTarget.set(key, entry);
  try {
    const known = Object.fromEntries(knownInWorkspace(panel, panels).map((c) => [c.block_id, true]));
    const reply = await lua(route, vectlScript, { session_id: panel.session_id, window_id: panel.window_id,
      block_id: panel.block_id, cwd: panel.cwd, known, request_id: randomUUID() });
    if (reply?.pending === true) return reply;
    if (typeof reply?.block_id !== 'string') throw new Error('Rex did not confirm the Vectl pane');
    entry.id = reply.block_id;
    existing = reply.existing === true;
    if (existing) await jumpToPanel({ ...route, viewer, panel: { ...panel, block_id: reply.block_id } });
    return reply;
  } finally {
    // An interrupted request might already have created the split. Keep the handoff until observed or expired.
    entry.inFlight = false;
    if (existing) pendingByTarget.delete(key);
  }
}

export async function fleetControl({ rexBin, mode, viewer, signal }) {
  if (mode !== 'return' && mode !== 'window') throw new Error('Invalid fleet control mode');
  const scope = viewerArgs(viewer);
  const route = { rexBin, signal };
  const identity = scope.client_id || scope.session_id || scope.block_id ? await lua(route, viewerScript, scope) : {};
  const clientId = identity?.client_id ?? scope.client_id;
  return run(route, ['fleet_control', `mode=${mode}`, ...(clientId ? [`client_id=${clientId}`] : []),
    ...(scope.session_id ? ['-s', scope.session_id] : []), ...(scope.block_id ? ['-b', scope.block_id] : [])]);
}

export function emitFleetRootOsc7501(panels) {
  const blocked = panels.some(({ display_state }) => ['blocked', 'error', 'unattended'].includes(display_state));
  const working = panels.some(({ display_state }) => ['working', 'sub_wait', 'rem_wait'].includes(display_state));
  const state = blocked ? 'blocked' : working ? 'working' : 'idle';
  return `\x1b]7501;state=${state}:app=rex-fleet:title=${Buffer.from('Fleet Dashboard').toString('base64')}\x1b\\`;
}
