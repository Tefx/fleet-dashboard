/** @typedef {{mem_used_bytes: number, mem_total_bytes: number, mem_pct: number}} HostMemory */
/** @typedef {{user: number, nice: number, sys: number, idle: number, irq?: number}} CpuTimes */
/**
 * @typedef {object} HostSys
 * @property {number} ts Sample timestamp in milliseconds, on the caller's clock.
 * @property {number|null} cpu_pct
 * @property {number|null} mem_pct
 * @property {number|null} [mem_used_bytes]
 * @property {number|null} [mem_total_bytes]
 * @property {number[]|null} [load_avg] 1-, 5-, and 15-minute load averages.
 */

/** @param {unknown} value @returns {value is number} */
const nonnegative = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
/** @param {unknown} value @returns {value is number|null} */
const percentOrNull = (value) => value === null || (nonnegative(value) && value <= 100);

/** @param {number} used @param {number} total @returns {HostMemory} */
function memory(used, total) {
  const bounded = Math.min(total, Math.max(0, used));
  return { mem_used_bytes: bounded, mem_total_bytes: total, mem_pct: (bounded / total) * 100 };
}

/** @param {string} vmStatText @param {number} totalBytes @returns {HostMemory|null} */
export function parseDarwinHostMemory(vmStatText, totalBytes) {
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
  return memory(usedPages * pageSize, totalBytes);
}

/** @param {string} meminfoText @returns {HostMemory|null} */
export function parseLinuxMeminfo(meminfoText) {
  if (typeof meminfoText !== 'string') return null;
  const fields = new Map();
  for (const [, label, value] of meminfoText.matchAll(/^(MemTotal|MemAvailable|MemFree|Buffers|Cached):([^\r\n]*)/gm)) {
    const kib = Number(/^[ \t]*([0-9]+)[ \t]+kB[ \t]*$/.exec(value)?.[1]);
    fields.set(label, Number.isSafeInteger(kib * 1024) ? kib * 1024 : NaN);
  }
  const total = fields.get('MemTotal');
  if (!nonnegative(total) || total === 0) return null;
  const available = fields.has('MemAvailable') ? fields.get('MemAvailable') :
    (fields.get('MemFree') ?? NaN) + (fields.get('Buffers') ?? 0) + (fields.get('Cached') ?? 0);
  return nonnegative(available) ? memory(total - available, total) : null;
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
  const { ts, cpu_pct, mem_pct, mem_used_bytes, mem_total_bytes, load_avg } =
    /** @type {Record<string, unknown>} */ (sys);
  return nonnegative(ts) && ts > 0 && percentOrNull(cpu_pct) && percentOrNull(mem_pct) &&
    (mem_used_bytes == null || nonnegative(mem_used_bytes)) &&
    (mem_total_bytes == null || (nonnegative(mem_total_bytes) && mem_total_bytes > 0)) &&
    (mem_used_bytes == null || mem_total_bytes == null || mem_used_bytes <= mem_total_bytes) &&
    (load_avg == null || (Array.isArray(load_avg) && load_avg.length === 3 &&
      nonnegative(load_avg[0]) && nonnegative(load_avg[1]) && nonnegative(load_avg[2])));
}
