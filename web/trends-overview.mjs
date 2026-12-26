const utc = time => new Date(time).toISOString().slice(0, 16).replace('T', ' ');
const short = (n, unit = '') => Number.isFinite(n) ? Number(n.toFixed(1)) + unit : '—';
const duration = ms => !Number.isFinite(ms) ? '—' : ms > 0 && ms < 60000 ? short(ms / 1000, ' s')
  : ms < 3600000 ? short(ms / 60000, ' min') : short(ms / 3600000, ' h');
const maxOf = (series, key) => series?.find(row => row.metric === key && row.count > 0);

function fleetTimeline(ui, data, onZoom) {
  const { el, div, sp, b, fill } = ui;
  const { buckets } = data;
  if (!buckets.length) return null;
  const peak = maxOf(data.activity?.summary?.series, 'agents_online')?.max || 1;
  const chart = div('ft-bars');
  chart.setAttribute('aria-hidden', 'true');
  for (const bucket of buckets) {
    const online = bucket.metrics.agents_online, working = bucket.metrics.agents_working;
    const bar = sp('ft-bar');
    if (online?.count) {
      const total = sp('ft-online'), busy = sp('ft-working');
      total.style.height = 100 * online.max / peak + '%';
      if (working?.count) busy.style.height = 100 * working.max / peak + '%';
      bar.append(total, busy);
    }
    if (!online?.count || bucket.activity_time?.unknown_ms > 0) bar.classList.add('ft-gap');
    chart.append(bar);
  }
  let index = buckets.length - 1;
  const range = el('input', 'ft-cursor');
  range.type = 'range'; range.min = '0'; range.max = String(index); range.value = String(index);
  range.setAttribute('aria-label', 'Inspect fleet interval');
  const marker = sp('ft-cursor-mark');
  const summary = div('ft-bucket-summary');
  const inspect = b('link small', () => {
    const bucket = buckets[index];
    onZoom(bucket.start_ms, bucket.end_ms);
  }, 'Open interval');
  inspect.dataset.historyZoom = '';
  function select() {
    index = Number(range.value);
    const row = buckets[index];
    const interval = utc(row.start_ms) + ' – ' + utc(row.end_ms) + ' UTC';
    const text = short(row.metrics.agents_working?.max) + ' working · ' + short(row.metrics.agents_online?.max) + ' online (peak)';
    range.setAttribute('aria-valuetext', interval + ' · ' + text);
    marker.style.left = (index + .5) * 100 / buckets.length + '%';
    fill(summary, sp('mono', interval), sp('', text), sp('muted', duration(row.activity_time?.unknown_ms) + ' unknown'));
    inspect.disabled = buckets.length <= 1;
  }
  range.oninput = select;
  select();
  return el('section', 'ft-timeline', div('line gap', el('h2', 'ft-title', 'Workload over time'),
    sp('ft-key small', sp('ft-online-key', 'Online'), sp('ft-work-key', 'Working'), sp('ft-gap-key', 'Unknown'))),
    div('ft-plot', chart, marker, range), div('ft-axis', utc(data.start), sp('', utc(data.end) + ' UTC')),
    div('line gap ft-bucket', summary, inspect));
}

// A host row uses only two range summaries. Minute observations load on drill-down.
export async function renderFleetOverview(root, ui, data, hosts, { readSummary, signal, href, onZoom }) {
  const { el, div, sp, fill } = ui;
  const totals = data.activity?.summary?.activity_time;
  const stats = [['Cumulative agent time', duration(totals?.active_agent_ms_est)],
    ['Time with anyone working', duration(totals?.active_wall_ms_est)],
    ['Peak working agents', short(maxOf(data.activity?.summary?.series, 'agents_working')?.max)],
    ['Unknown time', duration(totals?.unknown_ms)]];
  const columns = ['Host', 'Agent time', 'Peak working', 'CPU avg / peak', 'Peak memory', 'Peak CPU temp', 'Activity coverage'];
  const body = el('tbody');
  const table = el('table', 'ft-table', el('thead', '', el('tr', '', columns.map(name => {
    const cell = el('th', '', name); cell.scope = 'col'; return cell;
  }))), body);
  table.setAttribute('aria-label', 'Compare hosts in this window');
  const hostLink = (id, text, metric, at) => {
    const a = el('a', 'ft-link', text); a.href = href(id, metric, at); return a;
  };
  const rows = hosts.map(id => {
    const row = el('tr', '', el('th', '', hostLink(id, id)), el('td', 'muted', 'Loading…'));
    row.lastChild.colSpan = columns.length - 1;
    body.append(row);
    return row;
  });
  fill(root, div('ft-stat-grid', stats.map(([label, value]) => div('ft-stat', sp('', label), el('strong', '', value)))),
    el('section', 'ft-compare', div('line gap', el('h2', 'ft-title', 'Compare hosts'), sp('small muted', hosts.length + ' hosts')), table),
    data.activity?.error ? sp('small amber', 'Fleet activity unavailable. Update to retry.') : fleetTimeline(ui, data, onZoom));
  let next = 0;
  async function worker() {
    while (!signal.aborted && next < rows.length) {
      const index = next++, id = hosts[index];
      const { sensors, activity } = await readSummary(id);
      if (signal.aborted) return;
      const time = activity?.activity_time;
      function peak(series, key, unit) {
        const val = maxOf(series, key);
        return val ? hostLink(id, short(val.max, unit), key, val.max_at_ms) : '—';
      }
      const seen = Number.isFinite(time?.covered_ms) ? short(100 * time.covered_ms / (data.end - data.start), '%') : '—';
      const cpu = maxOf(sensors?.series, 'cpu_pct');
      const cpuValues = cpu ? [sp('muted', short(cpu.mean, '%') + ' / '), peak(sensors.series, 'cpu_pct', '%')] : '—';
      const values = [duration(time?.active_agent_ms_est), peak(activity?.series, 'agents_working', ''),
        cpuValues, peak(sensors?.series, 'mem_pct', '%'), peak(sensors?.series, 'cpu_temp_c', ' °C'), seen];
      const host = el('th', '', hostLink(id, id)); host.scope = 'row';
      if (activity?.error || sensors?.error) host.append(sp('ft-no-data', 'Read failed'));
      fill(rows[index], host, ...values.map((value, i) => {
        const cell = el('td', '', value); cell.dataset.label = columns[i + 1]; return cell;
      }));
    }
  }
  await Promise.all([worker(), worker()]);
}
