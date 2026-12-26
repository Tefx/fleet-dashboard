const DAY = 86400000;
const utc = ms => new Date(ms).toISOString().replace('T', ' ').replace('Z', ' UTC');
const validRange = (start, end) => Number.isSafeInteger(start) && Number.isSafeInteger(end) &&
  start >= 0 && end > start && end <= 8640000000000000;

export function trendsWindowLink(initial, query, { host, metric, time, start, end }) {
  const params = new URLSearchParams(initial);
  for (const key of ['history', 'host', 'metric', 'domain', 'cursor_ms']) params.delete(key);
  const token = new URLSearchParams(query).get('token');
  if (token !== null) params.set('token', token);
  params.set('view', 'trends');
  if (host) params.set('host', host);
  if (host && metric) params.set('metric', metric);
  if (host && Number.isSafeInteger(time) && time >= start && time < end) params.set('cursor_ms', time);
  params.set('start_ms', start);
  params.set('end_ms', end);
  return '/?' + params;
}

async function requestHistory(query, args, signal) {
  const params = new URLSearchParams(query);
  for (const [key, value] of Object.entries(args)) params.set(key, value);
  const res = await fetch('/api/host-history?' + params, { signal, cache: 'no-store' });
  if (!res.ok) throw new Error('History request failed (' + res.status + ').');
  return res.json();
}

