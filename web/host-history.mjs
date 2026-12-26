const DAY_MS = 86400000;
const THERMALS = ['cpu_temp_c', 'fan_rpm', 'gpu_temp_c', 'battery_temp_c'];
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

// Pair temperatures and RPM only when both readings share a source timestamp.
async function readHistoryWindow(request, scope, metrics, start, end, interval) {
  const args = { ...scope, metrics: metrics.join(','), start_ms: start, end_ms: end };
  const [summary, trend] = await Promise.all([
    request({ ...args, view: 'summary' }),
    request({ ...args, view: 'buckets', step_ms: Math.max(interval, Math.ceil((end - start) / 72), 1) }),
  ]);
  const temperature = summary.series.find(row => row.metric === 'cpu_temp_c');
  const peakTime = temperature?.max_at_ms;
  let fan = null, fanLookupFailed = false;
  if (Number.isSafeInteger(peakTime)) {
    try {
      const sample = await request({ view: 'at', ...scope, metrics: 'fan_rpm', at_ms: peakTime, max_age_ms: 0 });
      const point = sample.series.find(row => row.metric === 'fan_rpm');
      if (point?.sampled_at_ms === peakTime && Number.isFinite(point.value)) fan = point.value;
    } catch {
      fanLookupFailed = true;
    }
  }
  return { summary, trend, fan, fanLookupFailed };
}

