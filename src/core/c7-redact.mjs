const SHELL_STOP = /[ \n;&|<>()]/;
const KV_STOP = /[ \n;,]/;
const HEADER = /(?:(?:proxy-)?authorization|cookie|set-cookie|x-api-key) *:/iy;
const BASIC_BEARER = /(?:basic|bearer)(?: *: *| +)/iy;
const OPTION = /(--(?:header|user|proxy-user|oauth2-bearer))(?:=| +)|(-[hu]) */iy;
// A failed scheme probe cannot restart inside a maximal scheme-character run.
const URL_SPAN = /(?<![a-z\d+.-])[a-z][a-z\d+.-]*:\/\/[^ \n<>"'`]+/i;
const REDACTED = '[redacted]';
const REDACTED_URL = '[redacted URL]';

function spaceEnd(source, i) {
  while (source[i] === ' ') i++;
  return i;
}

const isQuote = (c) => c === '"' || c === "'";

// Quotes and escapes cannot extend a word past a physical line.
function quoteEnd(source, start) {
  const quote = source[start];
  let i = start + 1;
  for (; i < source.length && source[i] !== '\n'; i++) {
    if (source[i] === quote) return i + 1;
    if (quote === '"' && source[i] === '\\' && i + 1 < source.length && source[i + 1] !== '\n') i++;
  }
  return i;
}

function wordEnd(source, start, stop = SHELL_STOP) {
  let i = start;
  for (; i < source.length && !stop.test(source[i]);) {
    if (isQuote(source[i])) {
      i = quoteEnd(source, i);
      continue;
    }
    if (source[i] === '\\' && i + 1 < source.length && source[i + 1] !== '\n') i++;
    i++;
  }
  return i;
}

function credentialEnd(source, start) {
  const quoted = isQuote(source[start]);
  const body = quoted ? spaceEnd(source, start + 1) : start;
  HEADER.lastIndex = body;
  if (HEADER.test(source)) {
    if (quoted) return wordEnd(source, start);
    // An unquoted credential header has no reliable value delimiter besides the line break.
    const lineEnd = source.indexOf('\n', HEADER.lastIndex);
    return lineEnd === -1 ? source.length : lineEnd;
  }
  BASIC_BEARER.lastIndex = body;
  if (!BASIC_BEARER.test(source)) return start;
  if (quoted) return wordEnd(source, start);
  const value = BASIC_BEARER.lastIndex;
  const end = wordEnd(source, value);
  return end !== value ? end : start;
}

function withUrlSpans(source, candidates) {
  return source.includes('://') ? new RegExp(`(${URL_SPAN.source})|${candidates.source}`, 'gi') : candidates;
}

function scrubStructured(source) {
  const candidates = withUrlSpans(source, /(?<!\w)[abcpsx]|["']|(?<![^ \n;&|()])-/gi);
  const parts = [];
  let copied = 0;
  for (let match; (match = candidates.exec(source));) {
    const start = match.index;
    let end;
    let marker = REDACTED;
    if (match[1]) {
      // A credential value starting with // can also look like a URL scheme.
      HEADER.lastIndex = start;
      if (HEADER.test(source)) {
        end = credentialEnd(source, start);
      } else {
        if (!/[@?#]|auth|token|secret|password/i.test(match[1])) continue;
        end = candidates.lastIndex;
        marker = REDACTED_URL;
      }
    } else if (match[0] === '-') {
      OPTION.lastIndex = start;
      const option = OPTION.exec(source);
      if (!option) continue;
      const value = spaceEnd(source, OPTION.lastIndex);
      const flag = option[1] ?? option[2];
      const name = flag.toLowerCase();
      if (name === '--header' || name === '-h') {
        end = credentialEnd(source, value);
        if (isQuote(source[value])) marker = `${flag} ${REDACTED}`;
      } else {
        end = wordEnd(source, value);
      }
      if (end === value) continue;
    } else {
      end = credentialEnd(source, start);
      if (end === start) continue;
    }
    parts.push(source.slice(copied, start), marker);
    copied = candidates.lastIndex = end;
  }
  return parts.length ? parts.join('') + source.slice(copied) : source;
}

function scrubMatches(source, candidates, valueEnd) {
  const parts = [];
  let copied = 0;
  for (let match; (match = candidates.exec(source));) {
    const after = candidates.lastIndex;
    const end = valueEnd(match, after);
    if (end === after) continue;
    parts.push(source.slice(copied, match.index), REDACTED);
    copied = candidates.lastIndex = end;
  }
  return parts.length ? parts.join('') + source.slice(copied) : source;
}

function scrubJsonCredentials(source) {
  const key = /(?<!\\)("(?:[^"\\\n]|\\[^\n])*")[ \n]*:[ \n]*(?=")/g;
  const credential = /^(?:api[ _-]?key|(?:access|refresh)[ _-]?token|token|secret|password|passwd|(?:proxy-)?authorization|bearer|x-api-key|(?:set-)?cookie)$/i;
  return scrubMatches(source, key, ([, raw], after) => {
    let decoded;
    try { decoded = JSON.parse(raw); } catch { return after; }
    return credential.test(decoded) ? quoteEnd(source, after) : after;
  });
}

function scrubAssignments(source, prose) {
  // Failed identifier probes cannot restart inside a run. Standalone URLs are
  // not assignments, though an assignment can still have a URL as its value.
  const key = prose
    ? /(?<![\w.-])(?:--)?(?:[\w.-]+[_-])?(?:api[ _-]?key|access[ _-]?token|refresh[ _-]?token|token|password|passwd|secret)\b["']?(?: *[:=] *| +)/gi
    : /(?<![\w.-])(?:--)?(?:(?:api[ _-]?key|access[ _-]?token|refresh[ _-]?token|token|password|passwd|secret)\b["']?(?: *[:=] *| +)|[a-z_][\w.-]* *= *)/gi;
  return scrubMatches(source, withUrlSpans(source, key), (match, after) => {
    if (match[1]) return after;
    return source.startsWith(REDACTED_URL, after) ? after + REDACTED_URL.length : wordEnd(source, after, KV_STOP);
  });
}

function scrubTokens(source) {
  // Consume a full first segment even when its tail fails. In particular,
  // a hyphen inside a segment must not restart a failed scan at another eyJ.
  const jwt = /\beyJ[\w-]+/g;
  const tail = /\.[\w-]+\.[\w-]+/y;
  return scrubMatches(source, jwt, (_match, after) => {
    tail.lastIndex = after;
    return tail.test(source) ? tail.lastIndex : after;
  }).replace(/\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA)[\w-]+/g, REDACTED);
}

/** Clip well-formed display text without splitting a UTF-8 code point. This does not redact. */
export function clipUtf8(text, maxBytes) {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  let used = 0;
  let end = 0;
  for (const char of text) {
    used += Buffer.byteLength(char, 'utf8');
    if (used > maxBytes) break;
    end += char.length;
  }
  return text.slice(0, end);
}

function scrubText(text, prose) {
  const lines = text.replace(/\r\n?/g, '\n').replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, ' ');
  return scrubTokens(scrubAssignments(scrubStructured(scrubJsonCredentials(lines)), prose));
}

/** Keep paragraphs and ordinary report values such as "passed=12". */
export function scrubMessage(text) {
  return scrubText(text, true).toWellFormed();
}

/**
 * Scrub the complete string before formatting or taking its UTF-8 prefix.
 * Terminal callers must remove VT sequences before calling; this module does not interpret ANSI.
 * `format` is an optional projection of the already-scrubbed lines (e.g. a Nunc slot heading).
 */
export function preview(text, maxBytes = Infinity, format = (lines) => lines) {
  if (typeof text !== 'string') return '';
  const clean = scrubText(text, false);
  return clipUtf8(format(clean).replace(/\n+/g, ' ').trim().toWellFormed(), maxBytes);
}

/** Join identifiers only if they survive the C7 preview unchanged; otherwise omit them. */
export function previewIdentity(text, maxBytes) {
  return typeof text === 'string' && text.length > 0 && Buffer.byteLength(text, 'utf8') <= maxBytes &&
    preview(text, maxBytes) === text ? text : undefined;
}

const legacyToolPrefix = /^(?:[\t ]*(?:🧪|🐚|📖|✍|🔎|🔍|🧭|🚀|📡|📋|✅|📐|🔧|🛠)[\uFE0E\uFE0F]?[\u{1F3FB}-\u{1F3FF}]?(?![\u200D\uFE0E\uFE0F\u{1F3FB}-\u{1F3FF}])(?=$|[\t ]|[^\x00-\x7F])[\t ]*)+/u;

/** Only for tool/activity fields at ingress. Never apply to prompts, messages or other prose. */
export function stripLegacyToolEmoji(text) {
  return typeof text === 'string' ? text.replace(legacyToolPrefix, '') : '';
}
