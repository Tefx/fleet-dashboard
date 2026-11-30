import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, open } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { promisify, stripVTControlCharacters } from 'node:util';
import { validHostSys } from '../src/core/host-sys.mjs';
import { personaIcon } from '../src/core/persona.mjs';
import { createHostSysSampler } from '../src/collectors/host-sys.mjs';

const MAX_RECORD_BYTES = 1_800;
const MAX_PLAN_BYTES = 1024 * 1024;
const PULSE_MS = 5_000;
const TRAIL_LIMIT = 8;
const GIT_COOLDOWN_MS = 10_000;
const gitExec = promisify(execFile);
const SUPERVISOR_SYMBOL = Symbol.for('larva.0.9.native-subagent-supervisor');
const BEGIN = '\x1b]7501;';
const END = '\x1b\\';

const object = (value) => value && typeof value === 'object' && !Array.isArray(value)
  ? value : {};
const text = (value) => typeof value === 'string' ? value : '';
const plain = (value) => stripVTControlCharacters(text(value)).replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').trim();
const bytes = (value) => Buffer.byteLength(value, 'utf8');

function clip(value, limit) {
  if (bytes(value) <= limit) return value;
  let used = 0;
  let end = 0;
  for (const char of value) {
    used += bytes(char);
    if (used > limit) break;
    end += char.length;
  }
  return value.slice(0, end);
}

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

