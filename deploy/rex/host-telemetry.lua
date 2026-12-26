-- A host owns one cache across Dashboard viewers and the independent recorder.
-- Load this file once from Rex init.lua. No session context is needed.
local home = os.getenv("HOME")
local node = ... or os.getenv("FLEET_HOST_NODE") or "node"
local script = os.getenv("FLEET_HOST_SAMPLE") or (home .. "/Projects/fleet-dashboard/bin/fleet-host-sample.mjs")
local cached = nil

rex.action{
  name = "fleet_host_sample",
  title = "Read host telemetry",
  run = function()
    local now = os.time()
    if cached and now >= cached.at and now - cached.at < 25 then return cached.reading end
    local result, err = rex.exec({node, script}, {timeout = 5})
    if not result or not result.ok then error(err or "Host sampler failed") end
    local reading = rex.json.decode(result.stdout)
    if type(reading) ~= "table" or type(reading.sys) ~= "table" then error("Invalid host sample") end
    cached = { at = now, reading = reading }
    return reading
  end,
}

-- Count the same root Pi status records as the dashboard. Inspect them locally;
-- neither session identifiers nor activity text leave the host in this action.
local function required_list(value)
  if type(value) ~= "table" then error("Incomplete Rex inventory") end
  local length, count = #value, 0
  for key in pairs(value) do
    count = count + 1
    if type(key) ~= "number" or key < 1 or key > length or key % 1 ~= 0 then
      error("Invalid Rex inventory list")
    end
  end
  if count ~= length then error("Sparse Rex inventory list") end
  return value
end

local function session_windows(view, session_id)
  if type(view) ~= "table" then error("Missing Rex session view") end
  -- Rex may omit windows (or send JSON null) for a session with no windows.
  local windows = view.windows == nil and {} or required_list(view.windows)
  if #windows == 0 then
    if view.session_id ~= session_id or type(view.revision) ~= "number" or
        view.revision < 0 or view.revision % 1 ~= 0 or view.active_window_id ~= nil then
      error("Incomplete Rex windowless session view")
    end
  elseif view.active_window_id ~= nil then
    for _, window in ipairs(windows) do
      if type(window.window_id) == "string" and window.window_id == view.active_window_id then return windows end
    end
    error("Active Rex window missing from session view")
  end
  return windows
end

local function payload(record)
  if type(record.msg) ~= "string" or #record.msg > 1800 then return nil end
  local ok, decoded = pcall(rex.json.decode, record.msg)
  if ok and type(decoded) == "table" and decoded.v == 1 then return decoded end
end

-- Current bridges send canonical tool names. Accept older leading tool glyphs
-- using the same vocabulary as stripLegacyToolEmoji in the live collector.
local tool_icons = {"🧪", "🐚", "📖", "✍", "🔎", "🔍", "🧭", "🚀", "📡", "📋", "✅", "📐", "🔧", "🛠"}
local modifiers = {"🏻", "🏼", "🏽", "🏾", "🏿"}
local function strip_prefix(text, options)
  for _, prefix in ipairs(options) do
    if text:sub(1, #prefix) == prefix then return text:sub(#prefix + 1) end
  end
  return text
end

local function tool_name(value)
  local text = type(value) == "string" and value:match("^%s*(.-)%s*$") or ""
  while text ~= "" do
    local tail = strip_prefix(text, tool_icons)
    if tail == text then break end
    tail = strip_prefix(strip_prefix(tail, {"️", "︎"}), modifiers)
    if tail ~= "" and not tail:match("^[%s\128-\255]") then break end
    text = tail:match("^%s*(.*)$")
  end
  return text
end

local function agent_state(records)
  local root, meta, detail
  for _, record in ipairs(required_list(records)) do
    if (record.id == nil or record.id == "") and record.app == "pi" then root = root or record
    elseif record.id == "pi/meta" then meta = meta or payload(record)
    elseif record.id == "pi/detail" then detail = detail or payload(record) end
  end
  if not root and not meta then return nil end
  if not root or root.state ~= "working" or root.kind == "shell" then return false end
  meta, detail = meta or {}, detail or {}
  local tool = meta.tool
  if type(tool) ~= "string" then
    local first = type(detail.in_flight) == "table" and detail.in_flight[1]
    tool = type(first) == "table" and first.name or ""
  end
  tool = tool_name(tool)
  local has_children = (type(meta.sub) == "number" and meta.sub > 0 and meta.sub % 1 == 0)
      or (type(detail.subagents) == "table" and #detail.subagents > 0)
  return tool ~= "larva_subagent_wait" and tool ~= "larva_subagent_select" and (tool ~= "" or not has_children)
end

rex.action{
  name = "fleet_agent_activity",
  title = "Count online and working Pi panels",
  run = function()
    local term = "com.superlogical.terminal"
    local inventory = assert(rex.call("session.list", {}))
    local seen, online, working = {}, 0, 0
    for _, session in ipairs(required_list(inventory.sessions)) do
      local name = session.label or ""
      if name ~= "🐾 Fleet" and not name:match("^🐾 Fleet · Mobile ") then
        local session_id = session.session_id
        if type(session_id) ~= "string" or session_id == "" then error("Missing Rex session ID") end
        local attached = assert(rex.call("session.attach", {session_id = session_id}))
        for _, window in ipairs(session_windows(attached.view, session_id)) do
          for _, layer in ipairs(required_list(window.layers)) do
            for _, block in ipairs(required_list(layer.blocks)) do
              local id, label = block.block_id, block.label or ""
              if block.creator_name == term and label ~= "rex-pi-btw" and not label:match("^rex%-pi%-hud") then
                if type(id) ~= "string" or id == "" then error("Missing terminal block ID") end
                if not seen[id] then
                  local status = assert(rex.call(term .. ".program_status", {
                    session_id = session_id, block_id = id, args = {},
                  }))
                  local state = agent_state(status.records)
                  if state ~= nil then online = online + 1 end
                  if state then working = working + 1 end
                  seen[id] = true
                end
              end
            end
          end
        end
      end
    end
    return {online = online, working = working}
  end,
}
