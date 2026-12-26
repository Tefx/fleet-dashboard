import { isAbsolute } from 'node:path';
import { openEventJournal } from './journal.mjs';
import { createEventDelivery, validateWebhook } from './delivery.mjs';
import { createEventMonitor, EVENT_TYPES } from './monitor.mjs';
import { createCitoMessageReader } from '../mcp/cito-messages.mjs';

function selectTypes(value) {
  if (!Array.isArray(value) || !value.length || value.some(type => !EVENT_TYPES.includes(type)) ||
      new Set(value).size !== value.length) throw new TypeError('Invalid or duplicate events.types');
  return value;
}

function positive(value, name) {
  if (!Number.isSafeInteger(value) || value <= 0) throw new TypeError('Invalid events.' + name);
  return value;
}

function webhookEnv(env, name, purpose, wait = false) {
  if (typeof name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new TypeError('Invalid webhook ' + purpose + ' environment variable name');
  }
  const value = Object.hasOwn(env, name) ? env[name] : undefined;
  if (wait && (value === undefined || value === '')) return undefined;
  if (typeof value !== 'string' || !value.length) throw new TypeError('Missing webhook ' + purpose + ' environment variable');
  return value;
}

export function createEventService(config, { historyQuery, hosts, intervalMs = 60_000, maxClients, env = process.env }) {
  if (config === undefined) return undefined;
  if (!isAbsolute(config?.db ?? '')) throw new TypeError('events.db must be an absolute path');
  const { cito, thermal = {}, unreachable = {}, sqliteBin = 'sqlite3' } = config;
  const types = selectTypes(config.types ?? EVENT_TYPES.filter(type =>
    (!type.startsWith('cito.') || cito) && (!type.includes('temperature') || historyQuery)));
  if (cito && ((cito.hub ?? 'Personal') !== 'Personal' || !isAbsolute(cito.db ?? ''))) {
    throw new TypeError('events.cito requires the Personal Hub database path');
  }
  if (types.includes('cito.human_message') && !cito) throw new TypeError('Cito events require events.cito.db');
  if (types.some(t => t.includes('temperature')) && !historyQuery) throw new TypeError('Temperature events require history');
  const high = thermal.highC ?? 85, recover = thermal.recoverC ?? 80;
  if (!Number.isFinite(high) || !Number.isFinite(recover) || recover >= high) throw new TypeError('Invalid temperature thresholds');
  for (const [name, value] of Object.entries({ citoPollMs: cito?.pollMs, thermalDuration: thermal.durationMs,
    thermalGap: thermal.maxGapMs, unreachableDuration: unreachable.durationMs, unreachableGap: unreachable.maxGapMs })) {
    if (value !== undefined) positive(value, name);
  }
  const retentionMs = positive(config.retentionDays ?? 7, 'retentionDays') * 86_400_000;
  const webhooks = [], pendingWebhooks = [];
  const webhookIds = new Set();
  for (const hook of config.webhooks ?? []) {
    if (webhookIds.has(hook.id)) throw new TypeError('Duplicate webhook id');
    webhookIds.add(hook.id);
    if (hook.types !== undefined) selectTypes(hook.types);
    if (hook.waitForSecret !== undefined && typeof hook.waitForSecret !== 'boolean') throw new TypeError('Invalid waitForSecret');
    if (hook.secret !== undefined || ((hook.signatureHeader || hook.waitForSecret) && hook.secretEnv === undefined)) {
      throw new TypeError('Use secretEnv for webhook signing');
    }
    const secret = hook.secretEnv === undefined ? undefined : webhookEnv(env, hook.secretEnv, 'secret', hook.waitForSecret);
    if ((hook.url === undefined) === (hook.urlEnv === undefined)) throw new TypeError('Set exactly one of webhook url and urlEnv');
    const url = hook.urlEnv === undefined ? hook.url : webhookEnv(env, hook.urlEnv, 'URL');
    const resolved = { id: hook.id, url, types: hook.types, signatureHeader: hook.signatureHeader, secret, quietHours: hook.quietHours };
    if (hook.waitForSecret && secret === undefined) {
      // A pending destination has no delivery worker. First activation registers
      // at the tail; an existing destination keeps its previous checkpoint.
      validateWebhook(resolved, { awaitingSecret: true });
      pendingWebhooks.push({ id: hook.id, state: 'awaiting_secret' });
    } else webhooks.push(resolved);
  }
  const requiresReachability = types.some(t => ['host.unreachable', 'host.reachable'].includes(t));
  const requiresRex = requiresReachability || types.some(t => t.startsWith('agent.') || t.startsWith('plan.'));
  let journal, delivery, monitor, ready = false, observationErrors = 0;
  async function start() {
    journal = await openEventJournal({ db: config.db, sqliteBin, retentionMs });
    delivery = await createEventDelivery({ journal, webhooks, maxClients });
    monitor = createEventMonitor({ journal, types, citoHub: 'Personal',
      citoReader: cito && createCitoMessageReader({ hubs: { Personal: cito.db }, sqliteBin: cito.sqliteBin ?? sqliteBin }),
      citoPollMs: cito?.pollMs ?? 2000, historyQuery, hosts: hosts.map(h => h.host_id), intervalMs,
      thermal: { highC: high, recoverC: recover, durationMs: 180_000, maxGapMs: intervalMs * 1.5, ...thermal },
      unreachable: { durationMs: 30_000, maxGapMs: 15_000, ...unreachable }, onError: () => { observationErrors++; } });
    // Archive catch-up can span a long outage. Accept subscribers and Rex
    // observations as soon as the journal and delivery checkpoints are ready.
    monitor.start().catch(() => { observationErrors++; });
    ready = true;
  }
  function observe(snapshot, probe) {
    if (ready && requiresRex) Promise.resolve(monitor.observe(snapshot, probe)).catch(() => { observationErrors++; });
  }
  async function close() {
    ready = false;
    try { await monitor?.close(); }
    finally { try { await delivery?.close(); } finally { await journal?.close(); } }
  }
  function status() {
    const transport = delivery?.status();
    const active = (transport?.webhooks ?? []).map(hook => ({ ...hook, state: 'active' }));
    return { ready, types, observation_errors: observationErrors, sources: monitor?.status() ?? {}, ...transport,
      webhooks: [...active, ...pendingWebhooks] };
  }
  function stream(req, res) {
    if (ready) return delivery.stream(req, res);
    res.writeHead(503, { 'Retry-After': '2', 'Cache-Control': 'no-store' }).end();
  }
  return { start, observe, close, status, requiresRex, requiresReachability, stream };
}
