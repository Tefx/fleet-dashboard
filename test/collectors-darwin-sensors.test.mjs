import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readDarwinSensors } from '../src/collectors/darwin-sensors.mjs';

test('An aborted macOS sensor probe omits measurements', async () => {
  assert.deepEqual(await readDarwinSensors(AbortSignal.abort()), {});
});

test('Mac sensors prefer the CPU die and only report measured fan speeds', { skip: process.platform !== 'darwin' }, (t) => {
  const probe = fileURLToPath(new URL('../src/collectors/darwin-sensors.rb', import.meta.url));
  const samples = [
    {},
    { FNum: 0, F0Ac: 0 },
    { TCMb: 48.63, Tp01: 50, Tg0G: 39, Tg0L: 42.5, TB0T: 31, FNum: 2, F0Ac: 0, F1Ac: 0 },
    { TCMb: 0, Tp01: 51, Tp05: 48, FNum: 2, F0Ac: 1450, F1Ac: 1625, F0Tg: 3000 },
    { FNum: 1, F0Ac: -1, F0Mx: 6000, TB0T: 999 },
  ];
  const { error, status, stdout, stderr } = spawnSync('/usr/bin/ruby',
    ['--disable-gems', '-r', probe, '-e', 'puts JSON.generate(JSON.parse(STDIN.read).map { |sample| AppleSMC.sensors(sample.method(:[])) })'],
    { input: JSON.stringify(samples), encoding: 'utf8' });
  if (error?.code === 'ENOENT') return t.skip('System Ruby is unavailable');
  assert.ifError(error);
  assert.equal(status, 0, stderr);
  assert.deepEqual(JSON.parse(stdout), [
    {},
    {},
    { cpu_temp_c: 48.6, gpu_temp_c: 42.5, battery_temp_c: 31, fan_rpm: 0 },
    { cpu_temp_c: 51, fan_rpm: 1625 },
    {},
  ]);
});
