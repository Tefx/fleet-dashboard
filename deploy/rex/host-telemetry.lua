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
