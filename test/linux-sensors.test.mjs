import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { readLinuxSensors } from '../src/collectors/linux-sensors.mjs';

async function fixture(t, files) {
  const root = await mkdtemp(join(tmpdir(), 'fleet-sysfs-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [file, text] of Object.entries(files)) {
    const path = join(root, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text + '\n');
  }
  return root;
}

test('hwmon reports measured temperatures and the fastest fan, and power_supply uses tenths of a degree', async t => {
  const root = await fixture(t, {
    'hwmon/hwmon0/name': 'k10temp',
    'hwmon/hwmon0/temp1_input': '85000', 'hwmon/hwmon0/temp1_label': 'Tctl',
    'hwmon/hwmon0/temp2_input': '54600', 'hwmon/hwmon0/temp2_label': 'Tdie',
    'hwmon/hwmon1/name': 'amdgpu',
    'hwmon/hwmon1/temp1_input': '49000', 'hwmon/hwmon1/temp1_label': 'edge',
    'hwmon/hwmon1/temp2_input': '62000', 'hwmon/hwmon1/temp2_label': 'junction',
    'hwmon/hwmon1/temp3_input': '77000', 'hwmon/hwmon1/temp3_label': 'mem',
    'hwmon/hwmon1/fan1_input': '0', 'hwmon/hwmon1/fan2_input': '1450',
    'hwmon/hwmon2/fan1_input': '-100', 'hwmon/hwmon2/fan2_input': '9999999',
    'hwmon/hwmon2/fan3_max': '5500', 'hwmon/hwmon2/temp1_input': '80000',
    'hwmon/hwmon2/fan4_input': '6700', 'hwmon/hwmon2/fan4_fault': '1',
    'hwmon/hwmon2/fan5_input': '6800', 'hwmon/hwmon2/fan5_enable': '0',
    'thermal/thermal_zone0/type': 'cpu-thermal', 'thermal/thermal_zone0/temp': '79000',
    'power_supply/BAT0/type': 'Battery', 'power_supply/BAT0/temp': '321',
    'power_supply/mouse/type': 'Battery', 'power_supply/mouse/scope': 'Device', 'power_supply/mouse/temp': '390',
  });
  assert.deepEqual(await readLinuxSensors(undefined, root), {
    cpu_temp_c: 54.6, gpu_temp_c: 62, fan_rpm: 1450, battery_temp_c: 32.1,
  });
});

test('named thermal zones fill missing hwmon readings, preserving a stopped fan and omitting unknown inputs', async t => {
  const root = await fixture(t, {
    'hwmon/hwmon0/fan1_input': '0', 'hwmon/hwmon0/temp1_input': '83000',
    'hwmon/hwmon1/name': 'coretemp', 'hwmon/hwmon1/temp1_input': '',
    'thermal/thermal_zone0/type': 'x86_pkg_temp', 'thermal/thermal_zone0/temp': '41200',
    'thermal/thermal_zone1/type': 'cpu-thermal', 'thermal/thermal_zone1/temp': '38500',
    'thermal/thermal_zone2/type': 'acpitz', 'thermal/thermal_zone2/temp': '90000',
    'thermal/thermal_zone3/type': 'gpu-thermal', 'thermal/thermal_zone3/temp': '-14000',
    'power_supply/BAT0/type': 'Battery', 'power_supply/BAT0/temp': 'invalid',
  });
  assert.deepEqual(await readLinuxSensors(undefined, root), { cpu_temp_c: 41.2, gpu_temp_c: -14, fan_rpm: 0 });
  assert.deepEqual(await readLinuxSensors(AbortSignal.abort(), root), {});
  assert.deepEqual(await readLinuxSensors(undefined, join(root, 'missing')), {});
});
