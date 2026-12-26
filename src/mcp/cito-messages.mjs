import { execFile } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { clipUtf8, scrubMessage } from '../core/c7-redact.mjs';
import { isCitoHubName } from '../core/cito-model.mjs';

const execute = promisify(execFile);
const pageBytes = 16 * 1024;
const stringField = (description, maxLength) => ({ type: 'string', minLength: 1, maxLength, description });
const integerField = (description, minimum, maximum) => ({ type: 'integer', minimum, maximum, description });
const properties = {
  view: { type: 'string', enum: ['list', 'get'], default: 'list' },
  hub: stringField('Exact configured trusted Hub name.', 128),
  cito_signal_id: stringField('Get only. Native signal ID from list or fleet_cito.', 512),
  to_kind: { type: 'string', enum: ['human'], description: 'List only. Select Human recipients.' },
  to: stringField('List only. Exact native recipient listener ID returned in to.', 512),
  since_ts: integerField('List only. Inclusive creation time in Unix milliseconds.', 0, Number.MAX_SAFE_INTEGER),
  after_seq: integerField('List only. Only list messages above an earlier high_water_seq.', 0, Number.MAX_SAFE_INTEGER),
  limit: { ...integerField('List page size.', 1, 50), default: 20 },
  cursor: stringField('Continue a list or body page with the same Hub, view and filters.', 4096),
};

export const citoMessagesTool = {
  name: 'fleet_cito_messages',
  description: 'Query retained messages on a configured trusted Cito Hub without acknowledging them. List discovers messages newest first, independent of the live preview window. Get reads one multiline report with credential scrubbing. Follow next_cursor until null to finish. For polling, finish all list pages before saving high_water_seq.',
  inputSchema: { type: 'object', properties, required: ['hub'], additionalProperties: false },
  annotations: { readOnlyHint: true },
};

function normalize(args) {
  if (!args || Array.isArray(args) || typeof args !== 'object') throw new TypeError('Expected message query arguments.');
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(properties, key)) throw new TypeError('Unknown Cito message argument.');
    const field = properties[key];
    if (field.enum && !field.enum.includes(value)) throw new TypeError('Invalid ' + key + '.');
    if (field.type === 'string' && (typeof value !== 'string' || !value.trim() || value.length > field.maxLength)) {
      throw new TypeError('Invalid ' + key + '.');
    }
    if (field.type === 'integer' && (!Number.isSafeInteger(value) || value < field.minimum || value > field.maximum)) {
      throw new TypeError('Invalid ' + key + '.');
    }
  }
  if (!args.hub) throw new TypeError('A configured hub is required.');
  const view = args.view ?? 'list';
  if (view === 'get') {
    if (!args.cito_signal_id) throw new TypeError('get requires cito_signal_id.');
    if (['limit', 'to', 'to_kind', 'since_ts', 'after_seq'].some(key => key in args)) throw new TypeError('List filters are only available with list.');
  } else if (args.cito_signal_id !== undefined) throw new TypeError('cito_signal_id is only available with get.');
  return { ...args, view, limit: args.limit ?? 20 };
}

const sqlText = value => `CAST(X'${Buffer.from(value).toString('hex')}' AS TEXT)`;
const pageKey = args => [args.hub, args.view, args.cito_signal_id ?? null, args.to ?? null,
  args.to_kind ?? null, args.since_ts ?? null, args.after_seq ?? null];
const encode = (args, seq, position) => Buffer.from(JSON.stringify([pageKey(args), seq, position])).toString('base64url');

function decode(args) {
  if (args.cursor === undefined) return null;
  try {
    const [scope, seq, position] = JSON.parse(Buffer.from(args.cursor, 'base64url').toString());
    if (JSON.stringify(scope) !== JSON.stringify(pageKey(args)) || !Number.isSafeInteger(seq) || seq < 1 ||
        !Number.isSafeInteger(position) || position < 1 || (args.view === 'list' && position > seq)) throw new Error();
    return { seq, position };
  } catch { throw new TypeError('Invalid cursor for this Cito message query.'); }
}

function statement(args, cursor, now) {
  // The canonical Hub target is the subject suffix. Only the registered harness
  // identifies Human; display names, channel plugins and ACKs are not reliable.
  const jsonDocument = column => `CASE WHEN json_valid(CAST(${column} AS TEXT)) THEN CAST(${column} AS TEXT) END`;
  const signal = jsonDocument('s.data');
  const kind = `json_extract(${jsonDocument('k.value')}, '$.harness')`;
  const nativeId = `coalesce(s.signal_id, json_extract(${signal}, '$.signal_id'))`;
  const filters = [
    "s.subject GLOB 'cito.signal.*'",
    '(b.cutoff_ms IS NULL OR s.created_ms >= b.cutoff_ms)',
  ];
  if (args.view === 'get') {
    const id = sqlText(args.cito_signal_id);
    filters.push(`(s.signal_id = ${id} OR (s.signal_id IS NULL AND json_extract(${signal}, '$.signal_id') = ${id}))`);
  }
  else {
    filters.push(nativeId + ' IS NOT NULL');
    if (args.to_kind) filters.push(kind + " = 'human'");
    if (args.to) filters.push('s.subject = ' + sqlText('cito.signal.' + args.to));
    if (args.since_ts !== undefined) filters.push('s.created_ms >= ' + args.since_ts);
    if (args.after_seq !== undefined) filters.push('s.seq > ' + args.after_seq);
    if (cursor) filters.push('s.seq < ' + cursor.position);
  }
  return `WITH config AS (
    SELECT coalesce((SELECT json_extract(json_val, '$.max_age') FROM hub_meta
                     WHERE key='stream:CITO_SIGNALS'), 1800000000000) AS age_ns
  ), bounds AS (
    SELECT CASE WHEN age_ns > 0 THEN ${now} - ((age_ns - 1) / 1000000) END AS cutoff_ms,
           CASE WHEN age_ns > 0 THEN (age_ns - 1) / 1000000 + 1 END AS retention_ms,
           ${cursor && args.view === 'list' ? cursor.seq : '(SELECT coalesce(max(seq), 0) FROM hub_signals)'} AS high_water_seq
    FROM config
  ), page AS (
    SELECT s.seq, ${nativeId} AS cito_signal_id, s.created_ms AS ts,
           substr(s.subject, 13) AS recipient, ${kind} AS recipient_kind,
           json_extract(${signal}, '$.from.listener_id') AS sender,
           substr(coalesce(nullif(trim(json_extract(${signal}, '$.from.title')), ''),
             nullif(trim(json_extract(${signal}, '$.from.listener_id')), ''), json_extract(${signal}, '$.from.user')), 1, 256) AS sender_label,
           json_extract(${signal}, '$.from.host_name') AS from_host,
           json_extract(${signal}, '$.message') AS body
    FROM hub_signals s LEFT JOIN hub_kv k ON k.key = substr(s.subject, 13)
    CROSS JOIN bounds b
    WHERE ${filters.join(' AND ')}
    ORDER BY s.seq DESC LIMIT ${args.view === 'get' ? 2 : args.limit + 1}
  )
  SELECT b.*, p.* FROM bounds b LEFT JOIN page p ON 1 ORDER BY p.seq DESC;`;
}

