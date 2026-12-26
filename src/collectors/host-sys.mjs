import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { cpus, loadavg, totalmem } from 'node:os';
import { performance } from 'node:perf_hooks';
import { promisify } from 'node:util';
import { relativeImports } from '../core/relative-import.mjs';

const load = relativeImports(import.meta.url);
const { parseDarwinHostMemory, parseLinuxMeminfo, computeCpuPercent, projectHostSensors, validHostSys } = await load('../core/host-sys.mjs');
const { readDarwinSensors } = await load('./darwin-sensors.mjs');
const { readLinuxSensors } = await load('./linux-sensors.mjs');

function linuxTimes(text) {
  const line = /^cpu[ \t]+([^\r\n]+)/m.exec(text);
  if (!line) return null;
  // guest and guest_nice are already included in user and nice.
  const fields = line[1].trim().split(/\s+/).slice(0, 8);
  if (fields.length < 4 || fields.some((field) => !/^\d+$/.test(field) || !Number.isSafeInteger(Number(field)))) return null;
  const [user, nice, sys, idle, wait = 0, irq = 0, softirq = 0, steal = 0] = fields.map(Number);
  let cores = 0;
  for (const _ of text.matchAll(/^cpu\d+[ \t]/gm)) cores++;
  return { times: { user, nice, sys: sys + steal, idle: idle + wait, irq: irq + softirq }, cores: cores || undefined };
}

function darwinTimes(cores) {
  if (!cores.length) return null;
  const times = { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 };
  const keys = Object.keys(times);
  for (const { times: core } of cores) {
    for (const key of keys) times[key] += core[key];
  }
  return { times, cores: cores.length };
}

// Decode only the Darwin sysctl fields. The shared core owns memory and Linux swap parsing.
function darwinSysctl(output) {
  const level = Number(/^(?:kern\.memorystatus_vm_pressure_level:[ \t]*)?(\d+)[ \t]*\r?$/m.exec(output)?.[1]);
  const pressure = level >= 4 ? 'critical' : level === 2 ? 'warn' : level === 1 ? 'normal' : undefined;
  const swap = /^(?:vm\.swapusage:[ \t]*)?total[ \t]*=[^\r\n]*?\bused[ \t]*=[ \t]*(\d+(?:\.\d+)?)([BKMGT]?)(?=[\s]|$)/im.exec(output);
  const unit = { K: 1024 ** -2, M: 1 / 1024, G: 1, T: 1024 };
  const used = swap ? Number(swap[1]) * (unit[swap[2].toUpperCase()] ?? 1024 ** -3) : NaN;
  return { pressure, swap_gb: Number.isFinite(used) ? used : undefined };
}

const exec = promisify(execFile);
async function readCommand(file, args, signal) {
  const { stdout } = await exec(file, args, {
    encoding: 'utf8', timeout: 400, killSignal: 'SIGKILL', maxBuffer: 64 * 1024, signal,
  });
  return stdout;
}

const isPending = (value) => typeof value?.then === 'function';
const sensorIntervalMs = 30_000;

function attempt(read) {
  try {
    const value = read();
    return isPending(value) ? Promise.resolve(value).catch(() => null) : value;
  } catch { return null; }
}

