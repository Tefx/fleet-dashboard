// The archive registers every supported metric, including sensors without readings.
export const HOST_METRICS = [
  'cpu_temp_c', 'gpu_temp_c', 'battery_temp_c', 'fan_rpm', 'cpu_pct', 'load1', 'mem_pct', 'swap_gb',
];
export const ACTIVITY_METRICS = ['agents_online', 'agents_working'];

function available(supported, catalog) {
  if (!catalog) return supported;
  const names = new Set(catalog.map(item => typeof item === 'string' ? item : item.metric));
  return supported.filter(metric => names.has(metric));
}

async function queryDomain(metrics, read) {
  if (!metrics.length) return null;
  try {
    return await read(metrics.join(','));
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    return { error: error?.message || 'History unavailable.' };
  }
}

// Limit each domain to one batch per view. A failed source leaves the other available.
async function readDomains({ host, sensorMetrics, activityMetrics }, read) {
  const scope = host ? { host } : {};
  const [sensors, activity] = await Promise.all([
    queryDomain(host ? available(HOST_METRICS, sensorMetrics) : [], metrics => read({ ...scope, metrics })),
    queryDomain(available(ACTIVITY_METRICS, activityMetrics), metrics => read({ ...scope, domain: 'activity', metrics })),
  ]);
  return { sensors, activity };
}

export function readTrendsSummary(request, options) {
  return readDomains(options, scope => request({
    ...scope, view: 'summary', start_ms: options.start, end_ms: options.end,
  }));
}

export async function readTrendsWindow(request, options) {
  const { host = '', start, end, interval = 60000 } = options;
  const span = end - start;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || span <= 0)
    throw new RangeError('Choose a valid time window.');
  const cadence = Number.isSafeInteger(interval) && interval > 0 ? interval : 60000;
  const step = Math.ceil(span / (144 * cadence)) * cadence;
  const { sensors, activity } = await readDomains(options, async scope => {
    const args = { ...scope, start_ms: start, end_ms: end };
    const [summary, trend] = await Promise.all([
      request({ ...args, view: 'summary' }),
      request({ ...args, view: 'buckets', step_ms: step }),
    ]);
    return { summary, trend };
  });

  const buckets = Array.from({ length: Math.ceil(span / step) }, (_, index) => ({
    start_ms: start + index * step, end_ms: Math.min(end, start + (index + 1) * step),
    metrics: {}, collection: {}, activity_time: null,
  }));
  const byStart = new Map(buckets.map(bucket => [bucket.start_ms, bucket]));
  // Missing reducer rows represent empty buckets, even when later buckets have samples.
  for (const [domain, data] of [['host', sensors], ['activity', activity]]) {
    if (!data?.trend) continue;
    for (const series of data.trend.series) {
      for (const row of series.buckets) {
        const bucket = byStart.get(row.start_ms);
        if (bucket && row.count > 0) bucket.metrics[series.metric] = row;
      }
    }
    for (const row of data.trend.collection || []) {
      const bucket = byStart.get(row.start_ms);
      if (bucket) bucket.collection[domain] = row;
    }
  }
  for (const row of activity?.trend?.activity_time || []) {
    const bucket = byStart.get(row.start_ms);
    if (bucket) bucket.activity_time = row;
  }
  const temp = sensors?.summary?.series.find(row => row.metric === 'cpu_temp_c');
  const peakTime = temp?.count > 0 && Number.isSafeInteger(temp.max_at_ms) ? temp.max_at_ms : null;
  return { host, start, end, step, sensors, activity, buckets, peakTime };
}

export async function readTrendsMinute(request, options) {
  const { time, anchor } = options;
  if (!Number.isSafeInteger(time) || time < 0) throw new RangeError('Choose a valid observation time.');
  const start = Math.floor(time / 60000) * 60000;
  const end = start + 60000;
  const data = await readDomains(options, async scope => {
    const { samples, next_cursor } = await request({ ...scope, view: 'samples',
      start_ms: start, end_ms: end, limit: 1000 });
    if (next_cursor) throw new Error('Incomplete minute of observations.');
    let closest = null, distance = Infinity;
    for (const sample of samples) {
      if (!Number.isSafeInteger(sample.ts_ms) || sample.ts_ms < start || sample.ts_ms >= end) continue;
      const delta = Math.abs(sample.ts_ms - time);
      if (anchor === (scope.domain || 'host') && delta !== 0) continue;
      if (delta < distance || (delta === distance && sample.ts_ms < closest.ts_ms)) {
        closest = sample;
        distance = delta;
      }
    }
    if (!closest) return null;
    // Retain the timestamp of a failed attempt. It supersedes any nearby good reading.
    const ok = closest.collection_ok === true;
    const values = {};
    if (ok) {
      for (const metric of scope.metrics.split(',')) {
        const value = closest.values?.[metric];
        if (Number.isFinite(value)) values[metric] = value;
      }
    }
    return { ts_ms: closest.ts_ms, collection_ok: ok, values };
  });
  return { time, ...data };
}
