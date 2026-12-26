const DAY_MS = 86400000;
const THERMALS = ['cpu_temp_c', 'fan_rpm', 'gpu_temp_c', 'battery_temp_c'];
const ACTIVITY = ['agents_online', 'agents_working'];
const labels = {
  cpu_temp_c: 'CPU temperature', fan_rpm: 'Fastest fan', gpu_temp_c: 'GPU temperature',
  battery_temp_c: 'Battery temperature', cpu_pct: 'CPU usage', mem_pct: 'Memory usage',
  agents_online: 'Online agents', agents_working: 'Working agents',
  collection_ok: 'Collection success', load1: 'Load average (1 min)', swap_gb: 'Swap used',
};
const metricLabel = metric => labels[metric] || metric.replace(/_/g, ' ');
const reading = (value, unit) => Number.isFinite(value)
  ? String(Number(value.toFixed(2))) + (unit ? ' ' + unit : '') : '—';
const utc = ms => new Date(ms).toISOString().replace('T', ' ').replace('Z', ' UTC');

async function requestHistory(query, args, signal) {
  const params = new URLSearchParams(query);
  for (const [key, value] of Object.entries(args)) params.set(key, value);
  const response = await fetch('/api/host-history?' + params, { signal, cache: 'no-store' });
  if (!response.ok) throw new Error('History request failed (' + response.status + ').');
  return response.json();
}

async function readWindow(request, scope, metrics, start, end, step) {
  const args = { ...scope, metrics: metrics.join(','), start_ms: start, end_ms: end };
  const [summary, trend] = await Promise.all([
    request({ ...args, view: 'summary' }),
    request({ ...args, view: 'buckets', step_ms: step }),
  ]);
  return { summary, trend };
}

// Sensor and activity observations have independent timestamps. Fan RPM must
// match the thermal sample. Activity uses the closest attempt in its UTC minute.
export async function readPeakReadings(request, host, peakTime) {
  const minute = Math.floor(peakTime / 60000) * 60000;
  async function fanAtPeak() {
    const { series } = await request({ view: 'at', host, metrics: 'fan_rpm', at_ms: peakTime, max_age_ms: 0 });
    const fan = series.find(row => row.metric === 'fan_rpm');
    return fan?.sampled_at_ms === peakTime && Number.isFinite(fan.value) ? fan.value : null;
  }
  async function activityInMinute() {
    const args = { domain: 'activity', view: 'samples', host, metrics: ACTIVITY.join(','),
      start_ms: minute, end_ms: minute + 60000, limit: 1000 };
    const { samples, next_cursor } = await request(args);
    if (next_cursor) throw new Error('Incomplete minute of activity');
    let closest;
    for (const sample of samples) {
      if (!Number.isSafeInteger(sample.ts_ms) || sample.ts_ms < args.start_ms || sample.ts_ms >= args.end_ms) continue;
      const distance = Math.abs(sample.ts_ms - peakTime);
      if (!closest || distance < Math.abs(closest.ts_ms - peakTime) ||
        (distance === Math.abs(closest.ts_ms - peakTime) && sample.ts_ms < closest.ts_ms)) closest = sample;
    }
    if (!closest) return null;
    const values = closest.collection_ok ? closest.values || {} : {};
    return { ts_ms: closest.ts_ms, online: values.agents_online, working: values.agents_working };
  }
  const [fan, activity] = await Promise.allSettled([fanAtPeak(), activityInMinute()]);
  return { fan: fan.value, fanFailed: fan.status === 'rejected', activity: activity.value, activityFailed: activity.status === 'rejected' };
}

export function trendsWindowLink(initial, query, domain, host, metric, start, end) {
  const params = new URLSearchParams(initial);
  for (const key of ['history', 'host', 'metric', 'domain']) params.delete(key);
  const token = new URLSearchParams(query).get('token');
  if (token !== null) params.set('token', token);
  params.set('view', 'trends');
  if (domain !== 'combined') params.set('domain', domain);
  if (host) params.set('host', host);
  if (host && domain !== 'activity' && metric) params.set('metric', metric);
  params.set('start_ms', start);
  params.set('end_ms', end);
  return '/?' + params;
}

