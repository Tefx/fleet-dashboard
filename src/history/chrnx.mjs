import { execFile } from 'node:child_process';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

export const units = Object.freeze({
  cpu_pct: '%', mem_pct: '%', load1: null, swap_gb: 'GiB', cpu_temp_c: '°C', gpu_temp_c: '°C', battery_temp_c: '°C',
  fan_rpm: 'RPM', collection_ok: null,
});
export const defaults = { intervalMs: 60_000, warnBytes: 5 * 1024 ** 3 };
export const lastSuccess = '_success';
export const seriesId = (host, metric) => encodeURIComponent(host) + '/' + metric;
export const ns = (ms) => String(BigInt(ms) * 1_000_000n);
export const ms = (nanos) => Number(BigInt(nanos) / 1_000_000n);
export const selector = (ids) => ids.flatMap((id) => ['--series', id]);

export function options(config) {
  const { db, chrnxBin = 'chrnx', intervalMs = defaults.intervalMs, warnBytes = defaults.warnBytes } = config || {};
  if (typeof db !== 'string' || !db.trim()) throw new TypeError('A history database path is required');
  if (typeof chrnxBin !== 'string' || !chrnxBin.trim()) throw new TypeError('Invalid chrnx executable');
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 1000 || intervalMs > 86_400_000) {
    throw new TypeError('History intervalMs must be between 1000 and 86400000');
  }
  if (!Number.isSafeInteger(warnBytes) || warnBytes < 1) throw new TypeError('Invalid history warnBytes');
  return { db, chrnxBin, intervalMs, warnBytes };
}

export function client(config) {
  const { chrnxBin, db } = options(config);
  const limit = 16 * 1024 * 1024;
  return (verb, args = [], input) => new Promise((resolve, reject) => {
    const child = execFile(chrnxBin, [verb, db, ...args, '--max-output-bytes', String(limit)], {
      timeout: 60_000, killSignal: 'SIGKILL', maxBuffer: limit,
    }, (error, stdout, stderr) => {
      if (error) return reject(new Error('chrnx ' + verb + ' failed: ' + (stderr.trim() || error.message)));
      try {
        const result = verb === 'query' ? stdout.trim().split('\n').map((line) => JSON.parse(line)) : JSON.parse(stdout);
        if (result.delivery === 'Truncated') throw new Error('chrnx response exceeded the output limit');
        resolve(result);
      } catch (err) { reject(err); }
    });
    // The executable may fail to start or reject its input before consuming the pipe.
    child.stdin.on('error', () => {});
    child.stdin.end(input === undefined ? undefined : JSON.stringify(input));
  });
}

export async function listSeries(run, prefix = '') {
  const result = [];
  let after;
  do {
    const page = await run('ls', ['--format', 'json', '--page-size', '256',
      ...(prefix ? ['--prefix', prefix] : []), ...(after ? ['--after-hex', after] : [])]);
    result.push(...page.entries);
    after = page.next_cursor_utf8_hex;
  } while (after);
  return result;
}

export async function storageUsage(path, warnBytes) {
  let bytes = 0;
  for (const entry of await readdir(path, { withFileTypes: true })) {
    const target = join(path, entry.name);
    try {
      if (entry.isDirectory()) bytes += (await storageUsage(target, warnBytes)).bytes;
      else if (entry.isFile()) bytes += (await stat(target)).size;
    } catch (error) {
      // The hot writer can checkpoint temporary files during this walk.
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return { bytes, warn_bytes: warnBytes, warning: bytes >= warnBytes };
}
