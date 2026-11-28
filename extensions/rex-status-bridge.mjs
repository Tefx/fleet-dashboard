import { constants } from 'node:fs';
import { access, open } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { validHostSys } from '../src/core/host-sys.mjs';
import { personaIcon } from '../src/core/persona.mjs';
import { createHostSysSampler } from '../src/collectors/host-sys.mjs';

const MAX_RECORD_BYTES = 1_800;
const MAX_PLAN_BYTES = 1024 * 1024;
const PULSE_MS = 5_000;
const TRAIL_LIMIT = 8;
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
function preview(value, limit) {
  const lines = stripVTControlCharacters(text(value)).replace(/\r\n?/g, '\n')
    .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, ' ');
  const clean = scrubTokens(scrubAssignments(scrubStructured(lines))).replace(/\n+/g, ' ').trim();
  return clip(clean.toWellFormed(), limit);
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

// Fit JSON as a record, not as text: preserve the envelope and shed whole rows.
// The budget includes base64, fields and delimiters, so the decoded msg also fits Rex's cap.
function structured(id, app, payload, lists = [], title, progress) {
  const encode = () => frame(id, 'idle', app, JSON.stringify({ v: 1, ...payload }), title, progress);
  let out = encode();
  for (const list of lists) {
    while (list.length && bytes(out) > MAX_RECORD_BYTES) {
      list.pop();
      out = encode();
    }
  }
  return bytes(out) <= MAX_RECORD_BYTES ? out : undefined;
}