function metricCard(ui, row, buckets, start, end, coverage, peak) {
  const { el, div, sp } = ui;
  const card = el('section', 'history-card');
  card.dataset.metric = row.metric;
  const heading = el('h3', 'subhead', metricLabel(row.metric));
  card.append(div('line gap', heading, sp('small muted', (row.count || 0) + (row.count === 1 ? ' sample' : ' samples'))));
  if (!row.count) {
    card.append(sp('small muted', 'No readings in this window.'));
    return card;
  }
  card.append(div('history-stats', ['min', 'mean', 'max'].map((key, i) =>
    div('stack', sp('small muted', ['Minimum', 'Average', 'Maximum'][i]),
      el('strong', 'mono', reading(row[key], row.unit))))));
  const observed = buckets.filter(bucket => bucket.count > 0);
  if (!observed.length) return card;

  const chart = div('history-plot');
  chart.setAttribute('role', 'img');
  chart.setAttribute('aria-label', metricLabel(row.metric) + ' minimum, maximum and average by time bucket');
  const span = row.max - row.min;
  const y = value => span > 0 ? 6 + (row.max - value) * 88 / span : 50;
  for (const bucket of observed) {
    const lo = Math.max(start, bucket.start_ms), hi = Math.min(end, bucket.end_ms);
    const partial = coverage.get(bucket.start_ms)?.unknown_ms > 0;
    const col = div(partial ? 'history-column history-partial' : 'history-column');
    col.style.left = (lo - start) * 100 / (end - start) + '%';
    col.style.width = (hi - lo) * 100 / (end - start) + '%';
    const range = sp('history-span'), mean = sp('history-mean');
    range.style.top = y(bucket.max) + '%';
    range.style.height = y(bucket.min) - y(bucket.max) + '%';
    mean.style.top = y(bucket.mean) + '%';
    col.title = utc(lo) + ' – ' + utc(hi) + '\nMin ' + reading(bucket.min, row.unit) +
      ' · Avg ' + reading(bucket.mean, row.unit) + ' · Max ' + reading(bucket.max, row.unit) +
      (partial ? ' · Partial coverage' : '');
    col.append(range, mean);
    chart.append(col);
  }
  if (peak) {
    const marker = sp('history-peak-marker');
    marker.style.left = (peak.time - start) * 100 / (end - start) + '%';
    marker.title = 'CPU peak · ' + utc(peak.time);
    chart.append(marker);
  }
  const table = el('details', 'history-readings', el('summary', '', 'Bucket readings'));
  table.ontoggle = () => {
    if (!table.open || table.childElementCount > 1) return;
    const head = el('tr', '', ['Start (UTC)', 'Min', 'Avg', 'Max', 'Samples'].map(text => el('th', '', text)));
    const rows = observed.map(b => el('tr', '',
      el('td', '', utc(Math.max(start, b.start_ms)).slice(0, -4)),
      [b.min, b.mean, b.max].map(value => el('td', '', reading(value, row.unit))), el('td', '', b.count)));
    const grid = el('table', '', el('thead', '', head), el('tbody', '', rows));
    grid.setAttribute('aria-label', metricLabel(row.metric) + ' readings by time bucket');
    table.append(div('history-table-wrap', grid));
  };
  const tick = time => utc(time).slice(5, 16);
  const axis = div('history-axis small muted mono', sp('', tick(start)), sp('', tick(end) + ' UTC'));
  card.append(chart, axis, table);
  if (row.metric === 'cpu_temp_c' && peak) {
    card.append(ui.b('link small', () => { peak.node.focus(); peak.node.scrollIntoView({ block: 'nearest' }); }, 'Inspect peak readings'));
  }
  return card;
}

function formatDuration(ms) {
  if (!Number.isFinite(ms)) return '—';
  if (ms === 0) return '0 min';
  if (ms < 60000) return reading(ms / 1000, 's');
  if (ms < 3600000) return reading(ms / 60000, 'min');
  return reading(ms / 3600000, 'h');
}

function workTime(ui, time) {
  if (!time) return null;
  const { div, sp, el } = ui;
  const fields = [
    ['Time with anyone working', time.active_wall_ms_est], ['Cumulative agent time', time.active_agent_ms_est],
    ['Observed time', time.covered_ms], ['Unknown time', time.unknown_ms],
  ];
  return div('history-card', el('h3', 'subhead', 'Work time estimate'),
    div('history-stats history-work-time', fields.map(([label, value]) =>
      div('stack', sp('small muted', label), el('strong', 'mono', formatDuration(value))))));
}