/** Each caller owns its TTL and CPU baseline. `nowMs` is on the history ring's monotonic clock. */
export function createHostSysSampler({ platform = process.platform, ttlMs = 2_000,
  clock = () => performance.timeOrigin + performance.now(),
  readCpus = cpus, readLoad = loadavg, readTotalMemory = totalmem,
  readText = (path, signal) => readFile(path, { encoding: 'utf8', signal }),
  readVmStat = (signal) => readCommand('/usr/bin/vm_stat', [], signal),
  readSysctl = (signal) => readCommand('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level', 'vm.swapusage'], signal),
  readSensors = platform === 'darwin' ? readDarwinSensors : platform === 'linux' ? readLinuxSensors : null,
} = {}) {
  const darwin = platform === 'darwin';
  const linux = platform === 'linux';
  let previous = null;
  let cached = null;
  let sampledAt = -Infinity;
  let epoch = 0;
  let pending = null;
  let sensorSample = null;
  let sensorStartedAt = -Infinity;
  let sensorController = null;

  // Hardware probes run in the background. A slow driver must not delay CPU, memory or the Rex poll.
  function refreshSensors(nowMs) {
    const age = nowMs - sensorStartedAt;
    if (sensorSample && (nowMs - sensorSample.ts >= 2 * sensorIntervalMs || nowMs < sensorSample.ts)) sensorSample = null;
    if (!readSensors || sensorController || (age >= 0 && age < sensorIntervalMs)) return;
    sensorStartedAt = nowMs;
    const controller = new AbortController();
    sensorController = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5_000)]);
    const publish = (data) => {
      if (!controller.signal.aborted) {
        const sensors = projectHostSensors(signal.aborted ? null : data);
        sensorSample = Object.keys(sensors).length
          ? Object.freeze({ ts: nowMs, cpu_pct: null, mem_pct: null, ...sensors }) : null;
      }
      sensorController = null;
    };
    const result = attempt(() => readSensors(signal));
    if (isPending(result)) void result.then(publish);
    else publish(result);
  }

  // Eco clients can read the same timestamped hardware observation without waking CPU/RAM probes.
  function sampleSensors(nowMs = clock()) {
    if (!Number.isFinite(nowMs) || nowMs <= 0) return null;
    refreshSensors(nowMs);
    return sensorSample;
  }

  function resetBaseline({ keepSensors = false } = {}) {
    epoch++;
    previous = null;
    cached = null;
    sampledAt = -Infinity;
    const old = pending;
    pending = null;
    old?.controller.abort();
    if (!keepSensors) {
      // Wait for an aborted read to settle and retain the hardware rate limit across sleep/wake cycles.
      sensorController?.abort();
      sensorSample = null;
    }
  }

  function settle(nowMs, generation, [cpuData, load, sysctl, memoryText, totalMemory]) {
    if (generation !== epoch) return null;
    const cpu = cpuData == null ? null : attempt(() => darwin ? darwinTimes(cpuData) : linuxTimes(cpuData));
    const telemetry = { load1: load?.[0], cores: cpu?.cores,
      ...(sysctl == null ? {} : attempt(() => darwinSysctl(sysctl))) };
    const memory = darwin ? parseDarwinHostMemory(memoryText, totalMemory, telemetry) :
      linux ? parseLinuxMeminfo(memoryText, telemetry) : null;
    const sys = { ...sensorSample, ts: nowMs,
      cpu_pct: previous?.cores === cpu?.cores ? computeCpuPercent(previous?.times, cpu?.times) : null,
      mem_pct: null, ...telemetry, ...memory, load_avg: Array.isArray(load) ? [...load] : load };
    previous = cpu;
    sampledAt = nowMs;
    if (Array.isArray(sys.load_avg)) Object.freeze(sys.load_avg);
    cached = validHostSys(sys) && (cpu?.times || memory || load || sys.pressure || sys.swap_gb != null || sensorSample)
      ? Object.freeze(sys) : null;
    return cached;
  }

  function probe(nowMs) {
    if (!Number.isFinite(nowMs) || nowMs <= 0 || nowMs < sampledAt) return null;
    if (nowMs === sampledAt || nowMs - sampledAt < ttlMs) return cached;
    if (pending) return pending.promise;

    const generation = epoch;
    const controller = new AbortController();
    const { signal } = controller;
    refreshSensors(nowMs);
    const readings = [
      darwin ? attempt(readCpus) : linux ? attempt(() => readText('/proc/stat', signal)) : null,
      attempt(readLoad),
      darwin ? attempt(() => readSysctl(signal)) : null,
      darwin ? attempt(() => readVmStat(signal)) : linux ? attempt(() => readText('/proc/meminfo', signal)) : null,
      darwin ? attempt(readTotalMemory) : null,
    ];
    if (!readings.some(isPending)) return settle(nowMs, generation, readings);
    const promise = Promise.all(readings).then((values) => settle(nowMs, generation, values))
      .catch(() => null) // Also settle failures for callers that only use sample().
      .finally(() => { if (generation === epoch) pending = null; });
    pending = { controller, promise };
    return promise;
  }

  function sample(nowMs = clock()) {
    const result = probe(nowMs);
    return isPending(result) ? cached : result;
  }

  // Return the actual in-flight promise so concurrent callers share one probe.
  function sampleAsync(nowMs = clock()) {
    return Promise.resolve(probe(nowMs));
  }

  return { sample, sampleAsync, sampleSensors, resetBaseline, cpuBaseline: () => previous };
}

/** One complete observation for the recorder or a short-lived Rex action process. */
export async function captureHostReading() {
  const ts = Date.now();
  const sampler = createHostSysSampler({ readSensors: null });
  const read = process.platform === 'darwin' ? readDarwinSensors : process.platform === 'linux' ? readLinuxSensors : null;
  const [system, sensors] = await Promise.all([
    sampler.sampleAsync(ts),
    read ? attempt(() => read(AbortSignal.timeout(4_000))) : null,
  ]);
  if (!system) throw new Error('System metrics unavailable');
  return { sys: { ...system, ...projectHostSensors(sensors) }, cpu: sampler.cpuBaseline() };
}
