import assert from 'node:assert/strict';
import test from 'node:test';
import { createFleetHostSampler } from '../src/collectors/fleet-host-sampler.mjs';

test('host-only polls retain the source timestamp and CPU interval, including zero RPM', async () => {
  let now = 1_000_000;
  const reading = (user, idle) => ({
    sys: { ts: now, mem_pct: 10, cpu_temp_c: 40, fan_rpm: 0 },
    cpu: { cores: 2, times: { user, nice: 0, sys: 0, idle, irq: 0 } },
  });
  let raw = reading(100, 100);
  const sampler = createFleetHostSampler({
    hosts: [{ host_id: 'laptop', endpoint: 'paired' }, { host_id: 'server', endpoint: 'local' }],
    remoteRead: async () => raw, localRead: async () => { throw new Error(); }, clock: () => now,
  });
  const first = await sampler.sample('laptop');
  assert.deepEqual(first.metrics, { mem_pct: 10, cpu_temp_c: 40, fan_rpm: 0 });
  now += 30_000;
  raw = reading(110, 130);
  const second = await sampler.sample('laptop');
  assert.equal(second.metrics.cpu_pct, 25);
  now += 10_000;
  assert.deepEqual(await sampler.sample('laptop'), second);
  now += 45_000;
  assert.equal((await sampler.sample('laptop')).status, 'unavailable');
  assert.deepEqual((await sampler.sample('server')).metrics, {});
});