function metricCard(ui, row, buckets, start, end) {
  const { el, div, sp } = ui;
  const card = el('section', 'history-card');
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
    const col = div('history-column');
    col.style.left = (lo - start) * 100 / (end - start) + '%';
    col.style.width = (hi - lo) * 100 / (end - start) + '%';
    const range = sp('history-span'), mean = sp('history-mean');
    range.style.top = y(bucket.max) + '%';
    range.style.height = y(bucket.min) - y(bucket.max) + '%';
    mean.style.top = y(bucket.mean) + '%';
    col.title = utc(lo) + ' – ' + utc(hi) + '\nMin ' + reading(bucket.min, row.unit) +
      ' · Avg ' + reading(bucket.mean, row.unit) + ' · Max ' + reading(bucket.max, row.unit);
    col.append(range, mean);
    chart.append(col);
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
  card.append(chart, div('history-legend small muted', 'Bars span min–max · Marks show averages'), table);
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

export function mountHostHistory(root, ui, query, initial) {
  const { el, sp, b, div, fill } = ui;
  const option = (value, text) => {
    const item = el('option', '', text);
    item.value = value;
    return item;
  };
  const domain = el('select', '', option('host', 'Machine sensors'), option('activity', 'Agent activity'));
  if (initial.get('domain') === 'activity') domain.value = 'activity';
  const isActivity = () => domain.value === 'activity';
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
  fill(root, el('h3', 'subhead', 'Recorded history'), form, notice, storage, output);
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

  const available = () => catalog.hosts.find(item => item.host === host.value)?.metrics || [];
  function setMetrics(selected) {
    const metrics = available().filter(item => !THERMALS.includes(item.metric));
    fill(metric, option('thermal', 'Temperatures and fans'), ...metrics.map(item => option(item.metric, metricLabel(item.metric))));
    if (metrics.some(item => item.metric === selected)) metric.value = selected;
  }
  async function update() {
    cancel();
    const controller = new AbortController();
    requestController = controller;
    if (!catalog) return;
    if (!(isActivity() && !host.value) && !catalog.hosts.some(item => item.host === host.value)) {
      notice.textContent = 'This host has no archive on this hub.';
      return;
    }
    const request = args => requestHistory(query, args, controller.signal);
    const now = Date.now(), isCustom = period.value === 'custom';
    const start = isCustom ? Date.parse(startInput.value + 'Z') : now - Number(period.value) * DAY_MS;
    const end = isCustom ? Date.parse(endInput.value + 'Z') : now;
    if (!validRange(start, end)) {
      notice.textContent = 'Choose an end time later than the start time.';
      return;
    }
    if (!isCustom) setDates(start, end);
    const known = new Set(available().filter(item => item.first_ms !== null).map(item => item.metric));
    const scope = isActivity() ? { domain: 'activity' } : {};
    if (host.value) scope.host = host.value;
    const metrics = isActivity() ? ['agents_online', 'agents_working'] : metric.value === 'thermal' ? THERMALS.filter(key => known.has(key) || key === 'cpu_temp_c' || key === 'fan_rpm') : [metric.value];
    notice.textContent = 'Loading readings…';
    try {
      const { summary, trend, fan, fanLookupFailed } = await readHistoryWindow(request, scope, metrics, start, end, catalog.interval_ms || 1);
      if (controller.signal.aborted) return;
      const link = el('a', 'link small', 'Link to this window');
      const params = new URLSearchParams(query);
      for (const [key, value] of Object.entries({ view: 'hosts', history: '1', ...scope,
        start_ms: start, end_ms: end })) params.set(key, value);
      if (!isActivity()) params.set('metric', metric.value);
      link.href = '/?' + params;
      const bounds = div('history-bounds', sp('small muted', utc(start) + ' – ' + utc(end)), link);
      const activity = summary.collection;
      const coverage = activity ? sp('small muted', activity.successes + ' successful collections in ' +
        activity.attempts + (activity.attempts === 1 ? ' attempt' : ' attempts')) : null;
      const temp = summary.series.find(row => row.metric === 'cpu_temp_c');
      let peak;
      if (temp?.count && Number.isSafeInteger(temp.max_at_ms)) {
        const fanText = fanLookupFailed ? 'Fan lookup failed. Use Update to retry.' :
          fan === null ? 'Fan reading unavailable at peak' : 'Fan at peak · ' + reading(fan, 'RPM');
        peak = div('history-peak', el('h3', 'subhead', 'CPU temperature peak'),
          div('history-peak-reading', el('strong', 'mono', reading(temp.max, temp.unit)),
            sp('small', fanText)),
          sp('small muted mono', utc(temp.max_at_ms)));
      }
      notice.textContent = '';
      fill(output, bounds, coverage, workTime(ui, summary.activity_time), peak, ...summary.series.map(row =>
        metricCard(ui, row, trend.series.find(item => item.metric === row.metric)?.buckets || [], start, end)));
    } catch (err) {
      if (!controller.signal.aborted) notice.textContent = err.message + ' Use Update to retry.';
    }
  }
  form.onsubmit = event => { event.preventDefault(); update(); };
  domain.onchange = () => loadCatalog();
  host.onchange = () => { if (!isActivity()) setMetrics(metric.value); update(); };
  metric.onchange = update;
  period.onchange = () => {
    custom.hidden = period.value !== 'custom';
    if (custom.hidden) update();
    else { cancel(); startInput.focus(); }
  };
  startInput.oninput = endInput.oninput = cancel;
  async function loadCatalog(wanted, selected) {
    cancel();
    if (catalogController) catalogController.abort();
    const controller = new AbortController();
    catalogController = controller;
    catalog = null;
    const activity = isActivity();
    metricField.hidden = activity;
    host.disabled = true;
    apply.disabled = true;
    notice.textContent = 'Loading recorded hosts…';
    try {
      const args = activity ? { view: 'catalog', domain: 'activity' } : { view: 'catalog' };
      const data = await requestHistory(query, args, controller.signal);
      if (controller.signal.aborted) return;
      catalog = data;
      const choices = catalog.hosts.map(item => option(item.host, item.host));
      if (activity && catalog.fleet) choices.unshift(option('', 'Whole fleet'));
      fill(host, ...choices);
      if (!choices.length) {
        fill(notice, sp('', 'No recordings yet. '), b('link', () => loadCatalog(wanted, selected), 'Refresh'));
        return;
      }
      storage.textContent = catalog.storage?.warning
        ? 'History storage warning · ' + reading(catalog.storage.bytes / 1073741824, 'GiB used') : '';
      if (wanted) {
        if (!catalog.hosts.some(item => item.host === wanted)) host.append(option(wanted, wanted));
        host.value = wanted;
      }
      if (!activity) setMetrics(selected);
      host.disabled = false;
      apply.disabled = false;
      update();
    } catch {
      if (!controller.signal.aborted) fill(notice, sp('', 'Recorded history is unavailable. '),
        b('link', () => loadCatalog(wanted, selected), 'Retry'));
    }
  }
  loadCatalog(initial.get('host'), initial.get('metric'));
}
