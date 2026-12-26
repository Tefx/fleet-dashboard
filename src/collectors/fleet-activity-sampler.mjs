import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const runFile = promisify(execFile);

export function createFleetActivitySampler({ hosts, rexBin = 'rex', clock = Date.now, run = runFile }) {
  const endpoints = new Map(hosts.map(({ host_id, endpoint }) => [host_id, endpoint]));
  const env = { ...process.env };
  for (const key of ['REX_SESSION', 'REX_WINDOW', 'REX_BLOCK', 'REX_CLIENT', 'REX_SERVER']) delete env[key];

  return {
    async sample(host_id) {
      if (!endpoints.has(host_id)) throw new Error('Unknown activity host: ' + host_id);
      const endpoint = endpoints.get(host_id);
      const args = ['--autostart=false', ...(endpoint === 'local' ? [] : ['-S', endpoint]), '--timeout', '6s',
        'api', 'call', 'client.action', '{"action":"fleet_agent_activity"}'];
      try {
        const { stdout } = await run(rexBin, args, { env, timeout: 7_000, killSignal: 'SIGKILL', maxBuffer: 4096 });
        const { online, working } = JSON.parse(stdout).result;
        if (!Number.isSafeInteger(online) || !Number.isSafeInteger(working) || working < 0 || online < working) {
          throw new Error('Invalid Fleet activity counts');
        }
        return { host_id, observed_at_ms: clock(), complete: true, online, working };
      } catch {
        return { host_id, observed_at_ms: clock(), complete: false };
      }
    },
  };
}
