import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { cpus, loadavg, totalmem } from 'node:os';
import { performance } from 'node:perf_hooks';
import { parseDarwinHostMemory, parseLinuxMeminfo, computeCpuPercent, validHostSys } from '../core/host-sys.mjs';

function linuxTimes(text) {
  const line = /^cpu[ \t]+([^\r\n]+)/m.exec(text);
  if (!line) return null;
  // guest and guest_nice are already included in user and nice.
  const fields = line[1].trim().split(/\s+/).slice(0, 8);
  if (fields.length < 4 || fields.some((field) => !/^\d+$/.test(field) || !Number.isSafeInteger(Number(field)))) return null;
  const [user, nice, sys, idle, wait = 0, irq = 0, softirq = 0, steal = 0] = fields.map(Number);
  return { user, nice, sys: sys + steal, idle: idle + wait, irq: irq + softirq };
}

function darwinTimes(cores) {
  if (!cores.length) return null;
  const times = { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 };
  for (const { times: core } of cores) {
    for (const key of Object.keys(times)) times[key] += core[key];
  }
  return { times, cores: cores.length };
}

function attempt(read) {
  try { return read(); } catch { return null; }
}

/** Each caller owns its TTL and CPU baseline. `nowMs` is on the history ring's monotonic clock. */
export function createHostSysSampler({ platform = process.platform, ttlMs = 2_000,
  clock = () => performance.timeOrigin + performance.now(),
  readCpus = cpus, readLoad = loadavg, readTotalMemory = totalmem,
  readText = (path) => readFileSync(path, 'utf8'),
  readVmStat = () => execFileSync('/usr/bin/vm_stat', [], { encoding: 'utf8', timeout: 400, killSignal: 'SIGKILL' }),
} = {}) {
  let previous = null;
  let cached = null;
  let sampledAt = -Infinity;

  function resetBaseline() {
    previous = null;
    cached = null;
    sampledAt = -Infinity;
  }

  function sample(nowMs = clock()) {
    if (!Number.isFinite(nowMs) || nowMs <= 0 || nowMs < sampledAt) return null;
    if (nowMs === sampledAt || nowMs - sampledAt < ttlMs) return cached;
    const cpu = platform === 'darwin' ? attempt(() => darwinTimes(readCpus())) :
      platform === 'linux' ? attempt(() => ({ times: linuxTimes(readText('/proc/stat')) })) : null;
    const memory = platform === 'darwin' ? attempt(() => parseDarwinHostMemory(readVmStat(), readTotalMemory())) :
      platform === 'linux' ? attempt(() => parseLinuxMeminfo(readText('/proc/meminfo'))) : null;
    const load = attempt(() => readLoad());
    const sys = { ts: nowMs,
      cpu_pct: previous?.cores === cpu?.cores ? computeCpuPercent(previous?.times, cpu?.times) : null,
      mem_pct: null, ...memory, load_avg: Array.isArray(load) ? [...load] : load };
    previous = cpu;
    sampledAt = nowMs;
    if (Array.isArray(sys.load_avg)) Object.freeze(sys.load_avg);
    cached = validHostSys(sys) && (cpu?.times || memory || load) ? Object.freeze(sys) : null;
    return cached;
  }

  return { sample, resetBaseline };
}
