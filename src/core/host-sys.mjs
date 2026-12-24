/** @typedef {{cpu_temp_c?: number, gpu_temp_c?: number, battery_temp_c?: number, fan_rpm?: number}} HostSensors */
/** @typedef {{load1?: number|null, cores?: number|null, swap_gb?: number|null,
 * pressure?: 'normal'|'warn'|'critical'|null} & HostSensors} HostTelemetry */
/** @typedef {{mem_used_bytes: number, mem_total_bytes: number, mem_pct: number} & HostTelemetry} HostMemory */
/** @typedef {{user: number, nice: number, sys: number, idle: number, irq?: number}} CpuTimes */
/**
 * @typedef {{ts: number, cpu_pct: number|null, mem_pct: number|null,
 * mem_used_bytes?: number|null, mem_total_bytes?: number|null, load_avg?: number[]|null} & HostTelemetry} HostSys
 * ts is in milliseconds on the caller's clock; load_avg is the 1-, 5-, and 15-minute load.
 */

/** @param {unknown} value @returns {value is number} */
const nonnegative = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
/** @param {unknown} value @returns {value is number|null} */
const percentOrNull = (value) => value === null || (nonnegative(value) && value <= 100);

const validCores = (value) => nonnegative(value) && Number.isSafeInteger(value) && value > 0;
const validPressure = (value) => value === 'normal' || value === 'warn' || value === 'critical';

const sensorFields = ['cpu_temp_c', 'gpu_temp_c', 'battery_temp_c', 'fan_rpm'];
function validSensor(field, value) {
  return Number.isFinite(value) && (field === 'fan_rpm' ? value >= 0 && value <= 100_000 : value >= -50 && value <= 150);
}

/** Optional sensor readings fail independently of CPU and memory telemetry. */
export function projectHostSensors(data) {
  const sensors = {};
  for (const field of sensorFields) {
    const value = data?.[field];
    if (validSensor(field, value)) sensors[field] = value;
  }
  return sensors;
}

/** @param {number} used @param {number} total @param {HostTelemetry} telemetry @returns {HostMemory} */
function memory(used, total, { load1, cores, swap_gb, pressure }) {
  const bounded = Math.min(total, Math.max(0, used));
  return { mem_used_bytes: bounded, mem_total_bytes: total, mem_pct: (bounded / total) * 100,
    ...(nonnegative(load1) ? { load1 } : {}), ...(validCores(cores) ? { cores } : {}),
    ...(nonnegative(swap_gb) ? { swap_gb } : {}), ...(validPressure(pressure) ? { pressure } : {}) };
}

/** @param {string} vmStatText @param {number} totalBytes @param {HostTelemetry} [telemetry] @returns {HostMemory|null} */
export function parseDarwinHostMemory(vmStatText, totalBytes, telemetry = {}) {
  if (typeof vmStatText !== 'string' || !nonnegative(totalBytes) || totalBytes === 0) return null;
  const pageSize = Number(/\bpage size of ([0-9]+) bytes\b/.exec(vmStatText)?.[1]);
  if (!Number.isSafeInteger(pageSize) || pageSize === 0) return null;
  const pages = new Map();
  for (const [, label, count] of vmStatText.matchAll(/^(Pages active|Pages wired down|Pages occupied by compressor):[ \t]*([0-9]+)\.?[ \t]*$/gm)) {
    pages.set(label, Number(count));
  }
  if (pages.size !== 3) return null;
  // Count resident active, wired, and physical compressor pages. Inactive,
  // free, and speculative are reclaimable; purgeable is not a disjoint bucket.
  let usedPages = 0;
  for (const count of pages.values()) {
    if (!Number.isSafeInteger(count)) return null;
    usedPages += count;
  }
  return memory(usedPages * pageSize, totalBytes, telemetry);
}

