import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validHostSys } from '../src/core/host-sys.mjs';
import { createHostSysSampler } from '../src/collectors/host-sys.mjs';

const vmStat = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages active: 2.
Pages wired down: 1.
Pages occupied by compressor: 1.
`;

test('Darwin CPU deltas, memory, monotonic TTL, and reset are instance-local', () => {
  let now = 100;
  let user = 10;
  let idle = 40;
  let reads = 0;
  const unexpectedReads = [];
  const sampler = createHostSysSampler({ platform: 'darwin', clock: () => now, ttlMs: 20, readSensors: null,
    readCpus: () => [{ times: { user, nice: 0, sys: 0, idle, irq: 0 } }],
    readVmStat: () => { reads++; return vmStat; }, readTotalMemory: () => 131_072, readLoad: () => [1, 2, 3],
    readSysctl: () => '2\ntotal = 4096.00M  used = 2048.00M  free = 2048.00M (encrypted)\n',
    readText: (path) => { unexpectedReads.push(path); },
  });
  const first = sampler.sample();
  assert.deepEqual(first, { ts: 100, cpu_pct: null, mem_pct: 50, mem_used_bytes: 65_536,
    mem_total_bytes: 131_072, load_avg: [1, 2, 3], load1: 1, cores: 1, swap_gb: 2, pressure: 'warn' });
  now = 119;
  user += 3;
  idle += 9;
  assert.strictEqual(sampler.sample(), first);
  assert.equal(reads, 1);
  assert.equal(sampler.sample(99), null);
  assert.equal(sampler.sample(120).cpu_pct, 25);
  assert.equal(reads, 2);
  sampler.resetBaseline();
  user += 100;
  assert.equal(sampler.sample(121).cpu_pct, null);
  user += 3;
  idle += 1;
  assert.equal(sampler.sample(150).cpu_pct, 75);
  assert.deepEqual(unexpectedReads, [], 'Darwin must not open /proc or any shared file');
});

test('Linux CPU and memory use /proc and account for wait, IRQ and steal without double-counting guest time', () => {
  let stat = 'cpu  100 1 10 200 10 1 2 3 20 0\ncpu0 900 9 90 900\n';
  const paths = [];
  const unexpectedReads = [];
  const options = { platform: 'linux', ttlMs: 0, readSensors: null, readLoad: () => [0, 0.25, 0.5],
    readCpus: () => { unexpectedReads.push('cpus'); },
    readVmStat: () => { unexpectedReads.push('vm_stat'); },
    readSysctl: () => { unexpectedReads.push('sysctl'); },
    readText(path) {
      paths.push(path);
      return path === '/proc/stat' ? stat :
        'MemTotal: 1024 kB\nMemAvailable: 768 kB\nSwapTotal: 2097152 kB\nSwapFree: 524288 kB\n';
    },
  };
  const sampler = createHostSysSampler(options);
  assert.equal(sampler.sample(1).cpu_pct, null);
  stat = 'cpu  104 1 11 207 13 2 3 6 23 0\ncpu0 5 6 7 8\n';
  assert.deepEqual(sampler.sample(2), { ts: 2, cpu_pct: 50, mem_pct: 25, mem_used_bytes: 262_144,
    mem_total_bytes: 1_048_576, load_avg: [0, 0.25, 0.5], load1: 0, cores: 1, swap_gb: 1.5 });
  assert.deepEqual(paths, ['/proc/stat', '/proc/meminfo', '/proc/stat', '/proc/meminfo']);
  stat = 'cpu  200 1 20 300\ncpu0 4 1 6 8\ncpu1 5 0 7 9';
  const topologyChange = sampler.sample(3);
  assert.equal(topologyChange.cores, 2);
  assert.equal(topologyChange.cpu_pct, null, 'CPU totals spanning a core-count change are not comparable');
  stat = 'cpu  20 0 4 10';
  assert.equal(sampler.sample(4).cpu_pct, null);
  stat = 'cpu  25 0 4 15';
  assert.equal(sampler.sample(5).cpu_pct, 50);
  const invalid = createHostSysSampler({ ...options, readLoad: () => [0, NaN, 0] });
  assert.equal(invalid.sample(1), null);
  assert.equal(validHostSys(sampler.sample(5)), true);
  assert.deepEqual(unexpectedReads, [], 'Linux must use /proc rather than OS CPU or Darwin readers');
});

test('Darwin pressure and swap degrade independently of each other and resident memory', () => {
  let output = 'kern.memorystatus_vm_pressure_level: 4\nvm.swapusage: total = 4G used = 1.25G free = 2.75G\n';
  let vm = '';
  const sampler = createHostSysSampler({ platform: 'darwin', ttlMs: 0, readSensors: null, readVmStat: () => vm,
    readSysctl: () => { if (output === null) throw new Error('sysctl unavailable'); return output; },
    readCpus: () => [], readLoad: () => [0, 0, 0], readTotalMemory: () => 131_072 });
  assert.deepEqual(sampler.sample(1), { ts: 1, cpu_pct: null, mem_pct: null, load1: 0, cores: undefined,
    load_avg: [0, 0, 0], swap_gb: 1.25, pressure: 'critical' });
  vm = vmStat;
  output = '1\ntotal = 0.00M used = 0.00M free = 0.00M\n';
  assert.equal(sampler.sample(2).pressure, 'normal');
  assert.equal(sampler.sample(2).swap_gb, 0);
  output = '3\ntotal = 8M used = 7X free = 1M\n';
  assert.equal(sampler.sample(3).pressure, undefined);
  assert.equal(sampler.sample(3).swap_gb, undefined);
  output = null;
  assert.equal(sampler.sample(4).mem_pct, 50);
  assert.ok(validHostSys(sampler.sample(4)));
});

test('Darwin async reads share one refresh and sample returns the cache while it waits', async () => {
  let release;
  let gate = new Promise((resolve) => { release = resolve; });
  let vmReads = 0;
  let sysctlReads = 0;
  let failSysctl = false;
  const sampler = createHostSysSampler({ platform: 'darwin', ttlMs: 20, readSensors: null,
    readCpus: () => [], readLoad: () => [0, 0, 0], readTotalMemory: () => 131_072,
    async readVmStat() { vmReads++; await gate; return vmStat; },
    async readSysctl() {
      sysctlReads++;
      await gate;
      if (failSysctl) throw new Error('sysctl unavailable');
      return '2\ntotal = 4096M used = 2048M free = 2048M\n';
    },
  });
  assert.equal(sampler.sample(100), null, 'a sync caller starts I/O without waiting');
  const first = sampler.sampleAsync(100);
  assert.strictEqual(sampler.sampleAsync(101), first);
  assert.deepEqual([vmReads, sysctlReads], [1, 1]);
  release();
  const cached = await first;
  assert.equal(cached.ts, 100);
  assert.equal(cached.mem_pct, 50);
  assert.equal(cached.pressure, 'warn');
  assert.equal(cached.swap_gb, 2);
  assert.strictEqual(await sampler.sampleAsync(119), cached);

  gate = new Promise((resolve) => { release = resolve; });
  failSysctl = true;
  const next = sampler.sampleAsync(120);
  assert.strictEqual(sampler.sample(121), cached);
  assert.deepEqual([vmReads, sysctlReads], [2, 2]);
  release();
  const refreshed = await next;
  assert.equal(refreshed.ts, 120);
  assert.equal(refreshed.mem_pct, 50);
  assert.equal(refreshed.pressure, undefined);
  assert.equal(refreshed.swap_gb, undefined);
});

test('Linux reset aborts the old generation without publishing or releasing the replacement probe', async () => {
  const reads = [];
  const sampler = createHostSysSampler({ platform: 'linux', ttlMs: 0, readSensors: null, readLoad: () => [0, 0, 0],
    readText(path, signal) {
      // Deliberately ignore abort to exercise the generation fence after real settlement.
      return new Promise((resolve) => { reads.push({ path, signal, resolve }); });
    },
  });
  function finish(offset, cpu) {
    assert.deepEqual(reads.slice(offset, offset + 2).map(({ path }) => path), ['/proc/stat', '/proc/meminfo']);
    reads[offset].resolve(`cpu ${cpu}\ncpu0 0 0 0 0\n`);
    reads[offset + 1].resolve('MemTotal: 1024 kB\nMemAvailable: 768 kB\n');
  }
  const stale = sampler.sampleAsync(100);
  sampler.resetBaseline();
  assert.ok(reads[0].signal.aborted && reads[1].signal.aborted);
  const fresh = sampler.sampleAsync(10);
  finish(0, '1 0 0 1');
  assert.equal(await stale, null);
  assert.equal(sampler.sample(20), null);
  assert.strictEqual(sampler.sampleAsync(20), fresh);
  assert.equal(reads.length, 4);
  finish(2, '10 0 0 40');
  const baseline = await fresh;
  assert.equal(baseline.ts, 10);
  assert.equal(baseline.cpu_pct, null);
  assert.equal(baseline.mem_pct, 25);
  assert.strictEqual(sampler.sample(10), baseline);

  const delta = sampler.sampleAsync(20);
  finish(4, '13 0 0 49');
  assert.equal((await delta).cpu_pct, 25);
});

test('slow sensor reads do not hold CPU samples and cannot cross a reset', async () => {
  const probes = [];
  const sampler = createHostSysSampler({ platform: 'linux', ttlMs: 0, readText: () => '', readLoad: () => [0, 0, 0],
    readSensors: (signal) => new Promise((resolve) => probes.push({ signal, resolve })),
  });
  assert.equal((await sampler.sampleAsync(1)).load1, 0);
  probes[0].resolve({ fan_rpm: 0, cpu_temp_c: 47 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sampler.sample(2).fan_rpm, 0);
  assert.equal(sampler.sample(30_000).cpu_temp_c, 47);
  assert.equal(probes.length, 1);
  sampler.sample(30_001);
  assert.equal(probes.length, 2);
  sampler.resetBaseline();
  assert.ok(probes[1].signal.aborted);
  assert.equal(sampler.sample(30_002).cpu_temp_c, undefined);
  assert.equal(probes.length, 2, 'waking immediately does not start a second hardware read');
  probes[1].resolve({ cpu_temp_c: 100 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sampler.sample(30_003).cpu_temp_c, undefined);
  sampler.resetBaseline();
  sampler.sample(60_000);
  assert.equal(probes.length, 2, 'several eco transitions share the same rate limit');
  sampler.sample(60_001);
  sampler.sample(92_000);
  assert.equal(probes.length, 3, 'an unfinished read stays single-flight after its interval');
  probes[2].resolve({ gpu_temp_c: 53 });
  await new Promise(resolve => setImmediate(resolve));
  const next = sampler.sample(92_001);
  assert.equal(next.gpu_temp_c, 53);
  assert.equal(next.cpu_temp_c, undefined);
  assert.equal(next.fan_rpm, undefined);
  probes[3].resolve({});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sampler.sample(92_002).gpu_temp_c, undefined);
});

test('sensor-only reads share the active probe and its observation time without sampling CPU or memory', async () => {
  let now = 100;
  let hostReads = 0;
  const probes = [];
  const sampler = createHostSysSampler({
    platform: 'linux', clock: () => now, ttlMs: 0,
    readLoad: () => { hostReads++; return [1, 0, 0]; },
    readText: (path) => {
      hostReads++;
      return path === '/proc/stat' ? `cpu ${now} 0 0 ${now}\ncpu0 0 0 0 0` : '';
    },
    readSensors: signal => new Promise(resolve => probes.push({ signal, resolve })),
  });
  assert.equal(sampler.sample().cpu_pct, null);
  assert.equal(sampler.sample(++now).cpu_pct, 50);
  sampler.resetBaseline({ keepSensors: true });
  assert.equal(probes[0].signal.aborted, false);
  assert.equal(sampler.sampleSensors(), null);
  probes[0].resolve({ cpu_temp_c: 49.5, fan_rpm: 0 });
  await new Promise(resolve => setImmediate(resolve));
  const expected = { ts: 100, cpu_pct: null, mem_pct: null, cpu_temp_c: 49.5, fan_rpm: 0 };
  assert.deepEqual(sampler.sampleSensors(++now), expected);
  sampler.resetBaseline({ keepSensors: true });
  now = 30_100;
  assert.deepEqual(sampler.sampleSensors(), expected);
  assert.equal(probes.length, 2);
  now = 60_100;
  assert.equal(sampler.sampleSensors(), null, 'a slow refresh does not extend a previous reading');
  assert.equal(hostReads, 6, 'only the two initial system samples read CPU, load and memory');
  assert.equal(sampler.sample(now).cpu_pct, null, 'CPU resumes with a new baseline');
  assert.equal(probes.length, 2, 'system and sensor-only callers share the pending refresh');
  sampler.resetBaseline();
  assert.ok(probes[1].signal.aborted);
  probes[1].resolve({ fan_rpm: 1234 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sampler.sampleSensors(60_101), null);
  probes[2].resolve({});
});
