import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyHostLoad, computeCpuPercent, parseDarwinHostMemory, parseLinuxMeminfo, projectHostSensors, validHostSys } from '../src/core/host-sys.mjs';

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

test('memory parsers preserve measured telemetry and Linux reports used swap in GiB', () => {
  const telemetry = { load1: 1.5, cores: 4, pressure: 'warn', swap_gb: 2 };
  assert.deepEqual(parseDarwinHostMemory(vmStat, 100 * 16_384, telemetry), {
    mem_used_bytes: 50 * 16_384, mem_total_bytes: 100 * 16_384, mem_pct: 50, ...telemetry,
  });
  const linux = 'MemTotal: 1024 kB\nMemAvailable: 768 kB\n';
  assert.deepEqual(parseLinuxMeminfo(linux + 'SwapTotal: 3145728 kB\nSwapFree: 524288 kB\n', telemetry), {
    mem_used_bytes: 262_144, mem_total_bytes: 1_048_576, mem_pct: 25, ...telemetry, swap_gb: 2.5,
  });
  assert.equal(parseLinuxMeminfo(linux + 'SwapTotal: 0 kB\nSwapFree: 0 kB\n').swap_gb, 0);
  assert.equal(parseLinuxMeminfo(linux + 'SwapTotal: 0 kB\nSwapFree: 1 kB\n').swap_gb, undefined);
  assert.equal(parseLinuxMeminfo(linux + 'SwapTotal: 3145728 kB\n').swap_gb, undefined);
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
  assert.equal(validHostSys({ ...sample, load1: 0, cores: 1, swap_gb: 0, pressure: 'normal' }), true);
  assert.equal(validHostSys({ ts: 1, cpu_pct: null, mem_pct: null }), true);
  assert.deepEqual(projectHostSensors({ cpu_temp_c: -2.5, fan_rpm: 0, gpu_temp_c: 999, battery_temp_c: '30' }),
    { cpu_temp_c: -2.5, fan_rpm: 0 });
  for (const patch of [
    { ts: 0 }, { ts: NaN }, { ts: Infinity }, { ts: '1' },
    { cpu_pct: NaN }, { cpu_pct: -0.01 }, { cpu_pct: 100.01 }, { cpu_pct: undefined },
    { mem_pct: NaN }, { mem_pct: -0.01 }, { mem_pct: Infinity }, { mem_pct: 100.01 },
    { mem_used_bytes: -1 }, { mem_used_bytes: 257 }, { mem_total_bytes: 0 },
    { load_avg: [1, 2, Infinity] }, { load_avg: [-1, 2, 3] }, { load_avg: [1, 2] },
    { load1: -1 }, { load1: '1' }, { cores: 0 }, { cores: 1.5 }, { cores: Infinity },
    { swap_gb: Infinity }, { swap_gb: -0.001 }, { pressure: 'high' }, { fan_rpm: -1 }, { gpu_temp_c: Infinity },
  ]) assert.equal(validHostSys({ ...sample, ...patch }), false);
});

test('host load classification uses HUD thresholds, sample freshness and eco without a measurement', () => {
  const sample = { ts: 1_000, cpu_pct: 69.99, mem_pct: 79.99, cores: 4, load1: 3.39, swap_gb: 1.99 };
  const host = { reachable: true, sys: sample };
  assert.equal(classifyHostLoad({ ...host, reachable: false }), 'offline');
  assert.equal(classifyHostLoad({ reachable: true }), 'unavailable');
  assert.equal(classifyHostLoad({ reachable: true, sys: { ts: 1, cpu_pct: null, mem_pct: null } }), 'unavailable');
  assert.equal(classifyHostLoad({ reachable: true, eco: true }), 'eco');
  assert.equal(classifyHostLoad(host, 46_000), 'nominal');
  assert.equal(classifyHostLoad(host, 46_001), 'stale');
  for (const patch of [{ cpu_pct: 70 }, { cpu_pct: 84.99 }, { mem_pct: 80 }, { load1: 3.4 },
    { swap_gb: 2 }, { pressure: 'warn' }, { load1: undefined, load_avg: [3.4, 0, 0] }]) {
    assert.equal(classifyHostLoad({ ...host, eco: true, sys: { ...sample, ...patch } }), 'elevated');
  }
  for (const patch of [{ cpu_pct: 85 }, { mem_pct: 90 }, { load1: 4.6 }, { pressure: 'critical' }]) {
    assert.equal(classifyHostLoad({ ...host, sys: { ...sample, ...patch } }, 46_000), 'overloaded');
  }
});

test('host load ratio requires a valid core count for both current and legacy load', () => {
  const sys = { ts: 1_000, cpu_pct: 10, mem_pct: 10 };
  for (const load of [{ load1: 8 }, { load_avg: [8, 8, 8] }]) {
    assert.equal(classifyHostLoad({ reachable: true, sys: { ...sys, ...load } }), 'nominal');
    assert.equal(classifyHostLoad({ reachable: true, sys: { ...sys, ...load, cores: null } }), 'nominal');
    assert.equal(classifyHostLoad({ reachable: true, sys: { ...sys, ...load, cores: 4 } }), 'overloaded');
    for (const cores of [0, -1, 1.5, NaN, Infinity, '4', Number.MAX_SAFE_INTEGER + 1]) {
      assert.equal(classifyHostLoad({ reachable: true, sys: { ...sys, ...load, cores } }), 'unavailable');
    }
  }
  assert.equal(classifyHostLoad({ reachable: true, sys: { ...sys, load1: 8, cpu_pct: 85 } }), 'overloaded');
});

test('stale samples take precedence over elevated and overloaded readings', () => {
  for (const [pressure, level] of [['warn', 'elevated'], ['critical', 'overloaded']]) {
    const host = { reachable: true, sys: { ts: 1_000, cpu_pct: null, mem_pct: null, pressure } };
    assert.equal(classifyHostLoad(host, 46_000), level);
    assert.equal(classifyHostLoad(host, 46_001), 'stale');
    assert.equal(classifyHostLoad({ ...host, telemetry_mode: 'stale' }, 46_000), 'stale');
  }
});
