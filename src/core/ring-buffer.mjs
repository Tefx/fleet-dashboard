import { validHostSys } from './host-sys.mjs';

export const HOST_HISTORY_SLOTS = 60;
export const HOST_HISTORY_SLOT_MS = 15_000;
const slotAt = (ms) => Math.floor(ms / HOST_HISTORY_SLOT_MS);
const validClock = (ms) => Number.isFinite(ms) && ms >= 0 && ms <= Number.MAX_SAFE_INTEGER;

/** One host's oldest-to-newest telemetry. All times use the same increasing clock. */
export class HostHistoryRing {
  #entries = new Array(HOST_HISTORY_SLOTS);
  #lastTs = 0;
  #lastNow = -Infinity;
  #gapStart = null;

  /**
   * @param {import('./host-sys.mjs').HostSys} sys
   * @param {number} nowMs
   * @returns {boolean} True on admission. Newer data replaces older data in the same slot.
   * Future clock skew within tolerance is recorded no later than the current slot.
   */
  push(sys, nowMs) {
    if (!validClock(nowMs) || nowMs < this.#lastNow || !validHostSys(sys)) return false;
    const age = nowMs - sys.ts;
    if (age < -5_000 || age > 45_000 || sys.ts <= this.#lastTs || this.#gapStart !== null) return false;
    const slot = slotAt(Math.min(nowMs, sys.ts));
    const index = slot % HOST_HISTORY_SLOTS;
    const entry = this.#entries[index];
    if (entry?.slot === slot && entry.sample === null) return false;
    const { ts, cpu_pct, mem_pct } = sys;
    this.#entries[index] = { slot, sample: { ts, cpu_pct, mem_pct } };
    this.#lastTs = ts;
    this.#lastNow = nowMs;
    return true;
  }

  /**
   * @param {'eco'|'offline'|'sleep'|null} mode null resumes sampling.
   * @param {number} nowMs
   * @returns {boolean} True on a valid observation. Slots overlapping the gap
   * interval [start, resume) stay empty, even if the host recovers mid-slot.
   */
  markGap(mode, nowMs) {
    if ((mode !== null && mode !== 'eco' && mode !== 'offline' && mode !== 'sleep') ||
        !validClock(nowMs) || nowMs < this.#lastNow) return false;
    if (mode !== null) {
      this.#gapStart ??= nowMs;
    } else if (this.#gapStart !== null) {
      if (nowMs > this.#gapStart) {
        const end = Math.ceil(nowMs / HOST_HISTORY_SLOT_MS) - 1;
        const start = Math.max(slotAt(this.#gapStart), end - HOST_HISTORY_SLOTS + 1);
        for (let slot = start; slot <= end; slot++) {
          this.#entries[slot % HOST_HISTORY_SLOTS] = { slot, sample: null };
        }
      }
      this.#gapStart = null;
    }
    this.#lastNow = nowMs;
    return true;
  }

  /** @param {number} nowMs @returns {Array<{ts: number, cpu_pct: number|null, mem_pct: number|null}|null>} */
  series(nowMs) {
    const end = validClock(nowMs) ? slotAt(nowMs) : NaN;
    const gapStart = this.#gapStart === null ? Infinity : slotAt(this.#gapStart);
    return Array.from({ length: HOST_HISTORY_SLOTS }, (_, index) => {
      const slot = end - HOST_HISTORY_SLOTS + 1 + index;
      if (slot >= gapStart) return null;
      const entry = this.#entries[slot % HOST_HISTORY_SLOTS];
      return entry?.slot === slot && entry.sample !== null ? { ...entry.sample } : null;
    });
  }

  reset() {
    this.#entries.fill(undefined);
    this.#lastTs = 0;
    this.#lastNow = -Infinity;
    this.#gapStart = null;
  }
}
