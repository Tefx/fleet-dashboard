import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { promisify } from 'node:util';
import { createFleetActivitySampler } from '../src/collectors/fleet-activity-sampler.mjs';

const exec = promisify(execFile);
const hosts = [{ host_id: 'office', endpoint: 'local' }, { host_id: 'server', endpoint: 'https://rex.example.com' }];

test('activity sampler makes one count-only call per observation and keeps complete zero snapshots', async () => {
  const calls = [];
  const sampler = createFleetActivitySampler({ hosts, rexBin: 'rex-test', clock: () => 1234, run: async (...args) => {
    calls.push(args);
    return { stdout: JSON.stringify({ result: calls.length === 1 ? { online: 2, working: 1 } : { online: 0, working: 0 } }) };
  } });
  assert.deepEqual(await sampler.sample('office'), { host_id: 'office', observed_at_ms: 1234, complete: true, online: 2, working: 1 });
  assert.equal(calls[0][1].includes('-S'), false);
  assert.deepEqual(await sampler.sample('server'), { host_id: 'server', observed_at_ms: 1234, complete: true, online: 0, working: 0 });
  assert.deepEqual(calls[1][1], ['--autostart=false', '-S', 'https://rex.example.com', '--timeout', '6s',
    'api', 'call', 'client.action', '{"action":"fleet_agent_activity"}']);
  assert.equal(calls.length, 2);
});

test('unreachable and malformed inventories produce gaps and never carry counts forward', async () => {
  for (const payload of [null, 'invalid', {}, { online: null, working: 0 }, { online: 1, working: 2 },
    { online: 1, working: -1 }, { online: 1.5, working: 1 }]) {
    let first = true;
    const sampler = createFleetActivitySampler({ hosts, clock: () => 1234, run: async () => {
      if (first) { first = false; return { stdout: '{"result":{"online":2,"working":1}}' }; }
      if (payload === null) throw new Error('Rex unavailable');
      return { stdout: payload === 'invalid' ? payload : JSON.stringify({ result: payload }) };
    } });
    assert.equal((await sampler.sample('office')).complete, true);
    assert.deepEqual(await sampler.sample('office'), { host_id: 'office', observed_at_ms: 1234, complete: false });
  }
});

const rexBin = process.env.FLEET_TEST_REX_BIN;
test('Rex activity action distinguishes work, wait, idle, missing status and duplicate views', {
  skip: !rexBin && 'Set FLEET_TEST_REX_BIN to run the embedded Rex Lua fixture',
}, async () => {
  const source = await readFile(new URL('../deploy/rex/host-telemetry.lua', import.meta.url), 'utf8');
  const harness = `
local actions = {}
local calls = 0
local mode = "complete"
local extra_session = {session_id="extra"}
local extra_reply
local root = function(s) return {app="pi", state=s} end
local meta = function(data) return {id="pi/meta", msg=rex.json.encode(data)} end
local detail = function(data) return {id="pi/detail", msg=rex.json.encode(data)} end
local states = {
  {root("working")}, {root("working"), meta({v=1, sub=1, tool="read"})},
  {root("working"), meta({v=1, sub=1})},
  {root("working"), detail({v=1, in_flight={{name="🔎 larva_subagent_wait"}}})},
  {root("blocked")}, {root("error")}, {root("done")}, {root("idle")},
  {meta({v=1})}, {}, {detail({v=1})}, {{id="pi/meta", msg="malformed"}},
  {root("working"), detail({v=1, subagents={{status="working"}}})},
  {root("working"), meta({v=1, tool="larva_subagent_select"})},
  {root("working"), meta({v=1, tool="🔎", sub=1})}
}
local term="com.superlogical.terminal"
local blocks={}
for i in ipairs(states) do table.insert(blocks,{creator_name=term,block_id=tostring(i)}) end
table.insert(blocks,blocks[1])
table.insert(blocks,{creator_name=term,block_id="hud",label="rex-pi-hud-2"})
table.insert(blocks,{creator_name=term,block_id="btw",label="rex-pi-btw"})
table.insert(blocks,{creator_name="other",block_id="nonterminal"})
local mock={
  json=rex.json,
  action=function(spec) actions[spec.name]=spec.run end,
  call=function(method,args)
    if method=="session.list" then
      if mode=="empty" then return {sessions={}} end
      if mode=="extra only" then return {sessions={extra_session}} end
      local sessions={{label="work",session_id="work"}, {label="🐾 Fleet",session_id="hud"},
                      {label="🐾 Fleet · Mobile 01",session_id="mobile"}}
      if extra_reply then table.insert(sessions,extra_session) end
      return {sessions=sessions}
    elseif method=="session.attach" then
      if args.session_id=="extra" then return extra_reply end
      assert(args.session_id=="work")
      if mode=="detached" then return nil,"Session ended" end
      return {view={active_window_id="work-window", windows={{window_id="work-window",layers={{blocks=blocks}}}}}}
    elseif method==term..".program_status" then
      if mode=="partial" and args.block_id=="2" then return {} end
      calls=calls+1
      return {records=assert(states[tonumber(args.block_id)])}
    else error("unexpected observation") end
  end
}
local function register(rex, ...)
${source}
end
register(mock)
local sample=actions.fleet_agent_activity
local complete=sample()
assert(calls==#states)
for _,json in ipairs({
  [[{"view":{"session_id":"extra","revision":0}}]],
  [[{"view":{"session_id":"extra","revision":3,"windows":null,"active_window_id":null}}]],
  [[{"view":{"session_id":"extra","revision":3,"windows":[]}}]],
}) do
  extra_reply=rex.json.decode(json)
  mode="complete"
  local mixed=sample()
  assert(mixed.online==complete.online and mixed.working==complete.working)
  mode="extra only"
  local solo=sample()
  assert(solo.online==0 and solo.working==0)
end
mode="complete"
for _,reply in ipairs({
  {}, {view={}}, {view={session_id="other",revision=3}}, {view={session_id="extra"}},
  {view={session_id="extra",revision=3,active_window_id="w"}},
  {view={session_id="extra",revision=3,active_window_id="w",windows={}}},
  {view={active_window_id="w",windows={{window_id="other",layers={}}}}},
  {view={session_id="extra",revision=3,windows=false}},
  {view={windows={{window_id="w"}}}}, {view={windows={{layers={{}}}}}},
}) do
  extra_reply=reply
  assert(not pcall(sample), "Incomplete inventory must remain unknown")
end
extra_reply=nil
mode="empty"
local empty=sample()
mode="detached"
local detached_ok=pcall(sample)
mode="partial"
local partial_ok=pcall(sample)
return {complete=complete, empty=empty, detached_ok=detached_ok, partial_ok=partial_ok}
`;
  const { stdout } = await exec(rexBin, ['--autostart=false', 'do', '--json', '-e', harness], { timeout: 10_000 });
  assert.deepEqual(JSON.parse(stdout), {
    complete: { online: 12, working: 2 }, empty: { online: 0, working: 0 }, detached_ok: false, partial_ok: false,
  });
});
