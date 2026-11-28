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
  const sampler = createHostSysSampler({ platform: 'darwin', clock: () => now, ttlMs: 20,
    readCpus: () => [{ times: { user, nice: 0, sys: 0, idle, irq: 0 } }],
    readVmStat: () => { reads++; return vmStat; }, readTotalMemory: () => 131_072, readLoad: () => [1, 2, 3],
    readText: () => assert.fail('Darwin must not open /proc or any shared file'),
  });
  const first = sampler.sample();
  assert.deepEqual(first, { ts: 100, cpu_pct: null, mem_pct: 50, mem_used_bytes: 65_536,
    mem_total_bytes: 131_072, load_avg: [1, 2, 3] });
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
});

test('Linux reads only /proc; accounts for wait, IRQ and steal without double-counting guest time', () => {
  let stat = 'cpu  100 1 10 200 10 1 2 3 20 0\ncpu0 900 9 90 900\n';
  const paths = [];
  const options = { platform: 'linux', ttlMs: 0, readLoad: () => [0, 0.25, 0.5],
    readCpus: () => assert.fail('Linux must read aggregate /proc/stat'),
    readVmStat: () => assert.fail('Linux must not run vm_stat'),
    readText(path) {
      paths.push(path);
      return path === '/proc/stat' ? stat : 'MemTotal: 1024 kB\nMemAvailable: 768 kB\n';
    },
  };
  const sampler = createHostSysSampler(options);
  assert.equal(sampler.sample(1).cpu_pct, null);
  stat = 'cpu  104 1 11 207 13 2 3 6 23 0\ncpu0 5 6 7 8\n';
  assert.deepEqual(sampler.sample(2), { ts: 2, cpu_pct: 50, mem_pct: 25, mem_used_bytes: 262_144,
    mem_total_bytes: 1_048_576, load_avg: [0, 0.25, 0.5] });
  assert.deepEqual(paths, ['/proc/stat', '/proc/meminfo', '/proc/stat', '/proc/meminfo']);
  stat = 'cpu  20 0 4 10';
  assert.equal(sampler.sample(3).cpu_pct, null);
  stat = 'cpu  25 0 4 15';
  assert.equal(sampler.sample(4).cpu_pct, 50);
  const invalid = createHostSysSampler({ ...options, readLoad: () => [0, NaN, 0] });
  assert.equal(invalid.sample(1), null);
  assert.equal(validHostSys(sampler.sample(4)), true);
});