export function mountTrends(root, ui, query, initial, { api, board, overview, onWindow }) {
  const { el, sp, div, b, fill } = ui;
  function option(value, text) { const node = el('option', '', text); node.value = value; return node; }
  function field(text, node, id) {
    node.id = 'history-' + id;
    const label = el('label', 'small muted', text); label.htmlFor = node.id;
    return div('history-field', label, node);
  }
  function dateInput() { const node = el('input'); node.type = 'datetime-local'; node.step = '0.001'; return node; }
  const host = el('select'), period = el('select', '', option('1', '24 hours'), option('7', '7 days'), option('30', '30 days'), option('custom', 'Custom'));
  const from = dateInput(), until = dateInput();
  const custom = div('history-controls', field('From (UTC)', from, 'start'), field('Until (UTC)', until, 'end'));
  const apply = el('button', 'history-apply', 'Update'); apply.type = 'submit';
  const form = el('form', 'history-form', div('history-controls', field('Host', host, 'host'), field('Window', period, 'window')), custom, apply);
  const notice = div('small muted'); notice.setAttribute('role', 'status');
  const output = div('history-output'), storage = div('small amber');
  fill(root, form, notice, storage, output);
  let start = Number(initial.get('start_ms')), end = Number(initial.get('end_ms'));
  if (initial.has('start_ms') && validRange(start, end)) period.value = 'custom';
  else { end = Date.now(); start = end - DAY; }
  const zoomStack = [];
  let metric = initial.get('metric') || (initial.get('domain') === 'activity' ? 'agents_working' : null);
  if (metric === 'thermal' || (!metric && initial.get('view') === 'hosts')) metric = 'cpu_temp_c';
  let time = initial.has('cursor_ms') ? Number(initial.get('cursor_ms')) : null;
  let catalogs, ids, controller, boardCleanup;
  const lifetime = new AbortController();
  function dates() {
    from.value = new Date(start).toISOString().slice(0, -1);
    until.value = new Date(end).toISOString().slice(0, -1);
    custom.hidden = period.value !== 'custom';
  }
  dates();
  function cancel() {
    controller?.abort(); boardCleanup?.(); boardCleanup = null;
    output.textContent = ''; notice.textContent = '';
  }
  function scope(id) {
    return { host: id, start, end, interval: catalogs.sensors?.interval_ms || catalogs.activity?.interval_ms || 60000,
      sensorMetrics: catalogs.sensors?.hosts.find(row => row.host === id)?.metrics,
      activityMetrics: (id ? catalogs.activity?.hosts.find(row => row.host === id) : catalogs.activity?.fleet)?.metrics };
  }
  function zoom(a, z, t, m) {
    if (!validRange(a, z) || (a === start && z === end)) return;
    zoomStack.push({ start, end, time: t ?? time, metric: m || metric, period: period.value });
    start = a; end = z; time = t ?? null; metric = m || metric;
    period.value = 'custom'; dates(); update(true);
  }
  function zoomOut() {
    const previous = zoomStack.pop();
    if (!previous) return;
    ({ start, end, time, metric } = previous); period.value = previous.period;
    dates(); update(true);
  }
  async function update(focusCursor = false) {
    cancel();
    const id = host.value;
    if (!catalogs) return;
    if (id && !ids.includes(id)) { notice.textContent = 'This host has no archive on this hub.'; return; }
    if (!validRange(start, end)) { notice.textContent = 'Choose an end time later than the start time.'; return; }
    controller = new AbortController();
    const { signal } = controller;
    const request = args => requestHistory(query, args, signal);
    notice.textContent = 'Loading readings…';
    try {
      const options = scope(id);
      const data = await api.readTrendsWindow(request, options);
      if (signal.aborted) return;
      const link = el('a', 'link small', 'Link to this window');
      const href = (hostId, selectedMetric, at) => trendsWindowLink(initial, query, { host: hostId, metric: selectedMetric, time: at, start, end });
      function share(t, m) { time = t; metric = m; link.href = href(id, m, t); onWindow?.(link.href); }
      share(time, metric);
      const restore = !id && zoomStack.length ? b('link small', zoomOut, 'Restore window') : null;
      if (restore) restore.dataset.historyZoomOut = '';
      const bounds = div('history-bounds', sp('small muted', utc(start) + ' – ' + utc(end)), div('history-bounds-actions', restore, link));
      const panel = div(id ? 'host-investigation' : 'fleet-history-overview');
      fill(output, bounds, panel); notice.textContent = '';
      if (id) {
        boardCleanup = board.mountHostInvestigation(panel, ui, { data, initialMetric: metric, initialTime: time,
          readMinute: (point, abort, anchor) => api.readTrendsMinute(args => requestHistory(query, args, abort), { ...options, time: point, anchor }),
          onSelect: share, onZoom: zoom, onZoomOut: zoomStack.length ? zoomOut : undefined });
      } else {
        await overview.renderFleetOverview(panel, ui, data, ids, { href, onZoom: zoom, signal,
          readSummary: machine => api.readTrendsSummary(request, scope(machine)) });
      }
      if (focusCursor && !signal.aborted) panel.querySelector('[data-history-cursor],.ft-cursor')?.focus();
    } catch (error) {
      if (!signal.aborted) notice.textContent = error.message + ' Use Update to retry.';
    }
  }
  function applyWindow() {
    zoomStack.length = 0;
    if (period.value === 'custom') { start = Date.parse(from.value + 'Z'); end = Date.parse(until.value + 'Z'); }
    else { end = Date.now(); start = end - Number(period.value) * DAY; dates(); }
    if (!(time >= start && time < end)) time = null;
    update();
  }
  form.onsubmit = event => { event.preventDefault(); applyWindow(); };
  host.onchange = () => { update(); };
  period.onchange = () => {
    custom.hidden = period.value !== 'custom';
    if (custom.hidden) applyWindow();
    else { if (validRange(start, end)) dates(); from.focus(); }
  };
  from.oninput = until.oninput = cancel;
  async function loadCatalog() {
    host.disabled = apply.disabled = true; notice.textContent = 'Loading recorded hosts…';
    const kinds = await Promise.allSettled([{}, { domain: 'activity' }].map(args =>
      requestHistory(query, { view: 'catalog', ...args }, lifetime.signal)));
    if (lifetime.signal.aborted) return;
    catalogs = { sensors: kinds[0].value, activity: kinds[1].value };
    if (!catalogs.sensors && !catalogs.activity) {
      fill(notice, sp('', 'Recorded history is unavailable. '), b('link', loadCatalog, 'Retry')); return;
    }
    ids = [...new Set([...(catalogs.sensors?.hosts || []), ...(catalogs.activity?.hosts || [])].map(row => row.host))].sort();
    if (!ids.length && !catalogs.activity?.fleet) {
      fill(notice, sp('', 'No recordings yet. '), b('link', loadCatalog, 'Refresh')); return;
    }
    fill(host, option('', 'Whole fleet'), ...ids.map(id => option(id, id)));
    const legacySensors = initial.get('view') === 'hosts' && initial.get('domain') !== 'activity';
    const id = initial.get('host') || (legacySensors ? ids[0] : '');
    if (id && !ids.includes(id)) host.append(option(id, id));
    host.value = id || '';
    const usage = (catalogs.sensors || catalogs.activity).storage;
    storage.textContent = usage?.warning ? 'History storage warning · ' + (usage.bytes / 1073741824).toFixed(2) + ' GiB used' : '';
    host.disabled = apply.disabled = false; update();
  }
  loadCatalog();
  return () => { lifetime.abort(); cancel(); };
}