export function mountTrends(root, ui, query, initial = new URLSearchParams(location.search), onWindow) {
  const { el, sp, b, div, fill } = ui;
  const option = (value, text) => {
    const item = el('option', '', text);
    item.value = value;
    return item;
  };
  const domain = el('select', '', option('combined', 'Sensors and agents'), option('activity', 'Agent activity'), option('host', 'Machine sensors'));
  const initialDomain = initial.get('domain');
  if (initialDomain === 'host' || initialDomain === 'activity') domain.value = initialDomain;
  else if (initial.get('view') === 'hosts' && initial.get('history') === '1') domain.value = 'host';
  const host = el('select'), metric = el('select');
  const period = el('select', '', [['1', '24 hours'], ['7', '7 days'], ['30', '30 days'], ['custom', 'Custom']]
    .map(([value, text]) => option(value, text)));
  const dateInput = () => {
    const input = el('input');
    input.type = 'datetime-local';
    input.step = '0.001';
    return input;
  };
  const startInput = dateInput(), endInput = dateInput();
  function field(name, input, id) {
    input.id = 'history-' + id;
    const label = el('label', 'small muted', name);
    label.htmlFor = input.id;
    return div('history-field', label, input);
  }
  const custom = div('history-controls', field('From (UTC)', startInput, 'start'), field('Until (UTC)', endInput, 'end'));
  const apply = el('button', 'history-apply', 'Update');
  apply.type = 'submit';
  const metricField = field('Metric', metric, 'metric');
  const form = el('form', 'history-form', div('history-controls', field('Data', domain, 'domain'),
    field('Host', host, 'host'), metricField, field('Window', period, 'window')), custom, apply);
  const notice = div('small muted');
  notice.setAttribute('role', 'status');
  const output = div('history-output');
  const storage = div('small amber');
  fill(root, form, notice, storage, output);
  let windowEnd = Date.now();
  let catalog, requestController, catalogController;
  const initialRange = ['start_ms', 'end_ms'].map(key => initial.has(key) ? Number(initial.get(key)) : NaN);
  const validRange = (start, end) => Number.isSafeInteger(start) && Number.isSafeInteger(end) &&
    start >= 0 && end > start && end <= 8640000000000000;
  const hasRange = validRange(initialRange[0], initialRange[1]);
  if (hasRange) period.value = 'custom';
  custom.hidden = !hasRange;

  function cancel() {
    if (requestController) requestController.abort();
    output.textContent = '';
    notice.textContent = '';
  }
  function setDates(start, end) {
    startInput.value = new Date(start).toISOString().slice(0, -1);
    endInput.value = new Date(end).toISOString().slice(0, -1);
  }
  if (hasRange) setDates(initialRange[0], initialRange[1]);

  const sensorMetrics = () => catalog.sensors?.hosts.find(item => item.host === host.value)?.metrics || [];
  function setMetrics(selected) {
    metricField.hidden = domain.value === 'activity' || !host.value;
    const metrics = sensorMetrics().filter(item => !THERMALS.includes(item.metric));
    fill(metric, option('thermal', 'Temperatures and fans'), ...metrics.map(item => option(item.metric, metricLabel(item.metric))));
    if (metrics.some(item => item.metric === selected)) metric.value = selected;
  }
  function coverageText(label, collection) {
    return collection && sp('small muted', label + ' · ' + collection.successes + ' successful collections in ' +
      collection.attempts + (collection.attempts === 1 ? ' attempt' : ' attempts'));
  }
  async function update() {
    cancel();
    if (!catalog) return;
    const controller = new AbortController();
    requestController = controller;
    const request = args => requestHistory(query, args, controller.signal);
    const isCustom = period.value === 'custom';
    const start = isCustom ? Date.parse(startInput.value + 'Z') : windowEnd - Number(period.value) * DAY_MS;
    const end = isCustom ? Date.parse(endInput.value + 'Z') : windowEnd;
    if (!validRange(start, end)) {
      notice.textContent = 'Choose an end time later than the start time.';
      return;
    }
    if (!isCustom) setDates(start, end);
    const machine = host.value;
    if (machine && !catalog.hosts.includes(machine)) {
      notice.textContent = 'This host has no archive on this hub.';
      return;
    }
    const selected = domain.value;
    const interval = catalog.sensors?.interval_ms || catalog.activity?.interval_ms || 60000;
    const step = Math.max(interval, Math.ceil((end - start) / 144));
    const metrics = metric.value === 'thermal' ? THERMALS.filter(key =>
      key === 'cpu_temp_c' || key === 'fan_rpm' || sensorMetrics().some(item => item.metric === key && item.first_ms !== null)) : [metric.value];
    notice.textContent = 'Loading readings…';
    const sensorQuery = machine && selected !== 'activity';
    const activityQuery = selected !== 'host';
    async function load(enabled, scope, names) {
      if (!enabled) return null;
      try { return await readWindow(request, scope, names, start, end, step); }
      catch (error) { return { error: error.message }; }
    }
    const hostScope = machine ? { host: machine } : {};
    const [sensors, activity] = await Promise.all([
      load(sensorQuery, hostScope, metrics), load(activityQuery, { ...hostScope, domain: 'activity' }, ACTIVITY),
    ]);
    if (controller.signal.aborted) return;
    const temperature = sensors?.summary?.series.find(item => item.metric === 'cpu_temp_c');
    let peak;
    if (temperature?.count && Number.isSafeInteger(temperature.max_at_ms)) {
      const time = temperature.max_at_ms;
      const readings = await readPeakReadings(request, machine, time);
      if (controller.signal.aborted) return;
      const fanText = readings.fanFailed ? 'Fan lookup failed. Use Update to retry.' :
        !Number.isFinite(readings.fan) ? 'Fan reading unavailable at peak' : 'Fan at peak · ' + reading(readings.fan, 'RPM');
      const node = div('history-peak', el('h3', 'subhead', 'CPU temperature peak'),
        div('history-peak-reading', el('strong', 'mono', reading(temperature.max, temperature.unit)), sp('small', fanText)),
        sp('small muted mono', utc(time)),
        div('history-peak-reading small', sp('', 'Online agents · ' + reading(readings.activity?.online)),
          sp('', 'Working agents · ' + reading(readings.activity?.working))),
        readings.activity && sp('small muted mono', 'Agent sample · ' + utc(readings.activity.ts_ms)),
        readings.activityFailed && sp('small muted', 'Agent lookup failed. Use Update to retry.'));
      node.tabIndex = -1;
      peak = { time, node };
    }
    const link = el('a', 'link small', 'Link to this window');
    link.href = trendsWindowLink(initial, query, selected, machine, metric.value, start, end);
    onWindow?.(link.href);
    const bounds = div('history-bounds', sp('small muted', utc(start) + ' – ' + utc(end)), link);
    function cards(data) {
      if (!data?.summary) return [];
      const coverage = new Map((data.trend.activity_time || []).map(bucket => [bucket.start_ms, bucket]));
      return data.summary.series.map(row => metricCard(ui, row,
        data.trend.series.find(item => item.metric === row.metric)?.buckets || [], start, end, coverage, peak));
    }
    const errors = [];
    if (sensors?.error) errors.push('Machine sensors · ' + sensors.error);
    if (activity?.error) errors.push('Agent activity · ' + activity.error);
    notice.textContent = errors.length ? errors.join(' · ') + ' Use Update to retry.' : '';
    const plots = [...cards(sensors), ...cards(activity)];
    fill(output, bounds, workTime(ui, activity?.summary?.activity_time), peak?.node,
      div('history-coverage', coverageText('Machine sensors', sensors?.summary?.collection),
        coverageText('Agent activity', activity?.summary?.collection)),
      plots.length > 0 && div('history-legend small muted', 'Bars span min–max · Marks show averages · Gaps indicate missing samples',
        activity?.summary && sp('', ' · Hatching indicates partial activity coverage')),
      ...plots);
  }
  form.onsubmit = event => { event.preventDefault(); windowEnd = Date.now(); update(); };
  domain.onchange = () => loadCatalog(host.value, metric.value);
  host.onchange = () => { setMetrics(metric.value); update(); };
  metric.onchange = update;
  period.onchange = () => {
    custom.hidden = period.value !== 'custom';
    if (custom.hidden) { windowEnd = Date.now(); update(); }
    else { cancel(); startInput.focus(); }
  };
  startInput.oninput = endInput.oninput = cancel;
  async function loadCatalog(wanted, selected) {
    cancel();
    if (catalogController) catalogController.abort();
    const controller = new AbortController();
    catalogController = controller;
    catalog = null;
    host.disabled = apply.disabled = true;
    notice.textContent = 'Loading recorded hosts…';
    const mode = domain.value;
    async function getCatalog(kind) {
      if (mode !== 'combined' && mode !== kind) return null;
      try {
        return await requestHistory(query, kind === 'activity' ? { view: 'catalog', domain: kind } : { view: 'catalog' }, controller.signal);
      } catch { return null; }
    }
    const [sensors, activity] = await Promise.all([getCatalog('host'), getCatalog('activity')]);
    if (controller.signal.aborted) return;
    if (!sensors && !activity) {
      fill(notice, sp('', 'Recorded history is unavailable. '), b('link', () => loadCatalog(wanted, selected), 'Retry'));
      return;
    }
    const hosts = [...new Set([...(sensors?.hosts || []), ...(activity?.hosts || [])].map(item => item.host))];
    catalog = { sensors, activity, hosts };
    const choices = hosts.map(value => option(value, value));
    if (activity?.fleet) choices.unshift(option('', 'Whole fleet'));
    fill(host, ...choices);
    if (!choices.length) {
      fill(notice, sp('', 'No recordings yet. '), b('link', () => loadCatalog(wanted, selected), 'Refresh'));
      return;
    }
    const usage = (sensors || activity).storage;
    storage.textContent = usage?.warning ? 'History storage warning · ' + reading(usage.bytes / 1073741824, 'GiB used') : '';
    if (wanted) {
      if (!hosts.includes(wanted)) host.append(option(wanted, wanted));
      host.value = wanted;
    }
    setMetrics(selected);
    host.disabled = apply.disabled = false;
    update();
  }
  loadCatalog(initial.get('host'), initial.get('metric'));
  return () => { if (catalogController) catalogController.abort(); cancel(); };
}

export const mountHostHistory = mountTrends;