// Observe only the block-list shape produced by Vectl, not arbitrary YAML data.
// Ignore descriptions, evidence and user prose; unknown formats omit the record.
function projectPlan(source) {
  const phases = [];
  let phase;
  let step;
  let inPhases = false;
  let phaseIndent;
  let stepIndent;
  let stepsKey;
  for (const line of source.split(/\r?\n/)) {
    if (/^phases:\s*(?:#.*)?$/.test(line)) { inPhases = true; continue; }
    if (!inPhases) continue;
    if (/^[\w-]+:/.test(line)) break;
    const item = /^( *)- id: +['"]?([\w.-]+)['"]?\s*(?:#.*)?$/.exec(line);
    if (item) {
      const indent = item[1].length;
      phaseIndent ??= indent;
      if (indent === phaseIndent) {
        phase = { id: item[2], status: '', steps: [] };
        phases.push(phase);
        step = undefined;
        stepsKey = stepIndent = undefined;
      } else if (phase && stepsKey !== undefined && indent >= stepsKey) {
        stepIndent ??= indent;
        if (indent === stepIndent) {
          step = { id: item[2], status: '' };
          phase.steps.push(step);
        }
      }
      continue;
    }
    if (!phase) continue;
    const field = /^( *)([\w-]+):\s*(.*?)\s*$/.exec(line);
    if (!field || phaseIndent === undefined) continue;
    const indent = field[1].length;
    const status = /^(?:([\w-]+)|'([\w-]+)'|"([\w-]+)")\s*(?:#.*)?$/.exec(field[3]);
    const statusValue = status?.[1] ?? status?.[2] ?? status?.[3] ?? '';
    if (indent === phaseIndent + 2) {
      stepsKey = field[2] === 'steps' ? indent : undefined;
      step = undefined;
      if (field[2] === 'status') phase.status = statusValue;
    } else if (step && stepIndent !== undefined && indent === stepIndent + 2 && field[2] === 'status') {
      step.status = statusValue;
    }
  }
  if (!phases.length || phases.some((p) => !p.status || p.steps.some((s) => !s.status))) return null;
  const pending = phases.filter((p) => p.status !== 'done');
  const steps = pending.flatMap((p) => p.steps);
  return {
    total_phases: phases.length, done_phases: phases.length - pending.length, complete: pending.length === 0,
    rem_total_steps: steps.length, rem_done_steps: steps.filter((s) => s.status === 'done').length,
    rem_claimed_steps: steps.filter((s) => s.status === 'claimed').length,
    phases: phases.map((p) => ({ id: preview(p.id, 48), status: preview(p.status, 24),
      total_steps: p.steps.length, done_steps: p.steps.filter((s) => s.status === 'done').length })),
  };
}

async function readPlan(cwd) {
  // Allow a plan in the working directory or at the nearest Git root (worktree
  // markers can be files). Do not inherit an unrelated ancestor's plan.
  for (let dir = cwd; ; dir = dirname(dir)) {
    const projectRoot = await access(join(dir, '.git')).then(() => true, () => false);
    if (dir === cwd || projectRoot) {
      try {
        const file = await open(join(dir, 'plan.yaml'), constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
        try {
          const stat = await file.stat();
          if (!stat.isFile() || stat.size > MAX_PLAN_BYTES) return null;
          const buffer = Buffer.alloc(stat.size + 1);
          const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
          return bytesRead === stat.size ? projectPlan(buffer.toString('utf8', 0, bytesRead)) : null;
        } finally { await file.close(); }
      } catch (error) {
        if (object(error).code !== 'ENOENT') return null;
      }
    }
    if (projectRoot || dirname(dir) === dir) return null;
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
  return preview(value.replace(/^mcp__.+__/, ''), 64);
}

function receipt(value) {
  const result = object(value);
  const data = result.structuredContent ?? result.details;
  if (data && Object.keys(object(data)).length) return object(data);
  const content = Array.isArray(result.content) ? result.content : [];
  const raw = object(content.find((row) => object(row).type === 'text')).text;
  try { return typeof raw === 'string' ? object(JSON.parse(raw)) : {}; } catch { return {}; }
}

export default function rexStatusBridge(pi) {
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

  function publish(s) {
    if (active !== s) return;
    const statuses = s.statuses();
    const branch = s.ctx.sessionManager.getBranch();
    const { persona, sub, present } = larva(statuses, branch);
    const cito = plain(statuses.get('cito'));
    const mesh = preview(cito.replace(/^Cito\s*·\s*/i, '').replace(/^💬(?:\s*(\d+\+?))?$/u, (_badge, unread) =>
      unread ? `Cito (${unread.replace('+', '')})` : 'Cito'), 112);
    const slotRows = statuses.has('nunc') ? memorySlots(branch) : [];
    const plan = s.plan;
    const sessionId = s.ctx.sessionManager.getSessionId();
    const sid = identity(sessionId, 128);
    const rem = Number(/\d+/.exec(plain(statuses.get('larva-reminders') ?? statuses.get('reminders')))?.[0] ?? 0);
    const ctx = s.ctx.getContextUsage()?.percent;
    const last = s.tools[0]?.name;
    const state = s.waiting ? 'blocked' : s.run;
    if (!s.nativeRoot) {
      const headline = state === 'blocked' ? 'Waiting for input' : state === 'error' ? 'Agent run failed' :
        preview(s.ctx.sessionManager.getSessionName(), 144);
      send(s, '', frame('', state, 'pi', headline));
    }
    send(s, 'pi/meta', structured('pi/meta', 'pi', {
      sid, sid_truncated: sessionId && !sid ? true : undefined,
      persona, larva: present, sub, rem: Number.isSafeInteger(rem) ? rem : 0, mesh, sys: s.sys,
      ctx: typeof ctx === 'number' && Number.isFinite(ctx) ? ctx : null,
      model: preview(s.ctx.model?.id, 64), provider: preview(s.ctx.model?.provider, 40),
      think: preview(s.ctx.thinkingLevel, 16), last, nunc_count: slotRows.length || undefined,
    }, [], `${personaIcon(persona)} ${persona}`));
    const tools = [...s.tools];
    const inFlight = Array.from(s.inFlight.values(), ({ id, name, started_at }) => ({ id, name, started_at })).slice(-TRAIL_LIMIT).reverse();
    const citoTx = [...s.citoTx];
    const subagents = Array.from(s.subagents.values()).reverse().slice(0, Math.min(sub, TRAIL_LIMIT));
    send(s, 'pi/detail', structured('pi/detail', 'pi', { intent: s.intent, tools, in_flight: inFlight,
      cito_tx: citoTx, subagents }, [tools, subagents, inFlight, citoTx]));
    const slots = slotRows.slice(0, TRAIL_LIMIT).map((value) => ({
      id: preview(object(value).id, 32), head: preview(object(value).text, 112),
    }));
    const nunc = { count: slotRows.length, get omitted() { return slotRows.length - slots.length; }, slots };
    send(s, 'pi/nunc', slots.length ? structured('pi/nunc', 'nunc', nunc, [slots], 'Nunc Memory') : undefined);
    const phases = plan?.phases.slice(0, TRAIL_LIMIT) ?? [];
    send(s, 'vectl/plan', plan ? structured('vectl/plan', 'vectl', { ...plan, phases,
      get omitted() { return plan.total_phases - phases.length; },
    }, [phases], 'Plan', plan.complete ? 100 : Math.round(100 * plan.rem_done_steps / (plan.rem_total_steps || 1))) : undefined);
  }

  function refreshTelemetry(s) {
    const eco = s.run !== 'working' && !s.inFlight.size && !larva(s.statuses(), []).sub;
    if (eco) {
      if (s.sys?.eco !== true) {
        s.sampler.resetBaseline();
        s.sys = { ts: Date.now(), cpu_pct: null, mem_pct: null, eco: true };
      }
    } else {
      const sample = s.sampler.sample();
      s.sys = validHostSys(sample) ? { ts: sample.ts, cpu_pct: sample.cpu_pct, mem_pct: sample.mem_pct } : null;
    }
  }

  async function poll(s) {
    if (active !== s || s.polling) return;
    s.polling = true;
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
    clearInterval(s.pulse);
    process.off('exit', stop);
    for (const id of s.emitted.keys()) send(s, id);
    s.sampler.resetBaseline();
  }

  pi.on('session_start', async (_event, ctx) => {
    stop();
    if (!ctx.hasUI || ctx.mode !== 'tui' || process.env.PI_PROGRAM_STATUS === '0') return;
    const s = {
      ctx, statuses: () => new Map(), write: (data) => { process.stdout.write(data); }, nativeRoot: false,
      emitted: new Map(), sampler: createHostSysSampler(), sys: null, plan: null, polling: false,
      run: 'idle', waiting: false, failed: false, intent: '', tools: [], inFlight: new Map(), citoTx: [], subagents: new Map(),
    };
    active = s;
    // The public footer factory is Pi's supported read-only view of extension statuses.
    ctx.ui.setFooter((tui, _theme, data) => {
      s.statuses = () => data.getExtensionStatuses();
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
    s.pulse = setInterval(() => { void poll(s); }, PULSE_MS);
    s.pulse.unref();
    await poll(s);
  });

  pi.on('session_shutdown', stop);
  pi.on('before_agent_start', (event) => { if (active) active.intent = preview(event.prompt, 384); });
  pi.on('agent_start', () => {
    if (!active) return;
    active.run = 'working';
    active.failed = false;
    refreshTelemetry(active);
    publish(active);
  });
  pi.on('message_end', ({ message }) => {
    if (!active) return;
    if (message.role === 'assistant') active.failed = message.stopReason === 'error';
    const row = object(message);
    if (row.customType === 'larva-subagent-result') {
      const { task_id, run_epoch } = object(row.details);
      if (active.subagents.delete(JSON.stringify([task_id, run_epoch]))) publish(active);
    }
  });
  pi.on('agent_settled', ({ aborted }) => {
    if (!active) return;
    active.run = aborted ? 'idle' : active.failed ? 'error' : 'done';
    active.inFlight.clear();
    refreshTelemetry(active);
    publish(active);
  });
  pi.on('ui_prompt_start', () => { if (active) { active.waiting = true; publish(active); } });
  pi.on('ui_prompt_end', () => { if (active) { active.waiting = false; publish(active); } });
  pi.on('session_info_changed', () => { if (active) publish(active); });
  pi.on('session_tree', () => {
    if (!active) return;
    active.intent = '';
    active.tools = [];
    active.citoTx = [];
    active.subagents.clear();
    publish(active);
  });
  pi.on('tool_execution_start', (event) => {
    if (!active) return;
    const name = toolName(event.toolName);
    const persona = name === 'larva_subagent' ? identity(object(event.args).persona_id, 80) : undefined;
    active.inFlight.set(event.toolCallId, { id: identity(event.toolCallId, 128), name, started_at: Date.now(), persona });
    publish(active);
  });
  pi.on('tool_execution_end', (event) => {
    if (!active) return;
    const call = active.inFlight.get(event.toolCallId);
    active.inFlight.delete(event.toolCallId);
    const name = toolName(event.toolName);
    active.tools = [{ name, is_error: event.isError }, ...active.tools].slice(0, TRAIL_LIMIT);
    if (!event.isError && name === 'cito_send') {
      const data = receipt(event.result);
      const to = identity(data.to, 128);
      const sig = identity(data.signal_id, 128);
      if (to && sig) active.citoTx = [{ to, sig }, ...active.citoTx.filter((row) => row.sig !== sig)].slice(0, TRAIL_LIMIT);
    }
    if (!event.isError && name === 'larva_subagent') {
      const data = receipt(event.result);
      const persona = call?.persona;
      if (data.status === 'accepted' && persona && typeof data.task_id === 'string' && typeof data.run_epoch === 'string') {
        active.subagents.set(JSON.stringify([data.task_id, data.run_epoch]), { persona, status: 'accepted' });
        if (active.subagents.size > TRAIL_LIMIT) {
          const oldest = active.subagents.keys().next().value;
          if (oldest !== undefined) active.subagents.delete(oldest);
        }
      }
    }
    publish(active);
  });
}
