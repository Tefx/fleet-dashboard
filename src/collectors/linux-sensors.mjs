import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { relativeImports } from '../core/relative-import.mjs';

const load = relativeImports(import.meta.url);
const { projectHostSensors } = await load('../core/host-sys.mjs');

const cpuName = /^(?:cpu\d*(?:[-_ ](?:therm(?:al)?|temp(?:erature)?|package))?|x86_pkg_temp|soc_cpu)$/i;
const gpuName = /^gpu\d*(?:[-_ ](?:therm(?:al)?|temp(?:erature)?|core))?$/i;

function temperatureField(chip, channel, label) {
  if (chip === 'coretemp' || cpuName.test(chip) || cpuName.test(label)) return 'cpu_temp_c';
  // AMD's Tctl can include a fan-control offset. Tdie and Tccd are die temperatures.
  if (['k10temp', 'zenpower'].includes(chip) && /^(?:Tdie|Tccd\d+)$/i.test(label)) return 'cpu_temp_c';
  if (gpuName.test(chip) || gpuName.test(label)) return 'gpu_temp_c';
  if (['amdgpu', 'radeon', 'nouveau', 'i915', 'xe'].includes(chip) &&
      (label === 'edge' || label === 'junction' || (!label && channel === 'temp1'))) return 'gpu_temp_c';
  return null;
}

/** Read standard Linux sysfs class attributes. A missing driver or a device disappearing is normal. */
export async function readLinuxSensors(signal, classRoot = '/sys/class') {
  const readings = {};
  const list = path => signal?.aborted ? [] : readdir(path).catch(() => []);
  const read = async path => {
    if (signal?.aborted) return '';
    try { return (await readFile(path, { encoding: 'utf8', signal })).trim(); }
    catch { return ''; }
  };
  async function measure(field, path, unit) {
    const raw = await read(path);
    if (!/^-?\d+$/.test(raw)) return;
    const value = projectHostSensors({ [field]: Number(raw) / unit })[field];
    if (value !== undefined) readings[field] = Math.max(readings[field] ?? -Infinity, Math.round(value * 10) / 10);
  }

  const hwmon = join(classRoot, 'hwmon');
  for (const name of await list(hwmon)) {
    if (!/^hwmon\d+$/.test(name)) continue;
    const device = join(hwmon, name);
    const [chip, files] = await Promise.all([read(join(device, 'name')), list(device)]);
    const attributes = new Set(files);
    for (const file of files) {
      const channel = /^(temp\d+|fan\d+)_input$/.exec(file)?.[1];
      if (!channel) continue;
      if (attributes.has(channel + '_fault') && await read(join(device, channel + '_fault')) === '1') continue;
      if (attributes.has(channel + '_enable') && await read(join(device, channel + '_enable')) === '0') continue;
      if (channel.startsWith('fan')) {
        await measure('fan_rpm', join(device, file), 1);
      } else {
        const label = channel + '_label';
        const field = temperatureField(chip, channel, attributes.has(label) ? await read(join(device, label)) : '');
        if (field) await measure(field, join(device, file), 1000);
      }
    }
  }

  // Thermal zones often duplicate hwmon. Only named CPU/GPU zones can fill a missing reading.
  const missing = new Set(['cpu_temp_c', 'gpu_temp_c'].filter(key => readings[key] === undefined));
  const thermal = join(classRoot, 'thermal');
  if (missing.size) for (const name of await list(thermal)) {
    if (!/^thermal_zone\d+$/.test(name)) continue;
    const zone = join(thermal, name);
    const field = temperatureField(await read(join(zone, 'type')), '', '');
    if (missing.has(field)) await measure(field, join(zone, 'temp'), 1000);
  }

  const supplies = join(classRoot, 'power_supply');
  for (const name of await list(supplies)) {
    const supply = join(supplies, name);
    if (await read(join(supply, 'type')) === 'Battery' && await read(join(supply, 'scope')) !== 'Device') {
      await measure('battery_temp_c', join(supply, 'temp'), 10);
    }
  }
  return readings;
}
