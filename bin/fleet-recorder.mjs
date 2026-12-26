#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';
import { parseHostsSpec } from '../src/collectors/rex-collector.mjs';
import { createFleetActivitySampler } from '../src/collectors/fleet-activity-sampler.mjs';
import { createFleetHostSampler } from '../src/collectors/fleet-host-sampler.mjs';
import { options } from '../src/history/chrnx.mjs';
import { openHistoryWriter } from '../src/history/writer.mjs';

async function record() {
  const { values } = parseArgs({ options: { config: { type: 'string' } } });
  if (!values.config) throw new Error('Usage: fleet-recorder --config FILE');
  const config = JSON.parse(await readFile(values.config, 'utf8'));
  const history = options(config.history);
  const hosts = parseHostsSpec(config.hosts);
  const hostIds = hosts.map(({ host_id }) => host_id);
  const sampler = createFleetHostSampler({ hosts, rexBin: config.rexBin });
  const activitySampler = createFleetActivitySampler({ hosts, rexBin: config.rexBin });
  const writer = await openHistoryWriter(history, hostIds);
  const shutdown = new AbortController();
  const stop = () => shutdown.abort();
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  let next = performance.now();
  let nextUsageCheck = 0;
  while (!shutdown.signal.aborted) {
    try {
      const ts_ms = Date.now();
      const [samples, observations] = await Promise.all([
        Promise.all(hostIds.map(id => sampler.sample(id))),
        Promise.all(hostIds.map(id => activitySampler.sample(id))),
      ]);
      const { sealed } = await writer.append(samples, { ts_ms, observations });
      if (sealed.length) console.warn('Received timestamps inside sealed history for ' + sealed.join(', '));
      await writer.maintain();
      if (next >= nextUsageCheck) {
        const { bytes, warn_bytes, warning } = await writer.usage();
        if (warning) console.warn('History storage uses ' + bytes + ' bytes (warning threshold ' + warn_bytes + ')');
        nextUsageCheck = next + 3_600_000;
      }
    } catch (error) {
      console.error('Recorder tick failed:', error.message);
    }
    // Sleep through missed slots without generating synthetic observations.
    next += (Math.floor(Math.max(0, performance.now() - next) / history.intervalMs) + 1) * history.intervalMs;
    try { await sleep(Math.max(0, next - performance.now()), undefined, { signal: shutdown.signal }); }
    catch (error) { if (!shutdown.signal.aborted) throw error; }
  }
}

record().catch((error) => { console.error(error.message); process.exitCode = 1; });
