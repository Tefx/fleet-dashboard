import { clipUtf8 } from '../core/c7-redact.mjs';
import { inventoryState, planGroups, reachabilityState, temperatureState } from './observations.mjs';

export const EVENT_TYPES = Object.freeze([
  'cito.human_message', 'agent.blocked', 'agent.error', 'plan.phase_completed', 'plan.completed',
  'host.unreachable', 'host.reachable', 'host.high_temperature', 'host.temperature_recovered',
]);

const short = (value, bytes) => typeof value === 'string' ? clipUtf8(value, bytes) : null;

export function createEventMonitor({ journal, types = EVENT_TYPES, citoReader, citoHub = 'Personal',
  citoPollMs = 2000, historyQuery, hosts = [], intervalMs = 60000, thermal = {}, unreachable = {},
  now = Date.now, onError = () => {} }) {
  const enabled = new Set(types);
  const inventory = EVENT_TYPES.some(type => /^(agent|plan)\./.test(type) && enabled.has(type));
  const plans = enabled.has('plan.completed') || enabled.has('plan.phase_completed');
  const reachability = enabled.has('host.unreachable') || enabled.has('host.reachable');
  const temperature = enabled.has('host.high_temperature') || enabled.has('host.temperature_recovered');
  const heat = { highC: 85, recoverC: 80, durationMs: 180000, maxGapMs: intervalMs * 1.5, ...thermal };
  const loss = { durationMs: 30000, maxGapMs: 15000, ...unreachable };
  const health = new Map(), pending = new Set(), timers = [];
  let started = false, closed = false;

  // Failure leaves the persisted observation/cursor unchanged for the next poll.
  function track(source, action) {
    const work = Promise.resolve().then(action).then(() => {
      health.set(source, { last_ok_ms: now() });
    }, error => {
      const previous = health.get(source) || {};
      const message = String(error?.message || error);
      health.set(source, { ...previous, error: message, last_error_ms: now() });
      if (previous.error !== message) onError(source, error);
    });
    pending.add(work);
    work.then(() => pending.delete(work), () => pending.delete(work));
    return work;
  }

  async function observe(snapshot, probe) {
    if (closed) return;
    const ts = probe?.observed_at_ms ?? now();
    const jobs = [];
    if (reachability && probe && Number.isSafeInteger(ts)) {
      const source = 'reachability/' + probe.host_id;
      jobs.push(track(source, () => journal.update(source, state =>
        reachabilityState(state, probe.host_id, probe.reachable, ts, loss, enabled))));
    }
    if (inventory && snapshot && (!snapshot.collector_mode || snapshot.collector_mode === 'active') &&
        !snapshot.omitted_sections?.includes('inventory')) {
      const panels = snapshot.panels || [];
      const groups = plans ? planGroups(panels) : [];
      for (const host of snapshot.hosts || []) {
        if (probe && (host.host_id !== probe.host_id || probe.reachable !== true)) continue;
        if (host.stale || host.reachable !== true) continue;
        const source = 'inventory/' + host.host_id;
        const local = panels.filter(panel => panel.host_id === host.host_id);
        const projects = groups.filter(row => row.panel.host_id === host.host_id);
        jobs.push(track(source, () => journal.update(source, previous =>
          inventoryState(previous, local, projects, ts, enabled, host.complete_inventory === true))));
      }
    }
    await Promise.all(jobs);
  }

  async function pollCito() {
    const source = 'cito/' + citoHub;
    const before = journal.state(source);
    const filter = { hub: citoHub, view: 'list', to_kind: 'human', limit: before ? 50 : 1 };
    if (before) filter.after_seq = before.after_seq;
    let page = await citoReader(filter);
    const end = page.high_water_seq;
    if (!Number.isSafeInteger(end) || end < 0 || !Array.isArray(page.messages)) throw new Error('Invalid Cito high-water page');
    if (!before) {
      await journal.commit(source, { after_seq: end });
      return;
    }
    // Retention can temporarily empty the table. SQLite's native allocation
    // remains monotonic even if max(seq) is lower in the remaining rows.
    if (end <= before.after_seq) return;
    const pages = [page.messages];
    while (page.next_cursor) {
      if (closed) return;
      page = await citoReader({ ...filter, cursor: page.next_cursor });
      if (page.high_water_seq !== end || !Array.isArray(page.messages)) throw new Error('Inconsistent Cito page');
      pages.push(page.messages);
    }
    // The reader lists newest first. Emit oldest first, so each committed page
    // can resume from its native cursor after a crash in the middle of catch-up.
    for (let i = pages.length - 1; i >= 0; i--) {
      const events = pages[i].slice().reverse().map(message => {
        if (message.to_kind !== 'human' || !Number.isSafeInteger(message.seq) || !Number.isSafeInteger(message.ts) ||
            !message.cito_signal_id || message.seq > end || message.seq <= before.after_seq) throw new Error('Invalid Cito Human signal');
        return { type: 'cito.human_message', ts_ms: message.ts, dedupe_key: message.cito_signal_id, data: {
          hub: citoHub, seq: message.seq, cito_signal_id: short(message.cito_signal_id, 1024),
          from_label: short(message.from_label || message.from, 512), from_host: short(message.from_host, 256),
          to: short(message.to, 512), to_kind: 'human', summary: short(message.preview, 512),
        } };
      });
      const after_seq = i === 0 ? end : events.at(-1).data.seq;
      await journal.commit(source, { after_seq }, events);
    }
  }

  async function pollTemperature(host) {
    const source = 'temperature/' + host;
    const end = now() + 1;
    if (!journal.state(source)) await journal.commit(source, { last_ms: end - 2, hot: false, since_ms: null });
    const start = journal.state(source).last_ms + 1;
    if (start >= end) return;
    let cursor;
    do {
      if (closed) return;
      const page = await historyQuery({ view: 'samples', host, metrics: ['cpu_temp_c'], start_ms: start, end_ms: end,
        limit: 100, ...(cursor ? { cursor } : {}) });
      if (!Array.isArray(page.samples)) throw new Error('Invalid temperature history page');
      if (page.samples.length) await journal.update(source, previous => temperatureState(previous, host, page.samples, heat, enabled));
      cursor = page.next_cursor;
    } while (cursor);
  }

  function recurring(ms, poll) {
    let running;
    const tick = () => {
      if (!running && !closed) running = poll().finally(() => { running = null; });
      return running;
    };
    const timer = setInterval(tick, ms);
    timer.unref?.();
    timers.push(timer);
    return tick();
  }

  async function start() {
    if (started || closed) return;
    started = true;
    const jobs = [];
    if (enabled.has('cito.human_message') && citoReader) jobs.push(recurring(citoPollMs,
      () => track('cito/' + citoHub, pollCito)));
    if (temperature && historyQuery && hosts.length) jobs.push(recurring(intervalMs, async () => {
      // Limit concurrent archive reads and isolate an unavailable host.
      for (const host of hosts) {
        if (closed) break;
        await track('temperature/' + host, () => pollTemperature(host));
      }
    }));
    await Promise.all(jobs);
  }

  async function close() {
    closed = true;
    for (const timer of timers) clearInterval(timer);
    await Promise.allSettled([...pending]);
  }

  return { start, observe, close, status: () => Object.fromEntries(health) };
}
