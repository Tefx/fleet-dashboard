const MINUTE = 60000;
const GROUPS = [
  ['Workload', 'work', [['agents_working', 'Working agents'], ['agents_online', 'Online agents']]],
  ['System', 'system', [['cpu_pct', 'CPU usage'], ['load1', 'Load average (1m)'], ['mem_pct', 'Memory usage'], ['swap_gb', 'Swap used']]],
  ['Thermals', 'thermals', [['cpu_temp_c', 'CPU temperature'], ['gpu_temp_c', 'GPU temperature'],
    ['battery_temp_c', 'Battery temperature'], ['fan_rpm', 'Fan speed']]],
];
const units = { cpu_pct: '%', mem_pct: '%', cpu_temp_c: '°C', gpu_temp_c: '°C', battery_temp_c: '°C',
  fan_rpm: 'RPM', swap_gb: 'GiB' };
const optional = ['gpu_temp_c', 'battery_temp_c', 'swap_gb'];
const utc = ms => new Date(ms).toISOString().replace('T', ' ').replace('Z', '');
const clock = ms => utc(ms).slice(11, 23);
const shortStamp = ms => utc(ms).slice(0, 16);
const printable = value => Number.isFinite(value) ? String(Number(value.toFixed(2))) : '—';
const reading = (metric, value) => Number.isFinite(value) && units[metric] ? printable(value) + ' ' + units[metric] : printable(value);
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

function duration(ms) {
  if (!Number.isFinite(ms)) return '—';
  if (ms === 0) return '0 min';
  if (ms < MINUTE) return printable(ms / 1000) + ' s';
  if (ms < 60 * MINUTE) return printable(ms / MINUTE) + ' min';
  return printable(ms / (60 * MINUTE)) + ' h';
}

// A time position represents the selected series' peak within that bucket. A gap
// remains selectable so the other series at that minute can still be inspected.
function bucketTime(bucket, metric) {
  const peak = bucket.metrics[metric]?.max_at_ms;
  return Number.isSafeInteger(peak) && peak >= bucket.start_ms && peak < bucket.end_ms
    ? peak : Math.floor((bucket.start_ms + bucket.end_ms - 1) / 2);
}

// Paint each bucket's min/max and mean on the shared x axis. Break the mean
// trace across missing buckets and keep single samples visible.
function seriesPlot(ui, data, metric, summary, isActivity) {
  const plot = ui.sp('invest-plot');
  plot.setAttribute('aria-hidden', 'true');
  const chart = ui.svg('svg', { viewBox: '0 0 1000 36', preserveAspectRatio: 'none' });
  const min = summary?.min, max = summary?.max;
  const x = time => ((time - data.start) / (data.end - data.start) * 1000).toFixed(2);
  const y = value => (max > min ? 31 - (value - min) / (max - min) * 26 : 18).toFixed(2);
  const whiskers = [], means = [], partial = [];
  let connected = false;
  if (Number.isFinite(min) && Number.isFinite(max)) for (const bucket of data.buckets) {
    const point = bucket.metrics[metric];
    if (!point?.count || !Number.isFinite(point.mean)) { connected = false; continue; }
    const center = (bucket.start_ms + bucket.end_ms) / 2;
    const left = x(bucket.start_ms), middle = x(center), right = x(bucket.end_ms);
    if (Number.isFinite(point.min) && Number.isFinite(point.max)) {
      whiskers.push('M' + middle + ' ' + y(point.min) + 'V' + y(point.max));
    }
    means.push((connected ? 'L' : 'M') + left + ' ' + y(point.mean) + 'H' + right);
    const attempts = bucket.collection?.[isActivity ? 'activity' : 'host'];
    connected = !(attempts?.successes < attempts?.attempts || (isActivity && bucket.activity_time?.unknown_ms > 0));
    if (!connected) partial.push('M' + left + ' 34H' + right);
  }
  for (const [cls, path] of [['range', whiskers], ['mean', means], ['partial', partial]]) {
    if (path.length) chart.append(ui.svg('path', { class: cls, d: path.join(''), 'vector-effect': 'non-scaling-stroke' }));
  }
  plot.append(chart);
  if (!means.length) plot.append(ui.sp('invest-no-samples', 'No readings'));
  return plot;
}

