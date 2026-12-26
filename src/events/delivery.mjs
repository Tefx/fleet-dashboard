import { createHmac } from 'node:crypto';
import { validateHeaderName } from 'node:http';
import { isEventType } from './journal.mjs';
import { createQuietHours } from './quiet-hours.mjs';

const streamHeaders = { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform',
  'X-Accel-Buffering': 'no', 'X-Content-Type-Options': 'nosniff' };
const jsonHeaders = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
const gap = journal => ({ error: 'event_gap', oldest_cursor: journal.id(journal.floor), latest_cursor: journal.id(journal.tail) });
const json = (res, status, value) => res.writeHead(status, jsonHeaders).end(JSON.stringify(value));

function validateTypes(types) {
  return Array.isArray(types) && types.length > 0 && types.length <= 64 && types.every(isEventType);
}
function parseCursor(raw, journal) {
  if (raw === undefined) return journal.tail;
  if (typeof raw !== 'string' || !/^(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}:)?(?:0|[1-9]\d*)$/i.test(raw)) throw new TypeError('Invalid Last-Event-ID');
  const fields = raw.split(':');
  const seq = Number(fields.pop());
  if (fields.length && fields[0] !== journal.epoch) {
    const err = new RangeError('Journal changed'); err.code = 'EVENT_GAP'; throw err;
  }
  journal.checkCursor(seq);
  return seq;
}
function rejectHeader(name) {
  return ['host', 'connection', 'authorization', 'cookie', 'content-type', 'content-length', 'content-encoding',
    'transfer-encoding', 'idempotency-key', 'expect', 'upgrade', 'trailer', 'te'].includes(name) ||
    name.startsWith('proxy-') || name.startsWith('sec-');
}
export function validateWebhook(hook, { awaitingSecret = false } = {}) {
  if (!hook || typeof hook.id !== 'string' || !/^[A-Za-z0-9_.-]{1,100}$/.test(hook.id)) throw new TypeError('Invalid webhook id');
  let url;
  try { url = new URL(hook.url); } catch { throw new TypeError('Invalid webhook URL'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) throw new TypeError('Invalid webhook URL');
  if (hook.types !== undefined && !validateTypes(hook.types)) throw new TypeError('Invalid webhook event types');
  if (hook.secret !== undefined && (typeof hook.secret !== 'string' || !hook.secret.length)) throw new TypeError('Invalid webhook secret');
  if (hook.signatureHeader !== undefined) {
    if ((!hook.secret && !awaitingSecret) || typeof hook.signatureHeader !== 'string') throw new TypeError('A custom signature header requires a secret');
    validateHeaderName(hook.signatureHeader);
    if (rejectHeader(hook.signatureHeader.toLowerCase())) throw new TypeError('Reserved webhook signature header');
  }
  if (hook.quietHours !== undefined) return createQuietHours(hook.quietHours);
}

// Consumers advance from the durable journal. A slow stream never holds back observation or buffers an unbounded queue.
export async function createEventDelivery({ journal, webhooks = [], maxClients = 16, heartbeatMs = 15000,
  stallMs = 15000, timeoutMs = 5000, retryMs = 1000, maxRetryMs = 300000, maxAttempts = 8, fetchImpl = globalThis.fetch, now = Date.now }) {
  if (!Array.isArray(webhooks) || new Set(webhooks.map(w => w.id)).size !== webhooks.length) throw new TypeError('Duplicate or invalid webhook ids');
  const workers = webhooks.map(hook => ({ hook, quietDelay: validateWebhook(hook), quietUntil: null, job: null, timer: null }));
  for (const val of [maxClients, heartbeatMs, stallMs, timeoutMs, retryMs, maxRetryMs, maxAttempts]) {
    if (!Number.isSafeInteger(val) || val <= 0) throw new TypeError('Invalid event delivery limit');
  }
  const checkpoints = await journal.configureWebhooks(webhooks.map(w => w.id));
  const streams = new Set(), stop = new AbortController();
  let closed = false;

  function release(c) {
    if (!streams.delete(c)) return;
    clearTimeout(c.stall);
    c.res.off('drain', c.drain);
  }
  function write(c, wire) {
    if (!streams.has(c) || c.res.destroyed) return false;
    if (c.res.write(wire)) return true;
    c.stall = setTimeout(() => c.res.destroy(), stallMs);
    c.stall.unref();
    return false;
  }
  function wakeStream(c) {
    if (closed || c.pumping || c.stall || !streams.has(c)) return;
    c.pumping = (async () => {
      while (!closed && streams.has(c) && !c.stall && c.cursor < journal.tail) {
        const page = await journal.read(c.cursor, c.types);
        if (!streams.has(c)) return;
        for (const e of page.events) {
          c.cursor = c.sentCursor = e.event_seq;
          if (!write(c, `id: ${e.event_id}\nevent: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)) return;
        }
        c.cursor = page.cursor;
      }
    })().catch(err => {
      if (!streams.has(c)) return;
      if (err.code === 'EVENT_GAP') c.res.end(`event: gap\ndata: ${JSON.stringify(gap(journal))}\n\n`);
      else c.res.destroy();
      release(c);
    }).finally(() => {
      c.pumping = null;
      if (streams.has(c) && c.cursor < journal.tail) wakeStream(c);
    });
  }
  function stream(req, res) {
    if (closed) return json(res, 503, { error: 'Event stream unavailable' });
    if (!['GET', 'HEAD'].includes(req.method)) return res.writeHead(405, { Allow: 'GET, HEAD' }).end();
    const p = new URL(req.url, 'http://localhost').searchParams;
    const types = p.has('types') ? p.get('types').split(',') : null;
    if (types && (!validateTypes(types) || p.getAll('types').length > 1)) return json(res, 400, { error: 'Invalid event types' });
    let cursor;
    try { cursor = parseCursor(req.headers['last-event-id'], journal); }
    catch (err) { return err.code === 'EVENT_GAP' ? json(res, 410, gap(journal)) : json(res, 400, { error: 'Invalid Last-Event-ID' }); }
    if (streams.size >= maxClients) return res.writeHead(503, { ...jsonHeaders, 'Retry-After': '5' }).end();
    if (req.method === 'HEAD') return res.writeHead(200, streamHeaders).end();
    const c = { cursor, sentCursor: cursor, types, res, pumping: null, stall: null };
    c.drain = () => { clearTimeout(c.stall); c.stall = null; wakeStream(c); };
    res.on('drain', c.drain);
    res.once('close', () => release(c));
    streams.add(c);
    res.writeHead(200, streamHeaders);
    write(c, `id: ${journal.id(cursor)}\n: connected\n\n`);
    wakeStream(c);
  }

  async function send(hook, item, attemptAt) {
    const body = JSON.stringify(item);
    const headers = { 'Content-Type': 'application/json', 'Idempotency-Key': item.event_id };
    if (hook.secret) {
      const t = Math.floor(attemptAt / 1000);
      const mac = createHmac('sha256', hook.secret).update(t + '.' + body, 'utf8').digest('hex');
      headers[hook.signatureHeader || 'X-Fleet-Signature'] = `t=${t},v1=${mac}`;
    }
    try {
      const response = await fetchImpl(hook.url, { method: 'POST', body, headers, redirect: 'manual',
        signal: AbortSignal.any([stop.signal, AbortSignal.timeout(timeoutMs)]) });
      const retryAfter = response.headers.get('retry-after');
      const seconds = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - now();
      // No response payload is needed; a receiver may send an arbitrarily large body.
      await response.body?.cancel();
      return { ok: response.ok, retryable: [408, 429].includes(response.status) || response.status >= 500,
        delay: Number.isFinite(seconds) ? Math.max(0, seconds) : 0, reason: 'HTTP ' + response.status };
    } catch {
      return { ok: false, retryable: true, delay: 0, reason: 'Network error or timeout' };
    }
  }
  function schedule(w, ms) {
    clearTimeout(w.timer);
    w.timer = setTimeout(() => { w.timer = null; kick(w); }, Math.max(1, ms));
    w.timer.unref();
  }
  async function deliver(w) {
    while (!closed && w.cursor < journal.tail) {
      if (w.cursor < journal.floor) {
        const msg = 'Cursor expired before webhook resumed';
        await journal.acknowledge(w.hook.id, journal.floor, msg);
        w.cursor = journal.floor; w.failures++; w.last_failure = msg; w.last_failed_seq = journal.floor;
      }
      const page = await journal.read(w.cursor, w.hook.types, 1);
      if (closed) return;
      const item = page.events[0];
      // Classify by occurrence time so the same destination decision survives
      // an earlier retry, a late source observation or a restart after opening.
      if (!item || w.quietDelay?.skipsEvent(item.ts_ms)) {
        await journal.acknowledge(w.hook.id, page.cursor); w.cursor = page.cursor;
        w.retry_seq = null; w.attempts = w.retry_at_ms = 0; continue;
      }
      const attemptAt = now();
      const quietMs = w.quietDelay?.(attemptAt) ?? 0;
      const backoffMs = w.retry_seq === item.event_seq ? w.retry_at_ms - attemptAt : 0;
      w.quietUntil = quietMs ? attemptAt + quietMs : null;
      if (backoffMs > 0 || quietMs > 0) {
        schedule(w, Math.max(backoffMs, quietMs));
        return;
      }
      const outcome = await send(w.hook, item, attemptAt);
      if (closed) return; // Another process can retry this event with its original idempotency key.
      const attempts = (w.retry_seq === item.event_seq ? w.attempts : 0) + 1;
      if (!outcome.ok && outcome.retryable && attempts < maxAttempts) {
        const delay = Math.min(maxRetryMs, Math.max(outcome.delay, retryMs * 2 ** Math.min(30, attempts - 1)));
        const retryAt = now() + delay;
        await journal.retry(w.hook.id, item.event_seq, attempts, retryAt);
        w.retry_seq = item.event_seq; w.attempts = attempts; w.retry_at_ms = retryAt;
        schedule(w, delay); return;
      }
      await journal.acknowledge(w.hook.id, item.event_seq, outcome.ok ? null : outcome.reason);
      w.cursor = item.event_seq; w.retry_seq = null; w.attempts = w.retry_at_ms = 0;
      if (!outcome.ok) { w.failures++; w.last_failed_seq = item.event_seq; w.last_failure = outcome.reason; }
    }
  }
  function kick(w) {
    if (closed || w.job || w.timer || w.cursor >= journal.tail) return;
    w.job = deliver(w).then(() => { w.problem = null; }).catch(() => {
      w.problem = 'Event delivery checkpoint unavailable'; if (!closed) schedule(w, retryMs);
    }).finally(() => { w.job = null; if (!closed && !w.timer && w.cursor < journal.tail) kick(w); });
  }
  for (const w of workers) Object.assign(w, checkpoints.find(row => row.id === w.hook.id));
  const unsubscribe = journal.subscribe(() => { for (const c of streams) wakeStream(c); for (const w of workers) kick(w); });
  const heartbeat = setInterval(() => {
    for (const c of streams) {
      if (c.stall || c.pumping) continue;
      // A filtered stream can stay quiet past retention. Carry skipped IDs on a comment without dispatching an event.
      const checkpoint = c.cursor > c.sentCursor ? 'id: ' + journal.id(c.cursor) + '\n' : '';
      c.sentCursor = c.cursor;
      write(c, ': heartbeat\n' + checkpoint + '\n');
    }
  }, heartbeatMs);
  heartbeat.unref();
  for (const w of workers) kick(w);
  return {
    stream,
    status: () => ({ connected_clients: streams.size, latest_event_seq: journal.tail,
      webhooks: workers.map(({ hook, cursor, attempts, retry_at_ms, quietUntil, failures, last_failed_seq, last_failure, problem }) =>
        ({ id: hook.id, cursor, attempts, retry_at_ms, ...(hook.quietHours && { quiet_until_ms: quietUntil }),
          failures, last_failed_seq, last_failure, problem: problem || null })) }),
    async close() {
      closed = true; stop.abort(); unsubscribe(); clearInterval(heartbeat);
      for (const c of streams) { c.res.end(); release(c); }
      for (const w of workers) clearTimeout(w.timer);
      await Promise.all(workers.map(w => w.job));
    },
  };
}