/** @param {string} meminfoText @param {HostTelemetry} [telemetry] @returns {HostMemory|null} */
export function parseLinuxMeminfo(meminfoText, telemetry = {}) {
  if (typeof meminfoText !== 'string') return null;
  const fields = new Map();
  for (const [, label, value] of meminfoText.matchAll(/^(MemTotal|MemAvailable|MemFree|Buffers|Cached|SwapTotal|SwapFree):([^\r\n]*)/gm)) {
    const kib = Number(/^[ \t]*([0-9]+)[ \t]+kB[ \t]*$/.exec(value)?.[1]);
    fields.set(label, Number.isSafeInteger(kib * 1024) ? kib * 1024 : NaN);
  }
  const total = fields.get('MemTotal');
  if (!nonnegative(total) || total === 0) return null;
  const available = fields.has('MemAvailable') ? fields.get('MemAvailable') :
    (fields.get('MemFree') ?? NaN) + (fields.get('Buffers') ?? 0) + (fields.get('Cached') ?? 0);
  if (!nonnegative(available)) return null;
  const swapTotal = fields.get('SwapTotal');
  const swapFree = fields.get('SwapFree');
  const swap_gb = nonnegative(swapTotal) && nonnegative(swapFree) && swapFree <= swapTotal
    ? (swapTotal - swapFree) / (1024 ** 3) : telemetry.swap_gb;
  return memory(total - available, total, { ...telemetry, swap_gb });
}

/** @param {CpuTimes} prevTimes @param {CpuTimes} currTimes @returns {number|null} */
export function computeCpuPercent(prevTimes, currTimes) {
  if (!prevTimes || !currTimes) return null;
  let total = 0;
  let busy = 0;
  for (const key of /** @type {const} */ (['user', 'nice', 'sys', 'idle', 'irq'])) {
    const prev = prevTimes[key];
    const curr = currTimes[key];
    if (key === 'irq' && prev === undefined && curr === undefined) continue;
    if (!nonnegative(prev) || !nonnegative(curr) || curr < prev) return null;
    const delta = curr - prev;
    total += delta;
    if (key !== 'idle') busy += delta;
  }
  return Number.isFinite(total) && total > 0 ? (busy / total) * 100 : null;
}

/** @param {unknown} sys @returns {sys is HostSys} */
export function validHostSys(sys) {
  if (!sys || typeof sys !== 'object' || Array.isArray(sys)) return false;
  const { ts, cpu_pct, mem_pct, mem_used_bytes, mem_total_bytes, load_avg, load1, cores, swap_gb, pressure } =
    /** @type {Record<string, unknown>} */ (sys);
  return nonnegative(ts) && ts > 0 && percentOrNull(cpu_pct) && percentOrNull(mem_pct) &&
    (mem_used_bytes == null || nonnegative(mem_used_bytes)) &&
    (mem_total_bytes == null || (nonnegative(mem_total_bytes) && mem_total_bytes > 0)) &&
    (mem_used_bytes == null || mem_total_bytes == null || mem_used_bytes <= mem_total_bytes) &&
    (load_avg == null || (Array.isArray(load_avg) && load_avg.length === 3 &&
      nonnegative(load_avg[0]) && nonnegative(load_avg[1]) && nonnegative(load_avg[2]))) &&
    (load1 == null || nonnegative(load1)) && (cores == null || validCores(cores)) &&
    (swap_gb == null || nonnegative(swap_gb)) && (pressure == null || validPressure(pressure)) &&
    sensorFields.every(field => sys[field] == null || validSensor(field, sys[field]));
}

/** @typedef {{reachable?: boolean, sys?: HostSys|null, eco?: boolean, telemetry_mode?: string}} HostLoadInput */
/** Supply nowMs on the same clock as sys.ts to classify sample age. @param {HostLoadInput} [host] @param {number} [nowMs] */
export function classifyHostLoad(host, nowMs) {
  if (host?.reachable !== true) return 'offline';
  const { sys } = host;
  const eco = host.eco === true || host.telemetry_mode === 'eco';
  if (!validHostSys(sys)) return eco ? 'eco' : 'unavailable';
  if (host.telemetry_mode === 'stale' || (nowMs !== undefined && nowMs - sys.ts > 45_000)) return 'stale';
  // Neither load source can establish severity without a measured core count.
  const load1 = sys.load1 ?? sys.load_avg?.[0];
  const ratio = validCores(sys.cores) && load1 != null ? load1 / sys.cores : 0;
  const cpu = sys.cpu_pct ?? 0;
  const ram = sys.mem_pct ?? 0;
  if (sys.pressure === 'critical' || cpu >= 85 || ram >= 90 || ratio >= 1.15) return 'overloaded';
  if (sys.pressure === 'warn' || cpu >= 70 || ram >= 80 || ratio >= 0.85 || (sys.swap_gb ?? 0) >= 2) return 'elevated';
  if (eco) return 'eco';
  return sys.cpu_pct == null && sys.mem_pct == null && sys.load1 == null && sys.load_avg == null &&
    sys.swap_gb == null && sys.pressure == null ? 'unavailable' : 'nominal';
}
