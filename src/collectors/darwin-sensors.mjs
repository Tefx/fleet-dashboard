import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const probe = fileURLToPath(new URL('./darwin-sensors.rb', import.meta.url));

export async function readDarwinSensors(signal) {
  if (process.platform !== 'darwin' || signal?.aborted) return {};
  try {
    const { stdout } = await exec('/usr/bin/ruby', ['--disable-gems', probe], {
      encoding: 'utf8', env: { PATH: '/usr/bin:/bin' },
      timeout: 1000, killSignal: 'SIGKILL', maxBuffer: 8 * 1024, signal,
    });
    return JSON.parse(stdout);
  } catch {
    return {};
  }
}
