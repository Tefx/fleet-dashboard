import { client, lastSuccess, listSeries, ms, ns, options, selector, seriesId, storageUsage, units } from './chrnx.mjs';

const maxMs = 9_223_372_036_854; // chrnx uses signed 64-bit UTC nanoseconds.
const fieldsByView = {
  catalog: [], summary: ['start_ms', 'end_ms'], buckets: ['start_ms', 'end_ms', 'step_ms'],
  samples: ['start_ms', 'end_ms', 'limit', 'cursor'], at: ['at_ms', 'max_age_ms'],
};
const meta = (metric) => ({ metric, unit: units[metric] });
const cuts = (start, end) => ['--start', ns(start), '--end', ns(end)];
const fromRow = (row) => row ? ms(row.observed_at) : null;

function integer(value, label, min = 0, max = maxMs) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new TypeError('Invalid ' + label);
  return value;
}

function validate(args) {
  const view = args.view ?? 'catalog';
  if (!Object.hasOwn(fieldsByView, view)) throw new TypeError('Unknown history view');
  const allowed = ['view', 'host', ...fieldsByView[view]];
  if (view !== 'catalog') allowed.push('metrics');
  for (const key of Object.keys(args)) if (!allowed.includes(key)) throw new TypeError(key + ' is unavailable with ' + view);
  if (view !== 'catalog' || args.host !== undefined) {
    if (typeof args.host !== 'string' || !args.host || args.host.length > 256) throw new TypeError('Invalid history host');
  }
  if (view === 'catalog') return { view, host: args.host };
  const metrics = args.metrics ?? Object.keys(units).filter((metric) => metric !== 'collection_ok');
  if (!Array.isArray(metrics) || !metrics.length || new Set(metrics).size !== metrics.length ||
      metrics.some((metric) => typeof metric !== 'string' || !Object.hasOwn(units, metric))) {
    throw new TypeError('Expected a nonempty list of distinct catalog metrics');
  }
  if (view === 'at') {
    return { ...args, view, metrics, at_ms: integer(args.at_ms, 'at_ms'), max_age_ms: integer(args.max_age_ms ?? 0, 'max_age_ms') };
  }
  const start = integer(args.start_ms, 'start_ms');
  const end = integer(args.end_ms, 'end_ms', start + 1);
  if (view === 'buckets') {
    const step = integer(args.step_ms, 'step_ms', 1);
    if (Math.ceil((end - start) / step) > 720) throw new TypeError('Maximum 720 buckets per metric');
  }
  if (view === 'samples') integer(args.limit ?? 100, 'limit', 1, 1000);
  return { ...args, metrics, view };
}

async function lookup(run, ids, time, relation) {
  if (!ids.length) return new Map();
  const data = await run('lookup', [...selector(ids), '--at', time, '--relation', relation, '--format', 'json']);
  const result = new Map();
  for (const item of data.series) {
    if (!['Found', 'Empty'].includes(item.status)) throw new Error('Incomplete chrnx lookup: ' + item.status);
    result.set(item.resolved, item.rows[0]);
  }
  return result;
}

async function catalog(run, entries, config) {
  const ids = entries.map(({ id }) => id);
  const [first, latest, storage] = await Promise.all([
    lookup(run, ids, '-1', 'after'), lookup(run, ids, '9223372036854775807', 'asof'),
    storageUsage(config.db, config.warnBytes),
  ]);
  const hosts = new Map();
  for (const entry of entries) {
    const { host, metric } = entry.attributes;
    if (!hosts.has(host)) hosts.set(host, { host, first_attempt_ms: null, last_attempt_ms: null, last_success_ms: null, metrics: [] });
    const item = hosts.get(host);
    const first_ms = fromRow(first.get(entry.id));
    const last_ms = fromRow(latest.get(entry.id));
    if (metric === lastSuccess) item.last_success_ms = last_ms;
    else {
      item.metrics.push({ ...meta(metric), first_ms, last_ms });
      if (metric === 'collection_ok') {
        item.first_attempt_ms = first_ms;
        item.last_attempt_ms = last_ms;
      }
    }
  }
  return { view: 'catalog', interval_ms: config.intervalMs, storage, hosts: [...hosts.values()] };
}

async function pointInTime(run, { host, metrics, at_ms, max_age_ms }) {
  const rows = await lookup(run, metrics.map((metric) => seriesId(host, metric)), ns(at_ms), max_age_ms ? 'asof' : 'at');
  const series = metrics.map((metric) => {
    const row = rows.get(seriesId(host, metric));
    if (!row || at_ms - fromRow(row) > max_age_ms) return { ...meta(metric), value: null, sampled_at_ms: null, age_ms: null };
    return { ...meta(metric), value: Number(row.value), sampled_at_ms: fromRow(row), age_ms: at_ms - fromRow(row) };
  });
  return { view: 'at', host, at_ms, max_age_ms, series };
}