function scrubAssignments(source) {
  // Failed identifier probes cannot restart inside a run. Standalone URLs are
  // not assignments, though an assignment can still have a URL as its value.
  const key = /(?<![\w.-])(?:--)?(?:(?:api[ _-]?key|access[ _-]?token|refresh[ _-]?token|token|password|passwd|secret)\b["']?(?: *[:=] *| +)|[a-z_][\w.-]* *= *)/gi;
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

// C7: sanitize the complete string before measuring or clipping any preview.
// Tool arguments, tool error messages, and raw tool output are never used as previews.
function preview(value, limit, format = (lines) => lines) {
  const lines = stripVTControlCharacters(text(value)).replace(/\r\n?/g, '\n')
    .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, ' ');
  const clean = scrubTokens(scrubAssignments(scrubStructured(scrubJsonCredentials(lines))));
  return clip(format(clean).replace(/\n+/g, ' ').trim().toWellFormed(), limit);
}

// These identifiers participate in exact downstream joins: omit, never clip or rewrite.
function identity(value, limit) {
  return typeof value === 'string' && value.length > 0 && bytes(value) <= limit &&
    preview(value, limit) === value ? value : undefined;
}

function frame(id, state, app, msg, title, progress) {
  const parts = [...(id ? [`id=${id}`] : []), `state=${state}`];
  if (app) parts.push(`app=${app}`);
  if (progress !== undefined) parts.push(`progress=${progress}`);
  if (title) parts.push(`title=${Buffer.from(title).toString('base64')}`);
  if (msg) parts.push(`msg=${Buffer.from(msg).toString('base64')}`);
  return BEGIN + parts.join(':') + END;
}

// Fit JSON as a record, not as text. The budget includes base64 and OSC framing.
function structured(id, app, payload, lists = [], title, progress, optionalText = []) {
  const encode = () => frame(id, 'idle', app, JSON.stringify({ v: 1, ...payload }), title, progress);
  let out = encode();
  for (const list of lists) {
    const { rows = list, min = 0 } = list;
    while (rows.length > min && bytes(out) > MAX_RECORD_BYTES) {
      rows.pop();
      out = encode();
    }
  }
  for (const key of optionalText) {
    if (bytes(out) <= MAX_RECORD_BYTES) break;
    if (payload[key]) {
      payload[key] = '';
      out = encode();
    }
  }
  return bytes(out) <= MAX_RECORD_BYTES ? out : undefined;
}

const ID = /^[\w./-]+$/;
const doneStep = ({ status }) => ['done', 'completed', 'skipped'].includes(status);
const claimedStep = ({ status }) => status === 'claimed' || status === 'in_progress';
const pendingStep = ({ status }) => status === 'pending' || status === 'rejected' || status === 'locked';

function scalar(raw) {
  const value = raw.trim();
  const quoted = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*')\s*(?:#.*)?$/.exec(value)?.[1];
  if (quoted?.startsWith('"')) {
    try { return JSON.parse(quoted); } catch { return ''; }
  }
  if (quoted) return quoted.slice(1, -1).replace(/''/g, "'");
  return value.startsWith('#') ? '' : value.replace(/[ \t]#.*$/, '').trimEnd();
}

// Port the terminal projection for Vectl's block lists, not a general YAML parser.
// Read only indexed scalar fields and dependency IDs; never project descriptions/evidence.
function projectPlan(source, claims = new Map()) {
  let project = '';
  const phases = [];
  let phase;
  let step;
  let inPhases = false;
  let phaseIndent;
  let stepIndent;
  let stepsKey;
  let depsIndent;
  let skipBlock;
  let label;
  for (const line of source.split(/\r?\n/)) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const indent = /^ */.exec(line)[0].length;
    if (label && indent > label.indent) {
      // Preserve physical lines until C7 sanitizes the complete label.
      label.parts.push(line.trim());
      continue;
    }
    if (label) {
      label.row.name = scalar(label.parts.join('\n'));
      label = undefined;
    }
    if (skipBlock !== undefined && indent > skipBlock) continue;
    skipBlock = undefined;
    if (/^phases:\s*(?:#.*)?$/.test(line)) { inPhases = true; continue; }
    if (!inPhases) {
      if (line.startsWith('project:')) project = scalar(line.slice(8));
      continue;
    }
    if (/^[\w-]+:/.test(line)) break;
    const item = /^ *- id: +(.*)$/.exec(line);
    if (item) {
      const id = scalar(item[1]);
      if (phaseIndent === undefined && (indent === 0 || indent === 2)) phaseIndent = indent;
      if (indent === phaseIndent) {
        if (!ID.test(id)) return null;
        phase = { id, status: '', steps: [] };
        phases.push(phase);
        step = stepsKey = stepIndent = depsIndent = undefined;
      } else if (phase && (indent === stepsKey || indent === stepsKey + 2)) {
        stepIndent ??= indent;
        if (indent === stepIndent) {
          if (!ID.test(id)) return null;
          step = { id, status: '', depends_on: [] };
          phase.steps.push(step);
          depsIndent = undefined;
        }
      }
      continue;
    }
    if (depsIndent !== undefined && indent >= depsIndent) {
      const dep = /^ *- +(.*)$/.exec(line);
      if (dep) {
        const id = scalar(dep[1]);
        if (ID.test(id)) step.depends_on.push(id);
        continue;
      }
    }
    depsIndent = undefined;
    const field = /^ *([\w-]+):[ \t]*(.*)$/.exec(line);
    if (!phase || !field) continue;
    const [, key, raw] = field;
    let row;
    if (indent === phaseIndent + 2) {
      stepsKey = key === 'steps' ? indent : undefined;
      step = stepIndent = undefined;
      row = phase;
    } else if (step && indent === stepIndent + 2) row = step;
    if (!row) continue;
    if (key === 'name') {
      if (/^[|>]/.test(raw)) skipBlock = indent;
      else label = { row, indent, parts: [raw] };
    } else if (key === 'status') row.status = scalar(raw);
    else if (row === step && (key === 'agent' || key === 'claimed_by')) row[key] = scalar(raw);
    else if (row === step && key === 'locked') row.locked = scalar(raw) === 'true';
    else if (row === step && key === 'depends_on') {
      const value = scalar(raw);
      if (!value) depsIndent = indent;
      else if (value.startsWith('[') && value.endsWith(']')) {
        row.depends_on = value.slice(1, -1).split(',').map(scalar).filter((id) => ID.test(id));
      }
    } else if (!(row === phase && key === 'steps')) skipBlock = indent;
  }
  if (label) label.row.name = scalar(label.parts.join('\n'));
  if (!phases.length || phases.some((p) => !ID.test(p.status) || p.steps.some((s) => !ID.test(s.status)))) return null;

  const doneIds = new Set();
  for (const p of phases) {
    p.done = p.claimed = 0;
    for (const s of p.steps) {
      if (doneStep(s)) { p.done++; doneIds.add(s.id); doneIds.add(`${p.id}.${s.id}`); }
      const claim = claims.get(s.id) ?? claims.get(`${p.id}.${s.id}`);
      if (s.status === 'pending' && claim) { s.status = 'claimed'; s.claimed_by = claim.agent; }
      if (claimedStep(s)) p.claimed++;
    }
    if (p.status === 'completed') p.status = 'done';
    if (p.status === 'pending' && p.claimed) p.status = 'in_progress';
  }
  const remaining = phases.filter((p) => p.status !== 'done');
  const selected = remaining.find((p) => p.status === 'in_progress' || p.claimed) ??
    remaining.find((p) => p.status === 'pending') ?? remaining[0];
  const pipeline = [];
  const trail = [];
  const tail = phases.at(-1);
  let activePhase;
  let last_phase = null;
  for (const p of phases) {
    const id = identity(p.id, 128);
    if (!id) continue;
    const inPipeline = p.status !== 'done' && pipeline.length < 6;
    if (trail.length === TRAIL_LIMIT && !inPipeline && p !== selected && p !== tail) continue;
    const status = preview(p.status, 24);
    if (trail.length < TRAIL_LIMIT) trail.push({ id, status, total_steps: p.steps.length, done_steps: p.done });
    if (inPipeline || p === selected || p === tail) {
      const name = preview(p.name, 48);
      const total = p.steps.length;
      const row = { id, name, status, done: p.done, claimed: p.claimed, total };
      if (inPipeline) pipeline.push(row);
      if (p === selected) activePhase = row;
      if (p === tail) last_phase = { id, name, done: p.done, total };
    }
  }
  let active = null;
  if (activePhase) {
    const priority = [[], [], []];
    for (const step of selected.steps) {
      const locked = Boolean(step.locked || step.status === 'locked' || step.depends_on.some((dep) => !doneIds.has(dep)));
      const tier = claimedStep(step) ? 0 : pendingStep(step) ? (locked ? 2 : 1) : -1;
      if (tier >= 0) priority[tier].push({ step, locked });
    }
    const unfinished = priority.flat();
    const steps = unfinished.slice(0, 12).flatMap(({ step, locked }) => {
      const id = identity(step.id, 128);
      const depends_on = step.depends_on.map((dep) => identity(dep, 128));
      // An incomplete edge list would advertise a different DAG. Omit the row instead.
      if (!id || depends_on.includes(undefined)) return [];
      return { id, name: preview(step.name, 44), status: preview(step.status, 24),
        agent: preview(step.claimed_by || step.agent, 32) || undefined, locked: !claimedStep(step) && locked, depends_on };
    });
    active = { ...activePhase, steps, omitted_steps: unfinished.length - steps.length };
  }
  const sum = (rows, value) => rows.reduce((total, row) => total + value(row), 0);
  const countSteps = (p) => p.steps.length;
  return {
    project: preview(project || 'plan', 64), complete: remaining.length === 0,
    total_phases: phases.length, done_phases: phases.length - remaining.length,
    total_steps: sum(phases, countSteps), done_steps: sum(phases, (p) => p.done),
    rem_total_steps: sum(remaining, countSteps), rem_done_steps: sum(remaining, (p) => p.done),
    rem_claimed_steps: sum(remaining, (p) => p.claimed), more_phases: remaining.length - pipeline.length,
    pipeline, active, last_phase, phases: trail,
  };
}

async function readBounded(path, limit = MAX_PLAN_BYTES) {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > limit) return null;
    const buffer = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    return bytesRead === stat.size ? buffer.toString('utf8', 0, bytesRead) : null;
  } finally { await file.close(); }
}

async function readPlan(cwd) {
  const override = process.env.VECTL_PLAN_PATH;
  if (override !== undefined) {
    const source = override && await readBounded(resolve(cwd, override)).catch(() => null);
    return source ? projectPlan(source) : null;
  }
  // Check a local plan or the nearest Git root, including its linked worktree's common directory.
  for (let dir = cwd; ; dir = dirname(dir)) {
    const marker = join(dir, '.git');
    const repo = await access(marker).then(() => true, () => false);
    const paths = [];
    const claims = new Map();
    if (repo) {
      const link = /^gitdir: (.+)$/.exec((await readBounded(marker, 4096).catch(() => '') ?? '').trimEnd());
      const gitDir = link ? resolve(dir, link[1]) : marker;
      const common = link ? (await readBounded(join(gitDir, 'commondir'), 4096).catch(() => null))?.trimEnd() : null;
      const commonDir = common ? resolve(gitDir, common) : gitDir;
      if (common) paths.push(join(dirname(commonDir), 'plan.yaml'));
      paths.push(join(dir, 'plan.yaml'));
      try {
        const head = await readBounded(join(gitDir, 'HEAD'), 4096);
        const branch = /^ref: refs\/heads\/(.+)$/.exec(head?.trimEnd())?.[1];
        const data = object(JSON.parse(await readBounded(join(commonDir, 'vectl', 'claims.json'))));
        for (const [key, value] of Object.entries(data)) {
          if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
          const claim = value;
          if (claim.branch && claim.branch !== branch) continue;
          const id = typeof claim.step_id === 'string' ? claim.step_id : key.split(':').at(-1);
          if (ID.test(id)) claims.set(id, claim);
        }
      } catch { /* Claims are optional; the persisted plan is still useful. */ }
    } else if (dir === cwd) paths.push(join(dir, 'plan.yaml'));
    for (const path of paths) {
      try {
        const source = await readBounded(path);
        return source ? projectPlan(source, claims) : null;
      } catch (error) {
        if (object(error).code !== 'ENOENT') return null;
      }
    }
    if (repo || dirname(dir) === dir) return null;
  }
}

function memorySlots(branch) {
  for (let i = branch.length - 1; i >= 0; i--) {
    const entry = branch[i];
    const carrier = entry.type === 'compaction' ? entry.details :
      entry.type === 'custom' && entry.customType === 'nunc.memory' ? entry.data : undefined;
    if (entry.type !== 'compaction' && carrier === undefined) continue;
    const slots = object(object(carrier).nunc).slots;
    return Array.isArray(slots) ? slots : [];
  }
  return [];
}

function larva(statuses, branch) {
  const badge = plain(statuses.get('larva-persona') ?? statuses.get('larva'));
  const saved = branch.findLast((entry) => entry.type === 'custom' && entry.customType === 'larva-active-persona-commit');
  const present = statuses.has('larva-persona') || statuses.has('larva') || statuses.has('larva-subagents') ||
    statuses.has('larva-reminders') || Boolean(saved);
  const label = /^(?:Larva:\s*|🎭\s*(?:⚠️?\s*)?)([\w.-]+)/i.exec(badge)?.[1];
  const persona = identity(label ?? object(saved?.data).persona_id, 80);
  const counts = /^(?:🤖|subagents:)\s*(\d+)(?:\s*·\s*(\d+)\s*🛑)?/iu.exec(plain(statuses.get('larva-subagents')));
  const count = Number(counts?.[1] ?? 0) + Number(counts?.[2] ?? 0);
  return { persona: persona && persona !== 'none' ? persona : 'engineer', sub: Number.isSafeInteger(count) ? count : 0, present };
}

function toolName(value) {
  return clip(preview(value, Infinity).replace(/^mcp__.+__/, ''), 64);
}

export function summarizeToolCall(name, args) {
  const tool = toolName(name);
  const low = tool.toLowerCase();
  if (!tool) return '';
  const rec = object(args);
  if (low === 'bash') {
    return /pytest|cargo\s+test|npm\s+test|node\s+--test|vitest|jest/.test(text(rec.command))
      ? 'Running tests' : 'Running shell command';
  }
  if (['edit', 'write', 'read'].includes(low)) {
    const path = clip(preview(rec.path, Infinity).split(/[\\/]/).at(-1), 44);
    return `${low === 'read' ? 'Reading' : 'Editing'} ${path || 'file'}`;
  }
  if (low === 'grep' || low === 'find') return 'Searching files';
  if (low.includes('codegraph_explore')) return 'Exploring CodeGraph';
  if (low === 'larva_subagent') {
    const target = identity(rec.persona_id, 36);
    return `Dispatching ${target && /^[\w.-]+$/.test(target) ? target : 'subagent'}`;
  }
  if (low === 'larva_subagent_wait' || low === 'larva_subagent_select') return 'Waiting on subagents';
  if (low.includes('vectl_claim')) return 'Claiming Vectl step';
  if (low.includes('vectl_complete')) return 'Completing Vectl step';
  if (low.includes('vectl_mutate')) return 'Updating Vectl plan';
  return clip(tool, 48);
}

// Only the two known receipt tools use this adapter. Results are never rendered as text.
function receipt(value, accepts) {
  const result = object(value);
  const envelope = object(result.structuredContent);
  if (result.isError || result.ok === false || envelope.isError || envelope.ok === false) return {};
  const valid = (row) => !row.isError && row.ok !== false && accepts(row);
  for (const row of [object(envelope.structuredContent), envelope, object(result.details), result]) {
    if (valid(row)) return row;
  }
  const content = envelope.content ?? result.content;
  for (const item of Array.isArray(content) ? content : []) {
    const { type, text: raw } = object(item);
    if (type !== 'text' || typeof raw !== 'string' || bytes(raw) > 8192) continue;
    try {
      const row = object(JSON.parse(raw));
      if (valid(row)) return row;
    } catch { /* Not a structured receipt. */ }
  }
  return {};
}

function messageText(content) {
  return Array.isArray(content) ? content.filter((item) => item?.type === 'text').map((item) => text(item.text)).join('\n') : text(content);
}

function intentPreview(value) {
  // Only treat line-framed attachments and explicit runtime events as wrappers.
  const prompt = text(value).replace(/\r\n?/g, '\n').replace(
    /^[ \t]*<(file|attachment|skill)(?:[ \t]+[^>\n]*)?>[ \t]*\n[\s\S]*?(?:^[ \t]*<\/\1>[ \t]*(?=\n|$)|(?![\s\S]))/gm, '\n').trim();
  if (/^(?:\[(?:TIMER_EVENT|LARVA_SUBAGENT_RESULT)\]|<(?:timer-event|larva-subagent-result)>)(?=\s|$)/i.test(prompt)) return '';
  return preview(prompt, 384);
}

function slotHead(value) {
  return preview(value, 112, (lines) => lines.trimStart().replace(/^(#{1,6} +\S[^\n]*?) *\n\s*(?=\S)/, '$1 · '));
}

const count = (n) => Number.isFinite(n) && n >= 0 ? n : 0;

function usageStats(entries) {
  const stats = { cost: 0, cache: null, turns: 0, in_tok: 0, out_tok: 0, cache_tok: 0 };
  for (const entry of entries) {
    const message = object(entry.message);
    const assistant = entry.type === 'message' && message.role === 'assistant';
    if (assistant) stats.turns++;
    const usage = object(assistant || (entry.type === 'message' && message.role === 'toolResult') ? message.usage :
      ['usage', 'branch_summary', 'compaction'].includes(entry.type) ? entry.usage : null);
    const input = count(usage.input);
    const read = count(usage.cacheRead);
    const write = count(usage.cacheWrite);
    stats.cost += count(object(usage.cost).total ?? usage.cost);
    stats.in_tok += input;
    stats.out_tok += count(usage.output);
    stats.cache_tok += read + write;
    if (assistant && input + read + write > 0) stats.cache = Math.round(read / (input + read + write) * 1000) / 10;
  }
  stats.cost = Number(count(stats.cost).toFixed(2));
  return stats;
}

function formatTokens(n) {
  if (n < 1_000) return String(Math.round(n));
  if (n < 10_000) return `${(n / 1_000).toFixed(1)}k`;
  if (n < 1_000_000) return `${Math.round(n / 1_000)}k`;
  return `${n < 10_000_000 ? (n / 1_000_000).toFixed(1) : Math.round(n / 1_000_000)}M`;
}

function subagentRow(run, now, fallback) {
  const id = preview(run.task_id ?? run.id, 96);
  const persona = preview(run.persona_id ?? run.persona ?? fallback?.persona, 40);
  const status = preview(run.status ?? fallback?.status, 32);
  if (!id || !persona || !status) return null;
  const active_tool = preview(object(run.active_tool).name ?? object(run.active_tool).tool_name ?? run.active_tool, 64);
  const thinking = run.live_thinking ?? run.thinking;
  const start = run.started_at ?? fallback?.started_at;
  const started = typeof start === 'string' ? Date.parse(start) : start;
  const age_s = Math.floor(count(Number.isFinite(started) ? (now - started) / 1000 : run.age_s));
  return { id, persona, status, active_tool: active_tool || undefined,
    thinking: typeof thinking === 'boolean' ? thinking : undefined, age_s };
}

async function captureSubagents(supervisor) {
  try {
    const snapshot = typeof supervisor.status === 'function' ? await supervisor.status({ scope: 'active', limit: 25 }) :
      typeof supervisor.captureFleet === 'function' ? await supervisor.captureFleet() : null;
    const rows = Array.isArray(snapshot) ? snapshot : object(snapshot).runs;
    return Array.isArray(rows) ? rows.slice(0, 25).map(object) : null;
  } catch { return null; }
}

async function sampleGit(cwd, run, signal) {
  const git = async (...args) => {
    signal.throwIfAborted();
    return (await run('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', ...args],
      { cwd, signal, timeout: 3000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024, encoding: 'utf8' })).stdout;
  };
  try {
    const porcelain = await git('status', '--porcelain=v1', '-z', '--no-renames');
    const [gitDir, commonDir] = (await git('rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir')).trimEnd().split('\n');
    const diff = (...revs) => git('diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--numstat', '-z', ...revs, '--');
    const changes = await diff('HEAD').catch(async () => `${await diff('--cached')}${await diff()}`);
    let ins = 0;
    let del = 0;
    for (const item of changes.split('\0')) {
      const row = /^(\d+)\t(\d+)\t/.exec(item);
      if (row) { ins += Number(row[1]); del += Number(row[2]); }
    }
    return { dirty: porcelain.split('\0').length - 1, ins, del, ...(commonDir && gitDir !== commonDir ? { wt: true } : {}) };
  } catch { return null; }
}

function planFrame(plan) {
  const phases = [...plan.phases];
  const pipeline = [...plan.pipeline];
  const steps = [...(plan.active?.steps ?? [])];
  const active = plan.active && { ...plan.active, steps,
    get omitted_steps() { return plan.active.omitted_steps + plan.active.steps.length - steps.length; } };
  return structured('vectl/plan', 'vectl', { ...plan, phases, pipeline, active,
    get more_phases() { return plan.more_phases + plan.pipeline.length - pipeline.length; },
    get omitted() { return plan.total_phases - phases.length; },
  }, [phases, { rows: pipeline, min: 1 }, steps, pipeline], 'Plan',
    plan.complete ? 100 : Math.round(100 * plan.rem_done_steps / (plan.rem_total_steps || 1)), ['project']);
}

function visibleSubagents(s, now) {
  const fallback = [...s.subagents.values()].reverse();
  const rows = s.supervisorRows;
  if (rows) {
    const live = rows.flatMap((run) => {
      const match = fallback.find((f) => f.task_id === (run.task_id ?? run.id) && (!run.run_epoch || run.run_epoch === f.run_epoch));
      return subagentRow(run, now, match) ?? [];
    });
    if (live.length || !rows.length) return live;
  }
  return fallback.map((run) => subagentRow(run, now)).filter(Boolean);
}

export default function rexStatusBridge(pi, {
  createSampler = createHostSysSampler, runGit = gitExec,
  wallClock = Date.now, monotonicClock = () => performance.now(),
  scheduleInterval = setInterval, cancelInterval = clearInterval,
  scheduleTimeout = setTimeout, cancelTimeout = clearTimeout,
} = {}) {
  // Keep sample timestamps epoch-shaped without letting wall-clock jumps affect TTLs.
  const sampleTimeOrigin = wallClock() - monotonicClock();
  let active;

  function send(s, id, sequence) {
    const previous = s.emitted.get(id);
    if (sequence === previous) return;
    try {
      s.write(sequence ?? frame(id, 'clear'));
      if (sequence) s.emitted.set(id, sequence);
      else s.emitted.delete(id);
    } catch { /* The terminal may already be closed. */ }
  }

  function sessionUsage(s, sm, branch, sid) {
    const key = sm.getLeafId && sm.getEntryCount ? JSON.stringify([sid, sm.getLeafId(), sm.getEntryCount()]) : undefined;
    if (key !== undefined && s.usage?.key === key) return s.usage.stats;
    const stats = usageStats(sm.getEntries?.() ?? branch);
    if (key !== undefined) s.usage = { key, stats };
    return stats;
  }

  function publish(s) {
    if (active !== s) return;
    const statuses = s.statuses();
    const branch = s.ctx.sessionManager.getBranch();
    const { persona, sub, present } = larva(statuses, branch);
    const cito = stripVTControlCharacters(text(statuses.get('cito'))).replace(/^[ \t]+/, '');
    const mesh = preview(cito.replace(/^Cito[ \t]*·[ \t]*/i, '').replace(/^💬(?:[ \t]*(\d+\+?))?$/u, (_badge, unread) =>
      unread ? `Cito (${unread.replace('+', '')})` : 'Cito'), 112);
    const slotRows = statuses.has('nunc') ? memorySlots(branch) : [];
    const nuncBadge = /^(?:🧠[ \t]*)?([↻!]?\d+)(?=·|\s|$)/u.exec(plain(statuses.get('nunc')))?.[1];
    const nuncCount = slotRows.length || count(Number(nuncBadge?.replace(/^[↻!]/u, '')));
    const sm = s.ctx.sessionManager;
    const sessionId = sm.getSessionId();
    const sid = identity(sessionId, 128);
    const rem = Number(/\d+/.exec(plain(statuses.get('larva-reminders') ?? statuses.get('reminders')))?.[0] ?? 0);
    const context = s.ctx.getContextUsage?.();
    const winTok = count(context?.contextWindow ?? s.ctx.model?.contextWindow);
    const { cache, cost, ...usage } = sessionUsage(s, sm, branch, sessionId);
    const now = wallClock();
    const children = visibleSubagents(s, now);
    const state = s.blockedKind ? 'blocked' : s.run;
    if (!s.nativeRoot) {
      const headline = state === 'blocked' ? 'Waiting for input' : state === 'error' ? 'Agent run failed' :
        preview(s.ctx.sessionManager.getSessionName(), 144);
      send(s, '', frame('', state, 'pi', headline));
    }
    send(s, 'pi/meta', structured('pi/meta', 'pi', {
      sid, sid_truncated: sessionId && !sid ? true : undefined, blocked_kind: s.blockedKind,
      persona, larva: present || children.length > 0, sub: Math.max(sub, children.length),
      rem: Number.isSafeInteger(rem) ? rem : 0, mesh, sys: s.sys,
      nunc: nuncCount ? nuncBadge || String(nuncCount) : '', nunc_count: nuncCount || undefined,
      ctx: Number.isFinite(context?.percent) ? context.percent : null, win: formatTokens(winTok), cache, cost,
      model: preview(s.ctx.model?.id, 64), provider: preview(s.ctx.model?.provider, 40),
      think: preview(s.ctx.thinkingLevel ?? pi.getThinkingLevel?.(), 16), branch: preview(s.gitBranch(), 40),
      tool: Array.from(s.inFlight.values()).at(-1)?.name ?? '', last: s.last,
    }, [], `${personaIcon(persona)} ${persona}`, undefined, ['last', 'branch', 'model', 'provider', 'think', 'tool', 'mesh']));
    const tools = [...s.tools];
    const inFlight = Array.from(s.inFlight.values()).slice(-TRAIL_LIMIT).reverse()
      .map(({ id, name, summary, started_at }) => ({ id, name, summary, started_at }));
    const citoTx = [...s.citoTx];
    const subagents = children.slice(0, TRAIL_LIMIT);
    let intent = s.intent ?? '';
    if (!intent) {
      for (const entry of branch) {
        if (entry.type !== 'message' || entry.message?.role !== 'user') continue;
        intent = intentPreview(messageText(entry.message.content));
        if (intent) break;
      }
    }
    send(s, 'pi/detail', structured('pi/detail', 'pi', {
      intent, tools, in_flight: inFlight,
      cito_tx: citoTx, subagents, git: s.git,
      usage: { ...usage, ctx_tok: Number.isFinite(context?.tokens) ? count(context.tokens) : null, win_tok: winTok },
    }, [tools, subagents, citoTx, inFlight]));
    const slots = slotRows.slice(0, TRAIL_LIMIT).map((value) => ({
      id: preview(object(value).id, 32), head: slotHead(object(value).text),
    }));
    const nunc = { count: slotRows.length, get omitted() { return slotRows.length - slots.length; }, slots };
    send(s, 'pi/nunc', slots.length ? structured('pi/nunc', 'nunc', nunc, [slots], 'Nunc Memory') : undefined);
    send(s, 'vectl/plan', s.plan ? planFrame(s.plan) : undefined);
  }

  function isEco(s, now) {
    return s.run !== 'working' && !s.inFlight.size && !larva(s.statuses(), []).sub && !visibleSubagents(s, now).length;
  }

  function projectSys(sample) {
    if (!validHostSys(sample)) return null;
    const { ts, cpu_pct, mem_pct, mem_used_bytes, mem_total_bytes, load1, cores, swap_gb, pressure } = sample;
    return { ts, cpu_pct, mem_pct, mem_used_bytes, mem_total_bytes, load1, cores, swap_gb, pressure };
  }

  function refreshTelemetry(s) {
    if (active !== s || s.abort.signal.aborted) return;
    const now = wallClock();
    if (isEco(s, now)) {
      if (s.sys?.eco !== true) {
        s.sysRefresh = undefined;
        s.sampler.resetBaseline();
        s.sys = { ts: now, cpu_pct: null, mem_pct: null, eco: true };
      }
      return;
    }
    if (s.sysRefresh) return;

    // Preserve immediate updates from synchronous readers. For native I/O,
    // sample() returns cached data and sampleAsync() joins the same probe.
    const sampleNow = sampleTimeOrigin + monotonicClock();
    if (s.sampler.sample) s.sys = projectSys(s.sampler.sample(sampleNow));
    else if (s.sys?.eco) s.sys = null;
    const refresh = s.sampler.sampleAsync?.(sampleNow);
    if (!refresh) return;
    s.sysRefresh = refresh;
    void refresh.then((sample) => {
      if (active !== s || s.abort.signal.aborted || s.sysRefresh !== refresh || isEco(s, wallClock())) return;
      const sys = projectSys(sample);
      if (sys?.ts === s.sys?.ts) return;
      s.sys = sys;
      publish(s);
    }).finally(() => {
      if (s.sysRefresh === refresh) s.sysRefresh = undefined;
    }).catch(() => { /* Optional telemetry must not disrupt the session. */ });
  }

  function refreshGit(s) {
    if (active !== s || !s.gitPending || s.gitInFlight || s.gitTimer !== undefined) return;
    const wait = GIT_COOLDOWN_MS - (monotonicClock() - s.lastGitAt);
    if (wait > 0) {
      s.gitTimer = scheduleTimeout(() => { s.gitTimer = undefined; refreshGit(s); }, Math.ceil(wait));
      s.gitTimer?.unref?.();
      return;
    }
    s.gitPending = false;
    s.gitInFlight = true;
    s.lastGitAt = monotonicClock();
    void sampleGit(s.ctx.cwd, runGit, s.abort.signal).then((git) => {
      if (active !== s) return;
      s.git = git;
      publish(s);
    }).finally(() => {
      s.gitInFlight = false;
      refreshGit(s);
    }).catch(() => { /* Optional telemetry must not disrupt the session. */ });
  }

  function refreshSubagents(s) {
    const supervisor = globalThis[SUPERVISOR_SYMBOL] ?? process[SUPERVISOR_SYMBOL];
    if (!supervisor) { s.supervisorRows = null; return; }
    if (s.probing) return;
    s.probing = true;
    const revision = s.childRevision;
    void captureSubagents(supervisor).then((rows) => {
      if (active !== s || revision !== s.childRevision) return;
      s.supervisorRows = rows;
      refreshTelemetry(s);
      publish(s);
    }).finally(() => { s.probing = false; }).catch(() => { /* Optional telemetry must not disrupt the session. */ });
  }

  async function poll(s) {
    if (active !== s || s.polling) return;
    s.polling = true;
    refreshSubagents(s);
    try {
      const plan = await readPlan(s.ctx.cwd);
      if (active !== s) return;
      s.plan = plan;
      refreshTelemetry(s);
      publish(s);
    } finally { s.polling = false; }
  }

  function stop() {
    const s = active;
    if (!s) return;
    active = undefined;
    cancelInterval(s.pulse);
    if (s.gitTimer !== undefined) cancelTimeout(s.gitTimer);
    s.abort.abort();
    s.sysRefresh = undefined;
    s.sampler.resetBaseline();
    process.off('exit', stop);
    for (const id of s.emitted.keys()) send(s, id);
  }

  pi.on('session_start', async (_event, ctx) => {
    stop();
    if (!ctx.hasUI || ctx.mode !== 'tui' || process.env.PI_PROGRAM_STATUS === '0') return;
    const s = {
      ctx, statuses: () => new Map(), gitBranch: () => null, write: (data) => { process.stdout.write(data); }, nativeRoot: false,
      emitted: new Map(), sampler: createSampler(), sys: null, plan: null, polling: false,
      run: 'idle', failed: false, last: '', tools: [], inFlight: new Map(), citoTx: [], subagents: new Map(),
      childRevision: 0, supervisorRows: null, probing: false,
      abort: new AbortController(), git: null, gitPending: true, gitInFlight: false, lastGitAt: -Infinity,
    };
    active = s;
    // The public footer factory is Pi's supported read-only view of extension statuses.
    ctx.ui.setFooter((tui, _theme, data) => {
      s.statuses = () => data.getExtensionStatuses();
      s.gitBranch = () => data.getGitBranch?.();
      s.write = (sequence) => tui.terminal.write(sequence);
      // On modern Pi the root record already has an owner. Do not overwrite its
      // prompt/compaction/retry state or clear its record on session replacement.
      s.nativeRoot = typeof tui.terminal.setProgramStatus === 'function';
      return { invalidate() {}, render(width) {
        // Bound columns conservatively and keep the other extensions' badges visible.
        const footer = Array.from(s.statuses().values(), plain).filter(Boolean).join(' · ');
        return footer ? [clip(footer, width)] : [];
      } };
    });
    process.once('exit', stop);
    s.pulse = scheduleInterval(() => poll(s).catch(() => { /* Retry on the next pulse. */ }), PULSE_MS);
    s.pulse?.unref?.();
    await poll(s);
    refreshGit(s);
  });

  pi.on('session_shutdown', stop);
  pi.on('before_agent_start', (event) => {
    if (!active) return;
    const intent = intentPreview(event.prompt);
    if (intent) active.intent = intent;
  });
  pi.on('agent_start', () => {
    if (!active) return;
    active.run = 'working';
    active.failed = false;
    refreshTelemetry(active);
    publish(active);
  });
  pi.on('message_end', ({ message }, ctx) => {
    const s = active;
    if (!s) return;
    s.ctx = ctx;
    if (message.role === 'assistant') {
      s.failed = message.stopReason === 'error';
      if (!s.failed) {
        const headline = preview(messageText(message.content), 96);
        if (headline) s.last = headline;
      }
      publish(s);
    }
    if (message.customType === 'larva-subagent-result') {
      const { task_id, run_epoch } = object(message.details);
      s.subagents.delete(JSON.stringify([task_id, run_epoch]));
      s.supervisorRows = s.supervisorRows?.filter((run) => (run.task_id ?? run.id) !== task_id ||
        (run.run_epoch !== undefined && run.run_epoch !== run_epoch)) ?? null;
      s.childRevision++;
      refreshTelemetry(s);
      publish(s);
    }
  });
  pi.on('agent_settled', ({ aborted }) => {
    if (!active) return;
    active.run = aborted ? 'idle' : active.failed ? 'error' : 'done';
    active.inFlight.clear();
    active.gitPending = true;
    refreshGit(active);
    refreshSubagents(active);
    refreshTelemetry(active);
    publish(active);
  });
  pi.on('ui_prompt_start', ({ kind }) => {
    if (!active) return;
    active.blockedKind = ['permission', 'auth', 'question'].includes(kind) ? kind :
      kind === 'confirm' ? 'permission' : ['select', 'input', 'editor'].includes(kind) ? 'question' : 'other';
    publish(active);
  });
  pi.on('ui_prompt_end', () => { if (active) { active.blockedKind = undefined; publish(active); } });
  for (const event of ['session_info_changed', 'session_compact', 'turn_end', 'model_select', 'thinking_level_select']) {
    pi.on(event, (_event, ctx) => { if (active) { active.ctx = ctx; publish(active); } });
  }
  pi.on('session_tree', (_event, ctx) => {
    if (!active) return;
    active.ctx = ctx;
    active.usage = undefined;
    active.intent = undefined;
    active.last = '';
    active.tools = [];
    active.citoTx = [];
    active.subagents.clear();
    active.supervisorRows = null;
    active.childRevision++;
    refreshTelemetry(active);
    publish(active);
  });
  pi.on('tool_execution_start', (event) => {
    if (!active) return;
    const name = toolName(event.toolName);
    const persona = name === 'larva_subagent' ? identity(object(event.args).persona_id, 80) : undefined;
    const summary = summarizeToolCall(event.toolName, event.args);
    active.inFlight.set(event.toolCallId, { id: identity(event.toolCallId, 128), name, summary, started_at: wallClock(),
      began: monotonicClock(), persona, nested: event.parentToolCallId !== undefined });
    refreshTelemetry(active);
    publish(active);
  });
  pi.on('tool_execution_end', (event, ctx) => {
    const s = active;
    if (!s) return;
    s.ctx = ctx;
    const call = s.inFlight.get(event.toolCallId);
    s.inFlight.delete(event.toolCallId);
    const name = call?.name ?? toolName(event.toolName);
    if (name && !call?.nested && event.parentToolCallId === undefined) {
      const summary = call?.summary ?? summarizeToolCall(event.toolName);
      const duration = Number.isFinite(event.durationMs) ? event.durationMs : call ? monotonicClock() - call.began : 0;
      s.tools = [{ name, summary, ms: Math.round(count(duration)), err: event.isError ? true : undefined }, ...s.tools].slice(0, TRAIL_LIMIT);
    }
    if (!event.isError && name === 'cito_send') {
      const data = receipt(event.result, (r) => typeof r.to === 'string' && typeof r.signal_id === 'string');
      const to = identity(data.to, 128);
      const sig = identity(data.signal_id, 128);
      const hub = identity(data.hub, 128);
      // Keep legacy unscoped hints, but never use them to establish a duplicate.
      if (to && sig && (data.hub === undefined || hub) &&
          !(hub && s.citoTx.some((row) => row.hub === hub && row.sig === sig))) {
        s.citoTx = [{ to, sig, hub, ts: wallClock() }, ...s.citoTx].slice(0, TRAIL_LIMIT);
      }
    }
    if (!event.isError && name === 'larva_subagent') {
      const { task_id, run_epoch, status } = receipt(event.result, (r) => r.status === 'accepted' &&
        typeof r.task_id === 'string' && typeof r.run_epoch === 'string');
      const persona = call?.persona;
      if (task_id && persona) {
        s.subagents.set(JSON.stringify([task_id, run_epoch]), { task_id, run_epoch, persona, status, started_at: wallClock() });
        if (s.subagents.size > TRAIL_LIMIT) s.subagents.delete(s.subagents.keys().next().value);
        s.childRevision++;
        s.supervisorRows = null;
        refreshSubagents(s);
      }
    }
    s.gitPending = true;
    refreshGit(s);
    refreshTelemetry(s);
    publish(s);
  });
}
