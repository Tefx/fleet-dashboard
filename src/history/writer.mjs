import { access, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { client, lastSuccess, listSeries, ns, options, seriesId, storageUsage, units } from './chrnx.mjs';

const DAY = 86_400_000;
const metricNames = [...Object.keys(units), lastSuccess];
const schema = (metric) => ({ value_type: 'float64', effective: true, policy: 'keep_latest', unit: units[metric] ?? null });

export async function openHistoryWriter(config, hosts) {
  const { db, warnBytes } = options(config);
  const run = client(config);
  await mkdir(dirname(db), { recursive: true, mode: 0o700 });
  try { await access(db); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await run('init');
  }
  const known = new Map((await listSeries(run)).map((entry) => [entry.id, entry]));
  const definitions = [];
  for (const host of hosts) {
    for (const metric of metricNames) {
      const id = seriesId(host, metric);
      const expected = schema(metric);
      const entry = known.get(id);
      if (!entry) definitions.push({ id, schema: expected, metadata: { attributes: { host, metric } } });
      else if (entry.value_type !== expected.value_type || entry.unit !== expected.unit ||
          entry.effective !== true || entry.policy !== 'KeepLatest' || entry.shape !== 'Ordinary' ||
          entry.attributes?.host !== host || entry.attributes?.metric !== metric) {
        throw new Error('Incompatible history series definition for ' + id);
      }
    }
  }
  if (definitions.length) await run('commit', [], { kind: 'register', series: definitions });

  // Rotation seals one fleet-wide time cut. A remote cache or clock may
  // still deliver an older timestamp. Do not let that host reject the batch.
  async function hotStart() {
    const info = await run('info', ['--format', 'json']);
    return info.database_info.partitions.reduce((cut, { bounds }) => {
      const end = BigInt(bounds.end);
      return end > cut ? end : cut;
    }, 0n);
  }
  let hotStartNs = await hotStart();

  // A sidecar records the last successful rotation across service restarts. All
  // history stays in the database and remains readable without this file.
  const statePath = db + '.rotation';
  let rotationDay;
  try {
    rotationDay = Number((await readFile(statePath, 'utf8')).trim());
    if (!Number.isSafeInteger(rotationDay)) throw new Error('Invalid history rotation day');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }

  return {
    async append(samples) {
      const rows = [];
      const series = {};
      const sealed = [];
      for (const { host_id, observed_at_ms, reachable, metrics } of samples) {
        if (!hosts.includes(host_id) || !Number.isSafeInteger(observed_at_ms) || observed_at_ms < 0) {
          throw new TypeError('Invalid history sample identity or timestamp');
        }
        const timestamp = ns(observed_at_ms);
        if (BigInt(timestamp) < hotStartNs) {
          sealed.push(host_id);
          continue;
        }
        const values = { collection_ok: reachable ? 1 : 0 };
        if (reachable) {
          values[lastSuccess] = 1;
          for (const [metric, value] of Object.entries(metrics || {})) {
            if (metric !== 'collection_ok' && Object.hasOwn(units, metric) && Number.isFinite(value)) values[metric] = value;
          }
        }
        for (const [metric, value] of Object.entries(values)) {
          const id = seriesId(host_id, metric);
          series[id] = schema(metric);
          rows.push({ series_id: id, observed_at: timestamp, effective_at: timestamp, quality: 'ok', value: String(value) });
        }
      }
      // One atomic commit covers every host and metric for this tick.
      if (rows.length) await run('commit', [], { kind: 'insert', insert: { rows, series } });
      return { sealed };
    },
    async maintain(now = Date.now()) {
      const day = Math.floor(now / DAY);
      if (rotationDay !== undefined && day <= rotationDay) return;
      if (rotationDay !== undefined) {
        await run('rotate');
        hotStartNs = await hotStart();
      }
      await writeFile(statePath + '.new', String(day) + '\n', { mode: 0o600 });
      await rename(statePath + '.new', statePath);
      rotationDay = day;
    },
    usage: () => storageUsage(db, warnBytes),
  };
}