function statistics({ count, min, max, mean }) {
  return { count: Number(count), min: min ? Number(min.value) : null, max: max ? Number(max.value) : null,
    mean, min_at_ms: fromRow(min), max_at_ms: fromRow(max) };
}

async function aggregate(run, { view, host, metrics, start_ms, end_ms, step_ms }, interval_ms) {
  const names = [...new Set([...metrics, 'collection_ok'])];
  const bucketArgs = step_ms ? ['--step', ns(step_ms), '--origin', ns(start_ms)] : [];
  const reduced = await run('reduce', [...selector(names.map((metric) => seriesId(host, metric))), ...cuts(start_ms, end_ms),
    '--ops', 'count,min,max,mean,sum,max_gap', ...bucketArgs, '--format', 'json']);
  if (reduced.report?.status !== 'Complete') throw new Error('Incomplete chrnx reduction');
  const grouped = new Map(names.map((metric) => [seriesId(host, metric), []]));
  for (const row of reduced.results) grouped.get(row.series_id).push(row);
  const markers = grouped.get(seriesId(host, 'collection_ok'));
  const collection = markers.map(({ answers, start, end }) => ({
    start_ms: ms(start), end_ms: ms(end), attempts: Number(answers.count), successes: Number(answers.sum ?? 0),
    max_gap_ms: answers.max_gap === null ? null : ms(answers.max_gap),
  }));
  const series = metrics.map((metric) => {
    const stats = grouped.get(seriesId(host, metric)).map((row) => ({
      start_ms: ms(row.start), end_ms: ms(row.end), ...statistics(row.answers),
    }));
    return step_ms ? { ...meta(metric), buckets: stats } : { ...meta(metric), ...stats[0] };
  });
  return { view, host, start_ms, end_ms, interval_ms, ...(step_ms ? { step_ms } : {}),
    collection: step_ms ? collection : collection[0], series };
}

function cursorStart(args) {
  if (args.cursor === undefined) return args.start_ms;
  try {
    if (typeof args.cursor !== 'string' || args.cursor.length > 4096) throw new Error();
    const [key, start] = JSON.parse(Buffer.from(args.cursor, 'base64url').toString());
    if (key !== cursorKey(args)) throw new Error();
    return integer(start, 'cursor', args.start_ms + 1, args.end_ms - 1);
  } catch { throw new TypeError('Invalid cursor for this samples query'); }
}

function cursorKey({ host, metrics, start_ms, end_ms }) {
  return JSON.stringify([host, [...metrics].sort(), start_ms, end_ms]);
}

async function samples(run, args) {
  const { host, metrics, start_ms, end_ms, limit = 100 } = args;
  const start = cursorStart(args);
  // The attempt marker and all sensors for a timestamp share one atomic write.
  // Find the time boundary on that single series before querying multiple series
  // (chrnx orders raw records by series first). Pages survive new commits.
  const attempts = await run('query', [...selector([seriesId(host, 'collection_ok')]), ...cuts(start, end_ms),
    '--head', String(limit + 1)]);
  const report = attempts.pop();
  if (!report.complete && !(report.delivery === 'StoppedEarly' && attempts.length === limit + 1)) {
    throw new Error('Incomplete chrnx sample page');
  }
  const more = attempts.length > limit;
  if (more) attempts.pop();
  const byTime = new Map(attempts.map((row) => {
    const ts_ms = fromRow(row);
    return [ts_ms, { ts_ms, collection_ok: Number(row.value) === 1, values: {} }];
  }));
  const last = fromRow(attempts.at(-1));
  if (last !== null) {
    const rows = await run('query', [...selector(metrics.map((metric) => seriesId(host, metric))), ...cuts(start, last + 1)]);
    if (!rows.pop().complete) throw new Error('Incomplete chrnx metric samples');
    for (const row of rows) {
      const metric = row.series_id.split('/').pop();
      const sample = byTime.get(fromRow(row));
      if (sample) sample.values[metric] = Number(row.value);
    }
  }
  const next_cursor = more ? Buffer.from(JSON.stringify([cursorKey(args), last + 1])).toString('base64url') : null;
  return { view: 'samples', host, start_ms, end_ms, samples: [...byTime.values()], next_cursor };
}

export function createHistoryReader(config) {
  config = options(config);
  const run = client(config);
  return async (input = {}) => {
    const args = validate(input);
    const prefix = args.host ? seriesId(args.host, '') : '';
    const entries = (await listSeries(run, prefix)).filter(({ id, attributes }) =>
      typeof attributes?.host === 'string' && id === seriesId(attributes.host, attributes.metric) &&
      (Object.hasOwn(units, attributes.metric) || attributes.metric === lastSuccess));
    if (args.host && !entries.length) throw new RangeError('Unknown history host');
    if (args.view === 'catalog') return catalog(run, entries, config);
    if (args.view === 'at') return pointInTime(run, args);
    if (args.view === 'samples') return samples(run, args);
    return aggregate(run, args, config.intervalMs);
  };
}