export function mountHostInvestigation(root, ui, { data, readMinute, initialMetric, initialTime, onSelect, onZoom, onZoomOut }) {
  const { b, div, el, fill, sp } = ui;
  const { buckets } = data;
  if (!buckets.length) {
    fill(root, sp('small muted', 'No recorded intervals in this window.'));
    return () => {};
  }
  const series = new Map();
  for (const domain of [data.sensors, data.activity]) {
    for (const row of domain?.summary?.series || []) series.set(row.metric, row);
  }
  if (initialMetric === 'thermal') initialMetric = 'cpu_temp_c';
  const groups = GROUPS.map(([name, tone, rows]) => [name, tone, rows.filter(([id]) =>
    !optional.includes(id) || series.get(id)?.count || id === initialMetric)]);
  const names = new Map(groups.flatMap(group => group[2]));
  let metric = names.has(initialMetric) ? initialMetric : groups.flatMap(group => group[2]).find(([id]) => series.get(id)?.count)?.[0] || 'agents_working';
  let index = 0, selectedTime, selectedAnchor, pending, timer;
  const board = div('invest-board');
  board.setAttribute('aria-label', data.host + ' historical metrics');
  const activityTime = data.activity?.summary?.activity_time;
  const totals = div('invest-totals');
  for (const [label, value] of [['Time with anyone working', activityTime?.active_wall_ms_est],
    ['Cumulative agent time', activityTime?.active_agent_ms_est], ['Observed time', activityTime?.covered_ms], ['Unknown time', activityTime?.unknown_ms]]) {
    totals.append(div('invest-total', sp('invest-cap', label), el('strong', '', duration(value))));
  }
  const heading = el('h2', 'invest-title', 'Host timeline');
  const selection = el('output', 'invest-range-readout');
  const cursor = el('input', 'invest-slider');
  cursor.type = 'range'; cursor.min = '0'; cursor.max = String(buckets.length - 1); cursor.step = '1';
  cursor.setAttribute('data-history-cursor', '');
  cursor.setAttribute('aria-label', 'Selected time interval');
  const currentName = el('strong', 'invest-metric-name');
  const minuteTitle = el('h3', 'invest-minute-time');
  const minuteValues = div('invest-minute-values');
  const stateNote = sp('invest-status');
  stateNote.setAttribute('role', 'status');
  const prev = b('invest-btn', () => step(-1), ui.ico('ChevronLeft', 15));
  const next = b('invest-btn', () => step(1), ui.ico('ChevronRight', 15));
  ui.label(prev, 'Previous interval'); ui.label(next, 'Next interval');
  const zoom = b('invest-btn', zoomIn, 'Zoom interval');
  zoom.setAttribute('data-history-zoom', '');
  const restore = b('invest-btn', () => onZoomOut?.(), 'Previous window');
  restore.setAttribute('data-history-zoom-out', ''); restore.hidden = !onZoomOut;
  const peakButton = b('invest-btn invest-peak-btn', () => goPeak(metric), 'Jump to peak');
  const bucketDetail = sp('invest-bucket-detail');
  const windowDetail = sp('invest-bucket-detail');
  const charts = div('invest-series');
  charts.append(div('invest-panel-head', heading, sp('invest-cap', 'Select a chart or a peak to inspect its minute.')),
    div('invest-track-head', sp('', 'Metric'), sp('', 'Mean and range'), sp('invest-at-label', 'At cursor'),
      sp('invest-peak-label', sp('invest-wide', 'Window peak'), sp('invest-narrow', 'Peak'))));
  const rowEls = new Map();
  const infoEls = new Map();
  const stamps = {};
  const source = id => id.startsWith('agents_') ? 'activity' : 'sensors';
  for (const [title, tone, rows] of groups) {
    charts.append(el('h3', 'invest-group', title));
    const info = div('invest-detail-group');
    info.append(el('h4', 'invest-group', title));
    for (const [id, name] of rows) {
      const summary = series.get(id);
      const left = el('span', 'invest-row-name', sp('invest-dot'), name);
      const plot = seriesPlot(ui, data, id, summary, source(id) === 'activity');
      const track = b('invest-track', event => {
        const box = plot.getBoundingClientRect();
        if (event.detail && box.width && event.clientX >= box.left && event.clientX <= box.right) {
          const time = data.start + (event.clientX - box.left) / box.width * (data.end - data.start);
          select(indexFor(time), id);
        } else select(index, id, selectedTime);
      }, left, plot);
      track.setAttribute('aria-label', 'Inspect ' + name); track.dataset.metric = id;
      const high = b('invest-row-peak', () => goPeak(id), sp('invest-wide', reading(id, summary?.max)),
        sp('invest-narrow', ui.ico('TrendingUp', 15)));
      ui.label(high, 'Jump to ' + name + ' peak'); high.disabled = !Number.isSafeInteger(summary?.max_at_ms);
      const inlineReading = sp('invest-at-value');
      const row = div('invest-row', track, inlineReading, high); row.dataset.tone = tone;
      charts.append(row);
      rowEls.set(id, { row, track });
      const value = el('strong', 'invest-point-value'); value.dataset.metric = id;
      const pair = div('invest-reading', sp('', name), value);
      info.append(pair); infoEls.set(id, { pair, value, inlineReading });
    }
    minuteValues.append(info);
  }
  const axis = div('invest-axis', sp('', shortStamp(data.start)), sp('', shortStamp(data.end)));
  charts.append(axis, div('invest-scrub', prev, cursor, next), selection);
  const archiveTitle = el('summary');
  const archive = el('details', 'invest-archive', archiveTitle);
  let tableMetric, tableRows = [];
  function refreshTable() {
    archiveTitle.textContent = 'Interval readings · ' + names.get(metric);
    if (!archive.open) return;
    if (tableMetric !== metric) {
      const head = el('tr', '', ['Interval start (UTC)', 'Min', 'Mean', 'Max', 'Samples'].map(text => el('th', '', text)));
      const available = Boolean(data[source(metric)]?.summary);
      tableRows = buckets.map((bucket, i) => {
        const point = bucket.metrics[metric];
        const focus = b('link', () => select(i, metric), utc(bucket.start_ms).slice(0, 19));
        return el('tr', '', el('td', '', focus),
          ['min', 'mean', 'max'].map(key => el('td', '', printable(point?.[key]))), el('td', '', available ? point?.count || 0 : '—'));
      });
      const table = el('table', '', el('thead', '', head), el('tbody', '', tableRows));
      table.setAttribute('aria-label', names.get(metric) + ' readings by time bucket');
      fill(archive, archiveTitle, div('invest-table-wrap', table));
      tableMetric = metric;
    }
    for (let i = 0; i < tableRows.length; i++) tableRows[i].classList.toggle('invest-current', i === index);
  }
  archive.ontoggle = refreshTable;
  charts.append(archive);
  const sensorStamp = div('invest-source'), activityStamp = div('invest-source');
  stamps.sensors = sensorStamp; stamps.activity = activityStamp;
  const inspector = el('section', 'invest-inspector', el('h2', 'invest-title', 'Minute inspector'), minuteTitle,
    div('invest-selected', currentName, bucketDetail, windowDetail), minuteValues, sensorStamp, activityStamp, stateNote,
    div('invest-actions', peakButton, zoom, restore));
  board.append(totals, div('invest-main', charts, inspector));
  for (const [label, domain] of [['Sensors', data.sensors], ['Agent activity', data.activity]]) {
    if (domain?.error) board.append(sp('invest-error', label + ' history unavailable · ' + domain.error));
  }
  fill(root, board);
  function indexFor(time) {
    return clamp(Math.floor((time - data.start) / data.step), 0, buckets.length - 1);
  }
  function zoomIn() {
    if (!zoom.disabled) onZoom(buckets[index].start_ms, buckets[index].end_ms, selectedTime, metric);
  }
  function step(direction) {
    const target = clamp(index + direction, 0, buckets.length - 1);
    if (target !== index) select(target, metric);
  }
  function goPeak(id) {
    const peak = series.get(id)?.max_at_ms;
    if (Number.isSafeInteger(peak)) select(indexFor(peak), id, peak);
  }
  function renderReadings(result, loading) {
    for (const [id, { pair, value, inlineReading }] of infoEls) {
      const sample = result?.[source(id)];
      const entry = sample?.collection_ok ? sample.values?.[id] : null;
      value.textContent = reading(id, entry);
      inlineReading.textContent = reading(id, entry);
      pair.classList.toggle('invest-missing', !Number.isFinite(entry));
      pair.classList.toggle('invest-highlight', id === metric);
    }
    for (const [domain, label] of [['sensors', 'Sensors'], ['activity', 'Agents']]) {
      const sample = result?.[domain];
      const stamp = Number.isSafeInteger(sample?.ts_ms) ? clock(sample.ts_ms) + ' UTC' : '';
      stamps[domain].textContent = label + ' · ' + (loading ? 'Loading…' : sample?.error ? 'Read failed'
        : !stamp ? 'No sample in this minute' : sample.collection_ok ? stamp : 'Unknown at ' + stamp);
    }
  }
  function select(i, id, at) {
    const bucket = buckets[i];
    const time = Number.isSafeInteger(at) && at >= bucket.start_ms && at < bucket.end_ms ? at : bucketTime(bucket, id);
    const anchor = time === bucket.metrics[id]?.max_at_ms || time === series.get(id)?.max_at_ms
      ? source(id) === 'activity' ? 'activity' : 'host' : undefined;
    const sameTime = time === selectedTime && (!anchor || selectedAnchor === anchor);
    index = i; metric = id; selectedTime = time;
    const point = bucket.metrics[id];
    board.style.setProperty('--cursor', (time - data.start) / (data.end - data.start) * 100 + '%');
    board.dataset.metric = id; board.dataset.time = String(time); board.dataset.index = String(i);
    for (const [key, { row, track }] of rowEls) {
      row.classList.toggle('invest-active', key === id);
      track.setAttribute('aria-pressed', String(key === id));
    }
    for (const [key, { pair }] of infoEls) pair.classList.toggle('invest-highlight', key === id);
    prev.disabled = i <= 0; next.disabled = i === buckets.length - 1;
    zoom.disabled = !onZoom || bucket.end_ms - bucket.start_ms <= MINUTE;
    peakButton.disabled = !Number.isSafeInteger(series.get(id)?.max_at_ms);
    cursor.value = String(i);
    cursor.setAttribute('aria-valuetext', shortStamp(time) + ' UTC, ' + names.get(id));
    currentName.textContent = names.get(id);
    minuteTitle.textContent = shortStamp(time) + ' UTC';
    selection.textContent = shortStamp(bucket.start_ms) + ' – ' + shortStamp(bucket.end_ms) + ' UTC';
    bucketDetail.textContent = point?.count ? 'Interval peak ' + reading(id, point.max) + ' · Mean ' + reading(id, point.mean) : 'No samples in this interval';
    const aggregate = series.get(id);
    windowDetail.textContent = aggregate?.count ? 'Window mean ' + reading(id, aggregate.mean) +
      ' · Range ' + printable(aggregate.min) + '–' + reading(id, aggregate.max) : 'No samples in this window';
    refreshTable();
    onSelect?.(time, id);
    if (sameTime) return;
    selectedAnchor = anchor;
    clearTimeout(timer); pending?.abort();
    const controller = new AbortController(); pending = controller;
    renderReadings(null, true);
    stateNote.textContent = '';
    // Coalesce held remote keys and slider drags before reading the two archives.
    timer = setTimeout(async () => {
      try {
        const result = await readMinute(time, controller.signal, anchor);
        if (!controller.signal.aborted) renderReadings(result, false);
      } catch {
        if (!controller.signal.aborted) { renderReadings(null, false); stateNote.textContent = 'Minute readings unavailable.'; }
      }
    }, 100);
  }
  cursor.oninput = () => select(Number(cursor.value), metric);
  cursor.onkeydown = event => {
    const key = event.key;
    if (key === 'ArrowLeft' || key === 'ArrowRight') step(key === 'ArrowLeft' ? -1 : 1);
    else if (key === 'Home' || key === 'End') select(key === 'Home' ? 0 : buckets.length - 1, metric);
    else if (key === 'Enter') zoomIn();
    else return;
    event.preventDefault();
  };
  if (Number.isSafeInteger(initialTime) && initialTime >= data.start && initialTime < data.end) {
    select(indexFor(initialTime), metric, initialTime);
  } else if (names.has(initialMetric) && Number.isSafeInteger(series.get(initialMetric)?.max_at_ms)) {
    goPeak(initialMetric);
  } else {
    const latest = buckets.reduce((last, bucket, i) => Object.values(bucket.metrics).some(point => point?.count) ? i : last, -1);
    const bucket = buckets[latest < 0 ? buckets.length - 1 : latest];
    if (!bucket.metrics[metric]?.count) metric = [...names.keys()].find(id => bucket.metrics[id]?.count) || metric;
    select(indexFor(bucket.start_ms), metric);
  }
  return () => { clearTimeout(timer); pending?.abort(); };
}