function identity(row) {
  return { seq: row.seq, cito_signal_id: row.cito_signal_id, ts: row.ts,
    from: row.sender, from_label: row.sender_label ? clipUtf8(scrubMessage(row.sender_label), 512) : null,
    from_host: row.from_host, to: row.recipient, to_kind: row.recipient_kind };
}

function listMessages(args, rows, info) {
  const messages = rows.slice(0, args.limit).map(row => {
    if (typeof row.body !== 'string') return { ...identity(row), preview: null, text_truncated: null };
    const line = scrubMessage(row.body).replace(/\s+/gu, ' ').trim();
    const chars = Array.from(line);
    return { ...identity(row), preview: chars.length > 120 ? chars.slice(0, 119).join('') + '…' : line,
      text_truncated: chars.length > 120 };
  });
  const next = rows.length > args.limit ? encode(args, info.high_water_seq, messages.at(-1).seq) : null;
  return { ...info, messages, next_cursor: next };
}

function getMessage(args, rows, info, cursor) {
  if (!rows.length) throw new Error('Message not found within this Hub’s retention window.');
  if (rows.length > 1) throw new Error('Multiple retained messages have this signal ID.');
  const row = rows[0];
  if (typeof row.body !== 'string') throw new Error('This retained signal has no message body.');
  const clean = scrubMessage(row.body);
  const start = cursor?.position ?? 0;
  if (cursor && (cursor.seq !== row.seq || start >= clean.length || /[\uDC00-\uDFFF]/u.test(clean[start]))) {
    throw new TypeError('Invalid cursor for this message body.');
  }
  const message = clipUtf8(clean.slice(start), pageBytes);
  const end = start + message.length;
  const next = end < clean.length ? encode(args, row.seq, end) : null;
  return { ...info, ...identity(row), message, sanitized: row.body !== clean, next_cursor: next };
}

/** One query is one SQLite read transaction, including its retention policy.
 * mode=ro sees committed WAL rows and requires an existing file. */
export function createCitoMessageReader({ hubs = {}, sqliteBin = 'sqlite3', now = Date.now } = {}) {
  if (!hubs || ![Object.prototype, null].includes(Object.getPrototypeOf(hubs))) {
    throw new TypeError('Expected an object mapping trusted Cito Hub names to absolute database paths.');
  }
  if (typeof sqliteBin !== 'string' || !sqliteBin.trim() || sqliteBin.includes('\0')) {
    throw new TypeError('Invalid SQLite executable.');
  }
  const paths = new Map(Object.entries(hubs));
  for (const [hub, path] of paths) {
    if (!isCitoHubName(hub)) throw new TypeError('Invalid Cito Hub name.');
    if (typeof path !== 'string' || path.includes('\0') || !isAbsolute(path)) throw new TypeError('Expected an absolute Cito Hub database path.');
  }
  return async (input = {}) => {
    const args = normalize(input);
    const path = paths.get(args.hub);
    if (!path) throw new TypeError('Cito message access is not configured for this Hub.');
    const cursor = decode(args);
    const ts = now();
    if (!Number.isSafeInteger(ts) || ts < 0) throw new Error('Invalid clock.');
    let result;
    try {
      const uri = pathToFileURL(path);
      uri.searchParams.set('mode', 'ro');
      const { stdout } = await execute(sqliteBin, ['-batch', '-bail', '-init', '/dev/null', '-readonly', '-json',
        '-cmd', '.timeout 1500', uri.href, 'PRAGMA query_only=ON; ' + statement(args, cursor, ts)],
      { timeout: 5000, maxBuffer: 32 * 1024 * 1024, encoding: 'utf8' });
      result = JSON.parse(stdout);
    } catch { throw new Error('The configured Cito Hub message store is unavailable.'); }
    const { cutoff_ms, retention_ms, high_water_seq } = result[0];
    const info = { view: args.view, hub: args.hub, retained_since_ts: cutoff_ms, retention_ms, high_water_seq };
    const rows = result.filter(row => row.seq !== null);
    return args.view === 'get' ? getMessage(args, rows, info, cursor) : listMessages(args, rows, info);
  };
}

