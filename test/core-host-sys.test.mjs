import assert from 'node:assert/strict';
import test from 'node:test';
import { computeCpuPercent, parseDarwinHostMemory, parseLinuxMeminfo, validHostSys } from '../src/core/host-sys.mjs';

const vmStat = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                           100.
Pages active:                          30.
Pages inactive:                        70.
Pages speculative:                     20.
Pages wired down:                      10.
Pages purgeable:                        5.
Pages stored in compressor:           120.
Pages occupied by compressor:          10.
`;

test('macOS counts active, wired and physical compressor pages using the reported page size', () => {
  const total = 100 * 16_384;
  assert.deepEqual(parseDarwinHostMemory(vmStat, total), {
    mem_used_bytes: total / 2, mem_total_bytes: total, mem_pct: 50,
  });
  assert.deepEqual(parseDarwinHostMemory(vmStat, 4096), {
    mem_used_bytes: 4096, mem_total_bytes: 4096, mem_pct: 100,
  });
  assert.equal(parseDarwinHostMemory(vmStat.replace('16384', '0'), total), null);
  assert.equal(parseDarwinHostMemory(vmStat.replace('page size of 16384 bytes', ''), total), null);
  assert.equal(parseDarwinHostMemory(vmStat.replace('Pages occupied by compressor:', 'Pageouts:'), total), null);
  assert.equal(parseDarwinHostMemory(vmStat, 0), null);
  assert.equal(parseDarwinHostMemory(vmStat, Infinity), null);
});

test('Linux prefers MemAvailable and falls back to free, buffers and cached in KiB', () => {
  const legacy = 'MemTotal: 1000 kB\nMemFree: 300 kB\nBuffers: 100 kB\nCached: 100 kB\nSwapCached: 200 kB\n';
  assert.deepEqual(parseLinuxMeminfo(legacy + 'MemAvailable: 750 kB\n'), {
    mem_used_bytes: 256_000, mem_total_bytes: 1_024_000, mem_pct: 25,
  });
  assert.equal(parseLinuxMeminfo(legacy).mem_pct, 50);
  assert.equal(parseLinuxMeminfo(legacy.replace('300 kB', '1000 kB')).mem_pct, 0);
  assert.equal(parseLinuxMeminfo(legacy + 'MemAvailable: 0 kB').mem_pct, 100);
  assert.equal(parseLinuxMeminfo(legacy + 'MemAvailable: nonsense'), null);
  assert.equal(parseLinuxMeminfo('MemTotal: 100 kB\nCached: 20 kB\n'), null);
  assert.equal(parseLinuxMeminfo('MemTotal: 0 kB\nMemFree: 0 kB\n'), null);
});

test('CPU utilization includes optional IRQs and rejects stalled or individually reversed counters', () => {
  const prev = { user: 10, nice: 2, sys: 11, idle: 27, irq: 5 };
  const curr = { user: 17, nice: 3, sys: 12, idle: 37, irq: 6 };
  assert.equal(computeCpuPercent(prev, curr), 50);
  const { irq: prevIrq, ...noIrqPrev } = prev;
  const { irq: currIrq, ...noIrqCurr } = curr;
  assert.equal(computeCpuPercent(noIrqPrev, noIrqCurr), (9 / 19) * 100);
  assert.equal(computeCpuPercent(noIrqPrev, curr), null);
  assert.equal(computeCpuPercent(prev, noIrqCurr), null);
  assert.equal(computeCpuPercent(prev, { ...prev, idle: 28 }), 0);
  assert.equal(computeCpuPercent(prev, { ...prev, user: 11 }), 100);
  assert.equal(computeCpuPercent(prev, prev), null);
  assert.equal(computeCpuPercent(prev, { ...curr, nice: 1 }), null);
  assert.equal(computeCpuPercent(prev, { ...curr, irq: 4 }), null);
  assert.equal(computeCpuPercent(prev, { ...curr, sys: NaN }), null);
  assert.equal(computeCpuPercent(prev, { ...curr, idle: Infinity }), null);
});

test('host samples validate unavailable metrics, finite positive timestamps and physical bounds', () => {
  const sample = { ts: 1, cpu_pct: 0, mem_pct: 100, mem_used_bytes: 256, mem_total_bytes: 256, load_avg: [0, 1.5, 2] };
  assert.equal(validHostSys(sample), true);
  assert.equal(validHostSys({ ts: 1, cpu_pct: null, mem_pct: null }), true);
  for (const patch of [
    { ts: 0 }, { ts: NaN }, { ts: Infinity }, { ts: '1' },
    { cpu_pct: NaN }, { cpu_pct: -0.01 }, { cpu_pct: 100.01 }, { cpu_pct: undefined },
    { mem_pct: NaN }, { mem_pct: -0.01 }, { mem_pct: Infinity }, { mem_pct: 100.01 },
    { mem_used_bytes: -1 }, { mem_used_bytes: 257 }, { mem_total_bytes: 0 },
    { load_avg: [1, 2, Infinity] }, { load_avg: [-1, 2, 3] }, { load_avg: [1, 2] },
  ]) assert.equal(validHostSys({ ...sample, ...patch }), false);
});
