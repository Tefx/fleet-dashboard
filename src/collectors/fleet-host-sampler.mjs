import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { computeCpuPercent, projectHostSensors, validHostSys } from '../core/host-sys.mjs';
import { captureHostReading } from './host-sys.mjs';

const exec = promisify(execFile);

async function readAction(endpoint, rexBin) {
  const env = { ...process.env };
  for (const key of ['REX_SESSION', 'REX_WINDOW', 'REX_BLOCK', 'REX_CLIENT', 'REX_SERVER']) delete env[key];
  const { stdout } = await exec(rexBin, [
    '--autostart=false', '-S', endpoint, '--timeout', '5s', 'api', 'call', 'client.action', '{"action":"fleet_host_sample"}',
  ], { env, timeout: 6_000, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 });
  return JSON.parse(stdout).result;
}

/** The host action caches raw counters. Each consumer owns its CPU interval. */
export function createReadingProjection() {
  let previous;
  let lastSys;
  return function project(raw, now = Date.now()) {
    // Lua tables cannot always retain JSON null fields across Rex versions.
    const sys = raw?.sys && { ...raw.sys, cpu_pct: null, mem_pct: raw.sys.mem_pct ?? null };
    if (!validHostSys(sys) || sys.ts > now + 15_000 || now - sys.ts > 45_000) return null;
    if (lastSys?.ts === sys.ts) return lastSys;
    const comparable = lastSys && sys.ts > lastSys.ts && sys.ts - lastSys.ts <= 180_000 &&
      previous?.cores === raw.cpu?.cores && previous?.cores > 0;
    lastSys = { ...sys, cpu_pct: comparable ? computeCpuPercent(previous.times, raw.cpu?.times) : null };
    previous = raw.cpu;
    return lastSys;
  };
}

export function createFleetHostSampler({ hosts, rexBin = 'rex', localRead = captureHostReading,
  remoteRead = readAction, clock = Date.now }) {
  const entries = new Map(hosts.map(({ host_id, endpoint }) => [host_id, { endpoint, project: createReadingProjection() }]));
  return {
    async sample(hostId) {
      const entry = entries.get(hostId);
      if (!entry) throw new Error('Unknown telemetry host: ' + hostId);
      try {
        const raw = entry.endpoint === 'local' ? await localRead() : await remoteRead(entry.endpoint, rexBin);
        const sys = entry.project(raw, clock());
        if (!sys) throw new Error('Invalid host observation');
        const metrics = projectHostSensors(sys);
        for (const key of ['cpu_pct', 'mem_pct', 'load1', 'swap_gb']) {
          if (Number.isFinite(sys[key])) metrics[key] = sys[key];
        }
        return { host_id: hostId, observed_at_ms: sys.ts, reachable: true, status: 'ok', metrics };
      } catch {
        return { host_id: hostId, observed_at_ms: clock(), reachable: false, status: 'unavailable', metrics: {} };
      }
    },
  };
}
