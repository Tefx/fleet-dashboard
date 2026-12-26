import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { createServer, get } from 'node:http';
import { devNull, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadConfig, listenWithHandover } from '../bin/fleet-hub.mjs';
import { createCitoCollector, resolveCitoPort } from '../src/collectors/cito-collector.mjs';
import { createRexCollector, parseHostsSpec } from '../src/collectors/rex-collector.mjs';
import { createHttpServer } from '../src/server/http-server.mjs';
import { buildCitoModel } from '../src/core/cito-model.mjs';
import { deltaEvents } from '../src/core/normalize.mjs';
import rexStatusBridge from '../extensions/rex-status-bridge.mjs';

const root = new URL('../', import.meta.url);
const web = new URL('web/', root);
const { version: packageVersion } = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
const loopback = '127.0.0.1';
const installNag = /\b(?:install|enable|set up)\b[^.!?<\n]{0,60}\b(?:pi-larva|larva|vectl|pi-nunc|nunc|cito)\b/i;
const playwrightModule = process.env.FLEET_PLAYWRIGHT_MODULE;
const liveHost = process.env.FLEET_SMOKE_LIVE_HOST === '1';
const panelKey = '["workstation","panel"]';
// Nine sizes: the portrait tablet tier has two distinct widths to exercise.
const viewports = [[3840, 2160, true, 1, false, 520], [1920, 1080, true, 2, false, 280],
  [1440, 850, true, 2, false, 220], [1280, 800, false, 2, false, 224], [1210, 834, false, 2, true, 224],
  [1133, 744, false, 2, true, 204], [820, 1180, false, 2, true], [744, 1133, false, 2, true],
  [390, 844, false, 2, true]];

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function* sseFrames(body) {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    for (let end; (end = buffer.indexOf('\n\n')) !== -1;) {
      const frame = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      yield frame;
    }
  }
}

const cwd = '/home/alice/service';
const denseCwd = '/home/alice/workspaces/engineering/release-candidates/2026/full-fleet-monitoring-v5/service';
const longCwd = [
  `${denseCwd}/background-worker-for-distributed-cloud-telemetry-ingestion`,
  `${denseCwd}/${'release-'.repeat(17)}new-candidate-build-artifact-reports`,
];
const compactTvCwd = '/home/alice/projects/fleet-dashboard';
const gitStatus = '±3 +48/−12 wt';
const longPeer = 'Release engineering peer with an intentionally long display name';
const reviewPreview = `**Ready** for review. Match *worker_[ab].log. Check **worker.mjs before deploying ${'the release checklist and replication log '.repeat(4).trim()}** today.`;
// Only paired delimiters project as emphasis; the preview cap clips the closing ** of the second span.
const plainReview = 'Ready for review. Match *worker_[ab].log. Check **worker.mjs before deploying the release checklist and replication…';
const literalHashes = 'issue #123, C#, F#, #tag, foo # bar';
const flatIntent = `请看：**重要更新**，以及*次要说明*！ ### Check the **signed release** ${literalHashes} \`### literal\``;
const flatSignal = `service blocked: ### Awaiting **release** ${literalHashes} \`### literal\``;
const sysFields = { cpu_pct: 87, mem_pct: 75, mem_used_bytes: 6 * 2 ** 30, mem_total_bytes: 8 * 2 ** 30,
  load1: 4.25, cores: 4, swap_gb: 1.5, pressure: 'critical' };
const goal = 'Validate the **release build** against the `deployment checklist` and confirm the rollback procedure. 审核：**发布 `service.mjs`**，完成。';
const detail = { intent: `Load and execute the release-check skill (/home/alice/skills/release-check/SKILL.md) for: ${goal}\n1. Load the local playbook.`,
  in_flight: [{ id: 'build', name: 'build', summary: '**Compiling** the [release bundle](https://example.com/build)', started_at: Date.now() - 12_400 }],
  tools: [{ name: 'lint', summary: 'Check formatting', ms: 85, err: false }, { name: 'test', ms: 314, is_error: true }],
  subagents: [{ id: 'child-run.jsonl', persona: 'frontend-engineer', status: 'running', active_tool: 'build', thinking: true, age_s: 45 }],
  usage: { turns: 7, ctx_tok: 32000, win_tok: 64000, in_tok: 12000, out_tok: 2100, cache_tok: 2400 },
  git: { dirty: 3, ins: 48, del: 12, wt: true },
  cito_tx: [{ sig: 'sent-review', to: 'zoe', hub: 'work', preview: 'Build ready', ts: new Date().toISOString() }] };
const active = { id: 'v2', name: 'Delivery', status: 'active', done: 1, claimed: 1, total: 3, omitted_steps: 0,
  steps: [{ id: 'v2.1', name: 'Prepare build', status: 'done', agent: 'software-engineer', locked: false },
    { id: 'v2.2', name: 'Verify build', status: 'claimed', agent: 'frontend-engineer', locked: false },
    { id: 'v2.3', name: 'Publish build', status: 'pending', agent: 'software-engineer', locked: true, depends_on: ['v2.2'] }] };
const plan = { project: 'Service', done_phases: 1, total_phases: 2, done_steps: 2, total_steps: 4,
  rem_done_steps: 1, rem_claimed_steps: 1, rem_total_steps: 3, active,
  pipeline: [{ id: 'v1', name: 'Foundation', status: 'done', done: 1, claimed: 0, total: 1 }] };
const slots = [{ id: 'm1', head: '**Build notes**' }, { id: 'm2', head: '`Review checklist`' }];
const blocker = '### Waiting for **release approval** after checking build artifacts and confirming the maintenance window.';
const denseSlots = [...slots, { id: 'm3', head: 'Rollback notes' }, { id: 'm4', head: 'Deployment checklist' }];
const densePlan = { ...plan, total_steps: 8, rem_total_steps: 7, active: { ...active, total: 7, omitted_steps: 1,
  steps: [...active.steps, ...['Review receipts', 'Prepare rollback', 'Validate deployment'].map((name, i) => ({
    id: `phase-v5-remediation-step-0${i + 1}`, name: `${name} against the complete fleet deployment checklist`,
    status: 'pending', agent: 'software-engineer', locked: false, depends_on: ['v2.1'],
  }))] } };

function rexInventory(endpoint, { rich, backgroundUrgent = false, summaryOnly = false, legacyName = 'Legacy workspace',
  panelCwd = rich ? denseCwd : cwd, model = 'Build model', sessionLabel = 'Build room', intent = detail.intent, mission = false,
  spotlightPlan, releaseRepo, releaseTitle = 'Release agent', phoneMission = false,
  panelState = rich ? 'blocked' : 'working', panelAge = 125, panelGit = detail.git, blockedKind = rich ? blocker : undefined,
  reason, panelSub = rich ? 3 : 1, nuncSlots = rich ? denseSlots : slots, extraSubagents = [], standbyAge = 125,
  idleReminder = false, eco = false, sensors,
  citoTx = detail.cito_tx, panelMesh = 'Alice (1)', panelRem = 2 }) {
  const record = (id, fields) => ({ app: 'pi', id, msg: JSON.stringify({ v: 1, ...fields }) });
  const row = { session_id: 'work', session_label: sessionLabel, window_id: 'service', window_index: 2,
    program_status_ok: true, process_ok: true };
  const status = (state, title, age = 125) => ({ app: 'pi', state, title, updated_at: new Date(Date.now() - age * 1000).toISOString() });
  const reported = summaryOnly ? { ...detail, intent, subagents: [] } : !rich ? { ...detail, intent } : { ...detail, intent,
    usage: { ...detail.usage, ctx_tok: 68400, win_tok: 200000, turns: 142, in_tok: 45200, out_tok: 12400 }, subagents: [...detail.subagents,
    { id: 'review-run.jsonl', persona: 'software-engineer', status: 'running', active_tool: 'read', age_s: 35 },
    { id: 'check-run.jsonl', persona: 'frontend-engineer', status: 'running', active_tool: 'test', age_s: 30 }, ...extraSubagents] };
  const panels = endpoint !== 'buildbox' ? {} : {
    panel: { ...row, focused: true, foreground: { cwd: panelCwd, pid: 74 }, records: [
      { ...status(panelState, 'Agent work', panelAge), msg: reason },
      record('pi/meta', { sid: 'alice-session', larva: true, persona: spotlightPlan ? 'orchestrator' : 'software-engineer', branch: 'main', model,
        think: 'high', ctx: rich ? 34 : 50, cache: rich ? 88 : 20, cost: rich ? 122.71 : 1.25, sub: panelSub, rem: panelRem, mesh: panelMesh,
        blocked_kind: blockedKind, sys: { ...sysFields, ...(rich ? { load1: 13.1, swap_gb: 3.6 } : {}), ...sensors, ts: Date.now() } }),
      record('pi/detail', { ...reported, git: panelGit, cito_tx: citoTx }), record('vectl/plan', rich ? spotlightPlan ?? densePlan : plan),
      record('pi/nunc', { count: nuncSlots.length, slots: nuncSlots })] },
    shell: { ...row, foreground: { cwd: rich ? denseCwd : cwd, name: 'bash' }, records: [] },
    waiting: { ...row, window_id: 'tools', window_index: 3, foreground: { cwd: '/home/alice/tools' },
      records: [status(backgroundUrgent ? 'blocked' : 'working'), record('pi/meta', { persona: 'frontend-engineer', ctx: 72, cache: 20, sub: 1 }),
        record('pi/detail', { subagents: [{ id: 'waiting-child', persona: 'software-engineer', status: 'running', active_tool: 'lint' }] })] },
    legacy: { ...row, window_id: 'legacy', window_index: 4, window_label: legacyName, block_label: 'shell',
      records: [status('idle'), record('pi/detail', { tools: [{ name: 'lint', err: true }, { name: 'test', is_error: true }] }),
        record('vectl/plan', legacyName === 'Legacy release' ? {
          phases: [{ id: 'v3', name: 'Release', status: 'active', done_steps: 0, total_steps: 1 }],
          pipeline: [{ id: 'v1', status: 'done', done: 2, total: 3 }],
        } : { phases: [], pipeline: [{ id: 'v1', name: 'Delivery', status: 'active', done: 2, claimed: 1, total: 3 }] })] },
  };
  if (releaseRepo !== undefined && endpoint === 'buildbox') {
    for (const [id, repo, sid] of [['panel', releaseRepo === null ? undefined : 'billing', 'alice-session'],
      ['waiting', releaseRepo ?? undefined, 'vector-session']]) {
      Object.assign(panels[id], { window_id: id, window_label: repo, foreground: {}, records: [status('working', id === 'panel' ? releaseTitle : 'Release agent'),
        record('pi/meta', { sid, persona: 'orchestrator' }), record('vectl/plan', { ...densePlan, project: 'Release' })] });
    }
  }
  if (rich) {
    const states = endpoint === 'buildbox' ? ['working', 'done', 'idle', 'idle', 'idle', 'idle', 'idle'] :
      endpoint === 'runner' ? ['working', 'working', 'idle', 'idle', 'idle', 'idle'] : ['idle', 'idle'];
    const personas = endpoint === 'buildbox' ? ['orchestrator', 'executor'] : ['devops-engineer', 'gate-reviewer'];
    const idlePersonas = ['software-engineer', 'frontend-engineer', 'uiux-auditor', 'devops-engineer'];
    for (const [i, state] of states.entries()) {
      const id = `agent-${i}`;
      const ownsMission = endpoint === 'buildbox' && i === 0;
      const sleeps = mission && endpoint === 'buildbox' && (i === 3 || i === 4);
      const joinsPhoneMission = phoneMission && endpoint === 'buildbox' && (i === 2 || i === 4);
      const agentCwd = (mission && (ownsMission || (sleeps && i === 3))) || joinsPhoneMission ? panelCwd :
        endpoint === 'buildbox' && i === 2 ? cwd : `/home/alice/${endpoint}-${i}`;
      panels[id] = { ...row, window_id: id, window_index: i + 5, foreground: { cwd: agentCwd },
        records: [status(sleeps ? 'done' : joinsPhoneMission ? 'working' : state, `Checking ${endpoint}`,
          sleeps ? (i === 3 || phoneMission ? 1300 : 1190) : state === 'idle' ? standbyAge : 125), record('pi/meta', {
          persona: agentCwd === cwd ? 'software-engineer' : state === 'idle' ? idlePersonas[i % idlePersonas.length] : personas[i],
          branch: 'main', ...(endpoint === 'runner' && i === 1 ? { think: 'xhigh' } : {}),
          ctx: 13 + i, ...(idleReminder && endpoint === 'buildbox' && i === 2 && { rem: 1 }),
          last: 'Checking build artifacts', ...(i === 0 && endpoint !== 'buildbox' && !(eco && endpoint === 'archive') ? {
            sys: { ...sysFields, ts: Date.now(), cpu_pct: endpoint === 'runner' ? 29 : 63, load1: 1.1, swap_gb: 0, pressure: 'normal' },
          } : {}) }), ...(ownsMission ? [record('vectl/plan', { ...densePlan,
          done_phases: 75, total_phases: 79, more_phases: 1,
          ...(phoneMission && { active: { ...densePlan.active, id: 'v8', done: 2 }, more_phases: 0 }),
          pipeline: [{ ...active, id: phoneMission ? 'v8' : active.id, steps: undefined },
            { id: 'v3', status: 'pending', total: 3 }, { id: 'v4', status: 'pending', total: 6 }],
        })] : endpoint === 'runner' && i === 1 ? [record('vectl/plan', plan)] : [])] };
    }
  }
  return { complete_inventory: true, panels };
}

function seedCito(db, { empty, tabletHandoffs, flatPreview, releaseChecks, ledgerClip, denseTvMesh, denseTabletMesh }) {
  // Four peers on each rail, with both unread and acknowledged routes.
  execFileSync('sqlite3', ['-init', devNull, '-batch', '-bail', db, `
CREATE TABLE local_listeners (hub, listener_id, public_id, session_id, endpoint_pid INTEGER, title, status, hub_url);
CREATE TABLE local_signals (hub, signal_id, listener_id, from_listener_id, from_title, message, created_at,
  activity_hidden, hub_url, state, acknowledged_at_ms);
${empty ? '' : `INSERT INTO local_listeners VALUES ('work','alice','alice-public','alice-session',74,'Alice','ACTIVE',NULL),
  ('work','carol','carol-public','carol-session',75,'${longPeer}','ACTIVE',NULL),
  ('work','dana','dana-public','dana-session',76,'Dana','ACTIVE',NULL),
  ('work','eli','eli-public','eli-session',77,'Eli','ACTIVE',NULL);
INSERT INTO local_signals VALUES ('work','review','alice','zoe','Zoe','${flatPreview ? flatSignal : reviewPreview}',
  strftime('%Y-%m-%dT%H:%M:%fZ','now'),0,NULL,'RECEIVED',NULL),
  ('work','deploy','dana','fred','Fred','Deployment ready',strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 seconds'),0,NULL,'RECEIVED',NULL),
  ('work','review-notes','dana','zoe','Zoe','Review notes',strftime('%Y-%m-%dT%H:%M:%fZ','now','-3 seconds'),0,NULL,'RECEIVED',NULL),
  ('work','format','eli','graham','Graham','Formatting verified',strftime('%Y-%m-%dT%H:%M:%fZ','now','-2 seconds'),0,NULL,'RECEIVED',1);
WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<33)
INSERT INTO local_signals SELECT 'work','build-'||i,'carol','bob','Bob','Build receipt '||i,
  strftime('%Y-%m-%dT%H:%M:%fZ','now','-'||i||' seconds'),0,NULL,'RECEIVED',1 FROM n;
${ledgerClip ? `
WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<14)
INSERT INTO local_signals SELECT 'work','late-'||i,'carol','sender-'||i,'Peer','Older distinct route',
  strftime('%Y-%m-%dT%H:%M:%fZ','now','-40 seconds'),0,NULL,'RECEIVED',1 FROM n;
` : ''}
${tabletHandoffs ? `
UPDATE local_signals SET acknowledged_at_ms = 1;
INSERT INTO local_listeners VALUES ('work','ivy','ivy-public','ivy-session',78,'Ivy','ACTIVE',NULL),
  ('work','jules','jules-public','jules-session',79,'Jules','ACTIVE',NULL);
INSERT INTO local_signals VALUES
  ('work','handoff-1','carol','alice','Alice','Build handoff',strftime('%Y-%m-%dT%H:%M:%fZ','now'),0,NULL,'RECEIVED',NULL),
  ('work','handoff-2','dana','alice','Alice','Review handoff',strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 seconds'),0,NULL,'RECEIVED',NULL),
  ('work','handoff-3','dana','carol','Carol','Test handoff',strftime('%Y-%m-%dT%H:%M:%fZ','now','-2 seconds'),0,NULL,'RECEIVED',NULL),
  ('work','handoff-4','eli','alice','Alice','Release handoff',strftime('%Y-%m-%dT%H:%M:%fZ','now','-3 seconds'),0,NULL,'RECEIVED',NULL),
  ('work','remote-1','ivy','lee','Lee','Checked build',strftime('%Y-%m-%dT%H:%M:%fZ','now'),0,NULL,'RECEIVED',1),
  ('work','remote-2','jules','mina','Mina','Checked release',strftime('%Y-%m-%dT%H:%M:%fZ','now'),0,NULL,'RECEIVED',1);
` : ''}
${releaseChecks ? `
DELETE FROM local_signals;
DELETE FROM local_listeners WHERE listener_id <> 'alice';
ALTER TABLE local_listeners ADD COLUMN harness;
INSERT INTO local_listeners VALUES ('work','human','human-public',NULL,NULL,'Human','ACTIVE',NULL,'human'),
  ('work','vector','vector-public','vector-session',NULL,'Vector','ACTIVE',NULL,'pi');
WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<8)
INSERT INTO local_signals SELECT 'work','release-'||i,
  CASE i % 4 WHEN 0 THEN 'human' WHEN 1 THEN 'vector' WHEN 2 THEN 'alice' ELSE 'human' END,
  CASE i % 4 WHEN 0 THEN 'vector' WHEN 1 THEN 'human' WHEN 2 THEN 'human' ELSE 'alice' END,
  'Release', 'Review the signed release checklist before publishing',
  strftime('%Y-%m-%dT%H:%M:%fZ','now','-'||i||' seconds'),0,NULL,'RECEIVED',NULL FROM n;
INSERT INTO local_signals VALUES ('work','release-handoff','vector','alice','Atlas','Release handoff',
  strftime('%Y-%m-%dT%H:%M:%fZ','now'),0,NULL,'RECEIVED',1);
${denseTvMesh ? `
INSERT INTO local_listeners VALUES ('work','carol','carol-public',NULL,NULL,'Carol','ACTIVE',NULL,'pi'),
  ('work','dana','dana-public',NULL,NULL,'Dana','ACTIVE',NULL,'pi'),
  ('work','eli','eli-public',NULL,NULL,'Eli','ACTIVE',NULL,'pi');
WITH peers(id) AS (VALUES ('alice'), ('vector'), ('human'), ('carol'), ('dana'), ('eli'))
INSERT INTO local_signals SELECT 'work','dense-'||a.id||'-'||b.id,b.id,a.id,a.id,'Recent handoff',
  strftime('%Y-%m-%dT%H:%M:%fZ','now','-15 seconds'),0,NULL,'RECEIVED',1
  FROM peers a CROSS JOIN peers b WHERE a.id < b.id AND (a.id <> 'alice' OR b.id IN ('human','vector'));
INSERT INTO local_signals VALUES ('work','sent-review','alice','vector','Vector','Build ready',
  strftime('%Y-%m-%dT%H:%M:%fZ','now','-20 seconds'),0,NULL,'RECEIVED',1);
${denseTvMesh === 'inbox' ? 'UPDATE local_signals SET acknowledged_at_ms = 1;' : ''}
${denseTvMesh === 'quiet' || denseTvMesh === 'docked' || denseTvMesh === 'expanded' ? `
UPDATE local_signals SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ','now','-2 hours'), acknowledged_at_ms = 1
  WHERE signal_id NOT IN ('release-2', 'release-3', 'sent-review');
` : ''}
${denseTvMesh === 'docked' || denseTvMesh === 'expanded' ? `
UPDATE local_listeners SET title = CASE listener_id WHEN 'carol' THEN 'Release Coordination'
  WHEN 'dana' THEN 'Verification Desk' WHEN 'eli' THEN 'FleetDashboard Architect' ELSE title END;
UPDATE local_signals SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ','now','-10 seconds')
  WHERE signal_id LIKE 'dense-%' AND signal_id NOT IN ('dense-dana-eli', 'dense-dana-vector');
UPDATE local_signals SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), acknowledged_at_ms = NULL
  WHERE signal_id = 'dense-carol-dana';
UPDATE local_signals SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 seconds'), acknowledged_at_ms = NULL
  WHERE signal_id = 'dense-carol-eli';
${denseTvMesh === 'docked' ? `
INSERT INTO local_listeners VALUES ('work','standby','standby-public',NULL,NULL,'Standby','ACTIVE',NULL,'pi');
` : `
UPDATE local_signals SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ','now','-2 hours')
  WHERE signal_id IN ('dense-eli-human', 'dense-eli-vector');
INSERT INTO local_signals VALUES ('work','extra-dana','dana','alice','Alice','Verification handoff',
  strftime('%Y-%m-%dT%H:%M:%fZ','now','-12 seconds'),0,NULL,'RECEIVED',1),
  ('work','extra-eli','eli','alice','Alice','Architecture handoff',
  strftime('%Y-%m-%dT%H:%M:%fZ','now','-13 seconds'),0,NULL,'RECEIVED',1);
`}
` : ''}
` : ''}
${denseTabletMesh ? `
DELETE FROM local_signals;
INSERT INTO local_listeners VALUES ('work','carol','carol-public',NULL,NULL,'Carol','ACTIVE',NULL,'pi'),
  ('work','dana','dana-public',NULL,NULL,'Dana','ACTIVE',NULL,'pi'),
  ('work','eli','eli-public',NULL,NULL,'Eli','ACTIVE',NULL,'pi'),
  ('work','ivy','ivy-public',NULL,NULL,'Ivy','ACTIVE',NULL,'pi'),
  ('work','jules','jules-public',NULL,NULL,'Jules','ACTIVE',NULL,'pi');
WITH routes(i,a,b) AS (VALUES (1,'alice','human'), (2,'vector','human'), (3,'carol','alice'),
  (4,'dana','vector'), (5,'eli','human'), (6,'carol','dana'), (7,'ivy','alice'), (8,'jules','vector'))
INSERT INTO local_signals SELECT 'work','tablet-in-'||i,b,a,a,'Release handoff',
  strftime('%Y-%m-%dT%H:%M:%fZ','now','-'||i||' seconds'),0,NULL,'RECEIVED',NULL FROM routes
UNION ALL SELECT 'work',CASE i WHEN 1 THEN 'sent-review' ELSE 'tablet-back-'||i END,a,b,b,'Handoff confirmed',
  strftime('%Y-%m-%dT%H:%M:%fZ','now','-20 seconds'),0,NULL,'RECEIVED',1 FROM routes;
` : ''}
` : ''}
`}
`], { timeout: 2_000 });
}

// The public HTTP server and real collectors share a kernel-assigned port. The
// CLI's flag parser rejects port 0; do not release a reservation and race to bind.
async function withHub({ rich = false, live = false, quietCitoDb, tabletHandoffs = false, flatPreview = false, releaseChecks = false, ledgerClip = false, denseTvMesh = false, denseTabletMesh = false,
  citoNow, citoPollMs, healthTimeoutMs = 2_000, authToken, maxClients, initialInventory, hostSysSampler } = {}, run) {
  const scratch = await mkdtemp(join(tmpdir(), 'fleet-live-'));
  const seededCito = rich || quietCitoDb === 'sqlite';
  let cito;
  let hub;
  let rexCollector;
  try {
    const { version } = await loadConfig(['--version']);
    const endpoints = rich ? ['buildbox', 'runner', 'archive'] : ['buildbox'];
    const updateInventory = (options) => Promise.all(endpoints.map(async (endpoint) => {
      const path = join(scratch, endpoint);
      const inventory = quietCitoDb ? { complete_inventory: true, panels: {} } : rexInventory(endpoint, { rich,
        ...(releaseChecks && { panelCwd: '/home/alice/release-checks' }), ...options });
      options?.editInventory?.(inventory, endpoint);
      await writeFile(`${path}.next`, JSON.stringify(inventory));
      await rename(`${path}.next`, path);
    }));
    let config;
    if (live) config = { ...await loadConfig([]), bind: loopback, port: 0 };
    else {
      await updateInventory(initialInventory);
      const rexBin = join(scratch, 'rex');
      const citoDb = join(scratch, 'state.sqlite');
      await writeFile(rexBin, `#!/bin/sh
[ "$1" = '--autostart=false' ] || exit 2
shift
target=buildbox
if [ "$1" = '-S' ]; then target="$2"; shift 2; fi
case "$target" in buildbox|runner|archive) ;; *) exit 2 ;; esac
case "$1" in
  events) exit 0 ;;
  --timeout) exec /bin/cat "$FLEET_SMOKE_INVENTORY/$target" ;;
  *) exit 2 ;;
esac
`, { mode: 0o700 });
      if (seededCito) seedCito(citoDb, { empty: Boolean(quietCitoDb), tabletHandoffs, flatPreview, releaseChecks, ledgerClip, denseTvMesh, denseTabletMesh });
      cito = createServer((_req, res) => res.writeHead(rich ? 200 : 503).end(rich ? '{"ok":true}' : ''));
      await listenWithHandover(cito, { bind: loopback, port: 0 });
      const hosts = parseHostsSpec([hostSysSampler ? 'workstation=local' : 'workstation=buildbox',
        ...(rich ? ['runner=runner', 'archive-node=archive'] : [])].join(','));
      config = { bind: loopback, port: 0, hosts, rexBin, citoDb, citoPort: cito.address().port, citoHost: 'workstation',
        hostSysSampler, pollMs: rich || hostSysSampler ? 400 : undefined, env: { ...process.env, HOME: scratch, TMPDIR: scratch,
          FLEET_CITO_HUB: '', FLEET_SMOKE_INVENTORY: scratch } };
    }
    rexCollector = createRexCollector(config);
    const citoPort = await resolveCitoPort(config);
    assert.notEqual(citoPort, 4790, 'Smoke collection must not contact the default fleet hub');
    const citoCollector = createCitoCollector({ ...config, citoPort, citoHostId: config.citoHost, now: citoNow, healthTimeoutMs });
    hub = createHttpServer({ authToken, maxClients, ...config, rexCollector, citoCollector, version, heartbeatMs: 50, citoPollMs });
    await listenWithHandover(hub.server, config);
    await rexCollector.start();
    const base = `http://${loopback}:${hub.server.address().port}`;
    const request = (path, options) => fetch(base + path, { signal: AbortSignal.timeout(4_000),
      ...(authToken ? { headers: { Authorization: `Bearer ${authToken}` } } : {}), ...options });
    const startup = seededCito ? { signal: AbortSignal.timeout(3_000) } : undefined;
    let health = await (await request('/health', startup)).json();
    while (startup && health.cito_db_status !== 'ok') {
      await delay(25, undefined, startup);
      health = await (await request('/health', startup)).json();
    }
    assert.deepEqual([health.ok, health.app, health.pid, health.version], [true, 'fleet-hub', process.pid, packageVersion]);
    return await run({ base, health, request, updateInventory, citoDb: config.citoDb, close: hub.close, server: hub.server });
  } finally {
    try { await Promise.all([hub?.close(), rexCollector?.stop()]); }
    finally {
      try {
        if (cito) await new Promise((resolve) => { cito.close(resolve); cito.closeAllConnections(); });
      } finally { await rm(scratch, { recursive: true, force: true }); }
    }
  }
}

function assertInventory(snapshot) {
  assert.equal(snapshot.v, 1);
  const { complete_inventory, working, sub_wait, subagents, reminders, idle } = snapshot.summary;
  assert.deepEqual([complete_inventory, working, sub_wait, subagents, reminders, idle], [true, 2, 1, 2, 2, 1]);
  const [host] = snapshot.hosts;
  assert.deepEqual([host.host_id, host.reachable, host.load_level], ['workstation', true, 'overloaded']);
  assert.equal(host.history.length, 60);
  assert.ok(host.history.some((sample) => sample?.cpu_pct === 87 && sample.mem_pct === 75));
  assert.deepEqual({ ...host.sys, ts: null }, { ...sysFields, ts: null });
  const panel = snapshot.panels.find((row) => row.panel_key === panelKey);
  assert.deepEqual([panel.title, panel.effective_state, panel.display_state, panel.repo_name, panel.window_index, panel.cwd],
    ['Agent work', 'working', 'working', 'service', 2, cwd]);
  assert.deepEqual(panel.companions, [{ block_id: 'shell', cwd, kind: 'shell', label: 'bash' }]);
  assert.equal(panel.meta.persona, 'software-engineer');
  assert.equal(panel.callsign, 'Serpens');
  const { elapsed_ms, ...running } = panel.detail.in_flight[0];
  assert.ok(Number.isFinite(elapsed_ms) && elapsed_ms >= 12_400, `collector elapsed_ms: ${elapsed_ms}`);
  assert.deepEqual({ ...panel.detail, in_flight: [running] },
    { v: 1, ...detail, intent: `Load and execute the release-check skill (/home/alice/skills/release-check/SKILL.md) for: ${goal} 1. Load the local playbook.` });
  assert.deepEqual(panel.plan, { v: 1, ...plan, complete: false });
  assert.deepEqual(panel.nunc.slots, slots);
  const { cito: { citoAvailable, ...cito } } = snapshot;
  assert.equal(citoAvailable, true);
  assert.equal(cito.unread_count, 1);
  assert.deepEqual(Object.keys(cito).sort(), ['actors', 'db_status', 'lifecycle', 'now_ms', 'panel_bindings',
    'routes', 'signals', 'source', 'topology_counts', 'unread_count']);
  const agent = cito.actors.find((actor) => actor.panel_key === panelKey);
  const peer = cito.actors.find((actor) => actor.kind === 'peer');
  // This SQLite-free fixture only observes an OSC hint to an unresolved peer.
  assert.equal(agent.label, 'Serpens');
  assert.match(peer.label, /^◇ peer · #[a-f0-9]{4}$/);
  assert.equal(cito.actors.length, 2);
  assert.deepEqual(cito.routes.map(({ from, to, recent }) => [from, to, recent]), [[agent.id, peer.id, true]]);
  assert.equal(cito.panel_bindings[panelKey][0].unread_count, 1);
  assert.deepEqual(cito.signals.map(({ from_label, to_label, unread, acknowledged, text }) =>
    [from_label, to_label, unread, acknowledged, text]), [['Serpens', 'Peer', false, false, 'Build ready']]);
  assert.ok(snapshot.events.some(({ panel_key, from, to, kind, text }) => panel_key === panelKey &&
    from === null && to === 'working' && kind === 'joined' && text === 'service joined'));
}

test('fleet hub serves dense telemetry and settles a live SSE client on shutdown', { timeout: 27_000 }, () =>
  withHub({}, async ({ base, health, request, close }) => {
    assert.deepEqual(health.integrations, { larva: true, vectl: true, nunc: true, cito: true });
    const streamAbort = new AbortController();
    let frames;
    try {
      const stream = await request('/api/stream', { signal: AbortSignal.any([streamAbort.signal, AbortSignal.timeout(20_000)]) });
      assert.equal(stream.status, 200);
      assert.match(stream.headers.get('content-type'), /^text\/event-stream\b/);
      frames = sseFrames(stream.body);
      let initial;
      while (!initial) {
        const { value: frame, done } = await frames.next();
        if (done) break;
        if (!/^id: \d+\nevent: snapshot\ndata: /.test(frame)) continue;
        const candidate = JSON.parse(frame.split('\ndata: ')[1]);
        if (candidate.cito.signals.length) initial = candidate;
      }
      assert.ok(Number.isSafeInteger(initial?.snapshot_rev));
      assertInventory(initial);

      for (const path of ['/', '/?mode=tv']) {
        const html = await request(path);
        assert.equal(html.status, 200, path);
        assert.match(html.headers.get('content-type'), /^text\/html\b/);
        const body = await html.text();
        assert.match(body, /<title>Fleet Dashboard<\/title>/);
        assert.doesNotMatch(body, installNag);
      }
      const contentTypes = { html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8',
        mjs: 'text/javascript; charset=utf-8', webp: 'image/webp', png: 'image/png', ico: 'image/x-icon' };
      const assets = (await readdir(web)).map((asset) => [`/${asset}`, new URL(asset, web)]);
      assets.push(['/api/persona.mjs', new URL('src/core/persona.mjs', root)]);
      assets.push(['/api/plan-history.mjs', new URL('src/core/plan-history.mjs', root)]);
      for (const [asset, source] of assets) {
        const response = await request(asset);
        assert.equal(response.status, 200, asset);
        assert.equal(response.headers.get('content-type'), contentTypes[asset.split('.').pop()], asset);
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), await readFile(source), asset);
        const etag = response.headers.get('etag');
        assert.match(etag, /^"[a-f0-9]{64}"$/, asset);
        const cached = await request(asset, { headers: { 'If-None-Match': etag } });
        assert.equal(cached.status, 304, asset);
        assert.equal(cached.headers.get('etag'), etag, asset);
        assert.equal(await cached.text(), '', asset);
      }

      const spritesResponse = await request('/api/sprites');
      assert.equal(spritesResponse.status, 200);
      const sprites = await spritesResponse.json();
      assert.deepEqual([sprites.v, sprites.width, sprites.height, sprites.palette['.']], [1, 20, 20, null]);
      assert.equal(sprites.sprites.engineer.working[0].length, sprites.height);
      const spriteTag = spritesResponse.headers.get('etag');
      assert.match(spriteTag, /^"[a-f0-9]{64}"$/);
      assert.equal(spriteTag, `"${sprites.etag}"`);
      const cached = await request('/api/sprites', { headers: { 'If-None-Match': spriteTag } });
      assert.equal(cached.status, 304);
      assert.equal(cached.headers.get('etag'), spriteTag);
      assert.equal(await cached.text(), '');

      const snapshot = await request('/api/snapshot');
      assert.equal(snapshot.status, 200);
      assert.equal(snapshot.headers.get('cache-control'), 'no-store');
      assertInventory(await snapshot.json());
      const head = await request('/', { method: 'HEAD' });
      assert.equal(head.status, 200);
      assert.equal(await head.text(), '');
      for (const method of ['POST', 'PUT', 'DELETE']) {
        const response = await request('/api/snapshot', { method });
        assert.equal(response.status, 405, method);
        assert.equal(response.headers.get('allow'), 'GET, HEAD', method);
      }
      // Fetch may filter Host. Send the unlisted authority in a raw HTTP request.
      const status = await new Promise((resolve, reject) => {
        get(base, { headers: { Host: 'unlisted.example.com' }, signal: AbortSignal.timeout(4_000) }, (response) => {
          response.resume();
          resolve(response.statusCode);
        }).on('error', reject);
      });
      assert.equal(status, 421);
      let next;
      do { next = await frames.next(); } while (!next.done && !next.value.startsWith(':'));
      assert.match(next.value, /^: heartbeat \d+$/);
      assert.equal((await (await request('/health')).json()).connected_clients, 1);
      await close();
      // Undici versions differ on whether a locally destroyed stream ends or resets.
      try { for await (const _frame of frames) { /* Drain queued frames before EOF. */ } }
      catch (error) { assert.match(error.message, /terminated/i); }
    } finally {
      streamAbort.abort();
      await frames?.return().catch(() => {});
    }
  }));

async function withPage(browser, [width, height, , deviceScaleFactor, hasTouch], run) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor, hasTouch, reducedMotion: 'reduce' });
  const errors = [];
  let page;
  try {
    page = await context.newPage();
    page.setDefaultTimeout(8_000);
    page.on('pageerror', (error) => errors.push(`Page: ${error.message}`));
    page.on('console', (message) => {
      if (message.type() === 'error' || message.type() === 'warning') errors.push(`Console: ${message.text()}`);
    });
    page.on('response', (response) => {
      if (response.status() >= 400) errors.push(`HTTP ${response.status()}: ${new URL(response.url()).pathname}`);
    });
    page.on('requestfailed', (request) => {
      const reason = request.failure()?.errorText;
      // An SSE snapshot cancels the competing fetch; pause/close can cancel SSE.
      if (reason === 'net::ERR_ABORTED' && ['/api/snapshot', '/api/stream'].includes(new URL(request.url()).pathname)) return;
      errors.push(`Transport: ${new URL(request.url()).pathname}: ${reason}`);
    });
    try {
      await run(page);
      assert.doesNotMatch(await page.locator('body').innerText(), installNag);
    } catch (error) {
      if (errors.length) throw new AggregateError([error], `${error.message}\nBrowser errors: ${errors.join('; ')}`);
      throw error;
    }
  } finally {
    try { await page?.unrouteAll({ behavior: 'ignoreErrors' }); }
    finally { await context.close(); }
  }
  assert.deepEqual(errors, []);
}

// Classic regression coverage exercises the original app.mjs, Stage, Workbench
// and canvas sprites. Keep those DOM and pixel assertions on their own entry
// document. The production Fleet checks below navigate to the real hub root.
const classicUrl = (base, query = '') => base + '/classic.html' + query;
async function openDashboard(page, base, tv) {
  assert.equal((await page.goto(classicUrl(base, tv ? '?mode=tv' : ''))).status(), 200);
  await page.evaluate(async () => (await import('/app.mjs')).ready);
  const status = page.locator('#connection');
  try { await status.filter({ hasText: /^(Live|Stale inventory)$/ }).waitFor(); }
  catch (error) { throw new Error(`Connection: ${await status.textContent()} (${JSON.stringify(await status.boundingBox())})`, { cause: error }); }
}

async function assertLayout(page, [width, , tv, , touch, dockFloor], surface) {
  const result = await page.evaluate(({ dockFloor, tv, touch, surface }) => {
    const root = document.documentElement;
    const hasBox = (el) => el.getClientRects().length > 0;
    const box = (el) => el.getBoundingClientRect();
    const all = (selector) => [...document.querySelectorAll(selector)].filter(hasBox);
    const one = (selector) => all(selector)[0];
    const issues = [];
    const check = (condition, message) => { if (!condition) issues.push(message); };
    const within = (small, large) => small.left >= large.left - 1 && small.right <= large.right + 1 &&
      small.top >= large.top - 1 && small.bottom <= large.bottom + 1;
    const onScreen = (node) => {
      if (!node || !hasBox(node)) return false;
      const rect = box(node);
      if (rect.top < -1 || rect.bottom > innerHeight + 1 || rect.left < -1 || rect.right > innerWidth + 1) return false;
      for (let parent = node.parentElement; parent; parent = parent.parentElement) {
        const style = getComputedStyle(parent);
        if (/(auto|hidden|scroll|clip)/.test(style.overflowY)) {
          const clip = box(parent);
          if (rect.top < clip.top - 1 || rect.bottom > clip.bottom + 1) return false;
        }
      }
      return true;
    };
    const phoneStage = surface === 'stage' && innerWidth < 744;
    check(getComputedStyle(document.body).backgroundColor === 'rgb(244, 241, 234)', 'default ground is not Cotton Paper');
    check(getComputedStyle(root).opacity === '1', 'root opacity is reduced');
    check(all('#fleet-counts .ico svg').length >= 5, 'missing monochrome masthead icons');
    for (const node of all('#fleet-counts,.row-state,.role-col,.host-col,.host-row,#pulse,.dag')) {
      check(!/\p{Emoji_Presentation}/u.test(node.innerText), 'consumer emoji in chrome');
    }
    // The Cito ledger deliberately includes a clipped emphasis opener; assertCito
    // checks its exact projection separately.
    for (const node of all('.row-headline,.intent-text,.callout,.tool-trail,.slot-id + span,.pulse li')) {
      check(!/\*\*|`|# |\[[^\]]+\]\([^)]*\)/.test(node.innerText), `raw Markdown: ${node.innerText}`);
    }
    const rows = all('.agent-row');
    const rects = all('.masthead,#urgent,.group-divider,.agent-row,#host-strip,#pagination,#workbench,.right > #cito').flatMap((el) => {
      const rect = box(el);
      // Desktop roster rows beneath its scrolling window are not painted over the strip.
      const roster = el.closest('#roster');
      const clip = !tv && innerWidth >= 1024 && roster ? box(roster) : rect;
      const top = Math.max(rect.top, clip.top), bottom = Math.min(rect.bottom, clip.bottom);
      return top < bottom ? [[el.id || el.className, { left: rect.left, right: rect.right, top, bottom }]] : [];
    });
    check(root.scrollWidth <= root.clientWidth, 'horizontal page overflow');
    if (innerWidth >= 1024) {
      check(root.scrollHeight <= root.clientHeight, 'vertical page overflow');
      check(box(one('.masthead')).height <= (innerWidth >= 2560 ? 92 : 48), 'masthead too tall');
    } else {
      const header = one('.masthead');
      const rows = getComputedStyle(header).gridTemplateRows.split(' ');
      check(rows.length === (innerWidth < 744 ? 2 : 1), `wrong masthead row budget: ${rows}`);
      check(within(box(one('#connection')), box(header)), 'connection outside the masthead');
      if (innerWidth >= 744) check(box(header).height <= 48, 'tablet masthead too tall');
      const counts = one('#fleet-counts');
      for (const counter of all('#fleet-counts li')) {
        check(within(box(counter), box(counts)), `masthead counter clipped: ${counter.title}`);
      }
    }
    for (const [i, [name, a]] of rects.entries()) for (const [other, b] of rects.slice(i + 1)) {
      check(a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5 || a.right <= b.left + 0.5 || b.right <= a.left + 0.5,
        `${name} overlaps ${other}`);
    }
    for (const row of rows) {
      for (const child of row.querySelectorAll('span,canvas')) {
        if (!hasBox(child)) continue;
        check(box(child).bottom <= box(row).bottom + 1 && box(child).top >= box(row).top - 1, `child outside row: ${child.className}`);
      }
      const sprites = row.querySelectorAll('.character-sprite');
      if (row.dataset.idle === 'true') {
        check(sprites.length === 0 && !row.querySelector('.row-metrics,.row-headline'), 'idle row contains active widgets');
        const metrics = row.querySelector('.idle-metrics');
        check(/^(?:\s*(?:Idle\s+\d+[smh]|✓\s+\S+))/.test(metrics.textContent) && metrics.scrollWidth <= metrics.clientWidth &&
          within(box(metrics), box(row)), 'idle metrics clipped');
        if (touch || innerWidth < 1024) check(box(row).height >= 44, 'idle touch target below 44px');
        if (phoneStage && !row.matches('.standby-row')) {
          const repo = box(row.querySelector('.repo-col'));
          check(repo.top < box(metrics).bottom && repo.bottom > box(metrics).top && repo.right <= box(metrics).left,
            'phone idle repo and metrics are not on the same line');
        }
      }
      else {
        const dim = parseFloat(getComputedStyle(row).getPropertyValue('--sprite'));
        check(sprites.length === 1 && dim % 20 === 0 && sprites[0].width === dim && sprites[0].height === dim &&
          box(sprites[0]).width === dim && box(sprites[0]).height === dim, 'non-integer or crushed sprite');
      }
      if (tv) check(within(box(row), box(one('#roster'))), 'TV row clipped');
      if (phoneStage) for (const el of row.querySelectorAll('.row-vitals > span')) {
        if (!hasBox(el)) continue;
        check(el.scrollWidth <= el.clientWidth && within(box(el), box(row)), `phone Stage vital clipped: ${el.textContent}`);
      }
    }
    if (tv) check(rows.length >= (innerHeight > 920 ? 12 : 10) && rows.length <= 18 && rows.some((row) => row.dataset.idle === 'true'),
      `unexpected TV page density: ${rows.length}`);
    if (rows.length && innerWidth >= 744) for (const col of ['repo', 'role', 'host']) {
      const active = one(`.agent-row[data-idle="false"] .${col}-col`);
      const idle = one(`.agent-row[data-idle="true"] .${col}-col`);
      check(active && idle && Math.abs(box(active).left - box(idle).left) <= 1, `${col} tracks drift between active and idle`);
    }
    const landscapeTablet = surface === 'inspect' && !tv && (innerWidth === 1133 || innerWidth === 1210);
    if (phoneStage || landscapeTablet) for (const idle of [false, true]) {
      const row = rows.find((el) => el.dataset.idle === String(idle) && el.querySelector('.repo-col').textContent.includes('service:main'));
      check(row, `missing ${idle ? 'idle' : 'active'} service row`);
      if (!row) continue;
      const cols = (phoneStage && idle ? ['repo', 'host'] : ['repo', 'host', 'role']).map((col) => row.querySelector(`.${col}-col`));
      for (const [col, text] of cols.map((el, i) => [el, ['service:main', 'workstation', 'λ eng · Serpens'][i]])) {
        check(col.textContent.includes(text) && col.scrollWidth <= col.clientWidth,
          `clipped ${idle ? 'idle' : 'active'} ${col.textContent}: ${col.scrollWidth}/${col.clientWidth}px`);
      }
      const [repo, host, role] = cols.map(box);
      if (phoneStage) {
        check(repo.right <= host.left && (!role || role.top >= Math.max(repo.bottom, host.bottom)), 'phone identity lines overlap');
        if (!idle) check([...row.querySelectorAll('.row-vitals > span')].some((el) => el.textContent === '$122.71' && !hasBox(el)),
          'phone Stage did not yield cost to Inspect');
      }
    }
    const cito = one('#cito');
    if (dockFloor || surface === 'cito') {
      check(cito && box(cito).height >= (dockFloor || 100), `crushed Cito dock: ${cito && box(cito).height}`);
      const topology = one('#cito svg.topology');
      const routes = one('#cito .cito-route-list');
      check(Boolean(topology) !== Boolean(routes), 'expected exactly one canonical route presentation');
      if (tv) check(Boolean(topology), 'drawable TV dock fell back to a route list');
      if (innerWidth < 520) check(Boolean(routes), 'phone did not fall back to a single route column');
      if (topology && dockFloor) check(onScreen(topology) && within(box(topology), box(cito)), 'topology clipped');
      if (tv) for (const signal of all('#cito .signal')) check(onScreen(signal), 'TV signal clipped');
      if (topology) {
        const graphWidth = topology.viewBox.baseVal.width;
        const target = Math.floor(box(cito).width);
        check(graphWidth <= target && graphWidth >= target - 20, `Cito width does not track the dock: ${graphWidth}`);
        const { height: graphHeight } = topology.viewBox.baseVal;
        const paintedHeight = box(topology).height;
        for (const text of all('#cito svg text')) {
          const projectedSize = parseFloat(getComputedStyle(text).fontSize) * text.getScreenCTM().a;
          const floor = tv && innerHeight >= 1080 ? (innerWidth >= 2560 ? 24 : 16) : 12;
          check(projectedSize >= (innerWidth >= 2560 ? 22 : floor - 0.1) && (innerWidth < 2560 || projectedSize <= 32) &&
            within(box(text), box(topology)),
            `small or clipped Cito label: ${text.textContent} (${projectedSize.toFixed(2)}px; floor ${floor}px; SVG height ${paintedHeight}px / viewBox ${graphHeight})`);
        }
      }
    }
    const sparklines = all('#host-strip canvas.sparkline');
    if (surface === 'stage' || dockFloor) {
      check(sparklines.length === (innerWidth >= 1024 && !tv && innerHeight <= 780 ? 2 : 3), 'wrong number of inline hosts');
      for (const spark of sparklines) {
        const rect = box(spark);
        const expected = innerWidth >= 2560 ? [220, 40] : innerWidth < 744 ? [96, 20] :
          innerWidth >= 1024 && !tv && innerHeight <= 780 ? [100, 20] : [110, 22];
        check(rect.width === expected[0] && rect.height === expected[1] && onScreen(spark), 'crushed/clipped host sparkline');
      }
    }
    if (tv || (surface === 'stage' && innerWidth < 744)) {
      const workstation = all('#host-strip .host-row').find((row) => row.querySelector('.host-name').title === 'workstation');
      const readings = workstation.querySelector('.host-readings');
      const expected = tv ? [/\(6\/8G\)/, /L13\.1/, /sw3\.6G/, /critical/] : [/L13\.1/, /sw3\.6G/, /critical/];
      for (const pattern of expected) {
        const reading = [...readings.children].find((span) => pattern.test(span.textContent));
        check(reading && reading.scrollWidth <= reading.clientWidth && onScreen(reading) && within(box(reading), box(readings)) &&
          (tv || box(reading).bottom <= box(one('#views')).top), `clipped or missing host reading: ${pattern}`);
      }
      const load = [...readings.children].find((span) => span.textContent === 'L13.1');
      const swap = [...readings.children].find((span) => span.textContent === 'sw3.6G');
      check(load && swap && box(swap).left - box(load).right >= 2, 'load and swap tracks touch');
      const working = all('#host-strip [data-count-state="working"]').reduce((sum, el) => sum + Number(el.textContent), 0);
      check(working > 0 && working === Number(one('#fleet-counts [data-counter="working"]').dataset.count), 'host and fleet working counts disagree');
      check(one('.agent-row[data-state="sub_wait"]'), 'fixture is missing a sub-wait panel');
    }
    const hostRows = all('#host-strip .host-row');
    if (tv && innerWidth === 1440 && innerHeight === 850) {
      check(hostRows.length === 3 && hostRows.every((row) => box(row).height === 27 && onScreen(row)),
        `Expected three visible 27px host rows; got ${hostRows.map((row) => box(row).height).join(', ')}px`);
    }
    if ([1133, 1210, 1280, 1440, 1920, 3840].includes(innerWidth)) for (const row of hostRows) {
      for (const node of row.querySelectorAll('.host-name, .host-readings .load-level[data-level="overloaded"]')) {
        check(node.scrollWidth <= node.clientWidth, `host text clipped: ${node.textContent} ${node.scrollWidth}/${node.clientWidth}`);
      }
      check(box(row.querySelector('.sparkline')).right <= box(one('#stage')).right - 8, 'host chart lost its right gutter');
    }
    if (!tv && innerWidth === 1280) {
      const names = hostRows.map((row) => row.querySelector('.host-name').title);
      check(names.includes('workstation') && names.includes('archive-node'), 'missing host identity witnesses');
      check(all('#host-strip .sparkline').every((chart) => chart.getAttribute('aria-label').includes('over 15 minutes')),
        'missing 15m sparkline label');
    }
    for (const selector of ['.host-counts', '.host-readings > span:nth-child(1)', '.host-readings > span:nth-child(2)',
      '.host-readings > span:nth-child(3)', '.host-readings > span:nth-child(4)', '.sparkline']) {
      const tracks = hostRows.map((row) => row.querySelector(selector)).filter(Boolean).map(box);
      check(tracks.every((track) => Math.abs(track.left - tracks[0].left) < 0.01 && Math.abs(track.right - tracks[0].right) < 0.01), `host tracks drift: ${selector}`);
    }
    if (surface === 'inspect') {
      if ((innerWidth === 1280 && innerHeight === 800) || (innerWidth === 1440 && innerHeight === 850)) {
        const host = one('.wb-anchor > .host-col');
        check(host?.textContent === 'workstation · Build room' && host.scrollWidth <= host.clientWidth,
          `Workbench host clipped: ${host?.scrollWidth}/${host?.clientWidth}px`);
      }
      const pulseList = one('.pulse');
      check(pulseList && !/auto|scroll/.test(getComputedStyle(pulseList).overflowY), 'Pulse has a nested scroll owner');
      if (innerWidth === 1210 || innerWidth === 1133) {
        check(getComputedStyle(one('#workbench')).overflowY === 'auto', 'Workbench does not own vertical scrolling');
      }
      if (innerWidth < 1280) {
        const [repo, role, host, model] = all('.wb-head > *');
        check(repo && role && host && model?.textContent === 'Build model • high' &&
          Math.min(box(role).top, box(model).top) >= Math.max(box(repo).bottom, box(host).bottom),
        'missing two-line Workbench header');
      }
      const cost = one('.vital-cost');
      check(cost && cost.textContent === '$122.71' && cost.scrollWidth <= cost.clientWidth && onScreen(cost), 'cost clipped or missing');
      check(all('.subagents tbody tr').some((el) => box(el).height >= 18 && onScreen(el) &&
        (tv || within(box(el), box(one('#workbench'))))), 'no whole subagent row in the initial Workbench fold');
      check(!one('#detail canvas'), 'duplicate detail sprite');
      const needle = one('#pulse .seismograph');
      check(needle && box(needle).height === 16 && needle.width > 0, 'missing Fleet Pulse seismograph');
      check(one('.action-ticket')?.textContent.startsWith('Question'), 'missing urgent action ticket');
      check(one('.pulse-caption')?.textContent === '15m · coverage unknown', 'missing Pulse coverage caption');
      const detail = one('#detail');
      for (const section of all('.task-intent,.nunc-memory')) {
        check(Math.abs(box(section).width - box(detail).width) < 1, 'Intent or Nunc is squeezed');
      }
      const diff = one('.git-balance');
      check(diff && box(diff).width === 36 && box(diff).height === 4 && Math.abs(box(diff.firstElementChild).width - 28.8) < 0.1,
        'Git balance is not proportional');
      const memory = all('#inspect h4').find((el) => el.textContent.startsWith('Nunc memory'));
      const pulse = all('#inspect h4').find((el) => el.textContent === 'Fleet Pulse');
      check(memory && pulse && (!tv || (onScreen(memory) && onScreen(pulse) && all('.pulse li').some(onScreen))), 'Nunc or Fleet Pulse not visible');
      if (tv) {
        const [ctx, turns] = all('.vitals-strip dd');
        check(turns?.textContent === '88% ↑45.2k ↓12.4k · 142t' && turns.querySelector('rect')?.getAttribute('width') === '88%',
          'cache and token gauge missing dense usage');
        check(ctx?.textContent === '34% 68.4k / 200.0k' && ctx.querySelector('rect')?.getAttribute('width') === '34%',
          'context gauge missing dense usage');
        if (innerWidth === 1440 && innerHeight === 850) {
          const strip = one('.vitals-strip');
          const values = all('.vitals-strip dd');
          const line = ctx && box(ctx);
          check(cost && box(cost).width >= 76, `compact TV cost below 76px: ${cost && box(cost).width}px`);
          check(line && values.length === 4 && values.every((el) => Math.abs(box(el).top - line.top) <= 1 &&
            box(el).height <= line.height + 4 && el.scrollWidth <= el.clientWidth && onScreen(el) && within(box(el), box(strip))) &&
            line.height <= 20,
          `compact TV vitals do not fit on one row: ${values.map((el) => `${el.scrollWidth}/${el.clientWidth}×${box(el).height}px`).join(', ')}`);
        }
        for (const reading of [ctx, turns]) {
          check(reading && onScreen(reading) && reading.scrollWidth <= reading.clientWidth,
            `TV vital clipped: ${reading?.textContent} (${reading?.scrollWidth}/${reading?.clientWidth}px)`);
        }
        const pulseRows = all('.pulse li');
        check(pulseRows.length === (innerHeight <= 920 ? 4 : 5) && pulseRows.every(onScreen),
          `TV Pulse rows clipped: ${pulseRows.filter(onScreen).length}/${pulseRows.length} fit; ` +
          `port ${box(one('#workbench')).height}, detail ${box(detail).height}, Pulse ${box(one('#pulse')).height}; ` +
          [...detail.querySelector('.detail-stack').children].map((node) => `${node.querySelector('h4').textContent} ${box(node).height}`));
        check(!one('#inspect .spotlight-plan'), 'an engineer’s repo plan stole TV spotlight space');
        check(onScreen(one('.trail h4')) && all('.trail li').every(onScreen), 'TV tool trail is clipped');
        for (const item of all('.tool-status,.tool-time')) {
          check(item.scrollWidth <= item.clientWidth && within(box(item), box(item.closest('li'))), 'clipped tool status/duration');
        }
      }
    }
    if (touch || innerWidth < 1024) {
      for (const control of all('#views button,.masthead select,#pause,#host-strip button,.cito-expand,#plan button')) {
        check(box(control).width >= 44 && box(control).height >= 44, `tiny touch target: ${control.id || control.textContent}`);
      }
      if (innerWidth < 1024) check(getComputedStyle(one('#views')).position === 'fixed' && box(one('#views')).bottom === innerHeight, 'portrait tab bar not fixed');
    }
    const fontFloor = tv && innerHeight >= 1080 ? (innerWidth >= 2560 ? 24 : 16) : 0;
    if (fontFloor) for (const node of all('body *')) {
      if (!Array.from(node.childNodes).some((child) => child.nodeType === Node.TEXT_NODE && child.textContent.trim()) || !onScreen(node)) continue;
      check(parseFloat(getComputedStyle(node).fontSize) >= fontFloor, `small TV text: ${node.textContent}`);
      if (node.matches('svg text')) check(box(node).height >= fontFloor, `scaled SVG text too small: ${node.textContent} (${box(node).height})`);
    }
    return issues;
  }, { dockFloor, tv, touch, surface });
  assert.deepEqual(result, [], `${width}px ${surface}: ${result.join('; ')}`);
}

const tab = (page, name) => page.locator('#views').getByRole('button', { name, exact: true });

async function assertVoice(locator, mono) {
  const [family, sans] = await locator.first().evaluate((node) =>
    [getComputedStyle(node).fontFamily, getComputedStyle(document.documentElement).fontFamily]);
  if (mono) assert.match(family, /^(?:"SF Mono"|SF Mono),/);
  else assert.equal(family, sans);
}

async function assertRoster(page, tv) {
  const row = page.locator('.agent-row').filter({ hasText: '2 service:main' });
  const sprite = row.locator('.character-sprite');
  await page.waitForFunction(() => {
    const canvas = document.querySelector('.agent-row[data-state="blocked"] canvas');
    return canvas && canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
      .some((value, i) => i % 4 === 3 && value > 0);
  });
  // The initial Cito count can precede binding by one collector publication.
  await row.locator('.row-vitals .unread').filter({ hasText: /^\s*1$/ }).waitFor({ state: 'attached' });
  assert.equal(await sprite.count(), 1);
  assert.match(await row.locator('.role-col').innerText(), /λ eng · Serpens/);
  assert.match(await row.locator('.host-col').innerText(), /workstation/);
  assert.match(await row.locator('.row-headline').innerText(), /Waiting for release approval/);
  assert.match(await row.locator('.row-state').innerText(), /Blocked \d+m/);
  const { width } = page.viewportSize();
  assert.deepEqual(await row.locator('.meter rect').evaluateAll((segments) => segments.map((el) =>
    [el.getAttribute('x'), el.getAttribute('width'), getComputedStyle(el).fill])), [['0%', '34%', 'rgb(28, 83, 122)']]);
  assert.deepEqual((await row.locator('.row-vitals > span').allTextContents()).map((text) => text.trim()), ['3', '2', '1', '±3', '$122.71']);
  assert.equal(await page.locator('.agent-row[data-state="sub_wait"] .row-vitals .low-cache').innerText(), '20%');
  assert.equal(await row.locator('.row-progress').innerText(), 'CTX 34%');
  assert.equal(await row.locator('.row-progress .meter').evaluate((el) => el.getBoundingClientRect().width),
    width >= 2560 ? 96 : width < 430 ? 0 : 48);
  const orchestrator = page.locator('.agent-row').filter({ has: page.locator('.role-col', { hasText: /◈ orch/ }) });
  assert.equal(await orchestrator.locator('.row-progress').innerText(), 'v2 · 1/7 · +3p');
  assert.equal(await orchestrator.locator('.step-blocks > span').count(), 7);
  const advisor = page.locator('.agent-row').filter({ has: page.locator('.role-col', { hasText: /⌖ rev/ }) });
  assert.equal(await advisor.locator('.row-progress').textContent(), 'CTX 14%');
  assert.equal(await advisor.locator('.row-vitals [aria-label="Extra-high thinking"] svg').count(), 1);
  assert.deepEqual(await orchestrator.locator('.step-done, .step-claimed').evaluateAll((cells) => cells.map((cell) => cell.className)),
    ['step-done', 'step-claimed']);
  assert.equal(await row.locator('.companion-strip').evaluate((canvas) =>
    canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.some(Boolean) && canvas.height), width >= 2560 ? 16 : 8);
  assert.equal(await row.locator('.window-index').textContent(), '2');
  assert.equal(await row.locator('.row-headline').evaluate((node) => getComputedStyle(node, '::before').content), 'none');
  if (!tv) await row.click();
}

async function assertWorkbenchHeading(page, expected, { allowModelEllipsis = false, alternateRoles = [] } = {}) {
  const heading = page.locator('.wb-head');
  const readings = await heading.evaluate((head, roles) => {
    const read = (node) => [...node.querySelectorAll('.repo-col h3, .role-col, .host-col, .wb-model')]
      .map((field) => ({ text: field.textContent, scroll: field.scrollWidth, visible: field.clientWidth }));
    const actual = read(head);
    if (!roles.length) return [actual];
    // The collector derives the callsign from the repo. Measure alternate labels in the same grid.
    const sample = head.cloneNode(true);
    const roleField = sample.querySelector('.role-col');
    head.after(sample);
    try {
      return [actual, ...roles.map((role) => {
        roleField.textContent = role;
        return read(sample);
      })];
    } finally { sample.remove(); }
  }, alternateRoles);
  for (const [variant, fields] of readings.entries()) {
    const labels = variant ? [expected[0], alternateRoles[variant - 1], ...expected.slice(2)] : expected;
    assert.deepEqual(fields.map(({ text }) => text), labels);
    for (const [i, { text, scroll, visible }] of fields.entries()) {
      assert.ok(visible > 0 && (scroll <= visible || (allowModelEllipsis && i === 3)),
        `${labels.join(' | ')}: ${text} clipped: ${scroll}/${visible}px`);
    }
  }
  if (allowModelEllipsis) {
    assert.deepEqual(await heading.locator('.wb-model').evaluate((node) => {
      const { overflowX, textOverflow, whiteSpace } = getComputedStyle(node);
      return [overflowX, textOverflow, whiteSpace];
    }), ['hidden', 'ellipsis', 'nowrap']);
  }
}

async function assertInspectPath(page, path, { pinned = false } = {}) {
  const reading = page.locator('#detail .git-cwd');
  const title = `${gitStatus} · ${path}`;
  await page.waitForFunction((value) => document.querySelector('#detail .git-cwd')?.title === value, title);
  const leaf = path.split('/').pop();
  const tail = leaf.length > 24 ? `${leaf.slice(0, 11)}…${leaf.slice(-11)}` : leaf;
  assert.equal(await reading.locator('.cwd-tail').textContent(), `/…/${tail}`);
  await reading.scrollIntoViewIfNeeded();
  const geometry = await reading.evaluate((node, suffix) => {
    const status = node.querySelector('.git-status');
    const tail = node.querySelector('.cwd-tail');
    const bounds = (el) => el.getBoundingClientRect();
    const [git, cwd, detail, workbench] = [status, tail, node.closest('#detail'), node.closest('#workbench')].map(bounds);
    const text = tail.firstElementChild.firstChild;
    const range = document.createRange();
    range.setStart(text, text.length - suffix.length);
    range.setEnd(text, text.length);
    const leaf = range.getBoundingClientRect();
    // The RTL overflow ellipsis takes one glyph at the start of the painted suffix.
    const ellipsisIndex = text.data.indexOf('…');
    range.setStart(text, ellipsisIndex);
    range.setEnd(text, ellipsisIndex + 1);
    const ellipsisWidth = range.getBoundingClientRect().width;
    const visible = (rect) => rect.left >= cwd.left - 1 && rect.right <= cwd.right + 1 && rect.width > 0;
    return { status: status.textContent, width: git.width, unclipped: status.scrollWidth <= status.clientWidth,
      twoLines: cwd.top >= git.bottom, singlePathLine: cwd.height > 0 && cwd.height <= git.height + 1,
      leafVisible: visible(leaf), fullTailVisible: visible(bounds(tail.firstElementChild)),
      suffixWithEllipsis: leaf.left >= cwd.left + ellipsisWidth - 1 && leaf.right <= cwd.right + 1,
      leafLeft: leaf.left, cwdLeft: cwd.left, leafWidth: leaf.width, cwdWidth: cwd.width, ellipsisWidth,
      contained: git.left >= detail.left - 1 && cwd.right <= detail.right + 1 &&
        git.top >= Math.max(0, workbench.top, detail.top) - 1 && cwd.bottom <= Math.min(innerHeight, workbench.bottom, detail.bottom) + 1 };
  }, leaf.slice(-11));
  assert.ok(geometry.width > 0 && geometry.unclipped && geometry.singlePathLine && geometry.contained && geometry.leafVisible,
    `${path}: ${JSON.stringify(geometry)}`);
  assert.equal(geometry.status, gitStatus);
  const { width } = page.viewportSize();
  if (width < 1024) assert.equal(geometry.twoLines, true);
  if (await page.locator('.tv .wall:not(.pinned)').count()) assert.equal(geometry.twoLines, false);
  if (path === compactTvCwd) assert.ok(geometry.suffixWithEllipsis, `${path}: ${JSON.stringify(geometry)}`);
  if (width === 1133 || width === 1210) {
    assert.ok(!geometry.twoLines && geometry.fullTailVisible, `${width}px: ${JSON.stringify(geometry)}`);
  }
  if (pinned || width < 1024) {
    const memory = page.getByRole('heading', { name: /^Nunc memory/ });
    for (const target of [memory, page.locator('#pulse h4'), page.locator('#pulse li').nth(4)]) {
      const visible = await target.evaluate((node) => {
        node.scrollIntoView({ block: 'center' });
        const box = node.getBoundingClientRect();
        const workbench = node.closest('#workbench').getBoundingClientRect();
        const tabs = document.querySelector('#views').getBoundingClientRect();
        const timeline = node.parentElement.matches('.pulse') ? node.parentElement.getBoundingClientRect() : workbench;
        return box.top >= Math.max(0, workbench.top, timeline.top) - 1 &&
          box.bottom <= Math.min(innerHeight, workbench.bottom, timeline.bottom, tabs.height ? tabs.top : innerHeight) + 1;
      });
      assert.ok(visible, `${await target.textContent()} clipped after scrolling`);
    }
  }
}

async function assertCito(page, full) {
  const topology = page.locator('#cito .cito-constellation');
  const routes = page.locator('#cito .cito-route-list');
  const { width, height } = page.viewportSize();
  const tv = await page.locator('html.tv').count();
  if (tv && width >= 1920) {
    await topology.locator('.edge.unread.focused').first().waitFor({ state: 'attached' });
    assert.ok(await topology.locator('.cito-actor').count() <= (width >= 2560 && height >= 1400 ? 10 : 6));
    await topology.locator('.cito-actor image').first().waitFor({ state: 'attached' });
    const badges = topology.locator('.edge-unread-badge rect');
    assert.ok(await badges.count() > 0);
    await assertUnreadPills(badges);
    assert.match(await topology.locator('.edge-unread-badge text').first().textContent(), /^(?:↔ )?•\d+$/);
    const directional = topology.locator('.edge-unread-badge[aria-label*=" → "]');
    assert.ok(await directional.count() > 0, 'one-way deliveries must have a directional badge');
    for (const badge of await directional.all()) {
      assert.match(await badge.getAttribute('aria-label'), / → .+ · 1 unread$/);
      assert.equal(await badge.locator('text').textContent(), '•1');
    }
    await assertCubicRoutes(topology);
  } else {
    await page.locator('#cito .cito-constellation, #cito .cito-route-list').waitFor({ state: 'visible' });
    if (width < 480 || height < 620) assert.ok(await routes.isVisible());
    if (tv && width === 1440) assert.ok(await topology.isVisible());
    if (full && width === 820 && height === 1180) {
      assert.ok(await topology.isVisible());
      assert.ok(await topology.evaluate((svg) => svg.viewBox.baseVal.height >= 272 && svg.viewBox.baseVal.width >= 520 &&
        svg.getBoundingClientRect().bottom <= document.querySelector('#views').getBoundingClientRect().top));
    }
  }
  const signals = page.locator('#cito .signal');
  assert.equal(await signals.count(), full ? 30 : page.viewportSize().height <= 780 ? 1 : 2);
  const review = signals.filter({ hasText: 'Ready for review' });
  assert.equal(await review.locator('.signal-preview').textContent(), `● ${plainReview}`);
  const title = await review.getAttribute('title');
  const handles = await review.locator('.peer-handle').allTextContents();
  assert.equal(handles[0], 'Zoe');
  assert.match(handles[1], /^λ Serpens/);
  const age = await review.locator('.cito-age').textContent();
  assert.equal(title, `${age.endsWith(' ago') ? age : `${age} ago`} · ${handles.join(' → ')} · Unread · ${plainReview}`);
  assert.equal(await review.locator('.cito-arrow svg').getAttribute('viewBox'), '0 0 12 8');
  assert.equal(await review.locator('strong').textContent(), 'Ready');
  await assertVoice(review.locator('.peer-handle'), true);
}

async function assertUnreadPills(badges) {
  const readings = await badges.evaluateAll((nodes) => {
    if (!nodes.length) return [];
    const edges = [...nodes[0].ownerSVGElement.querySelectorAll('.edge')];
    const paper = getComputedStyle(document.body).backgroundColor;
    const near = (a, b) => Math.abs(a - b) < 0.01;
    return nodes.map((rect) => {
      const text = rect.nextElementSibling;
      const font = parseFloat(getComputedStyle(text).fontSize);
      const css = getComputedStyle(rect);
      const { x, y, width, height, rx } = rect;
      const [cx, cy] = [text.x.baseVal.getItem(0).value, text.y.baseVal.getItem(0).value];
      const layer = rect.parentNode.parentNode;
      const title = rect.parentNode.getAttribute('aria-label');
      const paired = title.endsWith(' unread across both directions');
      const edgeLabel = paired ? title.replace(/ · \d+ unread across both directions$/, '').replace(' ↔ ', ' → ') : title;
      const t = paired ? 0.5 : 0.72, u = 1 - t;
      const weights = [u ** 3, 3 * u ** 2 * t, 3 * u * t ** 2, t ** 3];
      const station = edges.some((edge) => {
        const label = edge.querySelector('title').textContent;
        if ((paired ? label.replace(/ · \d+ unread$/, '') : label) !== edgeLabel) return false;
        const xy = edge.getAttribute('d').match(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi).map(Number);
        return [cx, cy].every((v, axis) => near(v, weights.reduce((sum, w, i) => sum + w * xy[2 * i + axis], 0)));
      });
      return { label: text.textContent, station, pill: near(height.baseVal.value, font + 4) &&
        near(width.baseVal.value, text.textContent.length * font * 0.65 + 8) && near(rx.baseVal.value, height.baseVal.value / 2),
      centered: near(cx, x.baseVal.value + width.baseVal.value / 2) && near(cy, y.baseVal.value + height.baseVal.value / 2),
      backed: css.fill === paper && css.fillOpacity === '1' && css.opacity === '1',
      layered: layer.previousElementSibling.getAttribute('aria-hidden') === 'true' &&
        layer.nextElementSibling.querySelector('.cito-actor') !== null };
    });
  });
  assert.ok(readings.length > 0 && readings.every(({ station, pill, centered, backed, layered }) =>
    station && pill && centered && backed && layered), JSON.stringify(readings));
}

async function themeReadings(page) {
  return page.locator('html').evaluate((root) => {
    const style = getComputedStyle(root);
    const luminance = (token) => style.getPropertyValue(token).trim().slice(1).match(/../g).map((hex, i) => {
      const s = parseInt(hex, 16) / 255;
      return [0.2126, 0.7152, 0.0722][i] * (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4);
    }).reduce((sum, term) => sum + term, 0);
    const contrast = [];
    for (const fg of ['--text', '--muted', '--subtle', '--accent', '--warning', '--danger', '--good', '--cpu', '--ram', '--violet', '--focus']) {
      for (const bg of ['--ground', '--surface', '--surface-elevated', '--row-selected', '--urgent-surface']) {
        const a = luminance(fg), b = luminance(bg);
        contrast.push((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05));
      }
    }
    const body = getComputedStyle(document.body);
    return { contrast, opacity: [style.opacity, body.opacity], ground: body.backgroundColor, transition: body.transitionDuration };
  });
}

async function assertTheme(page, ground, floor) {
  const reading = await themeReadings(page);
  assert.equal(reading.contrast.length, 55);
  assert.ok(reading.contrast.every((ratio) => ratio > floor), `contrast minimum ${Math.min(...reading.contrast)}`);
  assert.deepEqual(reading.opacity, ['1', '1']);
  assert.equal(reading.ground, ground);
  assert.equal(reading.transition, '0s', 'reduced-motion test context must not animate');
}

async function assertDim(page, screenshot, dark = false) {
  const html = page.locator('html');
  await html.evaluate((root) => root.classList.add('gallery-dim'));
  try {
    await page.locator('#pause').focus();
    assert.equal(await page.locator('#pause').evaluate((node) => getComputedStyle(node).outlineWidth), '3px');
    await assertTheme(page, dark ? 'rgb(12, 12, 11)' : 'rgb(223, 218, 208)', dark ? 5.20 : 5.08);
    await screenshot(dark ? 'dark-dim' : 'dim');
  } finally { await html.evaluate((root) => root.classList.remove('gallery-dim')); }
}

let chromiumBrowser;
after(async () => {
  if (chromiumBrowser) await (await chromiumBrowser.catch(() => null))?.close();
});

async function withChromium(run) {
  chromiumBrowser ??= import(pathToFileURL(playwrightModule).href)
    .then(({ chromium }) => chromium.launch({ headless: true }));
  return run(await chromiumBrowser);
}

// Exercise the production entry point against real HTTP, OSC projections,
// SQLite and SSE. Never import app.mjs here: it mounts the classic dashboard.
async function openFleet(page, base, query = '') {
  assert.equal((await page.goto(base + '/' + query)).status(), 200);
  await page.evaluate(async () => {
    const token = new URLSearchParams(location.search).get('token');
    const auth = token === null ? '' : '?' + new URLSearchParams({ token });
    await (await import('/fleet.mjs' + auth)).ready;
  });
  assert.equal(new URL(page.url()).pathname, '/');
}

const fleetTab = (page, name) => page.locator('.navitem:visible').filter({ hasText: new RegExp('^' + name) });

async function assertFleetWidth(page) {
  const overflow = await page.locator('#app').evaluate(node =>
    Math.max(document.documentElement.scrollWidth - innerWidth, node.scrollWidth - node.clientWidth));
  assert.ok(overflow <= 1, `Fleet overflows the viewport by ${overflow}px`);
}

function overviewInventory() {
  return {
    spotlightPlan: { ...plan, project: 'Release handoff' },
    reason: 'Approve rollout?',
    editInventory({ panels }, host) {
      const keep = { buildbox: ['panel', 'waiting', 'agent-0', 'agent-1', 'agent-2'],
        runner: ['agent-0', 'agent-1'], archive: ['agent-0'] };
      for (const key of Object.keys(panels)) if (!keep[host].includes(key)) delete panels[key];
      if (host === 'runner' || host === 'archive') {
        const owner = host === 'runner', p = panels['agent-0'];
        p.foreground.cwd = '/home/alice/billing';
        const meta = p.records.find(r => r.id === 'pi/meta');
        meta.msg = JSON.stringify({ ...JSON.parse(meta.msg), persona: owner ? 'vectl-orchestrator' : 'software-architect' });
        p.records.push({ app: 'pi', id: 'vectl/plan', msg: JSON.stringify({
          v: 1, ...plan, project: 'Billing', ...(!owner && { done_steps: 1, active: { ...active, done: 0 } }),
        }) });
      }
    },
  };
}

async function assertOverviewHosts(page) {
  const strip = page.locator('.ov-hosts');
  const names = await strip.locator('.host-name').allTextContents();
  assert.deepEqual(names.sort(), ['archive-node', 'runner', 'workstation']);
  const card = strip.locator('.host-card').filter({ hasText: 'workstation' });
  assert.match(await card.getAttribute('aria-label'), /CPU 87% · RAM 75%/);
  assert.ok(await strip.evaluate(node => {
    const box = node.getBoundingClientRect();
    const allVisible = innerWidth < 1024 || node.scrollWidth <= node.clientWidth + 1;
    return allVisible && box.top >= 0 && box.bottom <= innerHeight + 1 && box.height > 0;
  }), 'host strip stays on screen');
}

async function assertStationGrouping(page, selector, mode) {
  assert.equal(new URL(page.url()).searchParams.get('group'), mode === 'persona' ? null : mode);
  const stations = page.locator(selector);
  const labels = stations.locator('.station-group');
  assert.equal(await labels.count(), mode === 'priority' ? 0 : await stations.count());
  assert.ok((await labels.allTextContents()).every(text => text.trim()));
  if (mode === 'host') {
    assert.deepEqual(await labels.locator('.station-group-name').allTextContents(),
      [...Array(4).fill('workstation'), 'runner', 'runner']);
    assert.deepEqual(await labels.locator('.station-group-size').allTextContents(), ['4', '4', '4', '4', '2', '2']);
  }
}

test('Chromium Fleet home keeps projects, agents, routes and signals together during live updates', {
  skip: !playwrightModule, timeout: 35_000,
}, () => {
  const initialInventory = overviewInventory();
  return withHub({ rich: true, denseTvMesh: true, initialInventory }, ({ base, request, updateInventory }) =>
    withChromium(browser => withPage(browser, viewports[3], async page => {
      const snapshot = await (await request('/api/snapshot')).json();
      assert.ok(snapshot.cito.actors.length > 6);
      await page.setViewportSize({ width: 1280, height: 720 });
      await openFleet(page, base);
      const overview = page.locator('#app[data-view="overview"]');
      await overview.locator('.ov-network .network-actor').first().waitFor();
      const stage = overview.locator('.ov-stage');
      const billing = overview.locator('.ov-owner').filter({ hasText: 'Billing' });
      const release = overview.locator('.ov-owner').filter({ hasText: 'Release handoff' });
      const observer = overview.locator('.ov-agent-row[aria-label$="archive-node"]');
      const resting = overview.locator('.ov-idle .idle-agent');
      assert.equal(await stage.getAttribute('data-group'), 'persona');
      assert.equal(await stage.locator('.ov-agent-row').count(), 6);
      assert.equal(await resting.count(), 2);
      assert.equal(await stage.locator('.idle-agent, .ov-agent-row[data-state="idle"]').count(), 0);
      assert.equal(await stage.locator('.ov-owner .ov-project').count(), 3);
      assert.equal(await stage.locator('.ov-agent-row:not(.ov-owner) .ov-project').count(), 0);
      assert.equal(await billing.count(), 1);
      assert.equal(await billing.locator('.ov-total').textContent(), '1/3');
      assert.equal(await overview.locator('.network-actor').count(), snapshot.cito.actors.length);
      assert.equal(await overview.locator('.network-edge').count(), snapshot.cito.routes.length);
      assert.equal(await overview.locator('.network-actor.network-current').count(), 1);
      assert.ok(await overview.locator('.network-edge.network-current').count() > 0);
      assert.match(await release.locator('.ov-resources').getAttribute('aria-label'), /Larva 3.*Nunc 4/);
      assert.match(await overview.locator('.ov-focus').innerText(), /Approve rollout/);
      assert.ok(await stage.evaluate(n => n.scrollHeight <= n.clientHeight + 1));
      await assertOverviewHosts(page);
      await assertFleetWidth(page);
      const archived = overview.locator('.ov-idle .idle-agent[aria-label*="archive-node"]');
      await archived.click();
      assert.equal(await archived.getAttribute('aria-pressed'), 'true');
      const selected = await overview.locator('.ov-profile strong').textContent();
      const layout = overview.getByLabel('Overview layout', { exact: true });
      await layout.selectOption('compact');
      assert.equal(await stage.getAttribute('data-layout'), 'compact');
      assert.equal(await resting.count(), 2);
      assert.equal(await overview.locator('.ov-profile strong').textContent(), selected);
      await overview.getByRole('button', { name: '2 idle' }).click();
      assert.equal(await overview.locator('.ov-agent-row').count(), 2);
      assert.equal(await observer.locator('.ov-ident[aria-pressed=true] strong').textContent(), selected);
      assert.ok(await observer.locator('.ov-lead').textContent());
      await observer.locator('.ov-lead').click();
      assert.equal(await billing.locator('.ov-ident').getAttribute('aria-pressed'), 'true');
      assert.equal(await overview.locator('.network-actor.network-current').count(), 0);
      await billing.locator('.ov-project').click();
      await overview.locator('.ov-side #project-preview').waitFor();
      await page.keyboard.press('Escape');
      await layout.selectOption('auto');
      await overview.locator('.roster[data-layout=split]').waitFor();
      assert.equal(await billing.locator('.ov-ident').getAttribute('aria-pressed'), 'true');
      assert.equal(await resting.count(), 2);
      await billing.locator('.ov-project').click();
      await overview.locator('#project-preview').getByText('Verify build').waitFor();
      assert.match(await overview.locator('#project-preview').innerText(), /Locked/);
      await overview.getByRole('button', { name: 'Close project preview' }).click();
      await release.locator('.ov-resources').click();
      await overview.locator('.inspector .nunc-section').waitFor();
      await assertOverviewHosts(page);
      await page.keyboard.press('Escape');
      await release.locator('.ov-ident:focus').waitFor();
      await overview.locator('.ov-profile').click();
      await overview.locator('.inspector').waitFor();
      await page.keyboard.press('Escape');
      await overview.locator('.network-route.network-current').first().click();
      await overview.locator('.ov-clear').waitFor();
      const filtered = await overview.locator('.ov-signal').count();
      assert.ok(filtered > 0 && filtered < snapshot.cito.signals.length);
      await overview.locator('.ov-signal').first().click();
      await overview.locator('.ov-signal[aria-expanded=true]').waitFor();
      await updateInventory({ ...initialInventory, spotlightPlan: { ...initialInventory.spotlightPlan,
        active: { ...active, name: 'Final checks' } } });
      await release.locator('.ov-project').filter({ hasText: 'Final checks' }).waitFor();
      assert.equal(await overview.locator('.ov-signal').count(), filtered);
      await overview.getByRole('button', { name: 'Clear route filter' }).click();
      assert.equal(await overview.locator('.ov-signal').count(), snapshot.cito.signals.length);
      await overview.getByRole('button', { name: 'Open Billing in Vectl' }).click();
      await page.locator('.phase-title h1').waitFor();
      const picker = page.getByLabel('Vectl project', { exact: true });
      const options = await picker.locator('option').allTextContents();
      assert.equal(options.length, 4);
      assert.equal(options.filter(name => name.startsWith('Billing · runner · ')).length, 1);
      assert.match(await picker.locator('option:checked').textContent(), /^Billing · runner/);
      assert.equal(await page.locator('.reporters .peer').count(), 2);
      const unassigned = options.find(name => /^Service · runner · Unassigned/.test(name));
      assert.ok(unassigned);
      await picker.selectOption({ label: unassigned });
      assert.equal(await picker.locator('option:checked').textContent(), unassigned);
      await page.keyboard.press('Escape');
      await overview.locator('.ov-network').waitFor();
      await fleetTab(page, 'Cito').click();
      await page.locator('.signals .network-actor').first().waitFor();
      assert.equal(await page.locator('.network-edge').count(), snapshot.cito.routes.length);
      await fleetTab(page, 'Overview').click();
      await layout.selectOption('compact');
      const colorTheme = page.getByLabel('Color theme', { exact: true });
      await colorTheme.selectOption('dark');
      await page.reload();
      await overview.locator('.roster[data-layout=compact] .frame-portrait').first().waitFor();
      assert.equal(await layout.inputValue(), 'compact');
      assert.equal(await colorTheme.inputValue(), 'dark');
      assert.equal(await page.locator('html.fleet-web.theme-dark').count(), 1);
      await openFleet(page, base, '?mode=tv&theme=light&layout=standard');
      assert.equal(await page.locator('html.fleet-web').count(), 0);
      assert.equal(await page.locator('link[href*="desktop-workshop.css"]').count(), 0);
      assert.equal(await page.locator('html.theme-dark').count(), 0);
    })));
});

test('Chromium Fleet keeps one Human inbox above both Cito rails even when all signals are read', {
  skip: !playwrightModule, timeout: 30_000,
}, () => withHub({ rich: true, releaseChecks: true, denseTvMesh: 'inbox', initialInventory: { citoTx: [] } },
  ({ base, request }) => withChromium(browser => withPage(browser, viewports[1], async page => {
    const { cito } = await (await request('/api/snapshot')).json();
    const human = cito.actors.find(a => a.kind === 'human').id;
    const incoming = cito.signals.filter(s => s.toActor === human);
    const related = cito.signals.filter(s => s.fromActor === human || s.toActor === human);
    assert.equal(cito.unread_count, 0);
    assert.ok(new Set(incoming.map(s => s.fromActor)).size > 1);
    assert.ok(incoming.length < related.length && related.length < cito.signals.length);

    async function checkMap(container, interactive) {
      const map = page.locator(container + ' .fleet-network');
      const inbox = map.locator('.network-actor.network-human');
      await inbox.waitFor();
      assert.equal(await map.locator('.network-actor').count(), cito.actors.length);
      assert.equal(await map.locator('.network-edge').count(), cito.routes.length);
      assert.equal(await map.locator('.network-route').count(), cito.routes.length);
      const caption = await inbox.innerText();
      assert.match(caption, /@Human/);
      assert.ok(caption.match(/\d+/g)?.includes(String(incoming.length)), caption);
      assert.ok(await map.evaluate(node => {
        const bar = node.querySelector('.network-human').getBoundingClientRect();
        return [...node.querySelectorAll('.network-actor:not(.network-human)')].every(actor => {
          const peer = actor.getBoundingClientRect();
          return peer.width > 0 && peer.height > 0 && peer.top >= bar.bottom - 1 && bar.width > peer.width;
        });
      }), 'the inbox occupies a dedicated row above the peer columns');
      const controls = map.locator('.network-actor, .network-route');
      assert.ok(await controls.evaluateAll((nodes, enabled) => nodes.every(n =>
        enabled ? n.matches('button:enabled') && n.tabIndex >= 0 : n.tabIndex < 0 && !n.onclick), interactive));
      return inbox;
    }

    await openFleet(page, base);
    for (const [container, rows] of [['.ov-network', '.ov-signal'], ['.signals', '#aux-ledger .signal']]) {
      if (container === '.signals') await fleetTab(page, 'Cito').click();
      const inbox = await checkMap(container, true);
      const ledger = page.locator(rows);
      await inbox.click();
      assert.equal(await ledger.count(), related.length);
      assert.equal(await ledger.filter({ hasText: '@Human' }).count(), related.length);
      await inbox.click();
      assert.equal(await ledger.count(), cito.signals.length);
      const peerRoute = page.locator(container + ' .network-route:not([aria-label*="@Human"])').first();
      await peerRoute.click();
      assert.ok(await ledger.count() > 0);
      assert.equal(await ledger.filter({ hasText: '@Human' }).count(), 0);
      await peerRoute.click();
    }
    await openFleet(page, base, '?mode=tv');
    await checkMap('.wnetwork', false);
    await page.keyboard.press('Enter');
    await page.locator('.wtab').filter({ hasText: 'Cito' }).click();
    await checkMap('.wmesh', false);
    assert.equal(await page.locator('.wmesh .cito-signal').count(), cito.signals.length);
  }))));

test('Chromium Fleet groups stations and lets desktop and TV users reach every resting agent', {
  skip: !playwrightModule, timeout: 35_000,
}, () => withHub({ rich: true, initialInventory: overviewInventory() }, ({ base, updateInventory }) =>
  withChromium(browser => withPage(browser, viewports[3], async page => {
    await openFleet(page, base);
    const stations = '.ov-stage .ov-agent-row';
    const resting = page.locator('.ov-idle .idle-agent');
    await resting.nth(1).waitFor();
    const rankedHosts = ['workstation', 'runner', 'archive-node'];
    const activeCounts = ['4', '2', '0'];
    assert.deepEqual(await page.locator('.ov-hosts .host-name').allTextContents(), rankedHosts);
    assert.deepEqual(await page.locator('.ov-hosts .host-active-count').allTextContents(), activeCounts);
    assert.equal(await page.locator('.toolbar-line h2').textContent(), '6 of 8 active');
    assert.equal(await page.locator('.ov-ensemble .ov-agent-row').count(), 4);
    assert.equal(await page.locator('.ov-register .ov-agent-row').count(), 2);
    assert.deepEqual(await page.getByLabel('Filter by host').locator('option').allTextContents(), ['All hosts', ...rankedHosts]);
    await assertStationGrouping(page, stations, 'persona');
    const jump = page.getByRole('combobox', {name:'Jump to group'});
    await jump.selectOption({index:2});
    const chosen = page.locator('.ov-stage .ov-ident[aria-pressed=true]');
    assert.equal(await chosen.locator('.station-group-name').textContent(),
      (await jump.locator('option').nth(2).textContent()).split(' · ')[0]);
    assert.ok(await chosen.evaluate(n => document.activeElement === n));
    const host = page.locator('.ov-hosts .host-card').first();
    await host.focus();
    await updateInventory({...overviewInventory(),idleReminder:true});
    await page.locator(stations + '[data-state="idle"]').waitFor();
    assert.ok(await host.evaluate(n => document.activeElement === n));
    await updateInventory(overviewInventory());
    await resting.nth(1).waitFor();
    for (const mode of ['host', 'mission', 'session', 'urgency', 'priority', 'persona']) {
      await page.locator('.group-button').click();
      await page.locator(`.group-menu [data-mode="${mode}"]`).click();
      await assertStationGrouping(page, stations, mode);
      assert.equal(await page.locator(stations).count(), 6);
      assert.equal(await resting.count(), 2);
    }
    await page.keyboard.press('/');
    await page.getByRole('searchbox').fill('No-results-expected');
    await page.getByText('Outside current filters', {exact:false}).first().waitFor();
    await page.getByRole('searchbox').fill('Billing');
    assert.equal(await page.locator(stations).count(), 2);
    assert.equal(await page.locator('.ov-stage .ov-lead').count(), 1);
    assert.equal(await resting.count(), 0);
    await page.keyboard.press('Escape');
    await page.getByLabel('Filter agents', { exact: true }).click();
    const byState = page.getByLabel('Filter by state', { exact: true });
    await byState.selectOption('idle');
    assert.equal(await page.locator(stations + '[data-state="idle"]').count(), 2);
    assert.equal(await resting.count(), 0);
    await byState.selectOption('all');
    await updateInventory({ ...overviewInventory(), idleReminder: true });
    await page.locator(stations + '[data-state="idle"]').waitFor();
    assert.equal(await page.locator(stations).count(), 7);
    assert.equal(await resting.count(), 1);
    await updateInventory(overviewInventory());
    await resting.nth(1).waitFor();

    await page.setViewportSize({ width: 1920, height: 1080 });
    await openFleet(page, base, '?mode=tv&layout=standard');
    const tv = '.wstage .wrow';
    const idle = page.locator('.wstage .widle');
    await idle.waitFor();
    assert.deepEqual(await page.locator('.whost-load .whost-id .wcut').allTextContents(), rankedHosts);
    assert.deepEqual(await page.locator('.whost-load .host-active-count').allTextContents(), activeCounts);
    const keys = () => page.locator(tv).evaluateAll(rows => rows.map(row => row.dataset.panelKey).sort());
    const important = await keys();
    assert.equal(important.length, 6);
    assert.equal(await idle.getAttribute('aria-label'), 'Show 2 idle agents');
    assert.equal(await idle.locator('.idle-agent').count(), 2);
    await idle.click();
    await page.locator('.wchip[title="Show Idle"]').waitFor();
    assert.ok(await idle.isHidden());
    assert.deepEqual(await keys(), ['["archive-node","agent-0"]', '["workstation","agent-2"]']);
    await page.keyboard.press('Escape');
    await idle.waitFor();
    await page.locator('.wchip[title="Show All"]').waitFor();
    assert.deepEqual(await keys(), important);
    await assertStationGrouping(page, tv, 'persona');
    for (const [mode, name] of [['host', 'Host'], ['priority', 'Flat list'], ['persona', 'Persona']]) {
      await page.locator('.wchip[title^="Group "]').click();
      await page.getByRole('dialog', { name: 'Group' }).getByRole('button', { name, exact: true }).click();
      await assertStationGrouping(page, tv, mode);
      assert.deepEqual(await keys(), important);
    }
  }))));

test('Chromium Fleet workshop connects actual listeners and opens their mail directly', {
  skip: !playwrightModule, timeout: 30_000,
}, () => {
  const initialInventory = overviewInventory();
  const keep = initialInventory.editInventory;
  initialInventory.editInventory = (inventory, host) => {
    keep(inventory, host);
    if (host !== 'buildbox') return;
    for (const [id, sid] of [['agent-0', 'carol-session'], ['waiting', 'dana-session'], ['agent-2', 'eli-session']]) {
      const meta = inventory.panels[id].records.find(r => r.id === 'pi/meta');
      meta.msg = JSON.stringify({ ...JSON.parse(meta.msg), sid });
    }
  };
  return withHub({ rich: true, tabletHandoffs: true, initialInventory }, ({ base, request }) =>
    withChromium(browser => withPage(browser, viewports[3], async page => {
      const { cito } = await (await request('/api/snapshot')).json();
      const bound = new Set(cito.actors.filter(a => a.panel_key).map(a => a.id));
      const routes = cito.routes.filter(r => bound.has(r.from) && bound.has(r.to));
      assert.ok(routes.length > 1);
      await openFleet(page, base, '?layout=workshop');
      const stage = page.locator('.ov-stage');
      const lead = stage.locator('.ov-owner').filter({ hasText: 'Release handoff' });
      await lead.locator('.ov-project').waitFor();
      const benchGroups = await stage.locator('.ov-ensemble').evaluateAll((nodes) =>
        nodes.map((node) => [...node.querySelectorAll('.station')].map((row) => row.dataset.panelKey)));
      const mapped = new Map(cito.actors.map((actor) => [actor.id, actor.panel_key]));
      const onBench = routes.filter((route) => benchGroups.some((keys) =>
        keys.includes(mapped.get(route.from)) && keys.includes(mapped.get(route.to))));
      assert.ok(onBench.length > 0);
      await stage.locator('.workshop-link').first().waitFor({ state: 'attached' });
      assert.equal(await stage.locator('.workshop-link').count(), onBench.length);
      assert.match(await lead.locator('.ov-crew-count').innerText(), /3$/);
      assert.ok(await lead.locator('.ov-companions .frame-portrait').count() >= 2);
      assert.match(await page.locator('.ov-team-label').innerText(), /Larva 3/);
      const mail = stage.locator('.ov-mail.incoming').first();
      const expected = Number(await mail.innerText());
      assert.ok(expected > 0);
      await mail.click();
      await page.locator('.ov-clear').waitFor();
      assert.equal(await page.locator('.ov-signal').count(), expected);
      assert.equal(await page.locator('.ov-event').count(), 0);
      await page.keyboard.press('Escape');
      await page.locator('.ov-clear').waitFor({ state: 'hidden' });
      await stage.locator('.ov-ident').first().focus();
      await page.keyboard.press('ArrowRight');
      assert.equal(await stage.locator('.ov-ident').nth(1).getAttribute('aria-pressed'), 'true');
      await page.setViewportSize({ width: 1920, height: 1080 });
      await openFleet(page, base, '?mode=tv');
      await page.locator('.wstage .workshop-link').first().waitFor({ state: 'attached' });
      const onScreen = new Set(await page.locator('.wstage .wstation[data-in-view="true"]')
        .evaluateAll(rows => rows.map(row => row.dataset.panelKey)));
      const actors = new Map(cito.actors.map(a => [a.id, a.panel_key]));
      const localRoutes = routes.filter(r => onScreen.has(actors.get(r.from)) && onScreen.has(actors.get(r.to)));
      assert.ok(localRoutes.length > 0 && localRoutes.length < routes.length);
      assert.equal(await page.locator('.wstage .workshop-link').count(), localRoutes.length);
      assert.equal(await page.locator('.wnetwork .network-route').count(), cito.routes.length);
      assert.ok(await page.locator('.wstage .station-mail').count() > 0);
    })));
});

async function assertStationAlignment(stage, count) {
  const issues = await stage.evaluate(node => {
    const tv = node.classList.contains('wstage');
    const bounds = node.getBoundingClientRect();
    const errors = [], bands = [];
    const overflows = el => el.scrollHeight > el.clientHeight + (tv && el !== node ? 2 : 1) ||
      el.scrollWidth > el.clientWidth + 1;
    const inside = (box, parent) => box.width > 0 && box.height > 0 &&
      box.left >= parent.left - 1 && box.right <= parent.right + 1 &&
      box.top >= parent.top - 1 && box.bottom <= parent.bottom + 1;
    const overlaps = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
      Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
    function checkTvLabel(card, id) {
      const agent = card.querySelector('.wagent').getBoundingClientRect();
      const label = card.querySelector('.wagent-label');
      const frame = label.getBoundingClientRect();
      const work = card.querySelector('.wlinework').getBoundingClientRect();
      if (!inside(frame, agent) || overlaps(frame, work) || label.scrollHeight > label.clientHeight + 1)
        errors.push('agent label clipped or behind task: ' + id);
      const regions = Array.from(card.querySelectorAll(
        '.wagent-label, .wsubject, .wcurrent, .wstatement, .wsteps, .wparallel, .whorizon, .wcrew, .wcontext, .wresources'
      )).filter(el => el.clientHeight > 0);
      for (const [i, el] of regions.entries()) {
        const rect = el.getBoundingClientRect();
        for (const other of regions.slice(i + 1)) {
          if (!el.contains(other) && overlaps(rect, other.getBoundingClientRect()))
            errors.push(el.className + ' intersects ' + other.className + ': ' + id);
        }
      }
      // Name, role and state may share a line on wider screens.
      const previous = [card.querySelector('.station-pilot').getBoundingClientRect()];
      for (const selector of ['.wstrong', '.wsub', '.wstate']) {
        const part = label.querySelector(selector);
        if (!part?.textContent.trim()) {
          errors.push('missing ' + selector + ': ' + id);
          continue;
        }
        const rect = part.getBoundingClientRect();
        const text = part.querySelector('.station-group-name') || part;
        const line = text.getBoundingClientRect(), style = getComputedStyle(text);
        if (!inside(rect, frame) || !inside(line, rect) || line.height + 1 < parseFloat(style.lineHeight) ||
            text.scrollHeight > text.clientHeight + 1 || style.visibility !== 'visible' ||
            (node.classList.contains('wfeatured') && text.scrollWidth > text.clientWidth + 1) ||
            overlaps(rect, work) || previous.some(other => overlaps(rect, other)))
          errors.push(selector + ' clipped or obscured: ' + id);
        previous.push(rect);
      }
    }
    if (overflows(node) || !inside(bounds, { left: 0, top: 0, right: innerWidth, bottom: innerHeight }))
      errors.push('stage');
    const selectors = ['.station-pilot', tv ? '.wagent-label .wstrong' : '.ov-agent-cap strong',
      tv ? '.wlinework' : '.ov-assignment, .ov-workload'];
    const cards = node.querySelectorAll(tv ? '.wstation:not([data-in-view="false"])' : '.ov-agent-row');
    for (const card of cards) {
      const box = card.getBoundingClientRect(), id = card.dataset.panelKey;
      if (overflows(card) || !inside(box, bounds)) errors.push('tile: ' + id);
      if (tv) {
        checkTvLabel(card, id);
        const story = card.querySelector('.wstatement, .wcurrent');
        if (story) {
          const lines = story.getBoundingClientRect().height / parseFloat(getComputedStyle(story).lineHeight);
          if (Math.abs(lines - Math.round(lines)) > .1) errors.push('partial task line: ' + id);
        }
      }
      // The outer box stays fixed while the character moves inside it.
      let band = bands.find(row => Math.abs(row.top - box.top) < box.height / 2);
      if (!band) bands.push(band = { top: box.top, positions: selectors.map(() => []) });
      for (const selector of [...selectors, tv ? '.wagent' : '.ov-ident']) {
        const part = card.querySelector(selector);
        if (!part || !inside(part.getBoundingClientRect(), box) || getComputedStyle(part).visibility !== 'visible') {
          errors.push(selector + ' hidden or clipped: ' + id);
          continue;
        }
        if (tv && selector === '.station-pilot' && part.clientHeight <= 40) errors.push('small portrait: ' + id);
        const index = selectors.indexOf(selector);
        if (index >= 0) band.positions[index].push(part.getBoundingClientRect().top);
      }
    }
    bands.forEach(({ positions }, i) => positions.forEach((tops, j) => {
      if (Math.max(...tops) - Math.min(...tops) > 1)
        errors.push('row ' + (i + 1) + ' ' + selectors[j] + ' top: ' + tops.join(', '));
    }));
    if (cards.length > 1 && bands.every(band => band.positions[0].length < 2)) errors.push('no shared row');
    return errors;
  });
  assert.deepEqual(issues, [], `${count} agents at ${stage.page().viewportSize().width}px: ${issues.join(', ')}`);
}

async function assertDesktopStations(stage, count) {
  const metrics = await stage.evaluate(roster => {
    const bounds = roster.getBoundingClientRect();
    const cards = [...roster.querySelectorAll('.ov-agent-row')];
    const visible = cards.filter(card => card.getBoundingClientRect().bottom <= bounds.bottom + 1).length;
    const problems = [];
    for (const card of cards) {
      const text = card.querySelector('.ov-agent-cap strong').getBoundingClientRect();
      const task = card.querySelector('.ov-assignment, .ov-workload').getBoundingClientRect();
      const box = card.getBoundingClientRect();
      if (!text.width || !text.height || !task.width || !task.height || text.bottom > box.bottom + 1 ||
          task.bottom > box.bottom + 1 ||
          Math.min(text.right, task.right) - Math.max(text.left, task.left) > 1 &&
          Math.min(text.bottom, task.bottom) - Math.max(text.top, task.top) > 1)
        problems.push(card.getAttribute('aria-label'));
      const portrait = card.closest('.ov-ensemble') && card.querySelector('.station-pilot > .frame-portrait');
      if (portrait) {
        const { width, height } = portrait.getBoundingClientRect();
        const expected = Number(portrait.parentElement.style.getPropertyValue('--artisan-ratio')) || 1;
        if (!height || Math.abs(width / height - expected) > .02) problems.push('Stretched portrait');
      }
    }
    return { visible, problems, oversize: roster.scrollWidth - roster.clientWidth };
  });
  assert.deepEqual(metrics.problems, []);
  assert.ok(metrics.oversize <= 1);
  assert.equal(metrics.visible, count, 'all agent rows fit in the test viewport');
}

test('Chromium Fleet TV keeps role and status visible above tasks with three working and five idle agents', {
  skip: !playwrightModule, timeout: 25_000,
}, () => {
  const initialInventory = {
    spotlightPlan: { ...plan, project: 'Service rollout' }, panelState: 'working', blockedKind: null, panelRem: 0,
    editInventory({ panels }, host) {
      const keep = { buildbox: ['panel', 'agent-0', 'agent-2', 'agent-3', 'agent-4', 'agent-5', 'agent-6'],
        runner: ['agent-0'], archive: [] };
      for (const id of Object.keys(panels)) if (!keep[host].includes(id)) delete panels[id];
    },
  };
  return withHub({ rich: true, initialInventory }, ({ base }) => withChromium(async browser => {
    for (const [width, height] of [[1920, 1080], [1280, 720]]) {
      await withPage(browser, [width, height, true, 1, false], async page => {
        await page.clock.install();
        await openFleet(page, base, '?mode=tv&theme=light');
        const stage = page.locator('.wall:not(.dark) .wstage.wfeatured');
        await stage.locator('.widle[aria-label="Show 5 idle agents"]').waitFor();
        assert.equal(await stage.locator('.widle .pilot:visible').count(), 5);
        const mural = stage.locator('.wmural');
        assert.equal(await mural.locator('.wfigure').count(), 3);
        assert.equal(await mural.locator('.lifted').count(), 0);
        assert.equal(await stage.locator('.wstation[data-state="working"]').count(), 3);
        assert.equal(await stage.locator('.wagent-label .station-group').count(), 3);
        const context = stage.locator('.wstation').filter({ hasText: 'Service rollout' }).locator('.wcontext > .wflex:visible');
        assert.equal(await context.count(), 4);
        await assertStationAlignment(stage, 3);
        // Emulate a TV engine retaining the portrait's full flex basis.
        await page.addStyleTag({ content: '.wstage .station-pilot { flex-shrink: 0 !important }' });
        await assertStationAlignment(stage, 3);
        const keys = page.locator('.wkeys');
        assert.ok(await keys.isHidden());
        const host = page.locator('.wall .whosts');
        const before = await host.boundingBox();
        await page.keyboard.press('ArrowRight');
        await keys.waitFor();
        const focused = stage.locator('.wstation:focus');
        await focused.locator('.wbookmark').waitFor();
        assert.equal(await focused.evaluate(el => getComputedStyle(el).outlineStyle), 'none');
        assert.equal(await stage.locator('.wbookmark:visible').count(), 1);
        assert.equal(await mural.locator('.wfigure.lifted:visible').count(), 1);
        assert.equal(await mural.locator('.lifted .frame-portrait').evaluate(el => getComputedStyle(el).webkitMaskImage), 'none');
        assert.equal(await stage.evaluate(el =>
          [...el.querySelectorAll('.wfigure')].indexOf(el.querySelector('.lifted')) ===
          [...el.querySelectorAll('.wstation')].indexOf(el.querySelector('.wstation:focus'))), true);
        assert.equal(await stage.locator('.wseal:visible').count(), 3);
        const guide = await keys.boundingBox();
        assert.ok(guide.y >= before.y + before.height && guide.y + guide.height < height);
        assert.deepEqual(await host.boundingBox(), before);
        await page.clock.fastForward(5100);
        assert.ok(await keys.isHidden());
        assert.deepEqual(await host.boundingBox(), before);
        await assertStationAlignment(stage, 3);
        await assertFleetWidth(page);
      });
    }
  }));
});

test('Chromium Fleet TV keeps a wrapped plan above the handoff when text metrics change at a fixed viewport', {
  skip: !playwrightModule, timeout: 25_000,
}, () => {
  const task = 'Consolidate client views and verify deletion';
  const initialInventory = {
    spotlightPlan: { ...plan, project: 'Client', total_phases: 3, total_steps: 8, rem_total_steps: 7,
      rem_claimed_steps: 2, more_phases: 1,
      active: { ...active, name: 'Native client rebuild and release verification',
        steps: active.steps.map(s => s.status === 'claimed' ? { ...s, name: task } : s) },
      pipeline: [{ ...active, steps: undefined }] },
    panelState: 'sub_wait', blockedKind: null, intent: goal,
    editInventory({ panels }, host) {
      const worker = panels['agent-1'];
      for (const id of Object.keys(panels)) {
        if (host !== 'buildbox' || !['panel', 'agent-0', 'agent-2', 'agent-3', 'agent-4', 'agent-5'].includes(id))
          delete panels[id];
      }
      if (host !== 'buildbox') return;
      for (const [i, persona] of ['architect', 'forgemaster'].entries()) {
        panels[persona] = { ...worker, window_id: persona, window_index: 12 + i,
          records: worker.records.map(r => r.id === 'pi/meta' ?
            { ...r, msg: JSON.stringify({ ...JSON.parse(r.msg), sid: persona, persona }) } : r) };
      }
    },
  };
  return withHub({ rich: true, initialInventory }, ({ base }) => withChromium(async browser => {
    for (const [width, height] of [[1280, 720], [1920, 1080], [3840, 2160]]) {
      await withPage(browser, [width, height, true, 1, false], async page => {
        await openFleet(page, base, '?mode=tv&theme=light');
        const stage = page.locator('.wstage.wfeatured');
        const owner = stage.locator('.wstation').filter({ hasText: task });
        await owner.locator('.wstatement').waitFor();
        assert.match(await owner.locator('.wparallel').textContent(), /1 claim elsewhere/);
        assert.equal(await owner.locator('.wcontext > .wflex:visible').count(), 4);
        const heightOfMural = () => stage.locator('.wmural').evaluate(el => el.clientHeight);
        const before = await heightOfMural();
        await assertStationAlignment(stage, 4);
        // Change the actual line boxes without a new snapshot or resize event.
        const type = await page.addStyleTag({ content:
          '.wfeatured .plan-owner .wstatement { line-height: 1.65 !important; letter-spacing: .1em }' });
        await page.waitForFunction(h => document.querySelector('.wmural').clientHeight < h, before);
        await assertStationAlignment(stage, 4);
        assert.ok(await owner.evaluate(el => {
          const task = el.querySelector('.wstatement');
          const box = task.getBoundingClientRect();
          const notes = el.querySelector('.wcontext').getBoundingClientRect();
          return box.height > parseFloat(getComputedStyle(task).lineHeight) * 1.9 &&
            box.bottom + 4 < notes.top && notes.bottom < el.getBoundingClientRect().bottom;
        }));
        await type.evaluate(el => el.remove());
        await page.waitForFunction(h => document.querySelector('.wmural').clientHeight === h, before);
        await assertStationAlignment(stage, 4);
      });
    }
  }));
});

test('Chromium Fleet TV layers a five-person party in remote order and loads only the current edition', {
  skip: !playwrightModule, timeout: 25_000,
}, () => {
  const initialInventory = {
    spotlightPlan: plan, panelState: 'working', blockedKind: null, panelRem: 0, panelSub: 0,
    editInventory({ panels }, host) {
      const roles = ['orchestrator', 'vectl-orchestrator', 'software-architect', 'architect', 'forgemaster'];
      const worker = panels['agent-0'];
      for (const id of Object.keys(panels)) delete panels[id];
      if (host !== 'buildbox') return;
      for (const [i, persona] of roles.entries()) {
        const sid = 'worker-' + i;
        panels[sid] = { ...worker, window_id: sid, window_index: i + 1,
          records: worker.records.filter(r => r.id !== 'vectl/plan' || !i).map(r =>
            r.id === 'pi/meta' ? { ...r, msg: JSON.stringify({ ...JSON.parse(r.msg), sid, persona }) } : r),
        };
      }
    },
  };
  return withHub({ rich: true, initialInventory }, ({ base }) => withChromium(async browser => {
    for (const [width, height, edition] of [[1280, 720, 'light'], [1920, 1080, 'dark']]) {
      await withPage(browser, [width, height, true, 1, false], async page => {
        const images = new Set();
        page.on('response', r => {
          const file = new URL(r.url()).pathname;
          if (r.ok() && file.startsWith('/frame-') && file.endsWith('.webp')) images.add(file);
        });
        await openFleet(page, base, '?mode=tv&theme=' + edition);
        const stage = page.locator('.wstage.wtable');
        await stage.locator('.wfigure').nth(4).waitFor();
        assert.deepEqual((await stage.locator('.wstrong').allTextContents()).sort(),
          ['Cyrus', 'Daedalus', 'Kagu', 'Nzinga', 'Sira']);
        const seats = await stage.locator('.wfigure').evaluateAll(figures =>
          figures.map(el => [el.dataset.artist, el.classList.contains('turned')]));
        assert.deepEqual(seats[0], ['5', true]);
        assert.deepEqual(seats.slice(1, 3).map(([id]) => id).sort(), ['35', '4']);
        assert.deepEqual(seats.slice(3).map(([id]) => id).sort(), ['0', '1']);
        assert.deepEqual(seats.map(([, turned]) => turned), [true, true, false, true, true]);
        await assertStationAlignment(stage, 5);
        await page.keyboard.press('ArrowRight');
        await stage.locator('.wfigure.lifted').waitFor();
        // The original desk starts at row 460 in each 724px landscape.
        // Check its rendered position even for the scaled, focused seat.
        const geometry = await stage.locator('.wmural').evaluate(mural => {
          const style = getComputedStyle(mural);
          const edge = parseFloat(style.backgroundSize.split(' ')[1]) / 100 * 460 / 724;
          const box = mural.getBoundingClientRect();
          const line = box.top + (box.height - parseFloat(style.borderBottomWidth)) * edge;
          const offsets = [...mural.querySelectorAll('.wfigure')].map(el => {
            const pose = getComputedStyle(el);
            const origin = parseFloat(pose.transformOrigin.split(' ')[1]) / parseFloat(pose.height);
            const rect = el.getBoundingClientRect();
            return Math.abs(rect.top + rect.height * origin - line);
          });
          return { edge, offsets };
        });
        assert.ok(geometry.edge >= .8 && geometry.edge <= .85, JSON.stringify(geometry));
        assert.ok(geometry.offsets.every(px => px < 1), JSON.stringify(geometry));
        // Probe the painted cutout just below the desk line. Both elbows
        // should extend onto the table with a gap between the sleeves.
        const sleeves = await stage.locator('[data-artist="35"] .frame-portrait').evaluate(el => {
          const figure = el.parentElement;
          const box = el.getBoundingClientRect();
          const style = getComputedStyle(figure);
          const edge = parseFloat(style.transformOrigin.split(' ')[1]) / parseFloat(style.height);
          const y = box.top + (edge + .055) * box.height;
          const mirrored = figure.classList.contains('turned');
          // The mural normally lets all input through to the agent buttons.
          el.style.pointerEvents = 'auto';
          try {
            return [.17, .30, .57].map(fraction => {
              const x = box.left + box.width * (mirrored ? 1 - fraction : fraction);
              return document.elementsFromPoint(x, y).includes(el);
            });
          } finally {
            el.style.removeProperty('pointer-events');
          }
        });
        assert.deepEqual(sleeves, [true, false, true]);
        assert.equal(await stage.evaluate(node => {
          const seats = [...node.querySelectorAll('.wstation')];
          return [...node.querySelectorAll('.wfigure')].every((el, i) => {
            const box = el.querySelector('.frame-portrait').getBoundingClientRect();
            const seat = seats[i].getBoundingClientRect();
            return box.x + box.width / 2 > seat.left && box.x + box.width / 2 < seat.right &&
              el.classList.contains('lifted') === seats[i].matches(':focus');
          });
        }), true);
        const active = edition === 'light' ? 'day' : 'night';
        assert.deepEqual([...images].filter(file => !file.includes('mini')).sort(),
          ['/frame-atelier-' + active + '.webp', '/frame-builders.webp', '/frame-makers.webp', '/frame-tools.webp']);
      });
    }
  }));
});

test('Chromium Fleet stage fits live changes from two to 24 agents and back without losing the selected owner', {
  skip: !playwrightModule, timeout: 95_000,
}, () => {
  const longTitle = 'Verify service rollout and rollback readiness';
  const inventory = (count, alert) => ({
    spotlightPlan: { ...plan, project: 'Release handoff', active: { ...active, name: longTitle },
      total_phases: 5, total_steps: 17, done_steps: 7, rem_total_steps: 16, rem_done_steps: 6, rem_claimed_steps: 3,
      pipeline: [
        { id: 'v2', status: 'active', done: 1, claimed: 1, total: 3 },
        { id: 'v3', name: 'Release', status: 'pending', total: 1 },
        { id: 'v4', name: 'Review', status: 'in_progress', claimed: 1, done: 1, total: 5 },
        { id: 'v5', name: 'Integration', status: 'active', claimed: 1, done: 4, total: 7 },
      ] },
    editInventory({ panels }, host) {
      const worker = panels['agent-1'];
      for (const id of Object.keys(panels)) {
        if (host !== 'buildbox' || !['panel', 'agent-0'].includes(id)) delete panels[id];
      }
      if (host !== 'buildbox') return;
      if (count === 1) delete panels['agent-0'];
      const roles = ['executor', 'software-architect', 'frontend-engineer', 'blind-tester', 'devops-engineer'];
      for (let i = 2; i < count; i++) {
        const id = 'worker-' + i;
        panels[id] = { ...worker, window_id: id, window_index: i + 5, foreground: { cwd: '/home/alice/' + id },
          records: worker.records.map(r => {
            if (id === alert && r.state) return { ...r, state: 'blocked', title: 'Review the rollback procedure' };
            if (r.id !== 'pi/meta') return r;
            return { ...r, msg: JSON.stringify({ ...JSON.parse(r.msg), sid: id, persona: roles[i % roles.length],
              last: 'Review the workflow and verify every release requirement before handing off to the service owner',
            }) };
          }),
        };
      }
    },
  });
  return withHub({ rich: true, initialInventory: inventory(2) }, ({ base, updateInventory }) =>
    withChromium(browser => withPage(browser, [1440, 900, false, 2, false], async page => {
      await openFleet(page, base);
      const stage = page.locator('.ov-stage');
      const survivor = stage.locator('.ov-owner[data-state="working"] .ov-ident');
      await survivor.click();
      const selected = await survivor.getAttribute('data-session');
      const originalIdentity = await survivor.elementHandle();
      assert.ok(selected);
      const desktopStates = [[2, 'workshop'], [3, 'workshop'], [5, 'workshop'], [12, 'split'], [20, 'compact'], [2, 'workshop']];
      for (const [index, [count, layout]] of desktopStates.entries()) {
        if (index) await updateInventory(inventory(count));
        await page.waitForFunction(n => document.querySelectorAll('.ov-stage .ov-agent-row').length === n, count);
        await page.locator('.roster[data-layout=' + layout + ']').waitFor({ timeout: 17_000 });
        if (count === 5) await stage.locator('.ov-ensemble .ov-agent-row').nth(4).waitFor();
        assert.ok(await page.locator('.ov-idle').isHidden());
        assert.equal(await stage.locator('.ov-owner .ov-ident[aria-pressed="true"]').getAttribute('data-session'), selected);
        assert.ok(await survivor.evaluate((node, original) => original === node, originalIdentity));
        assert.ok(await stage.locator('.ov-project .ov-parallel:visible, .ov-project .ov-parallel-more:visible').count());
        await assertDesktopStations(stage, count);
        await assertOverviewHosts(page);
        await assertFleetWidth(page);
      }
      await page.setViewportSize({ width: 1920, height: 1080 });
      await openFleet(page, base, '?mode=tv&layout=standard');
      for (const count of [2, 1, 4, 5, 6, 10, 12, 20, 24, 3]) {
        if (count !== 2) await updateInventory(inventory(count));
        await page.waitForFunction(n => document.querySelectorAll('.wstage .wstation').length === n, count);
        assert.ok(await page.locator('.wstage .widle').isHidden());
        assert.equal(await page.locator('.wstage .wparallel .wbranch:visible').count(), 2);
        assert.match(await page.locator('.wstage .wparallel').textContent(), /v4.*1\/5.*v5.*4\/7/);
        assert.match(await page.locator('.wstage .wnext').first().textContent(), /v3.*Release/);
        await assertStationAlignment(page.locator('.wstage'), count);
      }
      for (const [width, height] of [[1194, 694], [1280, 750]]) {
        await withPage(browser, [width, height, false, 2, true], async tablet => {
          await openFleet(tablet, base);
          const mixed = tablet.locator('.ov-stage');
          const title = mixed.locator('.ov-title').filter({ hasText: longTitle });
          await title.waitFor();
          assert.equal(await mixed.locator('.ov-project .steps:visible').count(), 2);
          assert.equal(await mixed.locator('.ov-workload .ov-task-text:visible').count(), 1);
          assert.ok(await title.evaluate(el =>
            Math.abs(el.clientHeight - 2 * parseFloat(getComputedStyle(el).lineHeight)) <= 1 &&
            el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1
          ), width + 'px: complete two-line phase title');
          await assertDesktopStations(mixed, 3);
          await assertOverviewHosts(tablet);
          await assertFleetWidth(tablet);
        });
      }
      const scroll = page.locator('.wstage.wscroll-scene');
      const featured = page.locator('.wstage.wfeatured');
      const index = page.locator('.wscroll-index .windex-seat');
      await openFleet(page, base, '?mode=tv&layout=auto');
      await featured.waitFor();
      await updateInventory(inventory(9));
      await index.nth(8).waitFor();
      await updateInventory(inventory(3));
      await index.first().waitFor({ state: 'detached' });
      assert.ok(await featured.isVisible(), 'a short burst across the threshold keeps Scroll');
      await updateInventory(inventory(10));
      await index.nth(9).waitFor();
      await page.locator('.wstage:not(.wfeatured) .wstation').nth(9).waitFor();
      await updateInventory(inventory(3));
      await page.waitForFunction(() => document.querySelectorAll('.wstage:not(.wfeatured) .wstation').length === 3);
      await featured.waitFor({ timeout: 18_000 });
      await updateInventory({ ...inventory(8), panelState: 'working', blockedKind: null });
      await index.nth(7).waitFor();
      const buffered = scroll.locator('.wstation[data-in-view="false"]').first();
      const outsideKey = await buffered.getAttribute('data-panel-key');
      const [, outsideId] = JSON.parse(outsideKey);
      assert.match(outsideId, /^worker-/);
      const outside = scroll.locator('.wstation[data-panel-key=' + JSON.stringify(outsideKey) + ']');
      await updateInventory({ ...inventory(8, outsideId), panelState: 'working', blockedKind: null });
      await outside.locator('.wstate').filter({ hasText: /^Needs input$/ }).waitFor();
      await page.waitForFunction(key => Array.from(document.querySelectorAll('.wstation.chosen')).some(
        card => card.dataset.panelKey === key && card.dataset.inView === 'true'), outsideKey);
      await updateInventory(inventory(24));
      await openFleet(page, base, '?mode=tv&layout=scroll');
      await index.nth(23).waitFor();
      const rendered = scroll.locator('.wstation');
      assert.ok(await rendered.count() <= 7, 'keep only the viewport and its adjacent seats mounted');
      await assertStationAlignment(scroll, 5);
      await index.last().click();
      await page.locator('.wstage.wscroll-scene[data-scroll-right="false"]').waitFor();
      assert.equal(await index.last().getAttribute('data-in-view'), 'true');
      assert.equal(await index.last().getAttribute('aria-pressed'), 'true');
      assert.ok(await rendered.count() <= 7);
      await assertStationAlignment(scroll, 5);
      await assertFleetWidth(page);
    })));
});

test('Chromium Fleet TV absorbs a launch burst without rebuilding seated agents and shows an alert immediately', {
  skip: !playwrightModule, timeout: 25_000,
}, () => {
  const inventory = (crew, tool, blocked = false) => {
    const settings = overviewInventory();
    return {
      ...settings, panelState: blocked ? 'blocked' : 'working', blockedKind: blocked ? blocker : null,
      panelSub: crew, summaryOnly: true, reason: blocked ? 'Approve rollback?' : undefined,
      editInventory(snapshot, host) {
        settings.editInventory(snapshot, host);
        if (host !== 'buildbox') return;
        const meta = snapshot.panels.panel.records.find(r => r.id === 'pi/meta');
        meta.msg = JSON.stringify({ ...JSON.parse(meta.msg), tool });
      },
    };
  };
  return withHub({ rich: true, initialInventory: inventory(0, 'read') }, ({ base, updateInventory }) =>
    withChromium(browser => withPage(browser, viewports[1], async page => {
      await openFleet(page, base, '?mode=tv&layout=scroll');
      const stage = page.locator('.wstage.wscroll-scene');
      const owner = stage.locator('.wstation[data-panel-key=' + JSON.stringify(panelKey) + ']');
      await owner.locator('.wstate').filter({ hasText: /^Working$/ }).waitFor();
      await owner.evaluate((row) => {
        const stage = row.closest('.wstage');
        const read = () => [...stage.querySelectorAll('.wstation')];
        const witness = { rows: read(), mural: stage.querySelector('.wmural'), shifts: read().map(
          card => card.style.getPropertyValue('--seat-shift')), labels: [row.dataset.state] };
        const observer = new MutationObserver(() => {
          if (row.dataset.state !== witness.labels[witness.labels.length - 1]) witness.labels.push(row.dataset.state);
        });
        observer.observe(row, { attributes: true, attributeFilter: ['data-state'] });
        window.stageWitness = witness;
      });
      await updateInventory(inventory(1, 'larva_subagent'));
      await owner.locator('.wstate').filter({ hasText: /^Delegating$/ }).waitFor();
      for (let count = 2; count <= 10; count++) {
        await updateInventory(inventory(count, count % 2 ? 'larva_subagent' : 'larva_subagent_wait'));
        await owner.locator('.wcrew-overflow').filter({ hasText: new RegExp('^' + count + '$') }).waitFor();
        assert.equal(await owner.getAttribute('data-state'), 'delegating');
      }
      await updateInventory(inventory(10, 'larva_subagent_wait', true));
      await owner.locator('.wstate').filter({ hasText: /^Needs input$/ }).waitFor({ timeout: 2500 });
      const witness = await stage.evaluate((node) => {
        const initial = window.stageWitness, visible = [...node.querySelectorAll('.wstation')];
        return { retainedRows: visible.length === initial.rows.length && visible.every((row, i) => row === initial.rows[i]),
          retainedMural: initial.mural === node.querySelector('.wmural'), shifts: visible.map(
            card => card.style.getPropertyValue('--seat-shift')), from: initial.shifts, labels: initial.labels };
      });
      assert.equal(witness.retainedRows, true);
      assert.equal(witness.retainedMural, true);
      assert.deepEqual(witness.shifts, witness.from);
      assert.deepEqual(witness.labels, ['working', 'delegating', 'blocked']);
    })));
});

test('Chromium shows reported host sensors in Fleet, Classic and TV and removes missing readings on update', {
  skip: !playwrightModule, timeout: 30_000,
}, () => {
  const sensors = { cpu_temp_c: 52.3, gpu_temp_c: 47, battery_temp_c: 29.4, fan_rpm: 0 };
  return withHub({ initialInventory: { sensors } }, ({ base, updateInventory }) =>
    withChromium(browser => withPage(browser, viewports[8], async page => {
      await openFleet(page, base, '?view=hosts');
      const specs = page.locator('.host-full .specs');
      for (const value of ['52.3 °C', '47 °C', '29.4 °C', '0 RPM'])
        await specs.getByText(value, { exact: true }).waitFor();
      await assertFleetWidth(page);

      await openDashboard(page, base, false);
      await tab(page, 'Hosts').click();
      const readings = page.locator('#hosts .host-readings');
      await readings.getByText('Fastest fan 0 RPM', { exact: true }).waitFor();
      await updateInventory({ sensors: { gpu_temp_c: 46.5, fan_rpm: 1170 } });
      await readings.getByText('Fastest fan 1170 RPM', { exact: true }).waitFor();
      assert.match(await readings.innerText(), /GPU temp 46\.5 °C/);
      assert.doesNotMatch(await readings.innerText(), /CPU temp|Battery temp/);

      await page.setViewportSize({ width: 1920, height: 1080 });
      await openFleet(page, base, '?mode=tv');
      await page.locator('.whost-load').first().click();
      const tv = page.locator('.wbench .wstats');
      await tv.getByText('Fastest fan 1170 RPM', { exact: true }).waitFor();
      assert.match(await tv.innerText(), /GPU temp 46\.5 °C/);
      assert.doesNotMatch(await tv.innerText(), /CPU temp|Battery temp/);
    })));
});

test('Trends navigation, legacy history links and the TV history route can open without a live feed', {
  skip: !playwrightModule, timeout: 35_000,
}, () => withHub({ authToken: 'fixture+token' }, ({ base }) =>
  withChromium(browser => withPage(browser, viewports[8], async page => {
    const live = [], history = [];
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (path === '/api/stream' || path === '/api/snapshot') live.push(path);
    });
    await page.route('**/api/host-history?*', async route => {
      const params = new URL(route.request().url()).searchParams;
      history.push(params.get('token'));
      await route.fulfill({ json: { hosts: [], interval_ms: 60000 } });
    });
    for (const route of ['view=trends', 'view=hosts&history=1', 'mode=tv&view=trends']) {
      await openFleet(page, base, '?' + route + '&token=fixture%2Btoken');
      await page.getByRole('heading', { name: 'Trends', exact: true }).waitFor();
      await page.getByText('No recordings yet.').waitFor();
      await page.evaluate(() => {
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      });
    }
    assert.deepEqual(live, []);
    assert.ok(history.length >= 3 && history.every(token => token === 'fixture+token'));
    await openFleet(page, base, '?view=hosts&token=fixture%2Btoken');
    await page.locator('.host-full').first().waitFor();
    const before = live.length;
    assert.ok(before > 0);
    await fleetTab(page, 'Trends').click();
    await page.getByText('No recordings yet.').waitFor();
    assert.equal(live.length, before);
    await page.setViewportSize({ width: 375, height: 812 });
    await assertFleetWidth(page);
    assert.equal(await fleetTab(page, 'Trends').getAttribute('aria-current'), 'page');
    await fleetTab(page, 'Hosts').click();
    await page.locator('.host-full').first().waitFor();
    assert.ok(live.length > before);
  }))));

// Keep offsets across domains: the sensor and activity actions do not sample simultaneously.
async function mockTrends(page) {
  const calls = [];
  await page.route('**/api/host-history?*', async route => {
    const p = Object.fromEntries(new URL(route.request().url()).searchParams);
    calls.push(p);
    const activity = p.domain === 'activity';
    const keys = activity ? ['agents_online', 'agents_working'] : ['cpu_pct', 'mem_pct', 'cpu_temp_c', 'fan_rpm'];
    const values = { cpu_pct: 72, mem_pct: 61, cpu_temp_c: 85.4, fan_rpm: 0, agents_online: 3, agents_working: 0 };
    const hosts = ['workstation', 'laptop'].map(host => ({ host, metrics: keys.map(metric => ({ metric })) }));
    const start = Number(p.start_ms), end = Number(p.end_ms), step = Number(p.step_ms) || end - start;
    const collection = { attempts: 2, successes: 2, start_ms: start, end_ms: end };
    const clock = { covered_ms: 60000, unknown_ms: end - start - 60000, active_wall_ms_est: 60000, active_agent_ms_est: p.host ? 60000 : 120000 };
    const at = Math.ceil(start / 60000) * 60000 + (activity ? 21700 : 15250);
    function stat(metric) {
      const exists = !(p.host === 'laptop' && metric === 'fan_rpm');
      return exists ? { count: 2, min: 0, mean: values[metric] / 2, max: values[metric], max_at_ms: at, min_at_ms: at + 1 } : { count: 0 };
    }
    let json;
    if (p.view === 'catalog') json = { hosts, fleet: activity ? { metrics: hosts[0].metrics } : undefined, interval_ms: 60000 };
    if (p.view === 'summary') json = { series: keys.map(metric => ({ metric, ...stat(metric) })), collection, activity_time: activity ? clock : null };
    if (p.view === 'buckets') json = { series: keys.map(metric => ({ metric, buckets: [{ start_ms: start, end_ms: start + step, ...stat(metric) }] })), collection: [collection], activity_time: [] };
    if (p.view === 'samples') json = { samples: [{ ts_ms: at, collection_ok: true,
      values: Object.fromEntries(keys.filter(key => stat(key).count).map(key => [key, values[key]])) }] };
    return route.fulfill({ json });
  });
  return calls;
}

test('Chromium opens aligned host metrics from a saved sensor window, zooms and shares the selected sample', {
  skip: !playwrightModule, timeout: 30_000,
}, () => withHub({ authToken: 'fixture+token' }, ({ base }) => withChromium(browser => withPage(browser, viewports[8], async page => {
  const calls = await mockTrends(page);
  const start = Date.UTC(2026, 0, 2, 1), end = start + 86400000;
  await openFleet(page, base, '?view=hosts&history=1&host=workstation&token=fixture%2Btoken&start_ms=' + start + '&end_ms=' + end);
  assert.equal(await page.locator('#history-domain,#history-metric').count(), 0);
  await page.getByRole('button', { name: 'Jump to CPU temperature peak', exact: true }).click();
  const value = key => page.locator('.invest-point-value[data-metric="' + key + '"]');
  await page.waitForFunction(() => document.querySelector('.invest-point-value[data-metric="fan_rpm"]')?.textContent === '0 RPM');
  assert.equal(await value('agents_working').textContent(), '0');
  assert.equal(await value('cpu_pct').textContent(), '72 %');
  for (const key of ['mem_pct', 'agents_online', 'cpu_temp_c']) await value(key).waitFor();
  await page.getByRole('button', { name: 'Jump to Memory usage peak', exact: true }).click();
  const fixed = page.getByRole('link', { name: 'Link to this window' });
  const link = new URL(await fixed.getAttribute('href'), base);
  assert.equal(link.searchParams.get('metric'), 'mem_pct');
  assert.equal(Number(link.searchParams.get('cursor_ms')), start + 15250);
  const tv = new URL(await page.getByRole('link', { name: 'TV Trends' }).getAttribute('href'));
  tv.searchParams.delete('mode'); assert.equal(tv.href, link.href);
  await page.getByRole('button', { name: 'Zoom interval' }).click();
  await page.getByRole('button', { name: 'Previous window' }).click();
  await page.waitForFunction(start => {
    const href = document.querySelector('.history-bounds a')?.href;
    return href && Number(new URL(href).searchParams.get('start_ms')) === start;
  }, start);
  await openFleet(page, base, link.search);
  assert.equal(await page.locator('.invest-board').getAttribute('data-metric'), 'mem_pct');
  await page.getByLabel('Host', { exact: true }).selectOption('laptop');
  await page.waitForFunction(() => document.querySelector('.invest-point-value[data-metric="fan_rpm"]')?.textContent === '—');
  await assertFleetWidth(page);
  assert.ok(calls.every(p => p.token === 'fixture+token'));
}))));

test('Fleet trends compare per-host workload and resources and drill into a value in the same window', {
  skip: !playwrightModule, timeout: 30_000,
}, () => withHub({ authToken: 'fixture+token' }, ({ base }) => withChromium(browser => withPage(browser, viewports[8], async page => {
  const calls = await mockTrends(page);
  await openFleet(page, base, '?view=trends&token=fixture%2Btoken&start_ms=1000&end_ms=121000');
  const fleet = page.locator('.ft-stat-grid');
  await fleet.getByText('2 min', { exact: true }).waitFor();
  const row = page.getByRole('row').filter({ has: page.getByRole('link', { name: 'workstation', exact: true }) });
  const temp = row.getByRole('link', { name: '85.4 °C' });
  await temp.waitFor();
  await page.getByRole('button', { name: 'Open interval' }).click();
  await page.getByRole('button', { name: 'Restore window' }).click();
  await temp.click();
  await page.locator('.invest-board[data-metric="cpu_temp_c"]').waitFor();
  assert.equal(await page.getByLabel('Host', { exact: true }).inputValue(), 'workstation');
  assert.equal(new URL(page.url()).searchParams.get('start_ms'), '1000');
  assert.equal(new URL(page.url()).searchParams.get('end_ms'), '121000');
  assert.ok(calls.some(p => p.domain === 'activity' && !p.host && p.view === 'buckets'));
  assert.ok(calls.some(p => p.host === 'laptop' && !p.domain && p.view === 'summary'));
  await assertFleetWidth(page);
}))));

test('Chromium keeps idle host sensors visible in Fleet, Classic and TV while load history stays empty', {
  skip: !playwrightModule, timeout: 30_000,
}, () => {
  const hostSysSampler = {
    sampleSensors: ts => ({ ts, cpu_pct: null, mem_pct: null, cpu_temp_c: 56.1, fan_rpm: 0 }),
    resetBaseline() {},
  };
  const initialInventory = { editInventory(inventory) {
    const { panel } = inventory.panels;
    inventory.panels = { panel: { ...panel, records: [
      { app: 'pi', state: 'idle', title: 'Resting' },
      { id: 'pi/meta', msg: JSON.stringify({ v: 1, sys: { eco: true } }) },
    ] } };
  } };
  return withHub({ hostSysSampler, initialInventory }, ({ base, request }) =>
    withChromium(browser => withPage(browser, viewports[8], async page => {
      await openFleet(page, base, '?view=hosts');
      const host = page.locator('.host-full[aria-label="workstation · Eco"]');
      await host.getByText('56.1 °C', { exact: true }).waitFor();
      await host.getByText('0 RPM', { exact: true }).waitFor();
      await host.getByText('Host history unavailable.', { exact: true }).waitFor();
      const { hosts: [observed] } = await (await request('/api/snapshot')).json();
      assert.equal(observed.eco, true);
      assert.equal(observed.sys.cpu_pct, null);
      assert.equal(observed.sys.mem_pct, null);
      assert.ok(observed.history.every(slot => slot === null));

      await openDashboard(page, base, false);
      await tab(page, 'Hosts').click();
      const classic = page.locator('#hosts .host');
      await classic.locator('.load-level[data-level=eco]').waitFor();
      for (const value of ['CPU —', 'RAM —', 'CPU temp 56.1 °C', 'Fastest fan 0 RPM'])
        await classic.getByText(value, { exact: true }).waitFor();

      await page.setViewportSize({ width: 1920, height: 1080 });
      await openFleet(page, base, '?mode=tv');
      await page.locator('.whost-load').first().click();
      const tv = page.locator('.wbench .whost');
      for (const value of ['Eco', 'CPU —', 'RAM —', 'CPU temp 56.1 °C', 'Fastest fan 0 RPM'])
        await tv.getByText(value, { exact: true }).waitFor();
    })));
});

test('Chromium Fleet follows plan dependencies, unread signals, host samples and live updates', {
  skip: !playwrightModule, timeout: 35_000,
}, () => withHub({ rich: true, initialInventory: { spotlightPlan: plan } }, ({ base, request, updateInventory }) =>
  withChromium(browser => withPage(browser, viewports[3], async page => {
    const snapshot = await (await request('/api/snapshot')).json();
    const lead = snapshot.panels.find(panel => panel.panel_key === panelKey);
    await openFleet(page, base, '?view=plan');
    const inspector = page.locator('.inspector');
    await inspector.locator('.profile .cast-vectl-orchestrator.frame-portrait[data-pose="blocked"]').waitFor();
    assert.equal(await inspector.locator('h2').textContent(), lead.callsign);
    assert.equal(await inspector.locator('.larva-section .run').count(), lead.detail.subagents.length);
    assert.equal(await inspector.locator('.nunc-section .slot-row').count(), lead.nunc.slots.length);
    await assertFleetWidth(page);

    const locked = page.locator('.task-line[data-id="v2.3"]');
    await locked.click();
    assert.match(await locked.innerText(), /Publish build/);
    await page.locator('.dep-actions').getByRole('button', { name: 'v2.2', exact: true }).click();
    await page.locator('.task-line[data-id="v2.2"][aria-expanded="true"]:focus').waitFor();
    await page.getByRole('button', { name: 'Hide locked' }).click();
    assert.equal(await locked.count(), 0);
    await page.getByRole('button', { name: 'Show locked' }).click();
    await locked.waitFor();

    await fleetTab(page, 'Cito').click();
    const ledger = page.locator('#aux-ledger');
    await ledger.locator('.signal').first().waitFor();
    assert.equal(await ledger.locator('.signal').count(), snapshot.cito.signals.length);
    await ledger.getByRole('button', { name: 'Unread only' }).click();
    const unread = snapshot.cito.signals.filter(s => s.unread).length;
    assert.ok(unread > 0 && unread < snapshot.cito.signals.length);
    assert.equal(await ledger.locator('.signal').count(), unread);
    await ledger.getByRole('button', { name: 'Show all' }).click();
    await page.locator('[aria-label="Signal routes"] button').first().click();
    await ledger.getByRole('button', { name: 'Clear route filter' }).click();
    assert.equal(await ledger.locator('.signal').count(), snapshot.cito.signals.length);

    await fleetTab(page, 'Hosts').click();
    const host = page.locator('.host-full').filter({ hasText: 'workstation' });
    const slider = host.getByRole('slider');
    await slider.press('Home');
    assert.equal(await slider.inputValue(), '0');
    assert.match(await slider.getAttribute('aria-valuetext'), /Sample unavailable/);
    await host.getByRole('button', { name: 'Latest' }).click();
    assert.equal(await slider.inputValue(), '59');
    assert.match(await slider.getAttribute('aria-valuetext'), /CPU 87%, RAM 75%/);
    await host.getByRole('button', { name: 'View agents' }).click();
    await page.locator('.directory .dir-row').first().waitFor();
    assert.equal(await page.locator('.dir-row').count(), snapshot.panels.filter(p => p.host_id === 'workstation').length);
    await fleetTab(page, 'Pulse').click();
    await page.locator('.aux-pulse .pulse-row').first().waitFor();
    await assertFleetWidth(page);
    await fleetTab(page, 'Vectl').click();
    await updateInventory({ spotlightPlan: { ...plan, active: { ...active, name: 'Final checks' } } });
    await page.locator('.phase-title h1').filter({ hasText: /^Final checks$/ }).waitFor();
  }))));

test('Chromium Fleet keeps the plan pinned through grouping, search and a live revision', {
  skip: !playwrightModule, timeout: 30_000,
}, () => withHub({ rich: true, initialInventory: { spotlightPlan: plan } }, ({ base, updateInventory }) =>
  withChromium(browser => withPage(browser, viewports[3], async page => {
    await openFleet(page, base, '?view=plan');
    await page.locator('.phase-title h1').waitFor();
    const group = page.locator('.group-button');
    assert.equal(await group.innerText(), 'Persona');
    const selected = page.locator('.roster .person[aria-pressed="true"]');
    const id = await selected.getAttribute('data-session');
    await page.getByRole('button', { name: 'Pin project while inspecting agents' }).click();
    for (const mode of ['host', 'mission', 'session', 'priority', 'urgency', 'persona']) {
      await page.keyboard.press('g');
      await page.locator(`.group-menu [data-mode="${mode}"]`).click();
      assert.equal(await page.locator('.roster').getAttribute('data-group'), mode);
      assert.equal(new URL(page.url()).searchParams.get('group'), mode === 'persona' ? null : mode);
      assert.equal(new URL(page.url()).searchParams.get('view'), 'plan');
      assert.equal(await selected.getAttribute('data-session'), id);
    }
    await page.keyboard.press('/');
    const input = page.getByRole('searchbox');
    await input.fill('runner');
    await updateInventory({ spotlightPlan: { ...plan, active: { ...active, name: 'Final checks' } } });
    await page.locator('.phase-title h1').filter({ hasText: /^Final checks$/ }).waitFor();
    assert.equal(await input.inputValue(), 'runner');
    assert.ok(await input.evaluate(node => document.activeElement === node));
    await page.locator('.roster .person').first().click();
    assert.notEqual(await selected.getAttribute('data-session'), id);
    assert.equal(await page.locator('.phase-title h1').textContent(), 'Final checks');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Unpin project' }).click();
    await assertFleetWidth(page);
  }))));

test('Chromium Fleet remembers a newly completed phase across a handoff and reload', {
  skip: !playwrightModule, timeout: 25_000,
}, async () => {
  // Match the bridge projection. Finished phases leave the named pipeline
  // and retain only their IDs, state and counts in the compact phase trail.
  const foundation = { id: 'v1', status: 'done', done_steps: 1, total_steps: 1 };
  const delivery = { id: 'v2', name: 'Delivery', status: 'in_progress', done: 1, claimed: 1, total: 3 };
  const rollout = { id: 'v3', name: 'Rollout', status: 'pending', done: 0, claimed: 0, total: 1 };
  const initial = { ...plan, project: 'Release handoff', total_phases: 3, total_steps: 5, rem_total_steps: 4,
    phases: [foundation, { id: 'v2', status: 'in_progress', done_steps: 1, total_steps: 3 },
      { id: 'v3', status: 'pending', done_steps: 0, total_steps: 1 }],
    pipeline: [delivery, rollout], active: { ...delivery, steps: active.steps.slice(1), omitted_steps: 0 } };
  const next = { ...rollout, status: 'in_progress', claimed: 1 };
  const advanced = { ...initial, done_phases: 2, done_steps: 4, rem_done_steps: 0, rem_total_steps: 1,
    phases: [foundation, { id: 'v2', status: 'done', done_steps: 3, total_steps: 3 },
      { id: 'v3', status: 'in_progress', done_steps: 0, total_steps: 1 }],
    pipeline: [next], active: { ...next, omitted_steps: 0,
      steps: [{ id: 'v3.1', name: 'Verify deployment', status: 'claimed', agent: 'devops-engineer', locked: false }] } };
  await withHub({ rich: true, initialInventory: { spotlightPlan: initial } }, ({ base, updateInventory }) =>
    withChromium(browser => withPage(browser, viewports[3], async page => {
      const current = page.locator('.phase-title h1');
      const recent = page.locator('.before .recent-row');
      const checkHandoff = async () => {
        await current.filter({ hasText: /^Rollout$/ }).waitFor();
        await recent.filter({ hasText: 'Delivery' }).waitFor();
        assert.deepEqual(await recent.locator('.id').allTextContents(), ['v2']);
        assert.match(await recent.innerText(), /3\/3 done/);
        return recent.locator('.meta-age').getAttribute('title');
      };
      await openFleet(page, base, '?view=plan');
      await page.locator('#connection').filter({ hasText: /^Live$/ }).waitFor();
      await current.filter({ hasText: /^Delivery$/ }).waitFor();
      await page.locator('.next .next-row').filter({ hasText: 'Rollout' }).waitFor();
      await page.locator('.before .no-recent').waitFor();
      assert.equal(await recent.count(), 0, 'the existing v1 completion has no observed time');
      await updateInventory({ spotlightPlan: advanced });
      const observed = await checkHandoff();
      assert.match(observed, /^First observed complete at /);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator('.bottom').waitFor();
      const trend = await page.locator('.trend').boundingBox();
      const pin = await page.locator('.pin').boundingBox();
      assert.ok(trend && pin && trend.x + trend.width <= pin.x + 1, 'progress and pin targets must not overlap');
      await assertFleetWidth(page);
      await page.reload();
      assert.equal(await checkHandoff(), observed, 'the hub retains the original observation for a fresh client');
      await fleetTab(page, 'Home').click();
      await page.locator('.ov-recent').filter({ hasText: 'Delivery' }).waitFor();
      assert.doesNotMatch(await page.locator('.ov-owner').filter({ hasText: 'Release handoff' }).innerText(), /Foundation/);
    })));
});

test('Chromium Fleet shares a preview pose and compares the same persona across states', {
  skip: !playwrightModule, timeout: 25_000,
}, () => withHub({ authToken: 'fixture+token' }, ({ base }) =>
  withChromium(browser => withPage(browser, viewports[3], async page => {
    const query = '?' + new URLSearchParams({ token: 'fixture+token', view: 'crew', pose: 'working' });
    await openFleet(page, base, query);
    assert.equal(await page.locator('.lineup-item .pilot[data-pose="work"]').count(), 21);
    const baton = page.locator('.lineup-item .act-command');
    const animation = () => baton.evaluate(el => getComputedStyle(el).animationName);
    assert.equal(await animation(), 'none');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    assert.equal(await animation(), 'pilot-command');
    await page.getByRole('button', { name: 'Pause animation' }).click();
    assert.equal(await animation(), 'none');
    await page.getByRole('button', { name: 'Resume animation' }).click();
    assert.equal(await animation(), 'pilot-command');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.locator('[data-portrait="executor"]').click();
    const profile = page.getByRole('dialog');
    const preview = profile.locator('.role-pic5 .pilot');
    const samples = profile.locator('.pose-sample');
    assert.equal(await samples.count(), 8);
    const cues = profile.locator('.pilot.cast-executor');
    assert.deepEqual(await cues.evaluateAll(items => items.map(p => p.dataset.cue).sort()),
      ['done', 'error', 'idle', 'input', 'stale', 'think', 'unattended', 'wait', 'work']);
    assert.equal(await samples.evaluateAll(buttons => new Set(buttons.map(b => b.offsetTop)).size), 1);
    const before = await samples.evaluateAll(buttons => buttons.map(b => b.dataset.poseChoice));
    await profile.getByRole('button', { name: 'Thinking' }).click();
    assert.equal(await preview.getAttribute('data-pose'), 'think');
    assert.deepEqual(await samples.evaluateAll(buttons => buttons.map(b => b.dataset.poseChoice)),
      before.map(key => key === 'thinking' ? 'working' : key));
    const shared = new URL(page.url());
    assert.equal(shared.searchParams.get('pose'), 'thinking');
    assert.equal(shared.searchParams.get('portrait'), 'executor');
    assert.equal(shared.searchParams.get('token'), 'fixture+token');

    await page.setViewportSize({ width: 390, height: 844 });
    await openFleet(page, base, shared.search);
    assert.equal(await profile.locator('code').textContent(), 'executor');
    assert.equal(await preview.getAttribute('data-pose'), 'think');
    assert.equal(await samples.evaluateAll(buttons => new Set(buttons.map(b => b.offsetTop)).size), 2);
    assert.ok(await profile.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    await profile.getByRole('button', { name: 'Waiting' }).click();
    await page.keyboard.press('Escape');
    assert.equal(new URL(page.url()).searchParams.has('portrait'), false);
    assert.equal(await page.locator('.lineup-item .motion-state').filter({ hasText: 'Waiting' }).count(), 21);
    await page.getByRole('button', { name: 'All states', exact: true }).click();
    assert.equal(new URL(page.url()).searchParams.has('pose'), false);
    await assertFleetWidth(page);
  }))));

test('Chromium Fleet phone opens a session and the authenticated persona guide', {
  skip: !playwrightModule, timeout: 30_000,
}, () => withHub({ rich: true, authToken: 'fixture+token', initialInventory: overviewInventory() }, ({ base, updateInventory }) =>
  withChromium(browser => withPage(browser, viewports[8], async page => {
    const query = '?' + new URLSearchParams({ token: 'fixture+token' });
    await openFleet(page, base, query);
    const overview = page.locator('#app[data-view="overview"]');
    const billing = overview.locator('.ov-owner').filter({ hasText: 'Billing' });
    await billing.locator('.ov-project').waitFor();
    assert.equal(await overview.locator('.ov-agent-row').count(), 8);
    assert.equal(await overview.locator('.ov-owner').count(), 3);
    assert.ok(await overview.locator('.ov-idle').isHidden());
    const rest = overview.locator('.group-line').filter({ hasText: 'At rest' });
    await rest.tap();
    assert.equal(await overview.locator('.ov-agent-row').count(), 6);
    await rest.tap();
    assert.equal(await overview.locator('.ov-agent-row').count(), 8);
    await assertOverviewHosts(page);
    await overview.locator('.ov-lead').tap();
    await billing.locator('#project-preview').getByText('Verify build').waitFor();
    const revision = overviewInventory();
    revision.spotlightPlan.active = { ...active, name: 'Final checks' };
    await updateInventory(revision);
    await overview.locator('.ov-project').filter({ hasText: 'Final checks' }).waitFor();
    assert.equal(await billing.locator('.ov-ident').getAttribute('aria-pressed'), 'true');
    assert.ok(await billing.locator('#project-preview').isVisible());
    await billing.getByRole('button', { name: 'Close project preview' }).tap();
    await billing.locator('.ov-project[aria-expanded=false]').waitFor();
    await overview.locator('.network-route').first().tap();
    await overview.locator('.ov-signal').first().waitFor();
    await assertOverviewHosts(page);
    await overview.getByRole('button', { name: 'Clear route filter' }).tap();
    await assertFleetWidth(page);
    await fleetTab(page, 'Vectl').tap();
    await page.locator('.task-line[data-id="v2.2"]').waitFor();
    assert.match(await page.getByLabel('Vectl project', { exact: true }).locator('option:checked').textContent(), /^Billing · runner/);
    await fleetTab(page, 'Agents').tap();
    await page.locator('.person').filter({ has: page.locator('.cast-vectl-orchestrator.frame-portrait[data-pose="blocked"]') }).tap();
    const inspector = page.locator('.inspector');
    await inspector.locator('.larva-section .run summary').first().tap();
    await inspector.locator('.run-info').filter({ hasText: 'child-run.jsonl' }).waitFor();
    assert.match(await inspector.locator('.nunc-section').innerText(), /Build notes/);
    await assertFleetWidth(page);
    await fleetTab(page, 'Cito').tap();
    await page.locator('#aux-ledger .msg-body').first().waitFor();
    await assertFleetWidth(page);

    await openFleet(page, base, query + '&view=crew');
    assert.equal(await page.locator('.lineup-item').count(), 21);
    await page.getByLabel('Role group').selectOption('vectl');
    assert.equal(await page.locator('.lineup-item').count(), 2);
    await page.locator('[data-portrait="vectl-orchestrator"]').tap();
    const profile = page.getByRole('dialog');
    await profile.getByRole('button', { name: 'Thinking' }).tap();
    assert.equal(await profile.locator('.pilot[data-pose="think"] .eye-socket').count(), 2);
    await page.keyboard.press('ArrowRight');
    assert.equal(await profile.locator('code').textContent(), 'vectl-planner');
    await page.keyboard.press('Escape');
    await page.locator('[data-portrait="vectl-planner"]:focus').waitFor();
    await page.getByRole('button', { name: 'Size check' }).tap();
    assert.deepEqual(await page.locator('.size-cell svg').evaluateAll(icons => icons.map(icon => icon.clientWidth)),
      [64,64,40,40,24,24,16,16]);
    await assertFleetWidth(page);
    await page.getByRole('button', { name: 'Open Fleet' }).tap();
    await billing.locator('.ov-project').waitFor();
    await assertOverviewHosts(page);
    assert.equal(new URL(page.url()).search, query);
  }))));

const fixtureOwner = p => p.plan && ['orchestrator', 'vectl-orchestrator'].includes(p.meta?.persona);

async function assertWallRoster(page, snapshot) {
  // In these fixtures the only idle panels still doing work are active plan owners.
  const important = snapshot.panels.filter(p => p.display_state !== 'idle' || fixtureOwner(p));
  const keys = await page.locator('.wstage .wrow').evaluateAll(rows => rows.map(row => row.dataset.panelKey).sort());
  assert.deepEqual(keys, important.map(p => p.panel_key).sort());
  const idle = page.locator('.wstage .widle');
  const count = snapshot.panels.length - important.length;
  if (!count) assert.ok(await idle.isHidden());
  else {
    assert.ok(await idle.isVisible());
    assert.equal(await idle.getAttribute('aria-label'), 'Show ' + count + ' idle agents');
  }
}

async function assertFleetOverview(page, snapshot) {
  const home = page.locator('.wmain.overview');
  await home.locator('.wnetwork .network-edge').first().waitFor({ state: 'attached' });
  await assertWallRoster(page, snapshot);
  assert.equal(await home.locator('.network-actor').count(), snapshot.cito.actors.length);
  assert.equal(await home.locator('.network-route').count(), snapshot.cito.routes.length);
  const stage = home.locator('.wstage');
  const owners = stage.locator('.wrow').filter({ has: page.locator('.winline-plan') });
  assert.equal(await owners.count(), snapshot.panels.filter(fixtureOwner).length);
  assert.equal(await owners.locator('.cast-vectl-orchestrator').count(), await owners.count());
  assert.match(await stage.innerText(), /Delivery/);
  assert.doesNotMatch(await stage.innerText(), /Foundation/);
  assert.equal(await page.locator('.whost-load').count(), snapshot.hosts.length);
  for (const host of snapshot.hosts) {
    const cell = page.locator('.whost-load').filter({ hasText: host.host_id });
    assert.match(await cell.textContent(), /CPU .*RAM .*Load /);
    assert.ok(await cell.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  }
  assert.match(await page.locator('.wsummary').innerText(), /Hosts[\s\S]*Larva[\s\S]*Nunc/);
  assert.ok(await home.locator('.wactivity .wupdate').count() > 0);
  const clipped = await home.evaluate(main => {
    const issues = [];
    const stations = Array.from(main.querySelectorAll('.wstation'));
    const rows = new Map();
    const expected = stations.length <= 3 ? 1 : stations.length <= 6 ? 2 : stations.length <= 12 ? 3 : 4;
    for (const station of stations) {
      const top = Math.round(station.getBoundingClientRect().top);
      rows.set(top, (rows.get(top) || 0) + 1);
      const art = station.querySelector('.wagent .pilot').getBoundingClientRect();
      const minSize = stations.length <= 3 ? .075 : stations.length <= 9 ? .04 : .024;
      if (Math.min(art.width, art.height) < innerWidth * minSize) issues.push('Agent portrait');
      if (station.scrollHeight > station.clientHeight + 2) issues.push('Station height');
    }
    if (rows.size !== expected || Math.max(...rows.values()) !== Math.ceil(stations.length / expected) ||
        Math.min(...rows.values()) !== Math.floor(stations.length / expected)) issues.push('Unbalanced agent stage');
    for (const [container, selector] of [['.wstage', '.wrow'], ['.wstage', '.winline-plan'],
      ['.wactivity', '.wupdate'], ['.fleet-network', '.network-actor']]) {
      const parent = main.querySelector(container);
      const bounds = parent.getBoundingClientRect();
      if (parent.scrollHeight > parent.clientHeight + 1) issues.push(container);
      for (const el of parent.querySelectorAll(selector)) {
        const rect = el.getBoundingClientRect();
        if (!rect.width || !rect.height || rect.left < bounds.left - 1 || rect.right > bounds.right + 1 ||
            rect.top < bounds.top - 1 || rect.bottom > bounds.bottom + 1) issues.push(selector);
      }
    }
    return issues;
  });
  assert.deepEqual(clipped, []);
  await assertFleetWidth(page);
}

test('Chromium Fleet fits nine projects on one TV frame and on the desktop', {
  skip: !playwrightModule, timeout: 25_000,
}, () => {
  let index = 0;
  const initialInventory = {
    editInventory({ panels }, host) {
      const keep = { buildbox: ['panel', 'waiting', 'agent-0', 'agent-1', 'agent-2'],
        runner: ['agent-0', 'agent-1', 'agent-2'], archive: ['agent-0'] };
      for (const [key, panel] of Object.entries(panels)) {
        if (!keep[host].includes(key)) { delete panels[key]; continue; }
        panel.records = panel.records.filter(r => r.id !== 'vectl/plan');
        const meta = panel.records.find(r => r.id === 'pi/meta');
        meta.msg = JSON.stringify({ ...JSON.parse(meta.msg), persona: 'vectl-orchestrator' });
        panel.records.push({ app: 'pi', id: 'vectl/plan',
          msg: JSON.stringify({ v: 1, ...plan, project: 'Release ' + ++index }) });
      }
    },
  };
  return withHub({ rich: true, initialInventory, denseTvMesh: true }, ({ base, request }) =>
    withChromium(browser => withPage(browser, viewports[1], async page => {
      await openFleet(page, base, '?mode=tv&layout=standard');
      const snapshot = await (await request('/api/snapshot')).json();
      assert.equal(snapshot.panels.length, 9);
      await assertFleetOverview(page, snapshot);
      assert.equal(await page.locator('.wrow .winline-plan').count(), 9);
      await openFleet(page, base);
      await page.locator('.ov-project').first().waitFor();
      assert.equal(await page.locator('.ov-agent-row .ov-project').count(), 9);
      for (const selector of ['.roster', '.ov-network .fleet-network']) {
        assert.ok(await page.locator(selector).evaluate(n => n.scrollHeight <= n.clientHeight + 1), selector);
      }
    })));
});

test('Chromium Fleet TV follows the local clock and keeps a small Standard roster readable', {
  skip: !playwrightModule, timeout: 25_000,
}, () => withHub({ initialInventory: { spotlightPlan: plan, editInventory({ panels }) { delete panels.legacy; } } },
  ({ base }) => withChromium(browser => withPage(browser, [1280, 720, true, 1, false], async page => {
    const evening = await page.evaluate(() => new Date(2026, 5, 10, 19).getTime());
    await page.clock.install({ time: evening - 30_000 });
    await page.clock.pauseAt(evening - 12_000);
    await openFleet(page, base, '?mode=tv&theme=light');
    const stage = page.locator('.wstage');
    await stage.locator('.wfigure').nth(1).waitFor();
    await page.keyboard.press('F2');
    await page.keyboard.press('ArrowLeft'); // Day to Auto
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowLeft'); // Auto to Standard
    await page.keyboard.press('Escape');
    await page.locator('.wall[data-layout="standard"]:not(.dark)').waitFor();
    assert.equal(await stage.locator('.wmural').count(), 0);
    assert.equal(await stage.locator('.station-pilot > .frame-portrait:visible').count(), 2);
    await stage.locator('.plan-owner .wcontext').waitFor();
    await assertStationAlignment(stage, 2);
    await page.clock.fastForward(24_000);
    await page.locator('html.theme-dark .wall.dark').waitFor();
    await assertStationAlignment(stage, 2);
  }))));

test('Chromium Fleet TV fits the full fleet, pauses rotation, inspects an agent and changes theme', {
  skip: !playwrightModule, timeout: 25_000,
}, () => withHub({ rich: true, initialInventory: { spotlightPlan: plan } }, ({ base, request }) =>
  withChromium(browser => withPage(browser, viewports[1], async page => {
    const snapshot = await (await request('/api/snapshot')).json();
    await openFleet(page, base, '?mode=tv&layout=standard');
    const mode = page.locator('.wmode');
    await mode.filter({ hasText: /^Attention$/ }).waitFor();
    await page.locator('.wrow[aria-pressed="true"] .cast-vectl-orchestrator').waitFor();
    await assertFleetOverview(page, snapshot);
    await page.getByRole('button', { name: 'Display', exact: true }).click();
    await page.getByRole('dialog', { name: 'Display and remote' }).waitFor();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 3840, height: 2160 });
    await page.waitForFunction(() => document.querySelector('.network-field')?.clientHeight > 600);
    await assertFleetOverview(page, snapshot);
    const active = page.locator('.wstation[aria-pressed="true"]');
    const agent = await active.getAttribute('data-panel-key');
    await page.keyboard.press('ArrowDown');
    assert.notEqual(await active.getAttribute('data-panel-key'), agent);
    await page.keyboard.press('ArrowUp');
    assert.equal(await active.getAttribute('data-panel-key'), agent);
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    await page.getByRole('dialog', { name: 'Group' }).waitFor();
    await page.keyboard.press('Escape');
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
    await page.locator('.wpause:focus').waitFor();
    await page.keyboard.press('Enter');
    await mode.filter({ hasText: /^Paused$/ }).waitFor();
    assert.equal(await page.locator('.woverview').count(), 1);
    await page.keyboard.press('Enter');
    await page.locator('.wbench:focus').waitFor();
    assert.equal(await page.locator('.woverview').count(), 0);
    assert.equal(await page.locator('.whost-load').count(), snapshot.hosts.length);
    assert.match(await page.locator('.wproject').innerText(), /Service/);
    assert.match(await page.locator('.wside').innerText(), /Larva[\s\S]*Nunc/);
    await page.keyboard.press('ArrowRight');
    const inspect = page.getByRole('region', { name: 'Inspect workbench' });
    assert.match(await inspect.innerText(), /child-run\.jsonl/);
    assert.match(await inspect.innerText(), /Build notes/);
    await page.keyboard.press('ArrowLeft');
    await page.locator('.wrow[aria-pressed="true"]:focus').waitFor();
    await assertFleetOverview(page, snapshot);
    await page.keyboard.press('PageDown');
    assert.equal(await page.locator('.wstage-top .wpage').count(), 0);
    await assertWallRoster(page, snapshot);
    await page.keyboard.press('F2');
    await page.getByRole('dialog', { name: 'Display and remote' }).waitFor();
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => localStorage.getItem('fleet.tv.theme')), 'light');
    await page.keyboard.press('Escape');
    assert.equal(await page.getByRole('dialog').count(), 0);
    await mode.filter({ hasText: /^Paused$/ }).waitFor();
    await page.keyboard.press('Escape');
    await mode.filter({ hasText: /^Attention$/ }).waitFor();
  }))));

async function scrollToPulseEnd(page, [width, height, , dpr]) {
  const geometry = await page.locator('#workbench').evaluate((port) => {
    const timeline = port.querySelector('ol.pulse');
    port.scrollTop = port.scrollHeight;
    const { top, bottom } = port.getBoundingClientRect();
    const tail = timeline.lastElementChild.getBoundingClientRect();
    return { dpr: devicePixelRatio, offset: port.scrollTop, pulseScroll: getComputedStyle(timeline).overflowY,
      tailFits: tail.top >= top && tail.bottom <= bottom + 1, documentScroll: window.scrollY };
  });
  const label = `${width}×${height} DPR ${dpr}: ${JSON.stringify(geometry)}`;
  assert.equal(geometry.dpr, dpr, label);
  assert.ok(geometry.offset > 0 && geometry.tailFits && geometry.documentScroll === 0, label);
  assert.doesNotMatch(geometry.pulseScroll, /auto|scroll/, label);
}

test('Chromium reaches the final Pulse event with native Workbench scrolling at DPR 1', {
  skip: !playwrightModule, timeout: 25_000,
}, () => withHub({ rich: true }, ({ base }) => withChromium(async (browser) => {
  for (const [width, height, tv, , touch, dockFloor] of viewports.filter(([w]) => [1133, 1210, 1280].includes(w))) {
    const viewport = [width, height, tv, 1, touch, dockFloor];
    await withPage(browser, viewport, async (page) => {
      await page.clock.install();
      await openDashboard(page, base, false);
      await page.locator('#workbench .pulse li').last().waitFor({ state: 'attached' });
      await scrollToPulseEnd(page, viewport);
    });
  }
})));

test('Chromium fits the TV roster and host strip at short landscape sizes, with touch-only paging', {
  skip: !playwrightModule, timeout: 30_000,
}, () => withHub({ rich: true }, ({ base }) => withChromium(async (browser) => {
  await withPage(browser, [820, 740, true, 2, true], async (page) => {
    await openDashboard(page, base, true);
    assert.equal(await page.locator('#views').evaluate((nav) => getComputedStyle(nav).display), 'none');
    assert.ok(await page.locator('#tv-chips').isVisible());
  });
  for (const [width, height, touch] of [[1133, 744, true], [1133, 660, true], [1280, 720, false]]) {
    await withPage(browser, [width, height, true, 2, touch], async (page) => {
      await page.clock.install();
      await openDashboard(page, base, true);
      const assertStage = async () => {
        const geometry = await page.evaluate(() => {
          const box = (node) => node.getBoundingClientRect();
          const roster = document.getElementById('roster');
          const strip = document.getElementById('host-strip');
          const stage = box(document.getElementById('stage'));
          const rows = [...strip.querySelectorAll('.host-row')];
          const wall = getComputedStyle(document.getElementById('wall'));
          return {
            coarse: matchMedia('(pointer: coarse)').matches,
            mat: [getComputedStyle(document.body, '::before').borderTopWidth,
              getComputedStyle(document.body, '::after').top, wall.paddingTop, wall.paddingLeft],
            fits: document.documentElement.scrollWidth === innerWidth && document.documentElement.scrollHeight === innerHeight &&
              box(roster).bottom <= box(document.getElementById('pagination')).top &&
              box(document.getElementById('pagination')).bottom <= box(strip).top &&
              box(strip).bottom <= stage.bottom && roster.scrollHeight <= roster.clientHeight,
            hosts: rows.map((row, i) => {
              const [rack, name, counts, readings, chart] = [...row.children].map(box);
              const rect = box(row);
              const issues = [];
              if (row.querySelector('.host-name').scrollWidth > name.width + 0.5) issues.push('clipped name');
              if ((i && box(rows[i - 1]).bottom > rect.top) || rect.bottom > box(strip).bottom) issues.push('overlapping rows');
              const top = Math.min(rack.top, name.top, counts.top, chart.top) - rect.top;
              const bottom = rect.bottom - Math.max(rack.bottom, readings.bottom, chart.bottom);
              if (top < 0 || bottom < 0) issues.push(`content outside row: ${top}px above / ${bottom}px below`);
              if (Math.max(name.bottom, counts.bottom) > readings.top + 0.5) {
                issues.push(`identity and readings overlap by ${Math.max(name.bottom, counts.bottom) - readings.top}px`);
              }
              if (rack.right > readings.left || readings.right > chart.left || chart.right > stage.right - 8) issues.push('horizontal track overlap');
              return { height: rect.height, issues };
            }),
          };
        });
        assert.deepEqual(geometry, { coarse: touch, mat: ['6px', '2px', '8px', '12px'], fits: true,
          hosts: Array.from({ length: 3 }, () => ({ height: 27, issues: [] })) }, `${width}×${height}`);
      };
      const current = page.locator('#page');
      await assertStage();
      const previous = page.getByRole('button', { name: 'Previous roster page', includeHidden: true });
      const next = page.getByRole('button', { name: 'Next roster page', includeHidden: true });
      assert.equal(await previous.isVisible(), touch);
      assert.equal(await next.isVisible(), touch);
      if (!touch) {
        const channel = (key) => page.locator('body').dispatchEvent('keydown', { key, bubbles: true });
        await channel('ChannelUp');
        assert.match(await current.textContent(), /^Page 1\//);
        await channel('ChannelDown');
        assert.match(await current.textContent(), /^Page 2\//);
        await assertStage();
        return;
      }
      for (const button of [previous, next]) {
        const rect = await button.boundingBox();
        assert.ok(rect.width >= 44 && rect.height >= 44);
      }
      // The shorter viewport can initially follow the spotlight onto page two.
      if (height === 660 && await previous.isEnabled()) await previous.tap();
      assert.match(await current.textContent(), /^Page 1\/[2-9]\b/);
      assert.equal(await previous.isDisabled(), true);
      await next.tap();
      assert.match(await current.textContent(), /^Page 2\//);
      await assertStage();
      await previous.tap();
      assert.match(await current.textContent(), /^Page 1\//);
      await next.focus();
      await page.keyboard.press('Enter');
      assert.match(await current.textContent(), /^Page 2\//);
    });
  }
})));

test('Chromium keeps stacked TV Cito drawable at 820px and uses one route column at 600px', {
  skip: !playwrightModule, timeout: 25_000,
}, () => withHub({ rich: true, releaseChecks: true }, ({ base }) => withChromium((browser) =>
  withPage(browser, [820, 1180, true, 2, true], async (page) => {
    await openDashboard(page, base, true);
    const mesh = page.locator('#cito svg.topology');
    await mesh.waitFor();
    const [width, height] = await mesh.evaluate((svg) => [svg.viewBox.baseVal.width, svg.viewBox.baseVal.height]);
    assert.ok(width >= 700 && height >= 200, `stacked TV drawable: ${width}×${height}`);
    await page.setViewportSize({ width: 600, height: 844 });
    const list = page.locator('#cito .cito-route-list');
    await list.waitFor();
    assert.equal(await mesh.count(), 0);
    const rows = await list.locator('li:visible').evaluateAll((nodes) =>
      nodes.map((row) => { const { left, top } = row.getBoundingClientRect(); return { left, top }; }));
    assert.ok(rows.length >= 2 && rows.every(({ left, top }, i) => left === rows[0].left && (!i || top > rows[i - 1].top)),
      `expected a single column of routes: ${JSON.stringify(rows)}`);
    await page.setViewportSize({ width: 820, height: 1180 });
    await mesh.waitFor();
    assert.equal(await list.count(), 0);
  }))));

test('Chromium clips the stacked TV orbiter and reaches the Fleet Pulse tail with the D-pad', {
  skip: !playwrightModule, timeout: 25_000,
}, () => withHub({ rich: true }, ({ base }) => withChromium((browser) =>
  withPage(browser, [820, 1180, true, 2, true], async (page) => {
    const time = Date.now();
    await page.clock.install({ time });
    await page.clock.pauseAt(time + 1_000);
    await openDashboard(page, base, true);
    await page.clock.fastForward(180_100);
    // Keep the real orbiter transform; toggle only the two gallery styles.
    const widths = await page.locator('#wall[data-shift-x="2"]').evaluate((wall) => {
      const root = document.documentElement;
      const classes = root.className;
      try {
        root.classList.add('quiet-gallery');
        root.classList.remove('gallery-dim');
        return [false, true].map((dim) => {
          root.classList.toggle('gallery-dim', dim);
          return [root.scrollWidth <= root.clientWidth, new DOMMatrix(getComputedStyle(wall).transform).e];
        });
      } finally { root.className = classes; }
    });
    assert.deepEqual(widths, [[true, 2], [true, 2]]);

    for (const key of ['Enter', 'ArrowRight']) await page.keyboard.press(key);
    const port = page.locator('#workbench:focus');
    await port.waitFor();
    assert.equal(await port.evaluate((node) => getComputedStyle(node).overflowY), 'visible');
    const tail = port.locator('#pulse li').last();
    assert.ok(await tail.evaluate((row) => row.getBoundingClientRect().top >= innerHeight), 'Pulse tail begins below the fold');
    const root = page.locator('html');
    const cue = (pseudo) => root.evaluate((node, edge) => getComputedStyle(node, edge).content, pseudo);
    assert.equal(await cue('::after'), '"↓"');
    const scrollEnd = await page.evaluate(() => document.scrollingElement.scrollHeight - document.scrollingElement.clientHeight);
    const steps = Math.ceil(scrollEnd / 120);
    let visible = false;
    for (let i = 0; i < steps; i++) {
      await page.keyboard.press('ArrowDown');
      visible ||= await tail.evaluate((row) => {
        const { top, bottom } = row.getBoundingClientRect();
        return top >= 10 && bottom <= innerHeight - 10;
      });
    }
    assert.ok(visible, 'ArrowDown reveals the complete final Pulse row');
    await page.locator('html[data-overflow-top="true"][data-overflow-bottom="false"]').waitFor({ state: 'attached' });
    assert.equal(await cue('::before'), '"↑"');
    assert.equal(await cue('::after'), 'none');
    assert.deepEqual(await port.evaluate((node) => [window.scrollY, document.scrollingElement.scrollTop, node.scrollTop]),
      [scrollEnd, scrollEnd, 0]);
    for (let i = 0; i < steps; i++) await page.keyboard.press('ArrowUp');
    await page.locator('html[data-overflow-top="false"][data-overflow-bottom="true"]').waitFor({ state: 'attached' });
    assert.equal(await page.evaluate(() => window.scrollY), 0);
    for (let i = 0; i < steps; i++) await page.keyboard.press('ArrowDown');

    const stageSelector = '#roster .agent-row[aria-pressed="true"]';
    const stageRow = page.locator(stageSelector);
    assert.ok(await stageRow.evaluate((row) => row.getBoundingClientRect().bottom <= 0),
      'the selected Stage row is above the viewport at the Pulse tail');
    // Sample in the same key event, after the dashboard's document handler.
    // Do not let an eventual smooth scroll satisfy the focus reveal assertion.
    const pressAndCheck = async (key, selector) => {
      await page.evaluate((target) => {
        delete document.documentElement.dataset.focusReveal;
        window.addEventListener('keydown', () => {
          const active = document.activeElement;
          const { top, bottom } = active.getBoundingClientRect();
          const { scrollTop, clientHeight, scrollHeight } = document.scrollingElement;
          const { overflowTop, overflowBottom } = document.documentElement.dataset;
          document.documentElement.dataset.focusReveal = JSON.stringify([
            active.matches(target), top >= 0 && bottom <= innerHeight,
            overflowTop === String(scrollTop > 2), overflowBottom === String(scrollTop + clientHeight < scrollHeight - 2),
          ]);
        }, { once: true });
      }, selector);
      await page.keyboard.press(key);
      assert.equal(await root.getAttribute('data-focus-reveal'), '[true,true,true,true]',
        `${key} must focus and reveal the target immediately and update both overflow cues`);
    };
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const selectedTitle = await stageRow.getAttribute('title');
    await pressAndCheck('ArrowLeft', stageSelector);
    assert.equal(await stageRow.getAttribute('title'), selectedTitle);
    // The urgent spotlight is alone on its page in this fixture, so Up pages back.
    const caption = page.locator('#page');
    const pageNumber = Number((await caption.textContent()).match(/^Page (\d+)\//)[1]);
    assert.ok(pageNumber > 1);
    await pressAndCheck('ArrowUp', stageSelector);
    assert.match(await caption.textContent(), new RegExp(`^Page ${pageNumber - 1}/`));
    assert.notEqual(await stageRow.getAttribute('title'), selectedTitle);
  }))));

test('Chromium exposes standalone app metadata and resolves public and token-authenticated icons', {
  skip: !playwrightModule, timeout: 25_000,
}, () => withChromium(async (browser) => {
  for (const authToken of [undefined, 'fixture+token']) await withHub({ authToken }, ({ base }) =>
    withPage(browser, [1133, 744, true, 2, true], async (page) => {
      const query = authToken ? '?' + new URLSearchParams({ token: authToken }) : '';
      const params = new URLSearchParams({ mode: 'tv', ...(authToken && { token: authToken, theme: 'dark' }) });
      assert.equal((await page.goto(classicUrl(base, `?${params}`))).status(), 200);
      await page.locator('#connection').filter({ hasText: /^Live$/ }).waitFor();
      const meta = (name) => page.locator(`meta[name="${name}"]`).getAttribute('content');
      for (const [name, content] of [['apple-mobile-web-app-capable', 'yes'], ['mobile-web-app-capable', 'yes'],
        ['apple-mobile-web-app-status-bar-style', 'default'], ['apple-mobile-web-app-title', 'Fleet'],
        ['theme-color', authToken ? '#121211' : '#F4F1EA']]) assert.equal(await meta(name), content, name);
      const multi = page.locator('link[rel="icon"][type="image/x-icon"]');
      assert.equal(await multi.getAttribute('href'), '/favicon.ico' + query);
      assert.equal(await multi.getAttribute('sizes'), '16x16 24x24 32x32 48x48 64x64 128x128 256x256');
      for (const [rel, path, size] of [['icon', '/favicon.png', 64], ['apple-touch-icon', '/apple-touch-icon.png', 180],
        ['icon', '/app-icon-192.png', 192], ['icon', '/app-icon-512.png', 512]]) {
        const link = page.locator(`link[rel="${rel}"][sizes="${size}x${size}"]`);
        assert.equal(await link.getAttribute('href'), path + query);
        assert.equal(await link.getAttribute('sizes'), `${size}x${size}`);
        if (rel === 'icon') assert.equal(await link.getAttribute('type'), 'image/png');
        assert.deepEqual(await link.evaluate(async ({ href }) => {
          const icon = new Image();
          icon.src = href;
          await icon.decode();
          return [icon.naturalWidth, icon.naturalHeight];
        }), [size, size]);
      }
      await page.keyboard.press('t');
      assert.equal(await meta('theme-color'), authToken ? '#F4F1EA' : '#121211');
      if (!authToken) {
        await page.reload();
        assert.equal(await meta('theme-color'), '#121211', 'bootstrap restores the saved TV theme');
      }
    }));
}));

test('Chromium renders the rich fleet fixture across every wallboard and web breakpoint', {
  skip: !playwrightModule, timeout: 100_000,
}, (t) => withHub({ rich: true }, ({ base, request, updateInventory }) => withChromium(async (browser) => {
  const screenshots = await mkdtemp(join(tmpdir(), 'fleet-v95-png-'));
  try {
    for (const viewport of viewports) {
      const [width, height, tv] = viewport;
      await t.test(`${width}x${height}${tv ? ' TV' : ''}`, () => withPage(browser, viewport, async (page) => {
        const screenshot = (surface) => page.screenshot({ path: join(screenshots, `${width}x${height}-${surface}.png`), scale: 'css' });
        await page.clock.install();
        await openDashboard(page, base, tv);
        await page.locator('[data-counter="unread_count"]').filter({ hasText: /^3$/ }).waitFor();
        // The shared hub may replay its last SSE publication before flushing the restored fixture.
        await page.locator('.agent-row').filter({ hasText: 'buildbox-0:main' }).waitFor({ state: 'attached' });
        const snapshot = await (await request('/api/snapshot')).json();
        assert.ok(snapshot.hosts.length >= 2 && snapshot.hosts.every((host) => host.history.length === 60 && host.history.some(Boolean)));
        const activePanels = snapshot.panels.filter((panel) => panel.display_state !== 'idle');
        const idlePanels = snapshot.panels.filter((panel) => panel.display_state === 'idle');
        assert.equal(activePanels.length, 6);
        const working = page.locator('#fleet-counts [data-counter="working"]');
        assert.notEqual(snapshot.display_summary.working, snapshot.summary.working, 'fixture distinguishes working from sub-wait');
        assert.equal(Number(await working.getAttribute('data-count')), snapshot.display_summary.working);
        assert.equal(new Set(activePanels.map((panel) => panel.meta?.persona)).size, 6);
        assert.equal(idlePanels.length, 12);
        assert.ok(new Set(idlePanels.map((panel) => panel.meta?.persona)).size > 1);
        if (tv) {
          assert.equal(await page.locator('#group').inputValue(), 'persona');
          const rows = await page.locator('.agent-row').count();
          if (width === 1440 && height === 850) assert.equal(rows, 10, 'compact TV roster rows on Page 1');
          else assert.ok(rows >= 12, `${width}×${height}: ${rows} rows on Page 1`);
          assert.deepEqual(await page.locator('#wall').evaluate((wall) => {
            const css = getComputedStyle(wall);
            return [css.paddingTop, css.paddingLeft, wall.classList.contains('tv-active'),
              ...[...wall.querySelectorAll('#tv-chips button:not(#chip-setup), #pause')].map((button) =>
                getComputedStyle(button).borderTopColor)];
          }), [...(width === 3840 ? ['48px', '56px'] : width === 1920 ? ['24px', '28px'] : ['10px', '14px']),
            false, ...Array(4).fill('rgba(0, 0, 0, 0)')]);
          const groups = await page.locator('#roster .group-divider').allTextContents();
          assert.equal(groups.length, 7);
          assert.equal(groups[6], 'Idle · 12');
          assert.equal(await page.locator('#pagination').isVisible(), true);
          assert.equal(await page.locator('#page').textContent(), `Page 1/2 · +${snapshot.panels.length - rows} more`);
        }
        assert.ok(snapshot.events.length >= 10 && snapshot.cito.actors.length >= 8);
        if (width < 1024) {
          if (width < 744) await page.locator('.agent-row[data-state="blocked"] .row-vitals .unread').waitFor();
          await screenshot('stage');
          await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
          await assertLayout(page, viewport, 'stage');
          if (width < 744) await screenshot('stage-hosts');
          await page.evaluate(() => window.scrollTo(0, 0));
        }
        await assertRoster(page, tv);
        if ([1280, 1440, 1920].includes(width)) {
          await assertWorkbenchHeading(page,
            ['2 service:main', 'λ eng · Serpens II', 'workstation · Build room', 'Build model • high']);
        }
        assert.equal(await page.locator('.subagents tbody tr').count(), tv && height < 1440 ? 1 : 3);
        assert.match(await page.locator('.subagents tbody').innerText(), /build · Thinking/);
        if (!tv || height >= 1400 || await page.locator('.task-intent').count()) {
          assert.equal(await page.locator('.intent-tag').textContent(), 'release-check');
          assert.doesNotMatch(await page.locator('.intent-text').textContent(), /\/home\/alice|playbook/);
          const cjk = page.locator('.intent-text strong').filter({ hasText: '发布' });
          assert.equal(await cjk.textContent(), '发布 service.mjs');
          assert.equal(await cjk.locator('code.md-code').textContent(), 'service.mjs');
        }
        assert.match(await page.locator('#detail').innerText(), /Build notes/);
        assert.match(await page.locator('.tool-time').last().innerText(), /^(?:85|314)ms$/);
        await assertVoice(page.locator('.tool-name'), true);
        if (tv || width >= 1024) await assertCito(page, false);
        if (!tv && width < 1024) await page.locator('.subagents tbody tr').first().scrollIntoViewIfNeeded();
        await assertLayout(page, viewport, 'inspect');
        assert.ok(await page.locator('#pulse .seismograph').evaluate((canvas) =>
          canvas.getContext('2d').getImageData(0, 0, canvas.width, 16).data.some(Boolean)));
        await screenshot('inspect');
        if (!tv && width === 1280) {
          await page.setViewportSize({ width: 1440, height: 850 });
            await page.waitForFunction(() => {
            const svg = document.querySelector('#cito svg.topology');
            return svg && Math.abs(svg.viewBox.baseVal.width - document.querySelector('#cito').clientWidth) <= 1;
          });
          await assertLayout(page, [1440, 850, ...viewport.slice(2)], 'inspect');
          await page.setViewportSize({ width, height });
        }
        if (!tv && [1133, 1210, 1280].includes(width)) {
          await scrollToPulseEnd(page, viewport);
          await screenshot('pulse-bottom');
          await page.locator('#workbench').evaluate((port) => { port.scrollTop = 0; });
        }
        if (tv || width <= 1240) {
          await assertInspectPath(page, denseCwd);
          try {
            for (const panelCwd of width === 1440 ? [...longCwd, compactTvCwd] : longCwd) {
              await updateInventory({ panelCwd });
              await assertInspectPath(page, panelCwd);
              if (tv) await assertLayout(page, viewport, 'inspect');
              await page.locator('#detail .git-cwd').scrollIntoViewIfNeeded();
              await screenshot(`inspect-cwd-${panelCwd.split('/').pop().length}`);
            }
          } finally { await updateInventory({ panelCwd: denseCwd }); }
          await assertInspectPath(page, denseCwd);
        }
        if (width < 2560) {
          try {
            const compactTV = tv && width === 1440 && height === 850;
            const compactDesktop = !tv && width === 1280 && height === 800;
            const compactHeading = compactTV || compactDesktop;
            const model = compactHeading ? 'Build model extended' : 'Build model · extended context and reasoning';
            const sessionLabel = compactTV ? 'Release notes' : compactDesktop ? 'Release room' : 'Build room';
            const panelCwd = compactTV ? compactTvCwd : '/home/alice/project-alpha';
            const repo = compactTV ? 'fleet-dashboard:main' : 'project-alpha:main';
            const role = compactTV ? 'λ eng · Ophidia' : 'λ eng · Pythia';
            const alternateRoles = compactTV ? ['λ eng · Serpens', '◈ orch · Leonidas II'] : [];
            const heading = page.locator('.wb-head h3').filter({ hasText: repo });
            const names = compactTV ? ['Build room', sessionLabel] : [sessionLabel];
            const models = compactHeading ? ['Build model', model] : [model];
            for (const name of names) {
              const host = `workstation · ${name}`;
              for (const label of models) {
                await updateInventory({ panelCwd, model: label, sessionLabel: name });
                const telemetry = `${label} • high`;
                await page.waitForFunction(({ repo, host, telemetry }) => {
                  const head = document.querySelector('.wb-head');
                  return head?.querySelector('h3').textContent === repo &&
                    head.querySelector('.host-col').textContent === host && head.querySelector('.wb-model').textContent === telemetry;
                }, { repo: `2 ${repo}`, host, telemetry });
                await heading.scrollIntoViewIfNeeded();
                if (compactHeading) {
                  await assertWorkbenchHeading(page, [`2 ${repo}`, role, host, telemetry],
                    { allowModelEllipsis: label === model, alternateRoles });
                }
              }
            }
            if (compactHeading) {
              const budgets = await page.locator('.wb-head').evaluate((head) => {
                const budget = (node) => ({ width: node.querySelector('.wb-model').getBoundingClientRect().width,
                  headWidth: node.getBoundingClientRect().width });
                // Also exhaust all three intrinsic track caps to exercise the guaranteed floor.
                const saturated = head.cloneNode(true);
                for (const field of [...saturated.children].slice(0, 3)) field.textContent = field.textContent.repeat(4);
                head.after(saturated);
                try { return [budget(head), budget(saturated)]; }
                finally { saturated.remove(); }
              });
              for (const [i, { width, headWidth }] of budgets.entries()) {
                assert.ok(width >= headWidth * 0.1,
                  `${i ? 'Saturated' : 'Extended'} model track ${width}px below 10% of ${headWidth}px`);
              }
            }
            assert.ok(await heading.evaluate((node) => node.scrollWidth <= node.clientWidth), 'focused repo clipped');
            const host = page.locator('.wb-anchor > .host-col');
            assert.ok(await host.evaluate((node, wraps) => {
              const range = document.createRange();
              range.setStart(node.firstChild, 0);
              range.setEnd(node.firstChild, 'workstation'.length);
              const cell = node.getBoundingClientRect();
              const name = range.getBoundingClientRect();
              return getComputedStyle(node).textAlign === 'right' && name.left >= cell.left &&
                name.right <= cell.right && (!wraps || node.scrollWidth <= node.clientWidth);
            }, width < 1280), 'focused host is clipped or not right aligned');
            await screenshot('repo');
          } finally { await updateInventory({ panelCwd: denseCwd }); }
          await page.locator('.wb-head h3').filter({ hasText: 'service:main' }).waitFor();
        }
        if (tv) {
          assert.equal(await page.locator('#focus-mode').innerText(), 'Needs attention');
          assert.equal(await page.locator('.dag li').count(), 0);
          await assertDim(page, screenshot);
          if (width === 3840) {
            await page.evaluate(() => localStorage.setItem('fleet.tv.theme', 'light'));
            await page.goto(classicUrl(base, '?mode=tv&theme=dark'));
            await page.locator('#connection').filter({ hasText: /^Live$/ }).waitFor();
            await assertTheme(page, 'rgb(18, 18, 17)', 4.94);
            assert.equal(await page.evaluate(() => localStorage.getItem('fleet.tv.theme')), 'light');
            await screenshot('dark');
            await assertDim(page, screenshot, true);
          }
        } else {
          await tab(page, 'Plan').click();
          assert.equal(await page.locator('.dag li').count(), 5);
          await assertVoice(page.locator('.step-agent'), false);
          await page.getByRole('button', { name: 'Show locked (1)' }).click();
          assert.match(await page.locator('.dag li').filter({ hasText: 'Publish build' }).innerText(), /Locked.*Publish build.*v2\.2/s);
          assert.match(await page.locator('.pulse [data-selected="true"]').first().innerText(), /service joined/);
          if (width >= 1024) await page.locator('.cito-expand').click();
          else await tab(page, 'Cito').click();
          await assertCito(page, true);
          assert.equal(await page.locator('#workbench.view-cito > #cito').isVisible(), true);
          assert.equal(await page.locator('#cito .signal-feed').count(), 0);
          if (width < 1024) await assertLayout(page, viewport, 'cito');
          else assert.equal(await page.locator('#cito').evaluate((dock) => getComputedStyle(dock).overflowY !== 'auto' &&
            getComputedStyle(dock.parentElement).overflowY === 'auto'), true);
          await screenshot('cito');
          if (width === 1133) await page.getByRole('button', { name: '+1 hosts →' }).click();
          else await tab(page, 'Hosts').click();
          assert.equal(await page.locator('.right.view-hosts .host canvas:not(.sparkline)').count(), 3);
          assert.equal(await page.locator('#cito').isVisible(), false);
          const workstation = page.locator('#hosts .host').filter({ has: page.getByRole('heading', { name: 'workstation', exact: true }) });
          assert.match(await workstation.innerText(), /CPU 87%.*RAM 75%/s);
          assert.deepEqual(await workstation.locator('canvas').evaluate((canvas) => {
            const colors = ['--cpu', '--ram'].map((token) => getComputedStyle(canvas).getPropertyValue(token).trim().slice(1)
              .match(/../g).map((hex) => parseInt(hex, 16)));
            const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
            const seen = new Set();
            for (let i = 0; i < data.length; i += 4) {
              if (data[i + 3] === 255) colors.forEach(([r, g, b], index) => {
                if (data[i] === r && data[i + 1] === g && data[i + 2] === b) seen.add(index);
              });
            }
            return colors.map((_color, index) => seen.has(index));
          }), [true, true]);
          if (width < 1024) await tab(page, 'Stage').click();
        }
        // Exercise the same filter/group transition in every paint geometry.
        try {
          await updateInventory({ mission: true });
          if (tv) {
            for (let i = 0; i < 4; i++) await page.locator('#chip-group').click();
          } else await page.locator('#group').selectOption('mission');
          const ribbon = page.locator('.mission-ribbon').filter({ has: page.locator('.divider-label', { hasText: /^service$/ }) })
            .filter({ hasText: /2 active · 1 standby/i });
          if (tv) {
            await page.locator('#chip-filter').click(); // Active moves the mission ahead of the idle-only groups.
            const active = page.locator('.mission-ribbon').filter({ has: page.locator('.divider-label', { hasText: /^service$/ }) })
              .filter({ hasText: /2 active · 0 standby/i });
            await active.waitFor();
            assert.match(await active.locator('.row-progress').textContent(), /v2 · 1\/7 · \+3p/);
            await page.locator('.agent-row').filter({ has: page.locator('.role-col', { hasText: /◈ orch/ }) }).click();
            assert.equal(await page.locator('.forward-horizon').textContent(), '○ v3 · 0/3 → ○ v4 · 0/6 · +1 ahead');
            assert.equal(await page.locator('.prior-phases').textContent(), '75 phases complete');
            assert.doesNotMatch(await page.locator('.forward-horizon').textContent(), /omitted/);
            await page.keyboard.press('Escape');
          } else {
            await ribbon.waitFor();
            assert.equal(await ribbon.locator('.mission-context').textContent(), '…/full-fleet-monitoring-v5');
            assert.match(await ribbon.locator('.row-progress').textContent(), /v2 · 1\/7 · \+3p/);
            assert.equal(await ribbon.evaluate((node) => node.clientHeight), await ribbon.evaluate((node) => parseFloat(getComputedStyle(node).getPropertyValue('--divider-height'))));
            if (width < 744) {
              for (const boundary of [390, 429, 430]) {
                await page.setViewportSize({ width: boundary, height: 844 });
                const progress = await ribbon.locator('.row-progress').evaluate((node) => {
                  const { top, bottom, left, right } = node.parentElement.getBoundingClientRect();
                  const range = document.createRange();
                  range.selectNodeContents(node.lastElementChild);
                  const lines = [...range.getClientRects()];
                  const { whiteSpace, flexShrink } = getComputedStyle(node);
                  return { whiteSpace, flexShrink, lines: lines.length, fits: lines.every((ink) =>
                    ink.top >= top && ink.bottom <= bottom && ink.left >= left && ink.right <= right),
                  meterVisible: getComputedStyle(node.querySelector('.meter')).display !== 'none' };
                });
                assert.deepEqual(progress, { whiteSpace: 'nowrap', flexShrink: '0', lines: 1, fits: true, meterVisible: boundary >= 430 });
              }
              await page.setViewportSize({ width, height });
              const toggle = page.getByRole('button', { name: 'Show Standby Hangar · 1', exact: true });
              await toggle.waitFor();
              const box = await toggle.boundingBox();
              assert.ok(box.width >= 44 && box.height >= 44);
              await toggle.focus();
              await page.keyboard.press('Enter');
              const hide = page.getByRole('button', { name: 'Hide Standby Hangar · 1', exact: true });
              await hide.and(page.locator(':focus[aria-expanded="true"]')).waitFor();
              await page.setViewportSize({ width: 744, height });
              await page.locator('#standby-hangar .standby-row:focus').waitFor();
              await page.setViewportSize({ width, height });
              await page.locator('#standby-hangar .standby-row:focus').waitFor();
              assert.equal(await hide.getAttribute('aria-expanded'), 'true');
            }
            assert.equal(await page.locator('.standby-hangar .standby-row:visible').count(), 1, 'raw done grace is not standby time');
            assert.match(await page.locator('.standby-row').getAttribute('title'), /Idle 16m/);
            await page.locator('#filter').selectOption('working');
            assert.equal(await page.locator('.mission-ribbon').count(), 0, 'filtered-out rows cannot contribute to missions');
            assert.equal(await page.locator('.standby-hangar').count(), 0);
          }
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth === document.documentElement.clientWidth));
        } finally {
          await updateInventory();
          // Keep the final watchdog checks on the baseline roster.
          await page.locator('#group').evaluate((node) => { node.value = 'persona'; node.dispatchEvent(new Event('change')); });
          await page.locator('#filter').evaluate((node) => { node.value = 'all'; node.dispatchEvent(new Event('change')); });
          await page.locator('.agent-row').filter({ hasText: 'buildbox-0:main' }).waitFor({ state: 'attached' });
        }
        // Keep the real stream open; its comment heartbeats cannot prevent the watchdog.
        await page.clock.fastForward(36_000);
        await page.locator('#connection').filter({ hasText: /^Offline · reconnecting…$/ }).waitFor();
        const geometry = await page.locator('.masthead').evaluate((header) => {
          const rect = (el) => el.getBoundingClientRect();
          const inside = (el, container) => rect(el).left >= rect(container).left - 1 && rect(el).right <= rect(container).right + 1;
          const status = header.querySelector('#connection');
          const counts = header.querySelector('#fleet-counts');
          const row = [...document.querySelectorAll('#host-strip .host-row')].find((row) => row.querySelector('.host-name').title === 'workstation');
          const readings = row.querySelector('.host-readings');
          return { status: inside(status, header) && status.scrollWidth <= status.clientWidth,
            clipped: [...counts.children].filter((el) => !el.hidden && !inside(el, counts)).map((el) => el.title),
            host: [...readings.children].slice(2).map((el) => [el.textContent, inside(el, readings) && inside(el, row) && el.scrollWidth <= el.clientWidth]) };
        });
        assert.deepEqual(geometry, { status: true, clipped: [], host: [['L13.1', true], ['sw3.6G', true], ['critical', true], ['STALE', true]] });
      }));
    }
    await t.test('late sprite payload repaints all four surfaces without remounting the actor or losing a Standby pin', () =>
      withPage(browser, viewports[0], async (page) => {
        const sprites = deferred();
        try {
          await page.route('**/api/sprites', async (route) => { await sprites.promise; await route.continue(); });
          await openDashboard(page, base, true);
          await updateInventory({ mission: true });
          // Filter before pagination so the shelf and blocked Engineer are both on screen.
          await page.locator('#chip-host').click();
          assert.equal(await page.locator('#host-filter').inputValue(), 'host:workstation');
          const standby = page.locator('.standby-row');
          await standby.waitFor();
          const active = page.locator('.agent-row[data-state="blocked"] .character-sprite');
          const resting = standby.locator('.character-sprite');
          const actor = page.locator('#cito .cito-actor').filter({ has: page.locator('title', { hasText: /^λ Serpens\b.* · service$/ }) });
          await actor.waitFor();
          const handle = await actor.elementHandle();
          assert.equal(await actor.locator('image').count(), 0);
          assert.equal(await page.locator('.subagents .child-sprite').count(), 0);
          assert.equal(await active.evaluate((node) => node.nextElementSibling.hidden), false);
          assert.equal(await resting.evaluate((node) => node.nextElementSibling.hidden), false);
          sprites.resolve();
          await actor.locator('image').waitFor({ state: 'attached' });
          const icon = await actor.locator('image').evaluate(async (node) => {
            const { bakeSprites } = await import('/canvas-widgets.mjs');
            const frames = bakeSprites(await (await fetch('/api/sprites')).json());
            return [node.getAttribute('href'), frames.get('engineer').get('blocked')[0].toDataURL()];
          });
          assert.equal(icon[0], icon[1], 'the joined actor uses the blocked pose rather than the working fallback');
          await page.locator('.subagents .child-sprite').first().waitFor();
          assert.equal(await actor.evaluate((node, original) => node === original, handle), true);
          for (const canvas of [active, resting]) assert.ok(await canvas.evaluate((node) =>
            node.getContext('2d').getImageData(0, 0, node.width, node.height).data.some(Boolean)));
          // Compare the shelf pixels with the endpoint’s native sleep pose, not just non-blank output.
          assert.equal(await resting.evaluate(async (node) => {
            const { bakeSprites } = await import('/canvas-widgets.mjs');
            const baked = bakeSprites(await (await fetch('/api/sprites')).json());
            const expected = document.createElement('canvas');
            expected.width = expected.height = node.width;
            const ctx = expected.getContext('2d');
            ctx.imageSmoothingEnabled = false;
            ctx.drawImage(baked.get('engineer').get('sleep')[0], 0, 0, expected.width, expected.height);
            return expected.toDataURL() === node.toDataURL();
          }), true);
          const saved = await standby.elementHandle();
          const before = await standby.evaluate((node) => [...node.closest('#roster').querySelectorAll('button')].indexOf(node));
          await page.locator('#roster button').nth(before - 1).focus();
          await page.keyboard.press('ArrowDown');
          assert.equal(await saved.evaluate((node) => node === document.activeElement && node.getAttribute('aria-pressed') === 'true' &&
            node.parentElement.id === 'standby-hangar'), true);
          assert.equal(await page.locator('#focus-mode').textContent(), 'Pinned');
          await updateInventory(); // The same key moves to recent idle; no pin steal on publication.
          await page.waitForFunction((node) => node.isConnected && /Idle 2m/.test(node.title), saved);
          assert.ok(await saved.evaluate((node) => node.getAttribute('aria-pressed') === 'true' && node === document.activeElement));
        } finally {
          sprites.resolve();
          await page.unrouteAll({ behavior: 'ignoreErrors' });
          await updateInventory();
        }
      }));
    await t.test('TV paging, pinned non-stealing alert, and summary-only subagents', () =>
      withPage(browser, viewports[1], async (page) => {
        await openDashboard(page, base, true);
        assert.match(await page.locator('#page').innerText(), /^Page 1\/2/);
        const key = (key) => key.startsWith('Channel') ? page.locator('body').dispatchEvent('keydown', {
          key, keyCode: key === 'ChannelUp' ? 427 : 428, bubbles: true, cancelable: true,
        }) : page.keyboard.press(key);
        await key('ArrowDown');
        await page.locator('.agent-row[data-state="blocked"]:focus').waitFor();
        const firstPage = await page.locator('.agent-row').count();
        assert.equal(await page.locator('#next, #previous').evaluateAll((buttons) =>
          buttons.every((button) => getComputedStyle(button).display === 'none')), true);
        await key('ChannelDown');
        assert.equal(await page.locator('#page').textContent(), 'Page 2/2 · +0 more');
        assert.deepEqual(await page.locator('.group-divider').allTextContents(), ['Idle · 12']);
        assert.equal(await page.locator('.agent-row[data-idle="true"]').count(), 18 - firstPage);
        assert.equal(await page.locator('.agent-row[data-idle="false"]').count(), 0);
        assert.equal(await page.locator('.agent-row').first().evaluate((node) => node === document.activeElement), true);
        await key('ChannelDown');
        assert.match(await page.locator('#page').textContent(), /^Page 2\/2/);
        await key('ArrowUp');
        assert.match(await page.locator('#page').textContent(), /^Page 1\/2/);
        assert.equal(await page.locator('.agent-row').last().evaluate((node) => node === document.activeElement), true);
        await key('ArrowDown');
        assert.match(await page.locator('#page').textContent(), /^Page 2\/2/);
        await key('ChannelUp');
        await key('ChannelUp');
        assert.match(await page.locator('#page').textContent(), /^Page 1\/2/);
        assert.equal(await page.locator('.agent-row').first().evaluate((node) => node === document.activeElement), true);
        await key('ArrowUp');
        await page.locator('#chip-group:focus').waitFor();
        for (const [group, activeDividers] of [['urgency', 4], ['session', 2], ['host', 2]]) {
          await key('Enter');
          assert.equal(await page.locator('#group').inputValue(), group);
          assert.equal(await page.locator('#chip-group').getAttribute('data-active'), 'true');
          const headings = await page.locator('.group-divider').allTextContents();
          assert.equal(headings.length, activeDividers + 1, group);
          assert.equal(headings[activeDividers], 'Idle · 12', group);
        }
        await key('Enter');
        assert.equal(await page.locator('#chip-group').textContent(), 'Group: Mission / Repo');
        await key('Enter');
        assert.equal(await page.locator('#chip-group').textContent(), 'Group: Persona');
        assert.equal(await page.locator('#chip-group').getAttribute('data-active'), 'false');
        await key('ArrowRight');
        await page.locator('#chip-filter:focus').waitFor();
        for (const label of ['Active', 'Urgent', 'Working', 'All']) {
          await key('Enter');
          assert.equal(await page.locator('#chip-filter').textContent(), `Show: ${label}`);
          assert.equal(await page.locator('#chip-filter').getAttribute('data-active'), String(label !== 'All'));
        }
        await key('ArrowRight');
        await page.locator('#chip-host:focus').waitFor();
        await key('Enter');
        await key('Enter');
        assert.equal(await page.locator('#chip-host').textContent(), 'Host: runner');
        assert.deepEqual(await page.locator('.group-divider').allTextContents().then((headings) => headings.slice(-1)), ['Idle · 4']);
        assert.equal(await page.locator('#page').textContent(), 'Page 1/1 · +0 more');
        await key('Enter');
        await key('Enter');
        assert.equal(await page.locator('#chip-host').textContent(), 'Host: All');
        await key('ArrowDown');
        await page.locator('.agent-row:focus[aria-pressed="true"]').waitFor();
        await key('Backspace');
        assert.equal(await page.locator('#focus-mode').innerText(), 'Needs attention');
        await key('ArrowRight'); // Total wake chooses the visible spotlight, not the first persona group.
        await page.locator('.agent-row[data-state="blocked"]:focus').waitFor();
        await updateInventory({ backgroundUrgent: true, summaryOnly: true });
        await page.locator('#urgent').getByText('1 other panel needs attention').waitFor();
        await page.locator('.subagents tbody').getByText('3 active subagent runs in flight').waitFor();
        assert.match(await page.locator('#detail .wb-head h3').innerText(), /service:main/);
        assert.equal(await page.locator('#focus-mode').innerText(), 'Pinned');
        await assertInspectPath(page, denseCwd, { pinned: true });
        try {
          for (const panelCwd of longCwd) {
            await updateInventory({ backgroundUrgent: true, summaryOnly: true, panelCwd });
            await assertInspectPath(page, panelCwd, { pinned: true });
            assert.equal(await page.locator('#focus-mode').innerText(), 'Pinned');
          }
        } finally { await updateInventory({ backgroundUrgent: true, summaryOnly: true }); }
        await assertInspectPath(page, denseCwd, { pinned: true });
        await page.locator('#workbench').evaluate((node) => { node.scrollTop = 0; });
        await key('Enter');
        assert.equal(await page.locator('#pause').textContent(), 'Resume');
        await key('ArrowRight');
        await page.locator('#workbench:focus[data-overflow-top="false"][data-overflow-bottom="true"]').waitFor();
        assert.deepEqual(await page.locator('#workbench').evaluate((node) => [node.tabIndex, getComputedStyle(node).outlineWidth]), [-1, '3px']);
        await key('ArrowDown');
        await page.locator('#workbench[data-overflow-top="true"]').waitFor();
        const port = page.locator('#workbench');
        assert.equal(await port.evaluate((node) => node.scrollTop), 120);
        for (let i = 0; i < 20; i++) await key('ArrowDown');
        await page.locator('#workbench[data-overflow-top="true"][data-overflow-bottom="false"]').waitFor();
        assert.equal(await port.evaluate((node) => node.scrollTop), await port.evaluate((node) => node.scrollHeight - node.clientHeight));
        await key('ArrowUp');
        await page.locator('#workbench[data-overflow-bottom="true"]').waitFor();
        await key('ArrowLeft');
        await page.locator('.agent-row:focus[aria-pressed="true"]').waitFor();
        await key('ArrowRight');
        await key('Escape');
        assert.equal(await page.locator('#urgent').isVisible(), true);
        assert.equal(await page.locator('#pause').getAttribute('aria-pressed'), 'true');
        await key('Backspace');
        assert.equal(await page.locator('#urgent').isVisible(), false);
        assert.equal(await page.locator('#pause').getAttribute('aria-pressed'), 'false');
        assert.equal(await page.locator('.wall.tv-active, .wall :focus').count(), 0);
        await page.setViewportSize({ width: 1440, height: 850 });
        await page.waitForFunction(() => document.querySelector('.agent-row canvas')?.width === 40);
        await page.setViewportSize({ width: 1279, height: 850 });
        await page.waitForFunction(() => {
          const head = document.querySelector('.wb-head');
          return head && getComputedStyle(head).gridTemplateAreas === '"repo host" "role model"';
        });
      }));
    await t.test('TV masthead icons fill their em box at 1080p and 4K', () =>
      withPage(browser, viewports[1], async (page) => {
        await openDashboard(page, base, true);
        const icon = page.locator('#fleet-counts [data-counter="working"] .ico svg');
        const size = () => icon.evaluate((svg) => {
          const { width, height } = svg.getBoundingClientRect();
          const parent = svg.parentElement.getBoundingClientRect();
          return { width, height, wrapper: [parent.width, parent.height], viewBox: svg.getAttribute('viewBox') };
        });
        const fullHD = await size();
        await page.setViewportSize({ width: 3840, height: 2160 });
        const ultraHD = await size();
        for (const { width, height, wrapper, viewBox } of [fullHD, ultraHD]) {
          assert.deepEqual([width, height], wrapper);
          assert.equal(viewBox, '0 0 16 16');
        }
        assert.ok(ultraHD.width >= 24 && ultraHD.width > fullHD.width);
        assert.ok(ultraHD.height >= 24 && ultraHD.height > fullHD.height);
      }));
    for (const viewport of viewports.filter(([, , tv]) => tv)) {
      await t.test(`TV orbiter stays inside ${viewport[0]}x${viewport[1]}`, () => withPage(browser, viewport, async (page) => {
        const time = Date.now();
        await page.clock.install({ time });
        await page.clock.pauseAt(time + 1_000);
        await openDashboard(page, base, true);
        const pause = page.locator('#pause');
        await pause.focus();
        for (const [elapsed, shift] of [[0, [0, 0]], [180_100, [2, -2]], [180_000, [-2, 2]]]) {
          if (elapsed) await page.clock.fastForward(elapsed);
          const actual = await page.locator('#wall').evaluate((wall) => {
            const root = document.documentElement;
            const transform = new DOMMatrix(getComputedStyle(wall).transform);
            return [root.scrollWidth <= root.clientWidth, root.scrollHeight <= root.clientHeight, transform.e, transform.f];
          });
          assert.deepEqual(actual, [true, true, ...shift]);
          assert.ok(await pause.evaluate((button) => {
            const style = getComputedStyle(button);
            const rect = button.getBoundingClientRect();
            const ink = parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth);
            const mat = parseFloat(getComputedStyle(document.body, '::before').borderTopWidth);
            return style.outlineWidth === '3px' && rect.top - ink >= mat && rect.right + ink <= innerWidth - mat;
          }), 'orbiter shift must leave the complete focus outline inside the mat');
        }
      }));
    }
    await t.test('compact split-screen Cito remeasures fallback routes when the dock reopens', () =>
      withPage(browser, [1133, 610, ...viewports[5].slice(2)], async (page) => {
        await openDashboard(page, base, false);
        const svg = page.locator('#cito svg.topology');
        const cito = page.locator('#cito');
        for (const height of [610, 744, 610, 744, 610]) {
          await page.setViewportSize({ width: 1133, height });
          await page.locator(height === 610 ? '#cito.collapsed' : '#cito:not(.collapsed)').waitFor();
          if (height === 744) await cito.locator('.cito-route-list, .cito-constellation').waitFor({ state: 'visible' });
          else {
            assert.ok((await cito.boundingBox()).height >= 44);
            const hit = await cito.locator('.cito-expand').boundingBox();
            assert.ok(hit.width >= 44 && hit.height >= 44);
          }
        }
        await page.locator('.agent-row[data-state="blocked"]').filter({ hasText: '2 service:main' }).click();
        await page.locator('.cito-expand').click();
        await assertCito(page, true);
        assert.equal(await page.locator('#cito.collapsed').count(), 0);
        assert.equal(await svg.count(), 0);
        await page.setViewportSize({ width: 1210, height: 610 });
        await cito.locator('.cito-route-list').waitFor({ state: 'visible' });
        assert.ok(await cito.evaluate((dock) => dock.scrollWidth <= dock.clientWidth));
      }));
    await t.test('portrait filters and the selected legacy panel survive an SSE inventory update', () =>
      withPage(browser, viewports[8], async (page) => {
        await openDashboard(page, base, false);
        await page.locator('#host-filter').selectOption({ label: 'workstation' });
        assert.deepEqual(await page.locator('#host-filter option').allTextContents(), ['All hosts', 'workstation', 'runner', 'archive-node']);
        await page.locator('.agent-row').filter({ hasText: 'Legacy workspace' }).click();
        assert.deepEqual(await page.locator('#detail .tool-trail li').allTextContents(), ['lint (error)', 'test (error)']);
        await tab(page, 'Plan').click();
        assert.match(await page.locator('#plan').innerText(), /v1: Delivery · active · 2\/3 steps/);
        await updateInventory({ legacyName: 'Legacy release' });
        await page.locator('#plan').getByText(/v3: Release · active · 0\/1 steps/).waitFor();
        await page.locator('#pause').click();
        assert.equal(await page.locator('#connection').innerText(), 'Paused');
        await page.locator('#pause').click();
        await page.locator('#connection').filter({ hasText: /^Live$/ }).waitFor();
        assert.doesNotMatch(await page.locator('#plan').innerText(), /v1(?:: [^·]+)? · (active|done)/);
        await tab(page, 'Stage').click();
        assert.equal(await page.locator('#host-filter').inputValue(), 'host:workstation');
        assert.match(await page.locator('.agent-row[aria-pressed="true"] .repo-col').innerText(), /Legacy release/);
      }));
  } finally { await rm(screenshots, { recursive: true, force: true }); }
})));

async function assertFocusOutline(button) {
  const result = await button.evaluate((node) => {
    node.scrollIntoView({ block: 'center' });
    const box = node.getBoundingClientRect();
    const port = node.closest('#workbench').getBoundingClientRect();
    const { outlineWidth, outlineOffset } = getComputedStyle(node);
    const reach = parseFloat(outlineWidth) + parseFloat(outlineOffset);
    return { focus: document.activeElement === node, reach,
      gutters: [box.left - port.left, box.top - port.top, port.right - box.right, port.bottom - box.bottom] };
  });
  assert.ok(result.focus && result.reach === 5 && result.gutters.every((gutter) => gutter >= result.reach), JSON.stringify(result));
}

test('Chromium distills long Intent, reveals full Nunc heads and preserves clean vs unknown Git', {
  skip: !playwrightModule, timeout: 27_000,
}, (t) => withHub({ rich: true }, ({ base, request, updateInventory }) => withChromium(async (browser) => {
  const goal = `Review \`/home/alice/service/checklist.md\` before release. ${'Compare the signed receipt with the local build manifest. '.repeat(5).trim()}`;
  const intent = `Execute bounded artifact review following the gate-reviewer contract for: ${goal} 1. Expand the playbook.`;
  const head = '### **Release evidence** · Verify signed artifacts, record the rehearsal notes, and compare the checksum at each stage before the deployment proceeds.';
  const nuncSlots = Array.from({ length: 9 }, (_, i) => ({ id: `m${i + 1}`, head }));
  const options = { intent, blockedKind: 'auth', reason: 'Sign in to the **release registry** before retrying.', nuncSlots,
    panelGit: { dirty: 0, ins: 0, del: 0 } };
  await updateInventory(options);
  const lineCount = (text) => text.evaluate((node) => Math.round(node.clientHeight / parseFloat(getComputedStyle(node).lineHeight)));
  const shortTitle = 'Sign in to the release registry before retrying. · Waiting for input';
  const longReason = `${options.reason} ${'Confirm that the signed receipt covers every staged artifact before restarting the release process. '.repeat(4)}Record the final decision.`;
  const checkLongTicket = async (page, focusOutline, refresh) => {
    const ticket = page.locator('#workbench .action-ticket');
    const copy = ticket.locator('.action-ticket-copy');
    const toggle = ticket.getByRole('button', { name: 'More', exact: true });
    await toggle.waitFor();
    assert.ok(longReason.length > 300);
    assert.equal(await ticket.getAttribute('title'), `${longReason.replaceAll('**', '')} · Waiting for input`);
    assert.equal(await copy.locator('strong').nth(1).textContent(), 'release registry');
    assert.equal(await lineCount(copy), 2);
    await toggle.focus();
    if (focusOutline) await assertFocusOutline(toggle);
    else {
      const { width, height } = await toggle.boundingBox();
      assert.ok(width >= 44 && height >= 44);
    }
    await page.keyboard.press('Enter');
    const less = ticket.getByRole('button', { name: 'Less', exact: true }).and(page.locator(':focus[aria-expanded="true"]'));
    await less.waitFor();
    if (focusOutline) await assertFocusOutline(less);
    assert.ok(await lineCount(copy) > 2);
    assert.ok(await copy.evaluate((node) => node.scrollHeight <= node.clientHeight + 1));
    if (refresh) {
      await refresh('Expanded ticket receipt');
      await less.waitFor();
      assert.ok(await lineCount(copy) > 2);
    }
    await page.keyboard.press('Enter');
    assert.equal(await lineCount(copy), 2);
    if (refresh) {
      await refresh('Collapsed ticket receipt');
      await toggle.and(page.locator(':focus[aria-expanded="false"]')).waitFor();
      assert.equal(await lineCount(copy), 2);
    }
  };
  for (const viewport of [viewports[2], viewports[3], viewports[8]]) await withPage(browser, viewport, async (page) => {
    const [width, , tv] = viewport;
    await openDashboard(page, base, tv);
    const stage = page.locator('.agent-row').filter({ hasText: '2 service:main' });
    if (!tv) await stage.click();
    const text = page.locator('.intent-text');
    const checkIntent = async () => {
      await text.locator('.intent-tag').getByText('gate-reviewer').waitFor();
      assert.equal(await text.locator('code').textContent(), 'checklist.md');
      assert.doesNotMatch(await text.textContent(), /\/home\/alice|Expand the playbook/);
    };
    if (!tv) {
      await checkIntent();
      assert.equal(await lineCount(text), 2);
    } else if (await text.count()) assert.equal(await lineCount(text), 1);
    const ticket = page.locator('.action-ticket');
    await ticket.and(page.locator(`[title="${shortTitle}"]`)).waitFor();
    assert.equal(await ticket.locator('strong').first().innerText(), 'AUTH');
    assert.equal((await ticket.textContent()).startsWith('Auth Sign in to the release registry'), true);
    assert.equal(await ticket.getByRole('button').count(), 0, `${width}px: ${await ticket.innerText()}`);
    const memory = page.locator('#detail .nunc-memory');
    assert.equal(await memory.locator('li').count(), tv ? 2 : 8);
    assert.equal(await page.locator('.git-status').textContent(), '✓ clean');
    assert.equal(await page.locator('.git-status').evaluate((node) => getComputedStyle(node).color), 'rgb(29, 96, 64)');
    assert.ok(await page.locator('.cwd-tail').isVisible());
    assert.equal(await page.locator('.git-balance').count(), 0);
    if (tv) {
      await stage.click();
      await checkIntent();
      assert.ok(await lineCount(text) > 2);
    } else {
      const toggle = page.getByRole('button', { name: 'More', exact: true });
      await toggle.focus();
      if (width === 1280) await assertFocusOutline(toggle);
      await page.keyboard.press('Enter');
      const less = page.getByRole('button', { name: 'Less', exact: true }).and(page.locator(':focus[aria-expanded="true"]'));
      await less.waitFor();
      if (width === 1280) await assertFocusOutline(less);
      assert.ok(await lineCount(text) > 3);
      // New copy for the same panel must not reset the disclosure or steal focus.
      await updateInventory({ ...options, intent: intent.replace('before release.', 'before release and confirm the registry receipt.') });
      await text.getByText(/confirm the registry receipt/).waitFor();
      await page.getByRole('button', { name: 'Less', exact: true }).and(page.locator(':focus[aria-expanded="true"]')).waitFor();
      await page.keyboard.press('Enter');
      assert.equal(await lineCount(text), 2);
    }
    const received = (await (await request('/api/snapshot')).json()).panels.find((panel) => panel.panel_key === panelKey).nunc.slots;
    assert.equal(await memory.locator('.slot-head').count(), 8);
    assert.equal((await memory.locator('.slot-head').last().textContent()), received[7].head.replace(/^### \*\*Release evidence\*\*/, 'Release evidence'));
    assert.ok(await memory.locator('.slot-head').last().evaluate((node) =>
      node.clientHeight > parseFloat(getComputedStyle(node).lineHeight) && node.scrollHeight <= node.clientHeight + 1));
    if (width === 1280) {
      await updateInventory({ ...options, reason: longReason });
      await checkLongTicket(page, true, async (model) => {
        await updateInventory({ ...options, reason: `${longReason} ${model}.`, model });
        await page.locator('.wb-model').getByText(model).waitFor();
      });
      t.diagnostic('1280×800: More/Less focus outlines fit; expanded and collapsed state and focus survive SSE');
      await tab(page, 'Plan').click();
      await page.getByRole('button', { name: /^Show locked/ }).focus();
      await page.keyboard.press('Enter');
      await assertFocusOutline(page.getByRole('button', { name: /^Hide locked/ }));
      await updateInventory(options);
    }
  });
  const tabletOptions = { ...options, nuncSlots: nuncSlots.slice(0, 4), standbyAge: 7 * 3600, idleReminder: true };
  for (const viewport of [viewports[4], viewports[5], viewports[8]]) await withPage(browser, viewport, async (page) => {
    await updateInventory(tabletOptions);
    await openDashboard(page, base, false);
    if (viewport[0] >= 744) await page.locator('.agent-row').filter({ hasText: '2 service:main' }).first().click();
    const reminder = page.locator('.agent-row[data-idle="true"]').filter({ has: page.getByLabel('Reminders: 1') });
    await reminder.waitFor();
    assert.match(await reminder.locator('.idle-metrics').textContent(), /^\s*Idle 7h · CTX 15%$/);
    const fit = await reminder.evaluate((row) => {
      const [repo, metrics, cue] = [...row.querySelector('.idle-repo').children];
      const [r, m, c] = [repo, metrics, cue].map((node) => node.getBoundingClientRect());
      const right = row.querySelector('.idle-repo').getBoundingClientRect().right;
      return { repo: [repo.scrollWidth, repo.clientWidth], metrics: [metrics.scrollWidth, metrics.clientWidth],
        gap: [m.left - r.right, c.left - m.right, right - c.right], sameLine: r.top < m.bottom && r.bottom > m.top };
    });
    assert.ok(fit.repo[0] <= fit.repo[1] && fit.metrics[0] <= fit.metrics[1] && fit.gap.every((gap) => gap >= 0) && fit.sameLine,
      `${viewport[0]}px: idle reminder row clips or overlaps: ${JSON.stringify(fit)}`);
    if (viewport[0] < 744) return;
    const text = page.locator('.intent-text');
    await text.locator('.intent-tag').getByText('gate-reviewer').waitFor();
    const ticket = page.locator('.action-ticket');
    const copy = ticket.locator('.action-ticket-copy');
    for (const long of [false, true]) {
      if (long) {
        await updateInventory({ ...tabletOptions, reason: longReason });
        await ticket.getByRole('button', { name: 'More', exact: true }).waitFor();
        assert.equal(await lineCount(copy), 2);
      } else {
        await ticket.and(page.locator(`[title="${shortTitle}"]`)).waitFor();
        assert.ok(await lineCount(copy) <= 2);
        assert.ok(await ticket.locator('.action-ticket-toggle').evaluate((button) => button.hidden));
        assert.equal(await ticket.evaluate((node) => node.clientHeight), await copy.evaluate((node) => node.clientHeight));
      }
      assert.equal(await lineCount(text), viewport[1] <= 780 ? 1 : 2);
      assert.equal(await page.locator('#detail .nunc-memory li').count(), 4);
      assert.equal(await page.locator('.subagents tbody tr').count(), 3);
      const fold = await page.locator('#workbench').evaluate((port) => {
        const { top, bottom } = port.getBoundingClientRect();
        return { scrollTop: port.scrollTop, wholeRows: [...port.querySelectorAll('.subagents tbody tr')].filter((row) => {
          const box = row.getBoundingClientRect();
          return box.top >= top && box.bottom <= bottom;
        }).length };
      });
      assert.equal(fold.scrollTop, 0);
      assert.ok(fold.wholeRows > 0, `${viewport[0]}px: No whole subagent row in the unscrolled Workbench`);
      t.diagnostic(`${viewport[0]}×${viewport[1]} ${long ? 'long' : 'short'} AUTH: ${JSON.stringify(fold)}`);
    }
    await checkLongTicket(page, false);
  });
  await updateInventory({ ...options, panelAge: 1200, panelState: 'idle', panelGit: null, summaryOnly: true, panelSub: 0 });
  await withPage(browser, viewports[8], async (page) => {
    await openDashboard(page, base, false);
    const idle = page.locator('.agent-row[data-idle="true"]').filter({ hasText: '2 service:main' });
    await idle.locator('.idle-exception[aria-label="Unread: 1"]').waitFor();
    assert.equal(await idle.locator('.idle-exception').count(), 1, 'unread takes priority over reminders');
    assert.equal(await idle.evaluate((row) => row.closest('.standby-hangar') === null), true);
    await idle.click();
    assert.equal(await page.locator('.git-status').textContent(), '—');
    assert.ok(await page.locator('.cwd-tail').isVisible());
  });
})));

test('Chromium fits a blocked orchestrator and Pulse in the ambient TV viewport, then restores all previews on pin', {
  skip: !playwrightModule, timeout: 27_000,
}, () => withHub({ rich: true }, ({ base, updateInventory, request }) => withChromium(async (browser) => {
  const future = Array.from({ length: 5 }, (_, i) => ({
    id: `p${i + 1}-verify-the-staged-release-and-record-deployment-evidence`, status: 'pending', done: 0, total: 2,
  }));
  const intent = `${'Compare the signed release receipt with the local build manifest. '.repeat(6)}Record the final decision.`;
  const spotlightPlan = { ...densePlan, total_phases: 7,
    active: { ...densePlan.active, steps: densePlan.active.steps.map((step) => ({ ...step, name: step.name.split(' against ')[0] })) },
    pipeline: [{ id: active.id, status: active.status }, ...future] };
  assert.ok(Buffer.byteLength(JSON.stringify({ v: 1, ...spotlightPlan })) <= 1800, 'The fixture must fit a Rex status record');
  const standardFuture = [
    { id: 'v3-audit-release-bundle', status: 'pending', total: 12 },
    { id: 'v4-verify-staging-deployment', status: 'pending', total: 12 },
    { id: 'v5-publish-and-verify-release', status: 'pending', total: 10 },
  ];
  const verify = (viewport, dense) => withPage(browser, viewport, async (page) => {
    const screen = viewport.slice(0, 2).join('×');
    await openDashboard(page, base, true);
    await page.locator('.spotlight-plan h4').filter({ hasText: 'Delivery' }).waitFor().catch(async (error) => {
      throw new Error(`${screen}: ${await page.locator('#detail').innerText()}`, { cause: error });
    });
    assert.equal(await page.locator('.action-ticket strong').first().innerText(), 'AUTH');
    if (dense) await page.getByRole('heading', { name: 'Live subagents · 4' }).waitFor();
    const { panels, events } = await (await request('/api/snapshot')).json();
    const { plan, nunc, detail } = panels.find((candidate) => candidate.panel_key === panelKey);
    const port = page.locator('#workbench');
    const inspect = page.locator('#inspect');
    const pulseRows = inspect.locator('#pulse li');
    assert.ok(await pulseRows.count() > 0, screen);
    assert.equal(await inspect.locator('#pulse h4').textContent(), 'Fleet Pulse');
    const upcoming = dense ? future : standardFuture;
    assert.equal(detail.subagents.length, dense ? 4 : 3);
    assert.deepEqual(plan.pipeline.slice(1).map(({ id }) => id), upcoming.map(({ id }) => id));
    assert.ok(await inspect.locator('.subagents tbody tr:visible').count() >= 1, screen);
    const horizon = inspect.locator('.forward-horizon');
    const phaseCopies = upcoming.map(({ id, total }) => `○ ${id} · 0/${total}`);
    const shownPhases = await horizon.locator('span').count();
    assert.deepEqual(await horizon.locator('span').allTextContents(), phaseCopies.slice(0, shownPhases));
    assert.equal(await horizon.textContent(), phaseCopies.slice(0, shownPhases).join(' → ') +
      (shownPhases < upcoming.length ? `${shownPhases ? ' · ' : ''}+${upcoming.length - shownPhases} ahead` : ''));
    if (dense) assert.ok(shownPhases < upcoming.length, 'the compact TV budget must trim the horizon');
    const intentCopy = inspect.locator('.intent-text');
    if (await intentCopy.count()) {
      assert.equal(await intentCopy.evaluate((node) => getComputedStyle(node).webkitLineClamp), viewport[1] <= 920 ? '1' : '2');
    }
    const fit = await port.evaluate((node) => {
      const { top } = node.getBoundingClientRect();
      const bottom = top + node.clientHeight;
      const boxes = [...node.querySelectorAll('#detail h3,#detail h4,#detail li,#detail tr,#pulse,#pulse h4,#pulse li,.action-ticket,.forward-horizon')];
      const { overflowY, paddingTop, paddingRight, paddingBottom, paddingLeft,
        borderTopWidth, borderRightWidth, borderBottomWidth, borderLeftWidth } = getComputedStyle(node);
      return { overflow: node.scrollHeight - node.clientHeight, scrolling: overflowY,
        padding: [paddingTop, paddingRight, paddingBottom, paddingLeft],
        border: [borderTopWidth, borderRightWidth, borderBottomWidth, borderLeftWidth],
        widthDelta: node.getBoundingClientRect().width - node.parentElement.getBoundingClientRect().width,
        clipped: boxes.filter((el) => {
          const box = el.getBoundingClientRect();
          return box.top < top || box.bottom > bottom + 0.5;
        }).map((el) => el.textContent) };
    });
    assert.deepEqual(fit, { overflow: 0, scrolling: 'hidden', padding: Array(4).fill('0px'), border: Array(4).fill('0px'),
      widthDelta: 0, clipped: [] }, screen);
    const omissions = async (rows, total, badge) => {
      const hidden = total - await inspect.locator(rows).count();
      assert.deepEqual(await inspect.locator(badge).filter({ hasText: /^\+\d+ omitted$/ }).allTextContents(),
        hidden ? [`+${hidden} omitted`] : [], `${screen} ${rows}`);
    };
    await omissions('.dag li', plan.active.steps.filter((step) => !step.locked).length + plan.active.omitted_steps,
      '.spotlight-plan > .muted');
    await omissions('.nunc-memory li', nunc.count, '.nunc-memory > .muted');
    await omissions('.subagents tbody tr', detail.subagents.length, '.preview-heading:has-text("Live subagents") .muted');
    await omissions('.tool-trail li', detail.in_flight.length + detail.tools.length, '.trail .preview-heading .muted');
    await omissions('#pulse li', events.length, '#pulse .section-head > p:visible');
    const steps = inspect.locator('.dag .step-id');
    const trail = inspect.locator('.tool-trail');
    if (!dense) {
      assert.ok(await steps.count() >= 1, screen);
      assert.ok(await trail.count(), `${screen}: ${await inspect.innerText()}`);
      assert.equal(await trail.locator('.tool-status').first().textContent(), ' (running)');
    }
    if (viewport[0] === 3840) {
      const rows = page.locator('.standby-hangar .standby-row');
      await rows.first().waitFor();
      const captions = await rows.evaluateAll((buttons) => buttons.flatMap((row) => {
        const bounds = row.getBoundingClientRect();
        return [...row.querySelectorAll('.standby-copy > span')].map((caption) => {
          const range = document.createRange();
          range.selectNodeContents(caption);
          const rects = [...range.getClientRects()];
          return { text: caption.textContent, fits: rects.length === 1 && rects.every(({ top, bottom }) =>
            top > bounds.top && bottom < bounds.bottom) };
        });
      }));
      assert.ok(captions.some(({ text }) => text === 'Idle 7h') && captions.every(({ fits }) => fits), JSON.stringify(captions));
    }
    for (const key of ['Enter', 'Enter', 'ArrowRight']) await page.keyboard.press(key);
    await page.locator('.wall.pinned #workbench:focus').waitFor();
    assert.deepEqual(await horizon.locator('span').allTextContents(), phaseCopies);
    assert.doesNotMatch(await horizon.textContent(), /ahead/);
    if (dense) assert.ok(await intentCopy.evaluate((node) => {
      const range = document.createRange();
      const tail = node.lastChild;
      range.setStart(tail, tail.length - 'Record the final decision.'.length);
      range.setEnd(tail, tail.length);
      const { top, bottom } = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      return style.overflow === 'visible' && node.clientHeight > 2 * parseFloat(style.lineHeight) &&
        [...range.getClientRects()].every((line) => line.top >= top && line.bottom <= bottom);
    }), `${screen}: pinned intent must show its final sentence without clipping`);
    assert.deepEqual(await steps.allTextContents(), plan.active.steps.map(({ id }) => id));
    assert.equal(await inspect.locator('.nunc-memory li').count(), nunc.slots.length);
    assert.equal(await inspect.locator('.subagents tbody tr').count(), detail.subagents.length);
    assert.equal(await pulseRows.count(), events.length);
    assert.equal(await trail.locator('li').count(), detail.in_flight.length + detail.tools.length);
    const last = trail.locator('li').last();
    await last.scrollIntoViewIfNeeded();
    assert.equal(await last.locator('.tool-status').textContent(), ' (error)');
    assert.equal(await last.locator('.tool-time').textContent(), '314ms');
    assert.equal(await inspect.locator('.trail .preview-heading').count(), 0);
    if (!dense) {
      await assertPinnedFocusInk(port, screen);
      await assertPinnedScrollGutter(port, screen);
    }
  });
  const blocked = { blockedKind: 'auth', reason: 'Sign in to the release registry to proceed.', standbyAge: 7 * 3600 };
  await updateInventory({ ...blocked, spotlightPlan: { ...densePlan, pipeline: [spotlightPlan.pipeline[0], ...standardFuture] } });
  for (const viewport of viewports.slice(0, 3)) await verify(viewport, false);
  await updateInventory({ ...blocked, spotlightPlan, intent, panelSub: 4,
    extraSubagents: [{ id: 'archive-run.jsonl', persona: 'devops-engineer', status: 'running', active_tool: 'archive', age_s: 25 }] });
  await verify(viewports[2], true);
})));

async function assertPinnedFocusInk(port, screen) {
  const page = port.page();
  await port.evaluate((node) => { node.scrollTop = 0; });
  await page.locator('#workbench:focus[data-overflow-top="false"][data-overflow-bottom="true"]').waitFor();
  const top = await assertFocusInk(port, screen, 'top');
  assert.equal(top.scrollTop, 0, screen);

  // D-pad scrolling must still use the workbench, not the document.
  const step = screen.startsWith('3840×') ? 240 : 120;
  await page.keyboard.press('ArrowDown');
  const expected = Math.min(step, top.scrollEnd);
  await page.waitForFunction((expected) => document.querySelector('#workbench:focus')?.scrollTop === expected, expected);
  assert.equal(await page.evaluate(() => scrollY), 0, screen);

  await port.evaluate((node) => { node.scrollTop = (node.scrollHeight - node.clientHeight) / 2; });
  await page.locator('#workbench:focus[data-overflow-top="true"][data-overflow-bottom="true"]').waitFor();
  const middle = await assertFocusInk(port, screen, 'middle');
  assert.ok(Math.abs(middle.scrollTop - middle.scrollEnd) <= 1, `${screen}: ${JSON.stringify(middle)}`);

  await port.evaluate((node) => { node.scrollTop = node.scrollHeight; });
  await page.locator('#workbench:focus[data-overflow-top="true"][data-overflow-bottom="false"]').waitFor();
  const end = await assertFocusInk(port, screen, 'scroll-end');
  assert.ok(end.scrollEnd === 0 && end.timestamps > 0, `${screen}: ${JSON.stringify(end)}`);
  assert.ok(top.partialInspect + middle.partialInspect + end.partialInspect > 0,
    `${screen}: the raster probes must include a partially clipped Inspect row outside Pulse`);
  const wholePulseFits = await port.evaluate((node) => node.querySelector('#pulse').offsetHeight <= node.clientHeight - 10);
  if (wholePulseFits) assert.ok(end.heading, `${screen}: Fleet Pulse heading must be visible when the whole timeline fits`);
  await port.evaluate((node) => { node.scrollTop = 0; });
  await port.locator('#pulse h4').evaluate((node) => node.scrollIntoView({ block: 'center' }));
  const centered = await assertFocusInk(port, screen, 'Pulse centered');
  assert.ok(centered.heading && centered.scrollTop > 0, `${screen}: scrollIntoView must reveal Fleet Pulse`);
  assert.equal(await page.evaluate(() => scrollY), 0, screen);
  assert.deepEqual(top.border, Array(4).fill('5px'), screen);
  assert.deepEqual(top.padding, ['1px', '1px', '1px'], screen);
}

async function assertFocusInk(port, screen, position) {
  const page = port.page();
  const clip = await port.evaluate((node) => {
    const { left, top, right, bottom } = node.getBoundingClientRect();
    const x = Math.floor(left), y = Math.floor(top);
    return { x, y, width: Math.ceil(right) - x, height: Math.ceil(bottom) - y };
  });
  const png = await page.screenshot({ clip, scale: 'css' });
  const result = await port.evaluate(async (node, { clip: { x, y }, png }) => {
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const style = getComputedStyle(node);
    const color = style.outlineColor.match(/\d+/g).map(Number);
    const isFocus = (px, py) => color.every((value, i) => data[4 * (py * canvas.width + px) + i] === value);
    const box = node.getBoundingClientRect();
    const left = Math.round(box.left - x), right = Math.round(box.right - x) - 1;
    const top = Math.round(box.top - y), bottom = Math.round(box.bottom - y) - 1;
    const midX = Math.floor((left + right) / 2), midY = Math.floor((top + bottom) / 2);
    const painted = [0, 1, 2].every((i) => [[left + i, midY], [right - i, midY],
      [midX, top + i], [midX, bottom - i]].every(([px, py]) => isFocus(px, py)));
    const clipTop = box.top + node.clientTop, clipBottom = clipTop + node.clientHeight;
    const clipLeft = box.left + node.clientLeft, clipRight = clipLeft + node.clientWidth;
    const walker = document.createTreeWalker(node.querySelector('#inspect'), NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    const samples = [];
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      if (!text.data.trim()) continue;
      range.selectNodeContents(text);
      const heading = text.parentElement.matches('#pulse h4');
      const timestamp = text.parentElement.matches('#pulse time');
      const pulse = text.parentElement.closest('#pulse') !== null;
      for (const rect of range.getClientRects()) samples.push({ text: text.data, heading, timestamp, pulse, rect });
    }
    // Intersect every range with the padding-box scrollport before sampling.
    // Ink in the transparent border is visible but cannot touch clipped text.
    const visible = samples.filter(({ rect }) => rect.top < clipBottom && rect.bottom > clipTop &&
      rect.left < clipRight && rect.right > clipLeft);
    const overlaps = visible.filter(({ rect }) => {
      for (let py = Math.floor(Math.max(clipTop, rect.top) - y); py < Math.ceil(Math.min(clipBottom, rect.bottom) - y); py++) {
        for (let px = Math.floor(Math.max(clipLeft, rect.left) - x); px < Math.ceil(Math.min(clipRight, rect.right) - x); px++) {
          if (isFocus(px, py)) return true;
        }
      }
      return false;
    }).map(({ text }) => text);
    return { focused: document.activeElement === node, painted, scrollTop: node.scrollTop,
      scrollEnd: node.scrollHeight - node.clientHeight - node.scrollTop,
      outline: [style.outlineWidth, style.outlineStyle, style.outlineOffset],
      border: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth],
      padding: [style.paddingTop, style.paddingBottom, style.paddingLeft],
      tokens: [style.getPropertyValue('--body-font').trim(), style.getPropertyValue('--padding-y').trim()],
      overflowX: node.scrollWidth - node.clientWidth,
      heading: visible.some(({ heading, text, rect }) => heading && text === 'Fleet Pulse' && rect.top >= clipTop && rect.bottom <= clipBottom),
      timestamps: visible.filter(({ timestamp }) => timestamp).length,
      partialInspect: visible.filter(({ pulse, rect }) => !pulse && (rect.top < clipTop || rect.bottom > clipBottom)).length,
      minLeft: Math.min(...samples.filter(({ heading, timestamp }) => heading || timestamp).map(({ rect }) => rect.left - box.left)),
      overlaps };
  }, { clip, png: png.toString('base64') });
  const stamp = `${screen} ${position}: ${JSON.stringify(result)}`;
  assert.deepEqual(result.overlaps, [], stamp);
  assert.ok(result.focused && result.painted, stamp);
  assert.deepEqual(result.outline, ['3px', 'solid', '-3px'], stamp);
  if (screen.startsWith('3840×')) assert.deepEqual(result.tokens, ['28px', '48px'], stamp);
  assert.equal(result.overflowX, 0, stamp);
  assert.ok(Number.isFinite(result.minLeft) && result.minLeft >= 6, stamp);
  return result;
}

async function assertPinnedScrollGutter(port, screen) {
  // Put the existing telemetry at the worst-case right alignment. Give the
  // 4K scrollport enough runway to bring even the AGE header to its top edge.
  await port.evaluate((node) => {
    const age = node.querySelector('.subagents th:last-child');
    const time = node.querySelector('.tool-trail li:last-child .tool-time');
    age.style.textAlign = 'right';
    time.parentElement.style.justifyContent = 'flex-end';
    const needed = node.scrollTop + age.getBoundingClientRect().top - (node.getBoundingClientRect().top + node.clientTop);
    const deficit = Math.ceil(needed - (node.scrollHeight - node.clientHeight)) + 8;
    if (deficit > 0) node.querySelector('#inspect').style.paddingBottom = `${deficit}px`;
  });
  await port.focus();
  for (const [edge, cue, selector] of [['top', '↑', '.subagents th:last-child'],
    ['bottom', '↓', '.tool-trail li:last-child .tool-time']]) {
    const probe = port.locator(selector);
    await probe.evaluate((text, edge) => {
      const port = text.closest('#workbench');
      const range = document.createRange();
      range.selectNodeContents(text);
      const clipTop = port.getBoundingClientRect().top + port.clientTop;
      const ink = range.getBoundingClientRect();
      port.scrollTop += edge === 'top' ? ink.top - clipTop - 2 : ink.bottom - (clipTop + port.clientHeight) + 2;
    }, edge);
    await port.page().locator(`#workbench:focus[data-overflow-${edge}="true"]`).waitFor();
    const geometry = await probe.evaluate((text, edge) => {
      const port = text.closest('#workbench');
      const box = port.getBoundingClientRect();
      const clipTop = box.top + port.clientTop;
      const clipRight = box.left + port.clientLeft + port.clientWidth;
      const style = getComputedStyle(port);
      const marker = getComputedStyle(port, edge === 'top' ? '::before' : '::after');
      const contentRight = port.querySelector('#inspect').getBoundingClientRect().right;
      const context = document.createElement('canvas').getContext('2d');
      context.font = `${marker.fontWeight} ${marker.fontSize} ${marker.fontFamily}`;
      const cueRight = contentRight - parseFloat(marker.marginRight) - parseFloat(marker.paddingRight);
      const cueLeft = cueRight - context.measureText(marker.content.slice(1, -1)).width;
      const range = document.createRange();
      range.selectNodeContents(text);
      const ink = range.getBoundingClientRect();
      return { cue: marker.content, gutterWidth: parseFloat(style.paddingRight), font: parseFloat(style.fontSize),
        cueGap: cueLeft - ink.right, cueInset: cueLeft - contentRight, cueRightGap: clipRight - cueRight,
        rightAligned: contentRight - ink.right,
        edgeGap: edge === 'top' ? ink.top - clipTop : clipTop + port.clientHeight - ink.bottom,
        horizontalOverflow: port.scrollWidth - port.clientWidth,
        outline: [style.outlineWidth, style.outlineStyle, style.outlineOffset] };
    }, edge);
    const stamp = `${screen} ${edge}: ${JSON.stringify(geometry)}`;
    assert.equal(geometry.cue, `"${cue}"`, stamp);
    assert.ok(Math.abs(geometry.gutterWidth - 1.6 * geometry.font) < 0.1, stamp);
    assert.ok(geometry.cueGap > 0 && geometry.cueInset > 0 && geometry.cueRightGap > 0, stamp);
    assert.ok(geometry.rightAligned >= -1 && geometry.rightAligned <= 5, stamp);
    assert.ok(geometry.edgeGap > 0 && geometry.edgeGap <= 3, stamp);
    assert.equal(geometry.horizontalOverflow, 0, stamp);
    assert.deepEqual(geometry.outline, ['3px', 'solid', '-3px'], stamp);
  }
}

async function assertDash(mesh, pattern) {
  const paths = await mesh.evaluate((svg) => [...svg.querySelectorAll('.edge, .edge-underlay')].map((node) =>
    [node.getAttribute('style'), node.getAttribute('stroke-dasharray'), getComputedStyle(node).strokeDasharray]));
  assert.ok(paths.length > 0);
  assert.ok(paths.every(([inline, dash, computed]) => inline === null && dash === null && computed === pattern), JSON.stringify(paths));
}

async function assertCubicRoutes(mesh) {
  const routes = await mesh.locator('.edge').evaluateAll((edges) => edges.map((edge) => {
    const underlay = edge.previousElementSibling;
    return { d: edge.getAttribute('d'), underlay: underlay.getAttribute('d'),
      paper: underlay.matches('.edge-underlay') && getComputedStyle(underlay).stroke === getComputedStyle(document.body).backgroundColor };
  }));
  assert.ok(routes.length > 0);
  for (const { d, underlay, paper } of routes) {
    assert.deepEqual(d.match(/[A-Z]/g), ['M', 'C']);
    assert.equal(underlay, d);
    assert.equal(paper, true);
  }
}

function measureCitoInk(svg) {
  const actors = [...svg.querySelectorAll('.cito-actor')];
  const boxes = actors.map((actor) => [...actor.querySelectorAll('.cito-actor-name,.cito-actor-repo,circle')]
    .map((node) => node.getBoundingClientRect()));
  const capsules = svg.querySelectorAll('.edge-unread-badge rect');
  const edges = [...svg.querySelectorAll('.edge')];
  const intersects = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  const actorHits = boxes.filter((group, i) => boxes.slice(i + 1).some((other) =>
    group.some((a) => other.some((b) => intersects(a, b))))).length;
  // Paths may pass behind labels. Verify the native SVG paint-order halo, not
  // global path/capsule clearance. Opposing lanes still have distinct midpoints.
  const paper = getComputedStyle(document.body).backgroundColor;
  const unbacked = [...svg.querySelectorAll('.cito-actor-name,.cito-actor-repo')].filter((label) => {
    const style = getComputedStyle(label);
    return !style.paintOrder.startsWith('stroke') || style.stroke !== paper || parseFloat(style.strokeWidth) <= 0;
  }).length;
  const paths = new Map(edges.map((edge) => [edge.querySelector('title').textContent.replace(/ · \d+ unread$/, ''),
    edge.getPointAtLength(edge.getTotalLength() / 2).matrixTransform(edge.getScreenCTM())]));
  const twins = [];
  for (const [name, mid] of paths) {
    const reverse = name.split(' → ').reverse().join(' → ');
    if (name >= reverse || !paths.has(reverse)) continue;
    const other = paths.get(reverse);
    twins.push(Math.hypot(mid.x - other.x, mid.y - other.y));
  }
  const { width, height } = svg.viewBox.baseVal;
  return { width, height, actors: actors.length, capsules: capsules.length, directions: edges.length, actorHits, unbacked, twins };
}

async function measureDockFallback(page) {
  const list = page.locator('#cito.cito-dock .cito-route-list');
  await list.waitFor({ state: 'attached' });
  const geometry = await list.evaluate((node) => {
    const dock = node.closest('#cito');
    const bounds = node.getBoundingClientRect();
    const dockBounds = dock.getBoundingClientRect();
    const visible = [...node.children].filter((row) => row.getClientRects().length);
    const feed = dock.querySelector('.cito-signals');
    const signals = [...feed.querySelectorAll('.cito-signal')].filter((row) => row.getClientRects().length);
    const overflow = dock.querySelector('.topology-overflow');
    const text = document.createRange();
    text.selectNodeContents(overflow);
    return { dockHeight: dockBounds.height, listHeight: bounds.height,
      signals: signals.length, slicedSignals: signals.filter((row) => row.getBoundingClientRect().bottom > dockBounds.bottom).length,
      feedOverflow: feed.scrollHeight - feed.clientHeight,
      labelFits: overflow.scrollWidth <= overflow.clientWidth && [...text.getClientRects()].every(({ left, right, top, bottom }) =>
        left >= dockBounds.left && right <= dockBounds.right && top >= dockBounds.top && bottom <= dockBounds.bottom),
      labelClearsControls: [...dock.querySelector('.cito-head').children].filter((child) => child !== overflow).every((child) => {
        const a = child.getBoundingClientRect(), b = overflow.getBoundingClientRect();
        return a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
      }),
      total: node.children.length, shown: visible.length, clipped: visible.filter((row) => {
      const { top, bottom } = row.getBoundingClientRect();
      return top < Math.max(bounds.top, dockBounds.top) - 0.5 || bottom > Math.min(bounds.bottom, dockBounds.bottom) + 0.5;
    }).length, listOverflow: node.scrollHeight - node.clientHeight, dockOverflow: dock.scrollHeight - dock.clientHeight,
    aboveSignals: node.hidden || feed.hidden || bounds.bottom <= feed.getBoundingClientRect().top,
    overflow: overflow.textContent };
  });
  const { total, shown, clipped, listOverflow, dockOverflow, aboveSignals, overflow } = geometry;
  const { width, height } = page.viewportSize();
  const stamp = `${width}×${height}: ${JSON.stringify(geometry)}`;
  assert.ok(total > 0 && shown <= total, stamp);
  assert.ok(clipped === 0 && listOverflow <= 0 && dockOverflow <= 0 && aboveSignals, stamp);
  assert.ok(geometry.slicedSignals === 0 && geometry.feedOverflow <= 0, stamp);
  return { total, shown, overflow, signals: geometry.signals, labelFits: geometry.labelFits,
    labelClearsControls: geometry.labelClearsControls };
}

async function constrainDock(page, { width, height } = {}) {
  const css = [width && `max-width: ${width}px`, height && `min-height: ${height}px; max-height: ${height}px`].filter(Boolean).join('; ');
  const style = await page.addStyleTag({ content: `#cito.cito-dock { ${css} }` });
  await page.evaluate(() => {
    window.dispatchEvent(new Event('resize'));
    return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  return style;
}

test('Chromium retains the 1080p TV constellation and refits whole routes in a constrained dock', {
  skip: !playwrightModule, timeout: 20_000,
}, () => withHub({ rich: true, releaseChecks: true, denseTvMesh: true }, ({ base, request }) => withChromium((browser) =>
  withPage(browser, viewports[1], async (page) => {
    await openDashboard(page, base, true);
    const constellation = page.locator('#cito svg.topology.cito-constellation');
    await constellation.locator('.edge.unread.focused').first().waitFor({ state: 'attached' });
    assert.equal(await page.locator('#cito .cito-route-list').count(), 0);
    const [width, height] = await constellation.evaluate((svg) => [svg.viewBox.baseVal.width, svg.viewBox.baseVal.height]);
    assert.ok(width >= 700 && height >= 200, `drawable area ${width}×${height}`);
    assert.equal(await constellation.locator('.cito-actor').count(), 6);
    const { cito } = await (await request('/api/snapshot')).json();
    assert.equal(cito.routes.length, 12);
    assert.equal(cito.routes.filter((edge) => edge.unread && edge.bidirectional).length, 2);
    assert.equal(await constellation.locator('.edge.unread').count(), 4);
    assert.deepEqual((await constellation.locator('.edge.focused title').allTextContents()).map((title) =>
      title.replace(/ · \d+ unread$/, '').replace(/λ /g, '')).sort(),
    ['@Human → Ophidia', 'Ophidia → @Human', 'Ophidia → Vector', 'Vector → Ophidia']);
    await assertUnreadPills(constellation.locator('.edge-unread-badge rect'));
    await assertCubicRoutes(constellation);
    const retained = await constellation.evaluate((svg) => new Set([...svg.querySelectorAll('.edge title')].map((title) =>
      title.textContent.replace(/ · \d+ unread$/, '').split(' → ').sort().join(' / '))).size);
    assert.equal(retained, cito.routes.length, 'cubic lanes retain the complete six-actor fixture');
    const ink = await constellation.evaluate(measureCitoInk);
    assert.deepEqual([ink.actorHits, ink.unbacked], [0, 0], JSON.stringify(ink));
    assert.equal(ink.twins.length, 3);
    assert.ok(ink.twins.every((gap) => gap >= 6), JSON.stringify(ink));
    assert.doesNotMatch(await constellation.getAttribute('aria-label'), /active\/unread omitted/);
    await assertDash(constellation, 'none'); // Reduced-motion context.
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await assertDash(constellation, 'none');
    await page.locator('#pause').click();
    assert.equal(await page.locator('#pause').textContent(), 'Resume');
    await assertDash(constellation, 'none');
    await page.locator('#pause').click();

    assert.ok(cito.routes.every((edge) => edge.recent || edge.unread));
    await page.setViewportSize({ width: 1440, height: 850 });
    const measureFallback = async (height) => {
      const style = await constrainDock(page, { width: 455, height });
      const { total, shown, overflow } = await measureDockFallback(page);
      await style.evaluate((node) => node.remove());
      assert.equal(total, cito.routes.length);
      const hidden = total - shown;
      assert.equal(overflow, hidden ? `+${hidden} active/unread omitted` : '');
      return shown;
    };
    const compact = await measureFallback(150);
    assert.ok(compact > 0 && compact < cito.routes.length, 'The short dock must show some routes and omit others');
    assert.ok(await measureFallback(210) > compact, 'A taller fallback dock must re-admit cached rows');
    assert.equal(await measureFallback(150), compact);
  }))));

test('Chromium renders reciprocal SQLite receipts with backed labels and distinct lanes', {
  skip: !playwrightModule, timeout: 20_000,
}, () => withHub({ rich: true, releaseChecks: true }, ({ base, request, citoDb, updateInventory }) => withChromium((browser) =>
  withPage(browser, viewports[1], async (page) => {
    await updateInventory({ citoTx: [], panelMesh: null });
    execFileSync('sqlite3', ['-init', devNull, '-batch', '-bail', citoDb, `
DELETE FROM local_signals;
DELETE FROM local_listeners WHERE listener_id <> 'human';
INSERT INTO local_listeners VALUES
  ('work','p1','p1-public',NULL,NULL,'Build','ACTIVE',NULL,'pi'),
  ('work','p2','p2-public',NULL,NULL,'Observability Reliability Readiness','ACTIVE',NULL,'pi'),
  ('work','p3','p3-public',NULL,NULL,'Runtime Systems Validation Specialist','ACTIVE',NULL,'pi'),
  ('work','p4','p4-public',NULL,NULL,'Infrastructure Routing Coordinator','ACTIVE',NULL,'pi'),
  ('work','p5','p5-public',NULL,NULL,'Documentation Compliance Reviewer','ACTIVE',NULL,'pi');
WITH pairs(i,a,b) AS (VALUES (1,'human','p1'), (2,'human','p2'), (3,'human','p3'), (4,'human','p4'),
  (5,'human','p5'), (6,'p1','p3'), (7,'p2','p4'), (8,'p2','p5')),
lanes(i,a,b) AS (SELECT i,a,b FROM pairs UNION ALL SELECT i,b,a FROM pairs)
INSERT INTO local_signals SELECT 'work',a||'-'||b,b,a,title,'Release handoff',
  strftime('%Y-%m-%dT%H:%M:%fZ','now','-'||i||' seconds'),0,NULL,'RECEIVED',NULL
  FROM lanes JOIN local_listeners ON listener_id = a;
`], { timeout: 2_000 });
    await openDashboard(page, base, true);
    await page.locator('#cito .cito-title').getByText(/6 actors · 16 unread/).waitFor();
    const mesh = page.locator('#cito svg.topology');
    const { cito } = await (await request('/api/snapshot')).json();
    assert.equal(cito.source, 'sqlite');
    assert.equal(cito.routes.length, 8);
    assert.ok(cito.routes.every(({ bidirectional }) => bidirectional));
    const ink = await mesh.evaluate(measureCitoInk);
    const actors = await mesh.locator('.cito-actor').evaluateAll((nodes) => nodes.map((node) => {
      const { x, y, width, height } = node.querySelector('.cito-actor-name').getBBox();
      return [node.querySelector('title').textContent, node.getAttribute('transform'), [x, y, width, height]];
    }));
    assert.deepEqual([ink.actors, ink.directions, ink.unbacked, ink.twins.length], [6, 16, 0, 8],
      JSON.stringify({ ink, actors, routes: await mesh.locator('.edge title').allTextContents() }));
    assert.equal(actors.filter(([label]) => /^(Infrastructure|Observability)/.test(label)).length, 2);
    assert.ok(ink.twins.every((gap) => gap >= 6), JSON.stringify(ink));
    assert.match(await mesh.getAttribute('aria-label'), /^Cito constellation: 6 actors, 8 routes$/);
    assert.equal(ink.width, 887);
    assert.ok(ink.height >= 200, JSON.stringify(ink));
    await assertCubicRoutes(mesh);

    execFileSync('sqlite3', ['-init', devNull, '-batch', '-bail', citoDb, `
DELETE FROM local_signals;
UPDATE local_listeners SET listener_id = 'peer-13-' || substr(listener_id, 2) WHERE listener_id <> 'human';
WITH pairs(i,a,b) AS (VALUES (1,'human','peer-13-1'), (2,'peer-13-1','peer-13-2'),
  (3,'peer-13-2','peer-13-3'), (4,'peer-13-3','peer-13-4'), (5,'peer-13-4','peer-13-5'), (6,'peer-13-5','human')),
lanes(i,a,b) AS (SELECT i,a,b FROM pairs UNION ALL SELECT i,b,a FROM pairs)
INSERT INTO local_signals SELECT 'work',a||'-'||b,b,a,title,'Release handoff',
  strftime('%Y-%m-%dT%H:%M:%fZ','now','-'||i||' seconds'),0,NULL,'RECEIVED',NULL
  FROM lanes JOIN local_listeners ON listener_id = a;
`], { timeout: 2_000 });
    await withPage(browser, [1606, 835, true, 2], async (page) => {
      await openDashboard(page, base, true);
      await page.locator('#cito .cito-title').getByText(/6 actors · 12 unread/).waitFor();
      const cycle = page.locator('#cito svg.topology');
      const ink = await cycle.evaluate(measureCitoInk);
      const stamp = JSON.stringify(ink);
      assert.equal(ink.width, 750, stamp);
      assert.ok(ink.height >= 200, stamp);
      assert.deepEqual([ink.actors, ink.directions, ink.twins.length, ink.unbacked], [6, 12, 6, 0], stamp);
      assert.ok(ink.twins.every((gap) => gap >= 6), stamp);
      assert.match(await cycle.getAttribute('aria-label'), /^Cito constellation: 6 actors, 6 routes$/);
      await assertCubicRoutes(cycle);
    });
  }))));

test('Chromium shows all default selections in both states of the populated tablet touch masthead', {
  skip: !playwrightModule, timeout: 20_000,
}, () => withHub({ rich: true }, ({ base }) => withChromium(async (browser) => {
  for (const viewport of [viewports[7], viewports[6]]) await withPage(browser, viewport, async (page) => {
    await openDashboard(page, base, false);
    const pause = page.locator('#pause');
    const session = await page.context().newCDPSession(page);
    try {
      const { root } = await session.send('DOM.getDocument');
      for (const label of ['Pause', 'Resume']) {
        const stamp = `${viewport[0]}px ${label}`;
        assert.equal(await pause.textContent(), label);
        const geometry = await page.locator('.masthead').evaluate((header) => ({
          counts: header.querySelector('#fleet-counts').children.length, height: header.getBoundingClientRect().height,
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          controls: [...header.querySelectorAll('select, button')].filter((node) => node.getClientRects().length).map((node) => {
            const { width, height, top } = node.getBoundingClientRect();
            return { id: node.id, width, height, top };
          }),
        }));
        assert.ok(geometry.counts > 0 && geometry.height <= 48 && geometry.overflow <= 0, `${stamp}: ${JSON.stringify(geometry)}`);
        assert.deepEqual(geometry.controls.map(({ id }) => id), ['group', 'filter', 'host-filter', 'pause']);
        assert.ok(geometry.controls.every(({ width, height, top }) => width >= 44 && height >= 44 &&
          top === geometry.controls[0].top), `${stamp}: ${JSON.stringify(geometry.controls)}`);
        for (const [selector, expected] of [['#group', 'Persona'], ['#filter', 'All panels'], ['#host-filter', 'All hosts']]) {
          const { nodeId } = await session.send('DOM.querySelector', { nodeId: root.nodeId, selector });
          const { node } = await session.send('DOM.describeNode', { nodeId, depth: -1, pierce: true });
          const selectedText = node.shadowRoots[0].children.find(({ children }) =>
            children?.some(({ nodeType, nodeValue }) => nodeType === 3 && nodeValue === expected));
          assert.ok(selectedText, `${stamp}: ${selector} displays ${expected}`);
          const { object } = await session.send('DOM.resolveNode', { backendNodeId: selectedText.backendNodeId });
          const { result } = await session.send('Runtime.callFunctionOn', { objectId: object.objectId, returnByValue: true,
            functionDeclaration: 'function () { return [this.scrollWidth, this.clientWidth]; }' });
          const [scroll, client] = result.value;
          assert.ok(client > 0 && scroll <= client, `${stamp}: ${expected} clips: ${scroll}px of text in ${client}px; ${JSON.stringify(geometry)}`);
        }
        if (label === 'Pause') await pause.click();
      }
    } finally { await session.detach(); }
  });
})));

test('Chromium breathes the live eco LED and freezes it on reduced motion or Pause', {
  skip: !playwrightModule, timeout: 20_000,
}, () => withHub({ rich: true }, ({ base, updateInventory }) => withChromium((browser) => withPage(browser, viewports[7], async (page) => {
  await updateInventory({ eco: true });
  const time = Date.now();
  await page.clock.install({ time });
  await page.clock.pauseAt(time + 1000);
  await openDashboard(page, base, false);
  const row = page.locator('.host-row').filter({ has: page.locator('.host-name[title="archive-node"] .load-level[data-level="eco"]') });
  const rack = row.locator('.host-rack');
  await rack.waitFor();
  const pixel = () => rack.evaluate((canvas) => {
    const zoom = Math.floor(canvas.width / 8);
    const sample = document.createElement('canvas');
    sample.width = sample.height = 1;
    const ctx = sample.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(canvas, 4 * zoom, 9 * zoom, 1, 1, 0, 0, 1, 1);
    return [...ctx.getImageData(0, 0, 1, 1).data];
  });
  const good = [29, 96, 64, 255], grid = [204, 197, 184, 255];
  assert.deepEqual(await pixel(), good);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const nextPixel = async () => {
    await page.clock.runFor(1000);
    return pixel();
  };
  // Sample after scheduled heartbeat callbacks, not during the media-query change.
  assert.deepEqual([await nextPixel(), await nextPixel()].sort(), [grid, good]);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.deepEqual([await nextPixel(), await nextPixel()], [good, good]);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.locator('#pause').click();
  assert.deepEqual([await nextPixel(), await nextPixel()], [good, good]);
}))));

test('Chromium reports clipped quiet routes separately in the constrained TV fallback', {
  skip: !playwrightModule, timeout: 20_000,
}, () => withHub({ rich: true, releaseChecks: true, denseTvMesh: 'quiet' }, ({ base, request }) => withChromium((browser) =>
  withPage(browser, viewports[2], async (page) => {
    const { cito } = await (await request('/api/snapshot')).json();
    assert.equal(cito.routes.length, 12);
    const active = cito.routes.filter((edge) => edge.recent || edge.unread).length;
    assert.ok(active > 0 && active < cito.routes.length, 'the fixture must contain both active and quiet routes');
    await openDashboard(page, base, true);
    await constrainDock(page, { width: 455, height: 210 });
    const { total, shown, overflow } = await measureDockFallback(page);
    assert.equal(total, cito.routes.length);
    assert.ok(shown >= active && shown < total, `${shown} of ${total} shown, ${active} active routes`);
    assert.equal(overflow, `+${total - shown} quiet omitted`);
  }))));

test('Chromium shows all three TV Cito omission counts inside the dock header', {
  skip: !playwrightModule, timeout: 25_000,
}, () => withHub({ rich: true, releaseChecks: true }, ({ base, citoDb, updateInventory }) => withChromium(async (browser) => {
  await updateInventory({ citoTx: [] });
  execFileSync('sqlite3', ['-init', devNull, '-batch', '-bail', citoDb, `
DELETE FROM local_signals;
DELETE FROM local_listeners WHERE listener_id NOT IN ('human','alice');
WITH RECURSIVE routes(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM routes WHERE i<16)
INSERT INTO local_signals SELECT 'work','route-'||i,'human','peer-'||i,'Peer '||i,'Release handoff',
  strftime('%Y-%m-%dT%H:%M:%fZ','now',CASE WHEN i<=9 THEN '-'||i||' seconds' ELSE '-2 hours' END),
  0,NULL,'RECEIVED',CASE WHEN i<=9 THEN NULL ELSE 1 END FROM routes;
`], { timeout: 2_000 });
  for (const viewport of viewports.slice(0, 6)) {
    const [width, height] = viewport;
    const screen = `${width}×${height}`;
    await withPage(browser, viewport, async (page) => {
      await openDashboard(page, base, true);
      const label = page.locator('#cito .cito-head > .topology-overflow');
      await label.filter({ hasText: /quiet omitted/ }).waitFor();
      const ink = await label.evaluate((node) => {
        const header = node.parentElement;
        const dock = header.closest('#cito');
        const box = header.getBoundingClientRect();
        const dockRect = dock.getBoundingClientRect();
        const row = node.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(node);
        const lines = [...range.getClientRects()];
        return { text: node.textContent, drawable: dock.querySelector('svg.topology')?.viewBox.baseVal.height ?? 0,
          clearsControls: [...header.children].every((child) => {
            if (child === node) return true;
            const rect = child.getBoundingClientRect();
            return rect.right <= row.left || row.right <= rect.left || rect.bottom <= row.top || row.bottom <= rect.top;
          }),
          fits: lines.length > 0 && lines.every((line) => line.width > 0 && line.left >= box.left && line.right <= box.right &&
            line.top >= box.top && line.bottom <= Math.min(box.bottom, dockRect.bottom)),
          labelOverflow: node.scrollWidth - node.clientWidth, dockOverflow: dock.scrollHeight - dock.clientHeight };
      });
      assert.ok(ink.clearsControls && ink.fits && ink.labelOverflow <= 0 && ink.dockOverflow <= 0, `${screen}: ${JSON.stringify(ink)}`);
      assert.equal(ink.text, width === 3840 ? '+1 standby · +7 quiet omitted' : '+1 standby · +4 active/unread omitted · +7 quiet omitted', screen);
      if (width === 1920) {
        assert.equal(ink.text, '+1 standby · +4 active/unread omitted · +7 quiet omitted');
        assert.ok(ink.drawable >= 200, `${screen}: insufficient SVG height`);
      }
      assert.ok(ink.drawable >= 132, `${screen}: expected a drawable mesh`);
    });
  }
})));

test('Chromium keeps desktop Cito dock rows whole and omission counts readable', {
  skip: !playwrightModule, timeout: 25_000,
}, () => withHub({ rich: true, releaseChecks: true, denseTvMesh: 'docked' }, ({ base, request }) => withChromium(async (browser) => {
  const { cito } = await (await request('/api/snapshot')).json();
  assert.equal(cito.routes.length, 12);
  const active = cito.routes.filter((edge) => edge.recent || edge.unread).length;
  assert.ok(active > 0 && active < cito.routes.length);
  for (const viewport of viewports.slice(3, 6)) {
    await withPage(browser, viewport, async (page) => {
      await openDashboard(page, base, false);
      await constrainDock(page, { width: 455, height: 160 });
      const { total, shown, overflow, signals, labelFits, labelClearsControls } = await measureDockFallback(page);
      assert.equal(total, cito.routes.length);
      assert.equal(signals, viewport[0] === 1133 ? 1 : 2);
      assert.ok(shown > 0 && shown < active && active < total, 'The fixture must omit both active and quiet routes');
      assert.ok(labelFits && labelClearsControls, `${viewport[0]}: ${overflow}`);
      assert.equal(overflow, `+1 standby · +${active - shown} active/unread omitted · +${total - active} quiet omitted`);
    });
  }
})));

test('Chromium Expand shows every reconstructed and quiet route in canonical fallback', {
  skip: !playwrightModule, timeout: 20_000,
}, () => withHub({ rich: true, releaseChecks: true, denseTvMesh: 'expanded' }, ({ base, request }) => withChromium((browser) =>
  withPage(browser, viewports[3], async (page) => {
    const { cito } = await (await request('/api/snapshot')).json();
    const pair = (from, to) => JSON.stringify([from, to].sort());
    const all = new Set(cito.routes.map(({ from, to }) => pair(from, to)));
    assert.ok(all.size > 12, 'the canonical model must include routes beyond the SVG cap');
    assert.ok(cito.signals.every(({ fromActor, toActor }) => all.has(pair(fromActor, toActor))));
    assert.ok(cito.routes.some((edge) => !edge.recent && !edge.unread), 'The fixture must retain a quiet ranked route');
    await openDashboard(page, base, false);
    const expand = page.getByRole('button', { name: 'Expand', exact: true });
    await expand.waitFor();
    for (let i = 0; i < 100; i++) {
      await page.keyboard.press('Tab');
      if (await expand.evaluate((button) => button === document.activeElement)) break;
    }
    const focus = await expand.evaluate((button) => {
      const css = getComputedStyle(button);
      const buttonRect = button.getBoundingClientRect();
      const dockRect = button.closest('#cito').getBoundingClientRect();
      const outset = parseFloat(css.outlineWidth) + parseFloat(css.outlineOffset);
      const outlineRect = { left: buttonRect.left - outset, right: buttonRect.right + outset,
        top: buttonRect.top - outset, bottom: buttonRect.bottom + outset };
      return { focused: button === document.activeElement && button.matches(':focus-visible'),
        style: css.outlineStyle, width: css.outlineWidth, hit: [buttonRect.width, buttonRect.height],
        inside: outlineRect.left > dockRect.left && outlineRect.right < dockRect.right &&
          outlineRect.top > dockRect.top && outlineRect.bottom < dockRect.bottom };
    });
    assert.deepEqual([focus.focused, focus.style, focus.width, focus.inside], [true, 'solid', '3px', true], JSON.stringify(focus));
    assert.equal(focus.hit[1], 28);
    await constrainDock(page, { width: 455, height: 160 });
    const initial = await measureDockFallback(page);
    assert.equal(initial.signals, 2);
    assert.match(initial.overflow, /^\+\d+ active\/unread omitted/);
    // Each height fits the corresponding row without the omission line, but
    // falls just short once the renderer reports the clipped canonical routes.
    const ledgerFloors = await page.locator('#cito').evaluate((dock) => {
      const css = getComputedStyle(dock);
      const chrome = dock.querySelector('.cito-head').getBoundingClientRect().height +
        parseFloat(css.rowGap) + parseFloat(css.borderTopWidth) + parseFloat(css.borderBottomWidth);
      const feed = dock.querySelector('.cito-signals');
      return [...feed.querySelectorAll('.cito-signal')].map((row) =>
        chrome + row.getBoundingClientRect().bottom - feed.getBoundingClientRect().top);
    });
    const { width, height } = page.viewportSize();
    const resize = async (height) => {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve())));
    };
    for (const [i, floor] of ledgerFloors.entries()) {
      const limit = Math.floor(floor) - 1;
      const constraint = await page.addStyleTag({ content: `#cito.cito-dock { min-height: ${limit}px; max-height: ${limit}px; }` });
      await resize(height + i + 1);
      const fitted = await measureDockFallback(page);
      assert.equal(fitted.signals, i, `dock height limited to ${limit}px`);
      assert.equal(fitted.total, all.size, 'ledger fitting must not discard canonical routes');
      await constraint.evaluate((node) => node.remove());
    }
    await resize(height);
    assert.equal((await measureDockFallback(page)).signals, 2, 'both cached rows return when the dock grows');
    await page.addStyleTag({ content: '#workbench.view-cito #cito { max-width: 479px; }' });
    await page.getByRole('button', { name: 'Expand', exact: true }).click();
    assert.equal(await tab(page, 'Cito').getAttribute('aria-pressed'), 'true');
    const expanded = page.locator('#workbench > #cito');
    assert.equal(await expanded.locator('.topology-overflow').textContent(), '');
    const list = expanded.getByRole('list', { name: 'Canonical Cito routes' });
    const rows = list.locator('.cito-canonical-route:visible');
    assert.equal(await rows.count(), all.size);
    assert.equal(new Set(await rows.locator('.cito-route').evaluateAll((routes) => routes.map((route) =>
      JSON.stringify([...route.querySelectorAll('.peer-handle')].map((handle) => handle.textContent).sort())))).size, all.size);
    assert.equal(await expanded.locator('.cito-signal:visible').count(), cito.signals.length);
  }))));

test('Chromium renders release routes and keeps the narrow Cito controls and handles intact', {
  skip: !playwrightModule, timeout: 45_000,
}, () => withHub({ rich: true, releaseChecks: true }, ({ base, request }) => withChromium(async (browser) => {
  const { cito } = await (await request('/api/snapshot')).json();
  const laneUnread = cito.routes.flatMap((route) => route.laneUnread.filter(Boolean)).sort((a, b) => a - b);
  assert.deepEqual(laneUnread, [2, 2, 2, 2]);
  for (const index of [0, 1, 3, 4, 5, 6, 7, 8]) {
    const viewport = viewports[index];
    const [width, , tv] = viewport;
    await withPage(browser, viewport, async (page) => {
      await openDashboard(page, base, tv);
      if (width === 1133) {
        const expand = page.locator('.cito-expand');
        await expand.waitFor();
        const metrics = await expand.evaluate((button) => {
          const range = document.createRange();
          range.selectNodeContents(button);
          const lines = [...range.getClientRects()];
          return { lines: lines.length, inkHeight: range.getBoundingClientRect().height, height: button.offsetHeight,
            width: button.offsetWidth, flexShrink: getComputedStyle(button).flexShrink, whiteSpace: getComputedStyle(button).whiteSpace };
        });
        assert.equal(metrics.lines, 1);
        assert.ok(metrics.width >= 44 && metrics.height >= 44 && metrics.inkHeight > 0 && metrics.inkHeight < metrics.height);
        assert.deepEqual([metrics.flexShrink, metrics.whiteSpace], ['0', 'nowrap']);
      }
      const mesh = page.locator('#cito svg.cito-constellation');
      if ([1133, 1210].includes(width)) {
        assert.equal(await mesh.locator('.edge.unread').count(), 4);
        await assertCubicRoutes(mesh);
        await page.locator('.agent-row[data-state="blocked"]').filter({ hasText: '2 release-checks:main' }).click();
        await mesh.locator('.edge.unread.focused').first().waitFor({ state: 'attached' });
        assert.equal(await mesh.locator('.edge.unread').count(), 4);
        await assertCubicRoutes(mesh);
        if (!(await mesh.locator('.edge.recent.focused title').filter({ hasText: /Ophidia → Vector$/ }).count())) {
          assert.match(await mesh.getAttribute('aria-label'), /active\/unread omitted/);
        }
      }
      if (!tv) await tab(page, 'Cito').click();
      if (width === 390) {
        const route = page.locator('#cito .cito-signal .cito-route[aria-label="@Human to Vector"]').first();
        await route.waitFor();
        const layout = await route.evaluate((node) => {
          const rect = node.querySelector('svg').getBoundingClientRect();
          const lines = [...node.querySelectorAll('.peer-handle')].map((handle) => {
            const range = document.createRange();
            range.selectNodeContents(handle);
            return [handle.textContent, range.getClientRects().length];
          });
          const overflow = [document.documentElement, node.closest('#cito'), node.closest('.cito-signal')]
            .map((el) => el.scrollWidth - el.clientWidth);
          return { arrow: [rect.width, rect.height], lines, overflow };
        });
        assert.deepEqual(layout.arrow, [12, 8]);
        assert.deepEqual(layout.lines, [['@Human', 1], ['Vector', 1]]);
        assert.deepEqual(layout.overflow, [0, 0, 0]);
        return;
      }
      if (width === 1133) {
        // The uncapped ledger takes this expanded view below the SVG height floor.
        const routes = page.locator('#cito .cito-route-list');
        assert.ok(await routes.isVisible());
        assert.equal(await mesh.count(), 0);
        assert.equal(await routes.getByLabel(/both directions/).count(), 2);
        assert.equal(await routes.getByText(/•4 unread/).count(), 2);
        assert.equal(await routes.getByLabel('λ Ophidia to Vector; 0 unread', { exact: true }).count(), 1);
        return;
      }
      const agent = mesh.locator('.cito-actor').filter({ has: page.locator('title').getByText(/Ophidia · release-checks$/) });
      await agent.locator('.cito-actor-repo').getByText(/^release(?:[\w-]*…|-checks)$/).waitFor({ state: 'attached' });
      if (tv) {
        assert.ok(await mesh.locator('.cito-actor').count() < 6);
        const emptyLabel = await page.locator('#cito .topology-overflow').evaluate((node) => {
          const header = node.parentElement;
          const height = header.getBoundingClientRect().height;
          const singleRow = Math.max(parseFloat(getComputedStyle(header).minHeight), ...[...header.children]
            .filter((child) => child !== node).map((child) => child.getBoundingClientRect().height));
          return { text: node.textContent, display: getComputedStyle(node).display, height: node.offsetHeight, extra: height - singleRow };
        });
        assert.deepEqual(emptyLabel, { text: '', display: 'none', height: 0, extra: 0 });
      }
      await assertCubicRoutes(mesh);
      const ink = await mesh.evaluate(measureCitoInk);
      assert.equal(ink.twins.length, 2, `${width}: two bidirectional routes`);
      assert.ok(ink.twins.every((gap) => gap >= 6), `${width}: overlapping opposing lanes: ${ink.twins}`);
      assert.ok(ink.directions >= 5 && ink.capsules >= 2, `${width}: ${JSON.stringify(ink)}`);
      assert.deepEqual([ink.actorHits, ink.unbacked], [0, 0], `${width}: ${JSON.stringify(ink)}`);
      const badges = await mesh.locator('.edge-unread-badge').evaluateAll((nodes) => nodes.map((node) =>
        [node.querySelector('text').textContent, node.getAttribute('aria-label')]));
      assert.deepEqual(badges.map(([text]) => Number(text.slice(1))).sort((a, b) => a - b), laneUnread);
      assert.ok(badges.every(([text, label]) => label.includes(' → ') && label.endsWith(` · ${text.slice(1)} unread`)));
    });
  }
})));

test('Chromium elides Cito slot labels but preserves titles and responsive ledger handles', {
  skip: !playwrightModule, timeout: 35_000,
}, () => withHub({ rich: true, releaseChecks: true }, ({ base, citoDb }) => withChromium(async (browser) => {
  const longHandle = 'ReleaseCoordinator'.repeat(2) + 'Lead';
  const longTitle = 'ReleaseCoordinator VerificationDesk Western Region';
  assert.equal(longHandle.length, 40);
  execFileSync('sqlite3', ['-init', devNull, '-batch', '-bail', citoDb, `
UPDATE local_listeners SET title = 'FleetDashboard Architect' WHERE listener_id = 'vector';
INSERT INTO local_listeners VALUES ('work','cyrus','cyrus-public',NULL,NULL,'Cyrus','ACTIVE',NULL,'pi'),
  ('work','coordinator','coordinator-public',NULL,NULL,'${longHandle}','ACTIVE',NULL,'pi'),
  ('work','verifier','verifier-public',NULL,NULL,'${longTitle}','ACTIVE',NULL,'pi');
DELETE FROM local_signals;
INSERT INTO local_signals VALUES
  ('work','approval','human','vector','FleetDashboard Architect','Ready for approval',strftime('%Y-%m-%dT%H:%M:%fZ','now'),0,NULL,'RECEIVED',NULL),
  ('work','handoff','human','cyrus','Cyrus','Handoff complete',strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 seconds'),0,NULL,'RECEIVED',NULL),
  ('work','schedule','human','coordinator','${longHandle}','Schedule confirmed',strftime('%Y-%m-%dT%H:%M:%fZ','now','-2 seconds'),0,NULL,'RECEIVED',NULL),
  ('work','verify','human','verifier','${longTitle}','Verification queued',strftime('%Y-%m-%dT%H:%M:%fZ','now','-3 seconds'),0,NULL,'RECEIVED',NULL);
`], { timeout: 2_000 });
  for (const i of [0, 1, 2, 5, 6, 7, 8]) await withPage(browser, viewports[i], async (page) => {
    const [width, height, tv] = viewports[i];
    const screen = `${width}×${height}`;
    await openDashboard(page, base, tv);
    if (!tv) await tab(page, 'Cito').click();
    const ledger = page.locator('#cito .cito-signal');
    await ledger.getByText('FleetDashboard Architect', { exact: true }).waitFor();
    for (const handle of ['@Human', 'Cyrus', 'FleetDashboard Architect']) {
      const ink = await ledger.getByText(handle, { exact: true }).first().evaluate((node) => {
        const text = node.firstChild;
        const range = document.createRange();
        const rail = node.closest('.cito-route').getBoundingClientRect();
        const row = node.closest('.cito-signal');
        const words = [...text.data.matchAll(/\S+/g)].map(({ 0: word, index }) => {
          range.setStart(text, index);
          range.setEnd(text, index + word.length);
          const rects = range.getClientRects();
          return rects.length === 1 && rects[0].left >= rail.left - 0.5 && rects[0].right <= rail.right + 0.5;
        });
        return { words, inline: row.getAttribute('style'), columns: getComputedStyle(row).gridTemplateColumns.split(' ').length };
      });
      assert.ok(ink.words.length > 0 && ink.words.every(Boolean), `${screen} ${handle}: ${JSON.stringify(ink)}`);
      assert.deepEqual([ink.inline, ink.columns], [null, width <= 600 ? 2 : 3]);
    }
    if ([390, 820].includes(width)) {
      const handle = ledger.getByText(longHandle, { exact: true });
      assert.equal(await handle.textContent(), longHandle);
      const ink = await handle.evaluate((node) => {
        const route = node.closest('.cito-route');
        const column = route.getBoundingClientRect();
        const preview = route.nextElementSibling.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(node);
        const lines = [...range.getClientRects()];
        return { lines: lines.length, contained: lines.every((line) => line.left >= column.left && line.right <= column.right &&
          (line.right <= preview.left || line.bottom <= preview.top)) };
      });
      assert.ok(ink.lines > 1 && ink.contained, `${screen}: ${JSON.stringify(ink)}`);
      assert.equal(await ledger.locator('.cito-route').getByText(longHandle, { exact: true }).evaluate((node) =>
        node.parentElement.getAttribute('aria-label')), `${longHandle} to @Human`);
    }
    if (![0, 1, 6, 7].includes(i)) return;
    const mesh = page.locator('#cito svg.topology');
    const name = mesh.locator('.cito-actor').filter({ has: page.locator('title', { hasText: /^FleetDashboard Architect$/ }) })
      .locator('.cito-actor-name');
    if (width === 1920) {
      const verifier = mesh.locator('.cito-actor').filter({ has: page.locator('title', { hasText: 'VerificationDesk' }) });
      assert.equal(await verifier.locator(':scope > title').textContent(), longTitle);
      assert.equal(await verifier.locator('.cito-actor-name').textContent(), 'ReleaseCo…');
    }
    const lines = await name.evaluate((node) => {
      const svg = node.ownerSVGElement;
      const frame = svg.getBoundingClientRect();
      const box = node.getBoundingClientRect();
      return { text: node.textContent,
        font: parseFloat(getComputedStyle(node).fontSize), inside: box.left >= frame.left && box.right <= frame.right &&
          box.top >= frame.top && box.bottom <= frame.bottom };
    });
    assert.equal(lines.text, i === 0 ? 'FleetDas…' : 'FleetDash…', screen);
    assert.ok(lines.font >= (i === 0 ? 24 : 16) && lines.inside, `${screen}: ${JSON.stringify(lines)}`);
    const ink = await mesh.evaluate(measureCitoInk);
    assert.ok(ink.capsules > 0 && !ink.actorHits, `${screen}: ${JSON.stringify(ink)}`);
  });
})));

test('Chromium admits dense bidirectional Cito routes in the tablet dock and expanded tab', {
  skip: !playwrightModule, timeout: 45_000,
}, (t) => withHub({ rich: true, releaseChecks: true, denseTabletMesh: true }, ({ base, request, citoDb }) => withChromium(async (browser) => {
  const { cito } = await (await request('/api/snapshot')).json();
  assert.equal(new Set(cito.signals.flatMap(({ from, to }) => [from, to])).size, 8);
  assert.equal(cito.unread_count, 8);
  const unread = cito.signals.filter((signal) => signal.unread);
  assert.equal(unread.length, 8);
  assert.ok(unread.every(({ from, to }) => cito.signals.some((signal) => signal.from === to && signal.to === from)));

  const assertMesh = async (page, mesh, mode, actors, drawable) => {
    await page.locator('#cito .cito-constellation, #cito .cito-route-list').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#cito .cito-route-list').count(), 0, `${mode}: drawable mesh fell back to the list`);
    assert.ok(await mesh.isVisible(), `${mode}: expected a visible constellation`);
    const ink = await mesh.evaluate(measureCitoInk);
    assert.deepEqual([ink.width, ink.height], drawable, `${mode}: drawable dimensions`);
    assert.deepEqual([ink.actors, ink.directions, ink.capsules, ink.twins.length], [actors, actors * 2, actors, actors],
      `${mode}: ${JSON.stringify(ink)}`);
    assert.ok(ink.twins.every((gap) => gap >= 6), `${mode}: overlapping opposing lanes: ${ink.twins}`);
    await assertCubicRoutes(mesh);
    assert.deepEqual([ink.actorHits, ink.unbacked], [0, 0], `${mode}: ${JSON.stringify(ink)}`);
    await assertUnreadPills(mesh.locator('.edge-unread-badge rect'));
    const underlays = mesh.locator('path.edge-underlay + path.edge');
    assert.equal(await underlays.count(), ink.directions, mode);
    assert.ok(await underlays.evaluateAll((edges) => edges.every((edge) =>
      edge.previousElementSibling.getAttribute('d') === edge.getAttribute('d'))), `${mode}: bridge underlay must match its edge`);
  };

  await withPage(browser, viewports[4], async (page) => {
    await openDashboard(page, base, false);
    const dock = page.locator('#cito.cito-dock svg.cito-constellation');
    for (const selected of [false, true]) {
      if (selected) await page.locator('.agent-row[data-state="blocked"]').filter({ hasText: '2 release-checks:main' }).click();
      const mode = selected ? 'blocked-selected dock' : 'unselected dock';
      await assertMesh(page, dock, mode, 6, [563, 237]);
      assert.ok(await dock.evaluate((svg) => svg.parentNode.scrollHeight <= svg.parentNode.clientHeight), mode);
      assert.match(await dock.getAttribute('aria-label'), /\+2 active\/unread omitted/);
      assert.equal(await dock.locator('.edge.focused').count() > 0, selected, mode);
    }
  });
  for (const [index, drawable] of [[4, [563, 380]], [5, [526, 298]], [6, [796, 985]], [7, [720, 938]]]) {
    const viewport = viewports[index];
    const [width, height] = viewport;
    const mode = `${width}×${height} expanded`;
    const landscape = index === 4 || index === 5;
    for (const selected of landscape ? [false, true] : [false]) {
      const from = landscape ? `${mode} from ${selected ? 'blocked-selected' : 'unselected'} dock` : mode;
      await t.test(from, () => withPage(browser, viewport, async (page) => {
        await openDashboard(page, base, false);
        const mesh = page.locator('#cito svg.cito-constellation');
        if (!landscape) {
          await tab(page, 'Cito').click();
          await assertMesh(page, mesh, mode, 8, drawable);
          return;
        }
        if (selected) await page.locator('.agent-row[data-state="blocked"]').filter({ hasText: '2 release-checks:main' }).click();
        assert.equal(await page.locator('.agent-row[aria-pressed="true"]').count(), Number(selected), from);
        // Observe the scene left by the opening click before another event can repaint it.
        const first = await page.locator('#cito .cito-expand').evaluate((button) => {
          button.click();
          const cito = document.querySelector('#workbench > #cito');
          const svg = cito.querySelector('.cito-constellation');
          return { viewBox: svg?.getAttribute('viewBox') ?? null, actors: svg?.querySelectorAll('.cito-actor').length ?? 0,
            routes: cito.querySelectorAll('.cito-canonical-route').length };
        });
        assert.deepEqual(first, drawable ? { viewBox: `0 0 ${drawable.join(' ')}`, actors: 8, routes: 0 } :
          { viewBox: null, actors: 0, routes: 8 }, `${from}: first paint`);

        const checkScene = async (phase) => {
          if (drawable) await assertMesh(page, mesh, `${from}: ${phase}`, 8, drawable);
          else {
            assert.equal(await mesh.count(), 0, `${from}: ${phase}`);
            assert.ok(await page.locator('#cito .cito-route-list').isVisible(), `${from}: ${phase}`);
            assert.equal(await page.locator('#cito .cito-canonical-route').count(), 8, `${from}: ${phase}`);
          }
        };
        await checkScene('first paint');
        // Change the real ledger payload without changing its row count or topology.
        const preview = `Handoff refreshed ${width}-${Number(selected)}`;
        execFileSync('sqlite3', ['-init', devNull, '-batch', '-bail', citoDb,
          `UPDATE local_signals SET message = '${preview}' WHERE signal_id = 'tablet-in-1'`], { timeout: 2_000 });
        await page.locator('#cito .signal-preview').getByText(preview, { exact: false }).waitFor();
        await checkScene('after SSE');
      }));
    }
  }
})));

test('twelve-actor SQLite mesh across tight portrait, tablet, desktop, and TV', {
  skip: !playwrightModule, timeout: 45_000,
}, () => withHub({ rich: true, releaseChecks: true }, (fixture) =>
  withChromium((browser) => verifyDenseCitoPacking(browser, fixture))));

test('Chromium keeps a 12-actor cross-host constellation on laptop, tablet TV, 1080p and 4K docks', {
  skip: !playwrightModule, timeout: 35_000,
}, () => withHub({ rich: true, releaseChecks: true }, ({ base, request, citoDb, updateInventory }) => withChromium(async (browser) => {
  await updateInventory({ citoTx: [], panelMesh: null, spotlightPlan: densePlan,
    blockedKind: 'auth', reason: 'Sign in to the release registry to proceed.' });
  execFileSync('sqlite3', ['-init', devNull, '-batch', '-bail', citoDb, `
DELETE FROM local_signals;
DELETE FROM local_listeners WHERE listener_id NOT IN ('human','alice');
WITH RECURSIVE n(i) AS (VALUES(2) UNION ALL SELECT i+1 FROM n WHERE i<5)
INSERT INTO local_listeners SELECT 'work','local-'||i,'public-'||i,NULL,NULL,'Release Engineering Coordinator '||i,'ACTIVE',NULL,'pi' FROM n;
WITH RECURSIVE n(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM n WHERE i<11)
INSERT INTO local_signals SELECT 'work','receipt-'||i,
  CASE (i+i/6)%6 WHEN 0 THEN 'human' WHEN 1 THEN 'alice' ELSE 'local-'||((i+i/6)%6) END,
  'remote-'||(i%6), CASE i%6 WHEN 0 THEN 'FleetDashboard Architect' WHEN 1 THEN 'diffliquidtwin-architect'
    ELSE 'Regional Deployment Coordinator '||(i%6) END,
  'Handoff received',strftime('%Y-%m-%dT%H:%M:%fZ','now','-'||i||' seconds'),0,NULL,'RECEIVED',NULL FROM n;
`], { timeout: 2_000 });
  const sizes = [[1440, 900, false, 2, false], [1470, 850, false, 2, false], [1133, 744, true, 2, true],
    [1133, 660, true, 2, true], viewports[1], viewports[0]];
  for (const viewport of sizes) await withPage(browser, viewport, async (page) => {
    const [width, height, tv, , touch] = viewport;
    const screen = `${width}×${height} ${tv ? 'TV' : 'desktop'}`;
    await openDashboard(page, base, tv);
    const dock = page.locator('#cito.cito-dock');
    const mesh = dock.locator('svg.topology');
    await dock.locator('.cito-title').getByText(/12 actors · 12 unread/).waitFor();
    const { cito } = await (await request('/api/snapshot')).json();
    assert.deepEqual([cito.actors.length, cito.routes.length, cito.signals.length], [12, 12, 12]);
    assert.equal(await dock.locator('.cito-route-list').count(), 0, screen);
    assert.ok(await mesh.isVisible(), screen);
    const ink = await mesh.evaluate(measureCitoInk);
    assert.equal(ink.actors, width === 3840 ? 10 : 6, screen);
    assert.ok(ink.height >= (width === 3840 ? 300 : width === 1920 ? 200 : 132), screen);
    assert.ok(ink.directions > 0, screen);
    assert.deepEqual([ink.actorHits, ink.unbacked], [0, 0], `${screen}: ${JSON.stringify(ink)}`);
    const chrome = () => dock.evaluate((node) => {
      const box = (el) => el.getBoundingClientRect();
      const dock = box(node);
      const header = node.querySelector('.cito-head');
      const items = [...header.children].filter((el) => el.getClientRects().length);
      const ink = items.flatMap((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return [...range.getClientRects()];
      });
      const svg = box(node.querySelector('svg.topology'));
      const rows = [...node.querySelectorAll('.cito-signal:not([hidden])')];
      const expand = node.querySelector('.cito-expand');
      return { headerH: box(header).height, hit: expand ? [box(expand).width, box(expand).height] : [], svgH: svg.height,
        dockH: dock.height, scroll: node.scrollHeight - node.clientHeight,
        headFits: ink.every((rect) => rect.left >= dock.left && rect.right <= dock.right && rect.bottom <= svg.top) &&
          items.every((el, i) => items.slice(i + 1).every((other) => {
            const a = box(el), b = box(other);
            return a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
          })),
        rows: rows.map((row) => {
          const route = row.querySelector('.cito-route');
          const preview = row.querySelector('.signal-preview');
          return { height: box(row).height, fits: box(row).top >= svg.bottom && box(row).bottom <= dock.bottom + 0.5 &&
            box(route).right <= box(preview).left && getComputedStyle(route).whiteSpace === 'nowrap', title: row.title };
        }) };
    });
    const layout = await chrome();
    assert.ok(layout.headFits && layout.scroll <= 0, `${screen}: ${JSON.stringify(layout)}`);
    assert.ok(layout.headerH <= (width === 3840 ? 64 : touch || tv ? 44 : 28), `${screen}: ${JSON.stringify(layout)}`);
    if (!tv) assert.equal(layout.hit[1], 28, screen);
    if (touch) assert.equal(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), true, screen);
    assert.equal(layout.rows.length, touch ? 1 : 2, screen);
    assert.ok(layout.rows.every(({ fits }) => fits), `${screen}: ${JSON.stringify(layout)}`);
    assert.match(layout.rows[0].title, /FleetDashboard Architect → @Human/, screen);
    if (tv) {
      const telemetry = await page.locator('#workbench').evaluate((port) => {
        const bounds = port.getBoundingClientRect();
        const selectors = ['.vitals-strip', '.action-ticket', '.subagents tbody tr', '.spotlight-plan h4', '.trail h4', '#pulse'];
        return selectors.flatMap((selector) => {
          const box = port.querySelector(selector)?.getBoundingClientRect();
          return !box || box.height === 0 || box.top < bounds.top || box.bottom > bounds.bottom + 0.5 ?
            [{ selector, beyond: box && box.bottom - bounds.bottom, height: bounds.height }] : [];
        });
      });
      assert.deepEqual(telemetry, [], `${screen}: operational telemetry clipped or missing`);
    }
    if (width === 1440 || width === 1920) {
      // Leave exactly enough space for the compact constellation with one row,
      // but not two. Check that the second row returns on the same scene.
      const limit = Math.round(layout.dockH - layout.svgH + 132 - layout.rows[1].height + 2);
      const style = await page.addStyleTag({ content: `#cito.cito-dock { min-height: ${limit}px; max-height: ${limit}px; }` });
      await page.setViewportSize({ width, height: height - 1 });
      await page.waitForFunction(() => document.querySelectorAll('#cito .cito-signal:not([hidden])').length === 1);
      const trimmed = await chrome();
      assert.ok(trimmed.svgH >= 132 && trimmed.svgH < 132 + layout.rows[1].height && trimmed.scroll <= 0 &&
        trimmed.rows[0].fits, `${screen}: ${JSON.stringify(trimmed)}`);
      await style.evaluate((node) => node.remove());
      await page.setViewportSize({ width, height });
      await page.waitForFunction(() => document.querySelectorAll('#cito .cito-signal:not([hidden])').length === 2);
      assert.ok(await mesh.isVisible(), screen);
    }
  });
})));

test('Chromium settles the boxed-in reciprocal Cito cycle without long tasks', {
  skip: !playwrightModule, timeout: 20_000,
}, (t) => withHub({ rich: true }, ({ base, request }) => withChromium(async (browser) => {
  const cycles = [
    ['Observability', (i) => `p${i} Observability Engineering Coordinator`],
    ['ReleaseCoordinator', (i) => `ReleaseCoordinator Stage${i}`],
  ];
  for (const [cycle, label] of cycles) await withPage(browser, [744, 680, false, 2, true], async (page) => {
    const nowMs = Date.now();
    const nodes = Array.from({ length: 12 }, (_, i) => ({ id: i ? `peer-5-${i}` : 'human',
      label: i ? label(i) : 'Human', hub: 'work', rail: i < 6 ? 'local' : 'remote', kind: i ? 'peer' : 'human' }));
    const sqliteSignals = nodes.flatMap(({ id }, i) => {
      const next = nodes[(i + 1) % nodes.length].id;
      return [[id, next], [next, id]].map(([from, to], lane) => ({ id: `receipt-${i}-${lane}`, hub: 'work',
        from, to, ts: nowMs - i * 1000, direction: 'inbound', unread: true, preview: 'Handoff received' }));
    });
    const cito = buildCitoModel({ nodes, sqliteSignals, nowMs, lifecycle: 'running', db_status: 'ok', source: 'sqlite', unreadCount: 24 });
    assert.deepEqual([cito.actors.length, cito.routes.length, cito.signals.length], [12, 12, 24]);
    const probe = `${base}/cito-timing-fixture`;
    await page.route(probe, (route) => route.fulfill({ contentType: 'text/html',
      body: '<!doctype html><link rel="stylesheet" href="/styles.css"><main>Cito timing fixture</main>' }));
    await page.goto(probe);
    const result = await page.evaluate(async (model) => {
      const { renderCito } = await import('/cito-graph.mjs');
      await document.fonts.ready;
      const timings = [];
      let viewBox, geometry, slots, omissions;
      for (let mount = 0; mount < 7; mount++) {
        await new Promise(requestAnimationFrame);
        const target = document.createElement('section');
        target.style.cssText = 'position:fixed;top:0;left:0;width:710px';
        document.body.append(target);
        const measure = () => {
          const start = performance.now();
          renderCito(target, model, false, true, { full: true, width: 710, height: 310 });
          target.getBoundingClientRect(); // Include terminal SVG/ledger layout.
          return performance.now() - start;
        };
        const fresh = measure();
        const svg = target.querySelector('svg.cito-constellation');
        const firstStroke = svg.querySelector('.edge');
        const cached = measure();
        if (svg.querySelector('.edge') !== firstStroke || !firstStroke) throw new Error('Expected a same-geometry cache hit');
        timings.push({ fresh, cached });
        viewBox = svg.getAttribute('viewBox');
        const freshGeometry = [...svg.querySelectorAll('.edge')].map((edge) => edge.getAttribute('d'));
        if (geometry && JSON.stringify(geometry) !== JSON.stringify(freshGeometry)) throw new Error('Non-deterministic route geometry');
        geometry = freshGeometry;
        const freshSlots = [...svg.querySelectorAll('.cito-actor')].map((actor) => {
          const { e, f } = actor.transform.baseVal.getItem(0).matrix;
          return [actor.querySelector('title').textContent, e, f];
        });
        if (slots && JSON.stringify(slots) !== JSON.stringify(freshSlots)) throw new Error('Non-deterministic actor slots');
        slots = freshSlots;
        omissions = target.querySelectorAll('[aria-label="Omitted Cito routes"] > li').length;
        target.remove();
      }
      return { timings, viewBox, strokes: geometry.length, slots, omissions };
    }, cito);
    const [cold, ...warmed] = result.timings;
    const ms = (value) => value.toFixed(1);
    t.diagnostic(`${cycle} Cito ${result.strokes} strokes, ${result.omissions} omissions; render ms: ` +
      `cold=${ms(cold.fresh)}; warmed=${warmed.map(({ fresh }) => ms(fresh)).join(', ')}; ` +
      `cache hits=${result.timings.map(({ cached }) => ms(cached)).join(', ')}`);
    assert.deepEqual([result.viewBox, result.strokes, result.omissions], ['0 0 710 310', cito.routes.length * 2, 0], cycle);
    // The 710×310 portrait fixture has a 3×4 grid. Non-human actors use
    // row-major cell centers (with label headroom); Human reserves the middle cell.
    const actorSlots = result.slots.filter(([label]) => label !== '@Human');
    assert.deepEqual(actorSlots.map(([label]) => label), cito.actors.filter(({ kind }) => kind !== 'human').map(({ label }) => label));
    const positions = [23, 100, 178, 255].flatMap((y) => [118, 355, 592].map((x) => [x, y]));
    positions.splice(4, 1);
    assert.deepEqual(actorSlots.map(([, x, y]) => [x, y]), positions);
    assert.deepEqual(result.slots.find(([label]) => label === '@Human'), ['@Human', 355, 108]);
    assert.ok(cold.fresh < 80 && warmed.every(({ fresh }) => fresh < 30) &&
      result.timings.every(({ cached }) => cached < 5), `${cycle}: ${JSON.stringify(result.timings)}`);

    // Hold the wire observation fixed while exercising the real resize and
    // rendering path, with the full Workbench and dashboard styles mounted.
    const snapshot = { ...await (await request('/api/snapshot')).json(), cito };
    await page.route(`${base}/api/snapshot`, (route) => route.fulfill({ json: snapshot }));
    await page.route(`${base}/api/stream?format=delta-v1`, (route) => route.fulfill({ contentType: 'text/event-stream',
      body: `event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n` }));
    await page.setViewportSize({ width: 734, height: 680 });
    await page.goto(classicUrl(base));
    await tab(page, 'Cito').click();
    const mesh = page.locator('#workbench #cito .cito-constellation');
    await mesh.locator('.cito-actor').nth(11).waitFor();
    assert.match(await page.locator('#cito .cito-title').textContent(), /12 actors · 24 unread$/);
    for (const width of [734, 735]) {
      await page.setViewportSize({ width, height: 680 });
      const before = await page.evaluate(async () => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const tasks = [];
        const observer = new PerformanceObserver((list) => tasks.push(...list.getEntries()));
        observer.observe({ type: 'longtask' });
        window.citoResizeMeasurement = () => {
          tasks.push(...observer.takeRecords());
          observer.disconnect();
          return tasks.map(({ duration }) => duration);
        };
        return document.querySelector('#cito svg.cito-constellation').getAttribute('viewBox');
      });
      await page.setViewportSize({ width: 744, height: 680 });
      await page.waitForFunction((previous) => {
        const box = document.querySelector('#cito svg.cito-constellation')?.getAttribute('viewBox');
        return innerWidth === 744 && box && box !== previous;
      }, before);
      const tasks = await page.evaluate(async () => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const tasks = window.citoResizeMeasurement();
        delete window.citoResizeMeasurement;
        return tasks;
      });
      t.diagnostic(`${cycle} Cito ${width}→744 resize long-task durations ms: ${JSON.stringify(tasks)}`);
      assert.ok(tasks.every((duration) => duration <= 50), `${cycle} ${width}→744: ${JSON.stringify(tasks)}`);
    }
  });
})));

async function verifyDenseCitoPacking(browser, { base, citoDb, request, updateInventory }) {
  await updateInventory({ citoTx: [] });
  execFileSync('sqlite3', ['-init', devNull, '-batch', '-bail', citoDb, `
DELETE FROM local_signals;
DELETE FROM local_listeners WHERE listener_id <> 'human';
-- Split peers across both admission classes. Bind one local listener to
-- the existing panel so its OSC badge does not take another local slot.
WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<5)
INSERT INTO local_listeners SELECT 'work','peer-'||i,'peer-public-'||i,CASE i WHEN 1 THEN 'alice-session' END,
  NULL,'ReleaseCoordinator Stage'||i,'ACTIVE',NULL,'pi' FROM n;
WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<11)
INSERT INTO local_signals SELECT 'work','stage-'||i,'human','peer-'||i,'ReleaseCoordinator Stage'||i,'Handoff '||i,
  strftime('%Y-%m-%dT%H:%M:%fZ','now','-'||i||' seconds'),0,NULL,'RECEIVED',NULL FROM n;
WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<30)
INSERT INTO local_signals SELECT 'work','burst-'||i,'human','peer-1','ReleaseCoordinator Stage1','Newest handoff '||i,
  strftime('%Y-%m-%dT%H:%M:%fZ','now'),0,NULL,'RECEIVED',NULL FROM n;
`], { timeout: 2_000 });
  for (const viewport of [viewports[0], viewports[1], viewports[6], viewports[7],
    ...[[1280, 1080], [1440, 1180], [544, 620], [560, 665], [584, 665], [600, 635], [610, 620]]
      .map(([w, h]) => [w, h, false, 2, true])]) {
    await withPage(browser, viewport, async (page) => {
      const [width, height, tv] = viewport;
      const screen = `${width}×${height}`;
      await openDashboard(page, base, tv);
      if (!tv) await tab(page, 'Cito').click();
      const mesh = page.locator('#cito svg.cito-constellation');
      await page.locator('#cito .cito-signal .signal-preview').filter({ hasText: /Newest handoff/ }).first().waitFor().catch(async (error) => {
        throw new Error(`${screen}: ${await page.locator('#cito').innerText()}`, { cause: error });
      });
      await mesh.waitFor().catch(async (error) => {
        const geometry = await page.locator('#cito').evaluate((node) => ({ top: node.getBoundingClientRect().top,
          chrome: [...node.children].map((child) => [child.className, child.getBoundingClientRect().height]),
          navTop: document.getElementById('views').getBoundingClientRect().top }));
        throw new Error(`${screen}: ${JSON.stringify(geometry)}`, { cause: error });
      });
      const ink = await mesh.evaluate(measureCitoInk);
      const { cito } = await (await request('/api/snapshot')).json();
      assert.equal(cito.routes.length, 11);
      assert.equal(cito.signals.length, 30);
      assert.equal(new Set(cito.signals.map(({ from, to }) => JSON.stringify([from, to]))).size, 1);
      const stamp = `${screen}: ${JSON.stringify(ink)}`;
      assert.deepEqual([ink.actorHits, ink.unbacked], [0, 0], stamp);
      assert.ok(ink.capsules > 0, stamp);
      await assertUnreadPills(mesh.locator('.edge-unread-badge rect'));
      if (tv || width >= 744) assert.equal(ink.actors, tv ? width >= 2560 ? 10 : 6 : 12, stamp);
      else {
        assert.ok(ink.actors >= 6 && await mesh.locator('.cito-actor-name').getByText(/…$/).count() > 0, stamp);
        if (width === 544) assert.deepEqual([ink.width, ink.height, ink.actors], [520, 297, 8], stamp);
      }
      // Every admitted actor in this fixture has exactly one route to Human.
      // Derive omissions from the visible actor set, not from surviving paths.
      assert.equal(ink.directions, ink.actors - 1, stamp);
      const admitted = await mesh.locator('.cito-actor > title').allTextContents();
      const directions = await mesh.locator('.edge > title').allTextContents();
      assert.deepEqual(directions.map((title) => title.replace(/ · \d+ unread$/, '')).sort(),
        admitted.filter((label) => label !== '@Human').map((label) => `${label.split(' · ')[0]} → @Human`).sort(), stamp);
      await assertCubicRoutes(mesh);
      const omitted = cito.routes.length - (ink.actors - 1);
      const overflow = [cito.topology_counts.standby_count ? `+${cito.topology_counts.standby_count} standby` : '',
        omitted ? `+${omitted} active/unread omitted` : ''].filter(Boolean).join(' · ');
      assert.equal(await page.locator('#cito .topology-overflow').textContent(), overflow, stamp);
      const list = page.locator('#cito .cito-route-list');
      if (tv || !omitted) assert.equal(await list.count(), 0, stamp);
      if (!tv) assert.equal(await page.locator('#cito .cito-signal .signal-preview').filter({ hasText: /Newest handoff/ }).count(), 30, stamp);
      if (width === 544) {
        assert.match(await page.locator('#cito .cito-title').textContent(), new RegExp(`12 actors · ${cito.unread_count} unread$`));
        assert.equal(overflow, '+4 active/unread omitted');
        assert.match(await mesh.getAttribute('aria-label'), /; \+4 active\/unread omitted$/);
        assert.equal(await list.getAttribute('aria-label'), 'Omitted Cito routes');
        const titles = await mesh.locator('.edge title').allTextContents();
        const omittedRows = [8, 9, 10, 11].map((stage) => [[`ReleaseCoordinator Stage${stage}`, '@Human'], ' · •1 unread']);
        assert.ok(omittedRows.every(([[from]]) => !titles.some((title) => title.startsWith(`${from} →`))));
        assert.deepEqual(await list.locator('li:visible').evaluateAll((rows) => rows.map((row) => [
          [...row.querySelectorAll('.peer-handle')].map((handle) => handle.textContent), row.querySelector('.signal-unread').textContent,
        ])), omittedRows);
        for (const row of await list.locator('li').all()) {
          assert.ok(await row.evaluate((node) => {
            node.scrollIntoView({ block: 'center' });
            const { top, bottom, right } = node.getBoundingClientRect();
            return top >= 0 && bottom <= document.getElementById('views').getBoundingClientRect().top &&
              right <= document.documentElement.clientWidth;
          }), 'Each omitted route must be reachable above the fixed tabs');
        }
        await page.setViewportSize({ width: 744, height: 1133 });
        await mesh.filter({ has: page.locator('.edge title').getByText(/Stage11/) }).waitFor();
        assert.equal(await mesh.locator('.cito-actor').count(), 12);
        assert.equal(await list.count(), 0);
      }
      if (width === 1280) {
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        // Live covers Rex; the independently polled Cito ledger can still be stale.
        await page.locator('#connection').filter({ hasText: /^Live$/ }).waitFor();
        await assertDash(page.locator('#cito svg.cito-constellation:not(.stale)'), 'none');
        await page.locator('#pause').click();
        assert.equal(await page.locator('#connection').textContent(), 'Paused');
        await assertDash(mesh.and(page.locator('.stale')), '6px, 5px');
      }
    });
  }
}

test('Chromium separates Stage and Cito missions by repository when sharing a plan project without cwd', {
  skip: !playwrightModule, timeout: 20_000,
}, () => withHub({ rich: true, releaseChecks: true }, ({ base, updateInventory, request }) => withChromium((browser) =>
  withPage(browser, viewports[3], async (page) => {
    await updateInventory({ releaseRepo: 'search' });
    await openDashboard(page, base, false);
    await page.locator('#group').selectOption('mission');
    const heading = (name) => page.locator('#roster .divider-label').filter({ hasText: name });
    await heading(/^billing · 1$/).waitFor();
    await heading(/^search · 1$/).waitFor();
    const { panels } = await (await request('/api/snapshot')).json();
    assert.deepEqual(panels.filter(({ plan }) => plan?.project === 'Release').map(({ host_id, repo_name, cwd }) =>
      [host_id, repo_name, cwd]).sort(), [['workstation', 'billing', ''], ['workstation', 'search', '']]);
    await tab(page, 'Cito').click();
    const graph = page.locator('#cito svg.cito-constellation');
    await graph.locator('.cito-actor-repo').getByText('billing', { exact: true }).waitFor();
    await graph.locator('.cito-actor-repo').getByText('search', { exact: true }).waitFor();
    assert.equal(await graph.locator('.cito-project-arc').count(), 0);

    await updateInventory({ releaseRepo: 'billing' });
    await graph.locator('.cito-project-arc').waitFor({ state: 'attached' });
    assert.equal(await graph.locator('.cito-project-arc').count(), 1);
    const ribbon = page.locator('#roster .mission-ribbon');
    await ribbon.filter({ hasText: /^billing · 2 active · 0 standby/ }).waitFor();

    await updateInventory({ releaseRepo: null });
    await ribbon.filter({ hasText: /^Release agent · 2 active · 0 standby/ }).waitFor();
    const release = (await (await request('/api/snapshot')).json()).panels.filter(({ plan }) => plan?.project === 'Release');
    assert.equal(release.length, 2);
    assert.ok(release.every(({ cwd, repo_name }) => !cwd && !repo_name));
    await graph.locator('.cito-project-arc').waitFor();
    await updateInventory({ releaseRepo: null, releaseTitle: 'Renamed release agent' });
    await page.locator('#roster .agent-row[title^="2 Renamed release agent"]').waitFor();
    assert.equal(await ribbon.count(), 1);
    assert.equal(await ribbon.locator('.divider-counts').textContent(), '· 2 active · 0 standby');
    assert.equal(await graph.locator('.cito-project-arc').count(), 1);
    assert.ok(await graph.locator('.cito-project-arc').isVisible());
  }))));

test('Chromium protects Mission counts and phase progress beside an elided phone title', {
  skip: !playwrightModule, timeout: 20_000,
}, () => withHub({ rich: true }, ({ base, updateInventory }) => withChromium((browser) =>
  withPage(browser, viewports[8], async (page) => {
    const repo = 'release-checks-for-a-long-repository-name';
    await updateInventory({ mission: true, phoneMission: true, panelCwd: `/home/alice/${repo}` });
    await openDashboard(page, base, false);
    await page.locator('#group').selectOption('mission');
    const ribbon = page.locator('.mission-ribbon').filter({ hasText: repo });
    await ribbon.waitFor();
    for (const width of [390, 429]) {
      await page.setViewportSize({ width, height: 844 });
      assert.equal(await ribbon.locator('.divider-counts').textContent(), '· 3 active · 2 standby');
      assert.equal(await ribbon.locator('.row-progress').textContent(), 'v8 · 2/7 · +2p');
      const fits = await ribbon.evaluate((node) => {
        const { left, right } = node.getBoundingClientRect();
        const title = node.querySelector('.divider-label');
        return title.clientWidth > 0 && title.scrollWidth > title.clientWidth &&
          [...node.querySelectorAll('.divider-counts, .row-progress')].every((part) => {
            const bounds = part.getBoundingClientRect();
            return part.clientWidth > 0 && part.scrollWidth <= part.clientWidth && bounds.left >= left && bounds.right <= right;
          });
      });
      assert.ok(fits, `${width}px: Mission metadata must fit while only the title elides`);
    }
  }))));

test('Chromium keeps four SQLite local handoffs readable through Expand at both landscape tablet sizes', {
  skip: !playwrightModule, timeout: 30_000,
}, () => withHub({ rich: true, tabletHandoffs: true }, ({ base, request }) => withChromium(async (browser) => {
  const screenshots = await mkdtemp(join(tmpdir(), 'fleet-png-'));
  try {
    for (const viewport of viewports.filter(([width]) => width === 1210 || width === 1133)) {
      await withPage(browser, viewport, async (page) => {
        await openDashboard(page, base, false);
        await page.locator('[data-counter="unread_count"]').filter({ hasText: /^4$/ }).waitFor();
        const { cito } = await (await request('/api/snapshot')).json();
        assert.equal(cito.source, 'sqlite');
        const local = new Set(cito.actors.filter(({ rail }) => rail === 'local').map(({ id }) => id));
        assert.equal(local.size, 6);
        const unread = cito.routes.filter((edge) => edge.unread);
        assert.equal(unread.length, 4);
        assert.ok(unread.every(({ from, to }) => local.has(from) && local.has(to)));

        await constrainDock(page, { width: 455, height: 99 });
        const docked = page.locator('#cito.cito-dock .cito-canonical-route').filter({ hasText: /•1 unread/ });
        assert.equal(await docked.count(), 4);
        const { total, shown, overflow } = await measureDockFallback(page);
        assert.ok(shown < 4, 'The long labels leave too little dock space for every unread handoff');
        assert.equal(overflow, `+${total - shown} active/unread omitted`);
        await page.addStyleTag({ content: '#workbench.view-cito #cito { max-width: 479px; }' });
        await page.locator('.cito-expand').click();
        const routes = page.locator('#workbench #cito .cito-canonical-route:visible').filter({ hasText: /•1 unread/ });
        await routes.nth(3).waitFor();
        assert.equal(await routes.count(), 4);
        assert.ok((await routes.allTextContents()).some((route) => route.includes('Serpens')));
        assert.equal(await routes.evaluateAll((rows) => rows.every((row) =>
          row.scrollWidth <= row.clientWidth && parseFloat(getComputedStyle(row).fontSize) >= 12)), true);
        await page.screenshot({ path: join(screenshots, `${viewport[0]}x${viewport[1]}-handoffs.png`), scale: 'css' });
      });
    }
  } finally { await rm(screenshots, { recursive: true, force: true }); }
})));

test('Chromium eases into verified idle and wakes immediately', {
  skip: !playwrightModule, timeout: 45_000,
}, async () => {
  let publish;
  const idle = { v: 1, bootstrapping: false, stale: false, hosts: [{ host_id: 'workstation', reachable: true }], panels: [],
    summary: { working: 0, blocked: 0, idle: 0, complete_inventory: true, reminders: 0 } };
  const hub = createHttpServer({ version: packageVersion, rexCollector: {
    getSnapshot: () => idle, subscribe: (send) => { publish = send; return () => {}; },
    setConnectedClients: () => {}, wake: async () => {},
  } });
  try {
    await listenWithHandover(hub.server, { bind: loopback, port: 0 });
    const base = `http://${loopback}:${hub.server.address().port}`;
    await withChromium((browser) => withPage(browser, viewports[2], async (page) => {
      const time = Date.now();
      await page.clock.install({ time });
      await page.clock.pauseAt(time + 1000);
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await openDashboard(page, base, true);
      const reminders = page.locator('[data-counter="reminders"]');
      for (let i = 1; i <= 26; i++) {
        await page.clock.fastForward(i === 26 ? 29_900 : 30_000);
        publish({ ...idle, summary: { ...idle.summary, reminders: i % 2 } });
        await reminders.filter({ hasText: new RegExp(`^${i % 2}$`) }).waitFor();
        if (i === 5) assert.equal(await page.locator('html.quiet-gallery').count(), 0);
        if (i === 13) assert.equal(await page.locator('#gallery-dateline').textContent(), 'All 0 agents nominal · 1 reminder');
        if (i === 6) {
          await page.locator('html.quiet-gallery').waitFor({ state: 'attached' });
          assert.equal(await page.locator('#gallery-dateline').textContent(), 'All 0 agents nominal');
          assert.equal(await page.locator('html.gallery-dim').count(), 0);
          await page.locator('body').dispatchEvent('keydown', { key: 'ChannelUp', bubbles: true }); // No roster page to move to.
          assert.equal(await page.locator('html.quiet-gallery, html.gallery-dim').count(), 0);
          assert.equal(await page.locator('#wall.tv-active').count(), 0, 'root Back must not pin Stage');
        }
      }
      assert.equal(await page.locator('html.gallery-dim').count(), 0);
      await page.clock.runFor(120);
      await page.locator('html.gallery-dim').waitFor({ state: 'attached' });
      assert.equal((await themeReadings(page)).transition, '0.24s, 0.24s, 0.24s');
      await page.clock.resume();
      await page.waitForFunction(() => getComputedStyle(document.body).backgroundColor === 'rgb(223, 218, 208)');
      await page.locator('body').dispatchEvent('keydown', { key: 'ChannelDown', bubbles: true }); // Wakes a dim gallery too.
      const awake = await themeReadings(page);
      assert.equal(await page.locator('html.quiet-gallery, html.gallery-dim').count(), 0);
      assert.equal(awake.ground, 'rgb(244, 241, 234)');
      assert.equal(awake.transition, '0s');
      await page.locator('#pause').click();

      await page.setViewportSize({ width: 3840, height: 2160 });
      const first = page.locator('#roster .agent-row').first();
      const group = page.locator('#chip-group:focus');
      const ambient = () => page.locator('#wall:not(.tv-active) #focus-mode').filter({ hasText: /^Auto$/ }).waitFor();
      await page.keyboard.press('Escape'); // Pause chip -> empty Stage's recovery control.
      await group.waitFor();
      await page.keyboard.press('Escape');
      await ambient();
      await page.keyboard.press('ArrowDown');
      await group.waitFor();
      await page.keyboard.press('Escape');
      await ambient();
      for (const count of [18, 1]) {
        const panels = Array.from({ length: count }, (_, i) => ({ panel_key: `idle-${i}`, host_id: 'workstation',
          repo_name: `idle-${i}`, effective_state: 'idle' }));
        publish({ ...idle, panels, summary: { ...idle.summary, idle: count } });
        await page.waitForFunction((count) => document.querySelectorAll('#roster .agent-row[data-idle="true"]').length === count, count);
        for (const key of ['ArrowDown', 'Enter', 'ArrowUp']) {
          await page.keyboard.press(key);
          await first.and(page.locator('[aria-pressed="true"]:focus')).waitFor();
          await page.keyboard.press('Escape');
          await ambient();
        }
      }
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowUp');
      await group.waitFor();
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Enter'); // Active excludes the idle row.
      await page.locator('#empty-roster').filter({ hasText: /^No matching panels$/ }).waitFor();
      await page.keyboard.press('ArrowDown');
      await group.waitFor();

      await page.setViewportSize({ width: 1440, height: 850 });
      const hosts = ['workstation', 'runner', 'lab', 'vault'].map((host_id) => ({ host_id, reachable: host_id !== 'vault',
        complete_inventory: host_id !== 'vault', load_level: host_id === 'workstation' ? 'elevated' : 'nominal' }));
      const aged = Array.from({ length: 12 }, (_, i) => ({ panel_key: `aged-${i}`, host_id: 'workstation',
        repo_name: `agent-${i}`, age_sec: 1200, effective_state: 'idle',
        ...(i === 0 ? { stale: true, session_label: 'Long local session '.repeat(8) } : i === 1 ? { meta: { rem: 2 } } : {}) }));
      publish({ ...idle, hosts, panels: aged, summary: { ...idle.summary, idle: aged.length, reminders: 2 } });
      const strip = page.locator('#host-strip');
      await strip.getByText('+1 hosts · 1 offline/stale', { exact: true }).waitFor();
      assert.equal(await strip.locator('button').count(), 0);
      const names = () => strip.locator('.host-name').evaluateAll((nodes) => nodes.map((node) => node.title));
      assert.deepEqual(await names(), ['workstation', 'runner', 'lab']);
      for (const hostId of ['workstation', 'runner', 'lab', 'vault']) {
        await page.locator('#chip-host').click();
        assert.equal(await page.locator('#host-filter').inputValue(), 'host:' + hostId);
      }
      assert.deepEqual(await names(), ['workstation', 'runner', 'vault']);
      assert.equal(await strip.locator('.host-overflow').textContent(), '+1 hosts');
      await page.locator('#chip-host').click();
      assert.equal(await page.locator('#host-filter').inputValue(), 'all');
      const host = strip.locator('.host-row').filter({ has: page.locator('.host-name[title="workstation"]') });
      const counts = host.locator('.host-counts');
      assert.equal(await counts.textContent(), '0/0/12');
      assert.ok(await counts.evaluate((node) => {
        const count = node.getBoundingClientRect();
        const readings = node.nextElementSibling.getBoundingClientRect();
        return node.scrollWidth <= node.clientWidth && (count.right <= readings.left || count.bottom <= readings.top + 0.5);
      }));
      for (const filter of ['Urgent', 'Working', 'All']) {
        await page.locator('#chip-filter').click();
        assert.equal(await page.locator('#chip-filter').textContent(), `Show: ${filter}`);
      }
      await page.locator('.idle-exception[aria-label="Reminders: 2"]').waitFor();
      const pills = page.locator('#standby-hangar .standby-row');
      const pillCount = await pills.count();
      assert.ok(pillCount > 2);
      await pills.first().focus();
      for (const [key, order] of [['ArrowDown', Array.from({ length: pillCount - 1 }, (_, i) => i + 1)],
        ['ArrowUp', Array.from({ length: pillCount - 1 }, (_, i) => pillCount - i - 2)]]) {
        for (const i of order) {
          await page.keyboard.press(key);
          await pills.nth(i).and(page.locator(':focus[aria-pressed="true"]')).waitFor();
        }
      }
      const pinnedPill = await pills.first().elementHandle();
      const inserted = Array.from({ length: 14 }, (_, i) => ({ panel_key: `work-${i}`, host_id: 'workstation',
        repo_name: `work-${i}`, effective_state: 'working' }));
      publish({ ...idle, hosts, panels: [...inserted, ...aged], summary: { ...idle.summary, working: inserted.length, idle: aged.length } });
      await page.locator('#page').filter({ hasText: /^Page [2-9]/ }).waitFor();
      assert.ok(await pinnedPill.evaluate((node) => node === document.activeElement && node.parentElement.id === 'standby-hangar'));
      publish({ ...idle, hosts, panels: aged, summary: { ...idle.summary, idle: aged.length, reminders: 2 } });
      await page.locator('#page').filter({ hasText: /^Page 1\// }).waitFor();
      const stale = page.locator('.agent-row').filter({ has: page.locator('.idle-exception[aria-label="Stale"]') });
      await stale.click();
      assert.equal(await page.locator('.wb-stale').textContent(), 'STALE');
      assert.ok(await page.locator('.wb-anchor').evaluate((node) => {
        const [session, badge] = node.children;
        const bounds = node.getBoundingClientRect();
        const ink = badge.getBoundingClientRect();
        return session.scrollWidth > session.clientWidth && badge.scrollWidth <= badge.clientWidth &&
          ink.right <= bounds.right && ink.left >= session.getBoundingClientRect().right;
      }), 'STALE remains readable beside an elided session');
    }));
  } finally { await hub.close(); }
});

test('Chromium shows an unbroken STALE badge for empty SQLite Cito, but stays quiet without a DB', {
  skip: !playwrightModule, timeout: 30_000,
}, () => withChromium(async (browser) => {
  for (const quietCitoDb of ['sqlite', 'absent']) {
    const emptySqlite = quietCitoDb === 'sqlite';
    await withHub({ quietCitoDb }, async ({ base, request }) => {
      const { cito } = await (await request('/api/snapshot')).json();
      assert.deepEqual([cito.lifecycle, cito.db_status, cito.source, cito.unread_count],
        emptySqlite ? ['unloaded', 'ok', 'sqlite', 0] : ['unloaded', 'disabled', 'disabled', 0]);
      assert.deepEqual([cito.actors, cito.routes, cito.signals], [[], [], []]);
      const checkCito = async (page, tv) => {
        await openDashboard(page, base, tv);
        assert.equal(await page.locator('#connection').textContent(), 'Live');
        if (!tv) await tab(page, 'Cito').click();
        const dock = page.locator(tv ? '#cito.cito-dock' : '#workbench.view-cito #cito');
        const stale = dock.locator('.cito-status').getByText('STALE', { exact: true });
        const quiet = dock.getByText('No Cito activity available', { exact: true });
        assert.equal(await dock.count(), 1);
        if (emptySqlite) {
          await stale.waitFor({ state: 'visible' });
          assert.equal(await quiet.count(), 0);
        } else {
          if (tv) await dock.waitFor({ state: 'hidden' });
          else await quiet.waitFor({ state: 'visible' });
          assert.equal(await stale.count(), 0);
        }
      };
      await withPage(browser, viewports[1], (page) => checkCito(page, true));
      await withPage(browser, viewports[3], (page) => checkCito(page, false));
      if (emptySqlite) await withPage(browser, viewports[8], async (page) => {
        await page.clock.install();
        await page.route('**/api/stream?format=delta-v1', () => {}); // Snapshot boot succeeds before the SSE watchdog expires.
        await page.goto(classicUrl(base));
        await page.locator('#fleet-counts [data-counter="working"][data-count="0"]').waitFor();
        await page.clock.fastForward(36_000);
        await page.locator('#connection').getByText('Offline · reconnecting…', { exact: true }).waitFor();
        await tab(page, 'Cito').click();
        const stale = page.locator('#cito .cito-status').getByText('STALE', { exact: true });
        await stale.waitFor();
        const layout = await stale.evaluate((badge) => {
          const range = document.createRange();
          range.selectNodeContents(badge);
          const head = badge.closest('.cito-head');
          const { flexShrink, whiteSpace } = getComputedStyle(badge);
          return { lines: range.getClientRects().length, overflow: head.scrollWidth - head.clientWidth, flexShrink, whiteSpace };
        });
        assert.deepEqual(layout, { lines: 1, overflow: 0, flexShrink: '0', whiteSpace: 'nowrap' });
      });
    });
  }
}));

test('Chromium revokes gallery dim on Cito daemon loss and requires a fresh idle dwell after SSE recovery', {
  skip: !playwrightModule, timeout: 120_000, // The real hub publishes at most one SSE frame per second.
}, async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'fleet-cito-idle-'));
  const citoDb = join(scratch, 'state.sqlite');
  let daemonStatus = 200;
  const daemon = createServer((_req, res) => res.writeHead(daemonStatus).end('{"ok":true}'));
  let hub;
  try {
    seedCito(citoDb, {});
    execFileSync('sqlite3', ['-init', devNull, '-batch', '-bail', citoDb,
      'UPDATE local_signals SET acknowledged_at_ms = 1'], { timeout: 2_000 });
    await listenWithHandover(daemon, { bind: loopback, port: 0 });
    let publish;
    let idle = { v: 1, bootstrapping: false, stale: false, hosts: [{ host_id: 'workstation', reachable: true }], panels: [],
      summary: { working: 0, blocked: 0, idle: 0, complete_inventory: true, reminders: 0 } };
    const citoCollector = createCitoCollector({ citoPort: daemon.address().port, citoDb, citoHub: '' });
    hub = createHttpServer({ version: packageVersion, citoCollector, citoPollMs: 500, rexCollector: {
      getSnapshot: () => idle, subscribe: (send) => { publish = send; return () => {}; },
      setConnectedClients: () => {}, wake: async () => {},
    } });
    await listenWithHandover(hub.server, { bind: loopback, port: 0 });
    const base = `http://${loopback}:${hub.server.address().port}`;
    const assertCitoState = async (lifecycle, dbStatus, source) => {
      const { cito } = await (await fetch(base + '/api/snapshot', { signal: AbortSignal.timeout(4_000) })).json();
      assert.deepEqual([cito.lifecycle, cito.db_status, cito.source, cito.unread_count], [lifecycle, dbStatus, source, 0]);
    };
    await withChromium(async (browser) => {
      const onTv = (run) => withPage(browser, viewports[1], async (page) => {
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        const time = Date.now();
        await page.clock.install({ time });
        await page.clock.pauseAt(time + 1000);
        await openDashboard(page, base, true);
        // Keep the app's 35s observation watchdog alive with real SSE frames.
        const advance = async (minutes) => {
          for (let i = 0; i < minutes * 2; i++) {
            await page.clock.fastForward(30_000);
            const reminders = 1 - idle.summary.reminders;
            idle = { ...idle, summary: { ...idle.summary, reminders } };
            publish(idle);
            await page.locator(`[data-counter="reminders"][data-count="${reminders}"]`).waitFor();
          }
        };
        await run({ page, advance, dim: page.locator('html.gallery-dim'), mesh: page.locator('#cito svg.topology'),
          stale: page.locator('#cito .cito-status').getByText('STALE', { exact: true }) });
        assert.equal(await page.locator('#connection').textContent(), 'Live');
      });
      await onTv(async ({ page, advance, dim, mesh, stale }) => {
        await mesh.waitFor();
        // The compact ledger keeps both long signals below the constellation.
        assert.ok(await mesh.evaluate((svg) => svg.viewBox.baseVal.height >= 200 &&
          svg.parentElement.scrollHeight <= svg.parentElement.clientHeight));
        assert.equal(await page.locator('#cito .cito-signal:visible').count(), 2);
        assert.match(await page.locator('#cito .topology-overflow').textContent(), /omitted/);
        await assertCitoState('running', 'ok', 'sqlite');
        await assertDash(mesh, 'none');
        await advance(10);
        await dim.waitFor({ state: 'attached' });
        await assertDash(mesh, '6px, 5px');
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await assertDash(mesh, '6px, 5px');
        daemonStatus = 503;
        await stale.waitFor({ state: 'visible' });
        assert.equal(await mesh.isVisible(), true);
        assert.match(await mesh.getAttribute('class'), /\bstale\b/);
        assert.equal(await dim.count(), 0, 'Cito loss must wake the TV without advancing the clock');
        await assertDash(mesh, '6px, 5px');
        await assertCitoState('unloaded', 'ok', 'sqlite');
      });
      await onTv(async ({ advance, dim, mesh, stale }) => {
        await stale.waitFor({ state: 'visible' });
        await advance(10.5);
        assert.equal(await dim.count(), 0, 'Unloaded SQLite Cito must block dim at startup');
        daemonStatus = 200;
        await stale.waitFor({ state: 'detached' });
        assert.equal(await mesh.isVisible(), true);
        await assertCitoState('running', 'ok', 'sqlite');
        await advance(9);
        assert.equal(await dim.count(), 0, 'Recovery must start a fresh idle dwell');
        await advance(1);
        await dim.waitFor({ state: 'attached' });

        daemonStatus = 503;
        await rm(citoDb);
        await mesh.waitFor({ state: 'hidden' });
        await assertCitoState('unloaded', 'disabled', 'disabled');
      });
      await onTv(async ({ advance, dim, mesh, stale }) => {
        await advance(10);
        await dim.waitFor({ state: 'attached' });
        assert.equal(await mesh.count(), 0);
        assert.equal(await stale.count(), 0);
      });
    });
  } finally {
    try { await hub?.close(); }
    finally {
      try { await new Promise((resolve) => { daemon.close(resolve); daemon.closeAllConnections(); }); }
      finally { await rm(scratch, { recursive: true, force: true }); }
    }
  }
});

test('Chromium paints visible CPU and RAM pixels for coincident isolated history samples', {
  skip: !playwrightModule, timeout: 15_000,
}, () => withHub({}, ({ base }) => withChromium(async (browser) => {
  for (const dpr of [1, 2]) await withPage(browser, [1280, 800, false, dpr, false], async (page) => {
    await openDashboard(page, base, false);
    const readings = await page.evaluate(async () => {
      const { paintHistory } = await import('/canvas-widgets.mjs');
      const chart = document.createElement('canvas');
      document.getElementById('host-strip').append(chart);
      chart.style.width = '110px';
      const ctx = chart.getContext('2d', { willReadFrequently: true });
      const inks = ['--cpu', '--ram'].map((token) => getComputedStyle(chart).getPropertyValue(token).trim().slice(1, 7).toUpperCase());
      return [22, 66].map((height) => {
        chart.style.height = `${height}px`;
        return [0, 50, 100].map((value) => {
          paintHistory(chart, [null, { cpu_pct: value, mem_pct: value }, null]);
          const pixels = ctx.getImageData(0, 0, chart.width, chart.height).data;
          const counts = inks.map(() => 0);
          for (let i = 0; i < pixels.length; i += 4) {
            if (pixels[i + 3] !== 255) continue;
            const hex = ((pixels[i] << 16) + (pixels[i + 1] << 8) + pixels[i + 2]).toString(16).padStart(6, '0');
            const ink = inks.indexOf(hex.toUpperCase());
            if (ink >= 0) counts[ink]++;
          }
          return counts;
        });
      });
    });
    assert.ok(readings.flat(2).every((count) => count >= dpr ** 2), `DPR ${dpr}: ${JSON.stringify(readings)}`);
  });
})));

test('Chromium persists the standalone TV theme without saving a URL override', {
  skip: !playwrightModule, timeout: 20_000,
}, () => withHub({}, ({ base }) => withChromium((browser) => withPage(browser, viewports[1], async (page) => {
  const stored = () => page.evaluate(() => localStorage.getItem('fleet.tv.theme'));
  const ground = async () => (await themeReadings(page)).ground;
  const chart = page.locator('#host-strip .sparkline').first();
  const chartImage = () => chart.evaluate((canvas) => canvas.toDataURL());
  await openDashboard(page, base, true);
  assert.equal(await stored(), null);
  assert.equal(await ground(), 'rgb(244, 241, 234)');
  assert.deepEqual(await page.locator('#tv-chips button:visible').evaluateAll((nodes) => nodes.map((node) => node.id)),
    ['chip-group', 'chip-filter', 'chip-host']);
  const paperChart = await chartImage();
  await page.keyboard.press('t');
  assert.equal(await ground(), 'rgb(18, 18, 17)');
  assert.equal(await stored(), 'dark');
  assert.notEqual(await chartImage(), paperChart);
  await page.reload();
  const live = page.locator('#connection').filter({ hasText: /^Live$/ });
  await live.waitFor();
  assert.equal(await ground(), 'rgb(18, 18, 17)');
  await page.goto(classicUrl(base, '?mode=tv&theme=light'));
  await live.waitFor();
  assert.equal(await ground(), 'rgb(244, 241, 234)');
  assert.equal(await stored(), 'dark');
  await openDashboard(page, base, true);
  assert.equal(await ground(), 'rgb(18, 18, 17)');
  await page.keyboard.press('T');
  assert.equal(await ground(), 'rgb(244, 241, 234)');
  assert.equal(await stored(), 'light');
}))));

async function withTizenShell(run) {
  const shellAssets = new URL('deploy/tizen/', root);
  const shellTypes = { 'index.html': 'text/html', 'tizen-shell.css': 'text/css',
    'lan-discovery.js': 'text/javascript', 'tizen-shell.js': 'text/javascript' };
  const shell = createServer(async (req, res) => {
    const asset = req.url.slice(1);
    if (!Object.hasOwn(shellTypes, asset)) { res.writeHead(204).end(); return; } // Seed and TV platform assets are injected.
    try { res.writeHead(200, { 'content-type': shellTypes[asset] }).end(await readFile(new URL(asset, shellAssets))); }
    catch { res.destroy(); }
  });
  try {
    await listenWithHandover(shell, { bind: loopback, port: 0 });
    await run(`http://${loopback}:${shell.address().port}`);
  } finally {
    await new Promise((resolve) => { shell.close(resolve); shell.closeAllConnections(); });
  }
}

async function observeTizenBridge(page, base, { childTheme, recent } = {}) {
  await page.addInitScript(({ base, childTheme, recent }) => {
    if (window.parent !== window) {
      if (childTheme && location.origin === base) localStorage.setItem('fleet.tv.theme', childTheme);
      return;
    }
    window.FLEET_TIZEN_SEED = base;
    if (recent) localStorage.setItem('fleet.tizen.recent', JSON.stringify(recent));
    window.bridge = [];
    window.addEventListener('message', (event) => {
      if (event.source === document.querySelector('#dashboard iframe')?.contentWindow) window.bridge.push(event.data);
    });
    window.saver = [];
    window.webapis = { appcommon: { AppCommonScreenSaverState: { SCREEN_SAVER_OFF: 'off', SCREEN_SAVER_ON: 'on' },
      setScreenSaver: (state, done) => { window.saver.push(state); done(); } } };
  }, { base, childTheme, recent });
}

// Tizen grants cross-origin network access via its packaging policy; model only that grant in Chromium.
async function allowShellHealth(route, shellBase) {
  const response = await route.fetch();
  await route.fulfill({ response, headers: { ...response.headers(), 'access-control-allow-origin': shellBase } });
}

test('Tizen opens Trends with the remote, browses archived time and returns to the same mount', {
  skip: !playwrightModule, timeout: 25_000,
}, () => withTizenShell(shellBase => withHub({ rich: true, initialInventory: overviewInventory() },
  ({ base }) => withChromium(browser => withPage(browser, [1920, 1080, true, 1, false], async page => {
    await observeTizenBridge(page, base);
    await page.route(base + '/health', route => allowShellHealth(route, shellBase));
    await page.route('**/api/host-history?*', route => {
      const query = new URL(route.request().url()).searchParams;
      const activity = query.get('domain') === 'activity';
      const metrics = (query.get('metrics') || (activity ? 'agents_online,agents_working' : 'cpu_temp_c,cpu_pct')).split(',');
      const meta = metrics.map(metric => ({ metric, unit: activity ? 'agents' : metric === 'cpu_temp_c' ? '°C' : '%', first_ms: 1 }));
      const view = query.get('view'), start = Number(query.get('start_ms')), end = Number(query.get('end_ms'));
      const step = Number(query.get('step_ms')) || end - start;
      const stats = from => ({ start_ms: from, end_ms: Math.min(end, from + step), min: 1, mean: 2, max: 3,
        min_at_ms: from, max_at_ms: from + 1, count: 2 });
      let json;
      if (view === 'catalog') json = { hosts: [{ host: 'workstation', metrics: meta }],
        fleet: activity ? { host: null, metrics: meta } : undefined, interval_ms: 60000 };
      else if (view === 'samples') json = { samples: [{ ts_ms: start + 1, collection_ok: true,
        values: Object.fromEntries(metrics.map(metric => [metric, 3])) }], next_cursor: null };
      else if (view === 'buckets') json = { series: meta.map(row => ({ ...row,
        buckets: Array.from({ length: Math.ceil((end - start) / step) }, (_, i) => stats(start + i * step)) })) };
      else json = { series: meta.map(row => ({ ...row, ...stats(start) })) };
      return route.fulfill({ json });
    });
    const liveCalls = [];
    page.on('request', request => {
      if (['/api/snapshot', '/api/stream'].includes(new URL(request.url()).pathname)) liveCalls.push(request.url());
    });
    await page.goto(shellBase + '/index.html');
    const frame = page.frameLocator('#dashboard iframe');
    await page.locator('#dashboard iframe[aria-hidden="false"]').waitFor();
    const press = async (...keys) => { for (const key of keys) await page.keyboard.press(key); };
    await press('ArrowUp', 'ArrowLeft', 'ArrowLeft');
    await frame.locator('.wchip[aria-label="Trends"]:focus').waitFor();
    await press('Enter');
    await frame.locator('.wt-back:focus').waitFor();
    await frame.locator('#history-host:enabled').waitFor();
    const calls = liveCalls.length;
    const ids = await page.evaluate(() => window.bridge.filter(msg => msg.type === 'fleet:ready').map(msg => msg.mountId));
    assert.ok(ids.length >= 2 && ids.every(id => id === ids[0]));
    await page.evaluate(() => document.querySelector('#dashboard iframe').blur());
    await press('ArrowDown', 'ArrowRight');
    await frame.locator('#history-host:focus').waitFor();
    assert.equal(await frame.locator('#history-host').inputValue(), 'workstation');
    const cursor = frame.locator('[data-history-cursor]');
    await cursor.waitFor();
    await press('Enter');
    await frame.locator('[data-history-cursor]:focus').waitFor();
    const selected = await cursor.inputValue();
    await press(Number(selected) > 0 ? 'ArrowLeft' : 'ArrowRight');
    assert.notEqual(await cursor.inputValue(), selected);
    await press('Enter');
    const zoomOut = frame.locator('[data-history-zoom-out]:enabled:visible');
    await zoomOut.waitFor();
    await press('Escape');
    await zoomOut.waitFor({ state: 'hidden' });
    await cursor.waitFor();
    assert.equal(liveCalls.length, calls);
    await press('Escape');
    await frame.locator('.wstage').waitFor();
    await page.waitForFunction(() => window.bridge.filter(msg => msg.type === 'fleet:ready').length >= 3);
    assert.ok(liveCalls.length > calls);
  })))));

test('Chromium Fleet Tizen remembers Display choices and navigates the continuous scroll', {
  skip: !playwrightModule, timeout: 25_000,
}, () => withTizenShell(shellBase => withHub({ rich: true, initialInventory: overviewInventory() },
  ({ base }) => withChromium(browser => withPage(browser, [1920, 1080, true, 1, false], async page => {
    await observeTizenBridge(page, base);
    await page.route(base + '/health', route => allowShellHealth(route, shellBase));
    await page.goto(shellBase + '/index.html');
    const frame = page.frameLocator('#dashboard iframe');
    const stage = frame.locator('.wstage');
    const seats = () => stage.locator('.wstation:not([data-in-view="false"])')
      .evaluateAll(rows => rows.map(row => row.dataset.panelKey));
    const index = stage.locator('.wscroll-index .windex-seat');
    const press = async (...keys) => { for (const key of keys) await page.keyboard.press(key); };
    await page.locator('#dashboard iframe[aria-hidden="false"]').waitFor();
    await index.nth(5).waitFor();
    await press('ArrowUp', 'ArrowLeft');
    await frame.locator('.wchip[title="Display"]:focus').waitFor();
    await press('Enter');
    await frame.getByRole('dialog', { name: 'Display and remote' }).waitFor();
    const sheet = await frame.locator('.wdisplay .wsheet').boundingBox();
    const stageBox = await stage.boundingBox();
    const hosts = await frame.locator('.whosts').boundingBox();
    assert.ok(sheet.x >= stageBox.x + stageBox.width && sheet.y + sheet.height <= hosts.y);
    await press('ArrowRight', 'ArrowDown', 'ArrowRight', 'ArrowDown', 'ArrowRight', 'Escape');
    const choice = frame.locator('.wall.dark[data-layout="scroll"][data-light="soft"] .wfeatured.wscroll-scene');
    await choice.waitFor();
    assert.notEqual(await frame.locator('.wall').evaluate(el => getComputedStyle(el, '::after').content), 'none');
    await page.reload();
    await page.locator('#dashboard iframe[aria-hidden="false"]').waitFor();
    await choice.waitFor();
    const first = await seats();
    assert.equal(first.length, 5);
    await assertStationAlignment(stage, first.length);
    await press('PageDown');
    await stage.locator('.wstation[data-in-view="true"]').nth(4).waitFor();
    assert.equal(await stage.getAttribute('data-scroll-right'), 'false');
    const second = await seats();
    assert.deepEqual(second.slice(0, -1), first.slice(1));
    const all = [...first, second[second.length - 1]];
    assert.equal(new Set(all).size, 6);
    await assertStationAlignment(stage, second.length);
    await press('ArrowDown');
    await stage.locator('.windex-seat:focus').waitFor();
    await press('ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'Enter');
    assert.deepEqual(await seats(), first);
    await press('PageDown');
    const selected = () => stage.locator('.wstation.chosen').getAttribute('data-panel-key');
    const before = await selected();
    await press('ArrowUp', 'ArrowLeft', 'Enter', 'ArrowDown', 'ArrowRight', 'Escape');
    await frame.locator('.wall[data-layout="standard"] .wstage:not(.wfeatured)').waitFor();
    assert.deepEqual(await seats(), all);
    assert.equal(await selected(), before);
    await assertStationAlignment(stage, all.length);
  })))));

test('Chromium Fleet Tizen forwards remote input and restores the paused workbench after setup', {
  skip: !playwrightModule, timeout: 25_000,
}, () => withTizenShell(shellBase => withHub({ rich: true, initialInventory: { spotlightPlan: plan } },
  ({ base }) => withChromium(browser => withPage(browser, viewports[2], async page => {
    await observeTizenBridge(page, base, { childTheme: 'dark' });
    await page.route(`${base}/health`, route => allowShellHealth(route, shellBase));
    await page.goto(shellBase + '/index.html');
    await page.locator('#dashboard iframe[aria-hidden="false"]').waitFor();
    const frame = page.frameLocator('#dashboard iframe');
    await frame.locator('.wmode').filter({ hasText: /^Attention$/ }).waitFor();
    assert.equal(await frame.locator('html').evaluate(() => location.pathname), '/');
    assert.equal(await frame.locator('html.theme-dark').count(), 0, 'shell theme overrides the saved TV choice');
    await page.evaluate(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'MediaPlayPause', keyCode: 10252, bubbles: true }));
    });
    const paused = frame.locator('.wmode').filter({ hasText: /^Paused$/ });
    await paused.waitFor();
    await frame.locator('.wrow:focus[aria-pressed="true"]').waitFor();
    await page.keyboard.press('Enter');
    await frame.locator('.wbench:focus').waitFor();
    await page.keyboard.press('F2');
    await page.locator('#setup #scan:focus').waitFor();
    await page.locator('#theme').click();
    await frame.locator('html.theme-dark').waitFor({ state: 'attached' });
    await page.keyboard.press('Escape');
    await page.locator('#setup').waitFor({ state: 'hidden' });
    await frame.locator('.wbench:focus').waitFor();
    await paused.waitFor();
    await page.keyboard.press('Escape');
    await frame.locator('.wrow:focus[aria-pressed="true"]').waitFor();
    await page.keyboard.press('Escape');
    await frame.locator('.wmode').filter({ hasText: /^Attention$/ }).waitFor();
    await page.keyboard.press('Escape');
    await page.locator('#exit-bar #stay:focus').waitFor();
    assert.deepEqual(await page.evaluate(() => window.bridge.map(event => event.type)),
      ['fleet:ready', 'fleet:power-state', 'fleet:open-hub-setup', 'fleet:root-back']);
  })))));

test('Chromium exercises the Tizen shell and classic dashboard across the iframe bridge', {
  skip: !playwrightModule, timeout: 35_000,
}, () => withTizenShell(async (shellBase) => {
  const panel = { panel_key: panelKey, host_id: 'workstation', repo_name: 'service', effective_state: 'idle' };
  const empty = { v: 1, bootstrapping: false, stale: false, hosts: [{ host_id: 'workstation', reachable: true }], panels: [],
    summary: { working: 0, blocked: 0, idle: 0, complete_inventory: true, reminders: 0 } };
  let current = empty;
  let publish;
  const update = (next) => { current = next; publish(next); };
  const hub = createHttpServer({ version: packageVersion, heartbeatMs: 50, rexCollector: {
    getSnapshot: () => current, subscribe: (send) => { publish = send; return () => {}; },
    getHealthMetrics: () => ({}), setConnectedClients: () => {}, wake: async () => {},
  } });
  try {
    await listenWithHandover(hub.server, { bind: loopback, port: 0 });
    const base = `http://${loopback}:${hub.server.address().port}`;
    await withChromium((browser) => withPage(browser, viewports[2], async (page) => {
      await observeTizenBridge(page, base, { childTheme: 'dark' });
      // Only this test relies on the classic #chip-* focus targets, counters
      // and painted Workbench outline. Keep the real shell and its mount URL.
      await page.route(url => url.origin === base && url.pathname === '/' && url.searchParams.get('embed') === 'tizen',
        route => route.continue({ url: classicUrl(base, new URL(route.request().url()).search) }));
      await page.route(`${base}/health`, (route) => allowShellHealth(route, shellBase));
      const time = Date.now();
      await page.clock.install({ time });
      await page.clock.pauseAt(time + 1000);
      await page.goto(shellBase + '/index.html');
      const frame = page.frameLocator('#dashboard iframe');
      const child = frame.locator('html');
      const status = frame.locator('#connection');
      const visibleStatus = (text) => status.filter({ hasText: text }).waitFor();
      const forwarded = (key, keyCode) => page.evaluate(({ key, keyCode }) => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key, keyCode, bubbles: true, cancelable: true }));
      }, { key, keyCode });
      const native = (key) => page.keyboard.press(key);
      const events = () => page.evaluate(() => window.bridge);
      await visibleStatus(/^Live$/);
      await page.locator('#dashboard iframe[aria-hidden="false"]').waitFor();
      const mountId = await page.locator('#dashboard iframe').evaluate((node) => new URL(node.src).searchParams.get('mount'));
      await page.waitForFunction(() => window.bridge.length >= 2);
      assert.deepEqual(await events(), [{ type: 'fleet:ready', mountId }, { type: 'fleet:power-state', mountId, dim: false }]);
      assert.equal(await child.evaluate((node) => node.classList.contains('theme-dark')), false);

      // A parent key and a native child key each make exactly one state transition.
      const pause = frame.locator('#pause');
      await forwarded('MediaPlayPause', 10252);
      await frame.locator('#chip-group:focus').waitFor(); // empty inventory
      await pause.filter({ hasText: /^Resume$/ }).waitFor();
      const group = frame.locator('#chip-group');
      await group.evaluate((node) => node.addEventListener('keydown', (event) => event.preventDefault(), { once: true }));
      await native('Enter');
      assert.equal(await group.textContent(), 'Group: Persona');
      await native('Enter');
      assert.equal(await group.textContent(), 'Group: Urgency');
      await child.evaluate((_node, mountId) => window.postMessage({ type: 'fleet:set-theme', mountId, theme: 'dark' }, '*'), mountId);
      await page.evaluate((origin) => {
        const iframe = document.querySelector('#dashboard iframe');
        iframe.contentWindow.postMessage({ type: 'fleet:set-theme', mountId: 'retired', theme: 'dark' }, origin);
      }, base);
      await forwarded('ArrowRight', 39);
      await frame.locator('#chip-filter:focus').waitFor();
      assert.equal(await child.evaluate((node) => node.classList.contains('theme-dark')), false);
      await native('ArrowRight');
      await native('ArrowRight');
      await frame.locator('#chip-setup:focus').waitFor();
      await native('Enter');
      await page.locator('#setup').waitFor();
      await page.locator('#theme').click();
      await frame.locator('html.theme-dark').waitFor({ state: 'attached' });
      assert.equal(await child.evaluate(() => localStorage.getItem('fleet.tv.theme')), 'dark');
      await native('Escape'); // Shell consumes Back without changing Pause or falling through.
      await page.locator('#setup').waitFor({ state: 'hidden' });
      assert.equal(await pause.textContent(), 'Resume');
      await frame.locator('#chip-setup:focus').waitFor();
      await native('F2');
      await page.locator('#setup').waitFor();
      await page.locator('#theme').click();
      await frame.locator('html:not(.theme-dark)').waitFor({ state: 'attached' });
      assert.equal(await child.evaluate(() => localStorage.getItem('fleet.tv.theme')), 'dark');
      await native('Escape');
      await native('Backspace'); // Masthead -> recovery control (no Stage rows).
      await frame.locator('#chip-group:focus').waitFor();
      await native('Escape'); // Release pin and clear child focus.
      assert.equal(await pause.textContent(), 'Pause');
      assert.equal(await frame.locator('.wall.tv-active').count(), 0);
      await forwarded('Back', 10009);
      await page.locator('#exit-bar #stay:focus').waitFor();
      await native('Escape'); // Exit overlay closes, with no second root Back.
      await page.locator('#exit-bar').waitFor({ state: 'hidden' });

      update({ ...empty, panels: [panel], summary: { ...empty.summary, idle: 1 } });
      await frame.locator('.agent-row[data-idle="true"]').waitFor();
      await forwarded('ArrowDown', 40);
      await frame.locator('.agent-row[data-idle="true"][aria-pressed="true"]:focus').waitFor();
      await native('ArrowUp'); // First Stage row -> first Masthead control.
      await frame.locator('#chip-group:focus').waitFor();
      await native('ArrowRight');
      await native('Enter'); // Active excludes the only panel.
      await frame.locator('#empty-roster').waitFor();
      await native('ArrowDown');
      await frame.locator('#chip-group:focus').waitFor(); // filtered-out
      assert.equal(await pause.textContent(), 'Pause');
      await native('F2');
      await page.locator('#setup').waitFor();
      const reminders = frame.locator('[data-counter="reminders"]');
      for (let i = 1; i <= 24; i++) {
        await page.clock.fastForward(30_000);
        update({ ...current, summary: { ...current.summary, reminders: i % 2 } });
        await reminders.filter({ hasText: new RegExp(`^${i % 2}$`) }).waitFor();
        if (i === 4) {
          // Four verified 30s observations exceed the unpaused 90s pin lease.
          assert.equal(await frame.locator('#focus-mode').textContent(), 'Pinned');
          await native('Escape');
          await frame.locator('#chip-group:focus').waitFor();
          await page.clock.fastForward(1000);
          assert.equal(await frame.locator('#focus-mode').textContent(), 'Pinned');
          await native('Escape');
        }
      }
      await frame.locator('html.gallery-dim').waitFor({ state: 'attached' });
      await page.waitForFunction(() => window.saver.join() === 'off,on');
      await forwarded('ArrowDown', 40);
      await frame.locator('html:not(.gallery-dim)').waitFor({ state: 'attached' });
      await page.waitForFunction(() => window.saver.join() === 'off,on,off');
      await page.clock.fastForward(36_000);
      await visibleStatus(/^Offline · reconnecting…$/);
      await page.locator('#dashboard iframe[aria-hidden="true"]').waitFor();
      await page.clock.fastForward(5000);
      await visibleStatus(/^Live$/);
      await page.locator('#dashboard iframe[aria-hidden="false"]').waitFor();
      assert.deepEqual(await events(), [
        { type: 'fleet:ready', mountId }, { type: 'fleet:power-state', mountId, dim: false },
        { type: 'fleet:open-hub-setup', mountId }, { type: 'fleet:open-hub-setup', mountId }, { type: 'fleet:root-back', mountId },
        { type: 'fleet:open-hub-setup', mountId },
        { type: 'fleet:power-state', mountId, dim: true }, { type: 'fleet:power-state', mountId, dim: false },
        { type: 'fleet:hub-lost', mountId }, { type: 'fleet:ready', mountId }, { type: 'fleet:power-state', mountId, dim: false },
      ]);

      update({ ...empty, panels: [{ ...panel, effective_state: 'working' }], summary: { ...empty.summary, working: 1 } });
      const first = frame.locator('.agent-row').first();
      await first.waitFor();
      const workbench = frame.locator('#workbench');
      for (const [width, height] of [viewports[1], viewports[0]]) {
        await page.setViewportSize({ width, height });
        for (const key of ['Escape', 'Backspace', 10009]) {
          const back = (inShell = false) => typeof key === 'string' ? native(key) :
            (inShell ? page.locator('body') : frame.locator('body')).evaluate(() => {
              document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 10009, bubbles: true, cancelable: true }));
            });
          await native('ArrowDown');
          await first.and(frame.locator(':focus')).waitFor();
          await native('ArrowRight');
          await frame.locator('#workbench:focus').waitFor();
          if (key === 'Escape') {
            const png = await workbench.screenshot({ scale: 'css' });
            const edges = await workbench.evaluate(async (node, base64) => {
              const image = new Image();
              image.src = `data:image/png;base64,${base64}`;
              await image.decode();
              const canvas = document.createElement('canvas');
              const { width, height } = image;
              canvas.width = width;
              canvas.height = height;
              const ctx = canvas.getContext('2d', { willReadFrequently: true });
              ctx.drawImage(image, 0, 0);
              const x = Math.floor(width / 2), y = Math.floor(height / 2);
              const color = getComputedStyle(node).outlineColor.match(/\d+/g).map(Number);
              return [[x, 1], [width - 2, y], [x, height - 2], [1, y]].map(([px, py]) =>
                color.every((value, i) => ctx.getImageData(px, py, 1, 1).data[i] === value));
            }, png.toString('base64'));
            assert.deepEqual(edges, [true, true, true, true], `${width}×${height}: painted focus edges (top, right, bottom, left)`);
          }
          await native('F2');
          await page.locator('#scan:focus').waitFor();
          await back(true); // Setup -> previous Workbench focus.
          await frame.locator('#workbench:focus').waitFor();
          await back(); // Workbench -> Stage.
          await first.and(frame.locator(':focus')).waitFor();
          await back(); // Stage -> ambient.
          await frame.locator('#wall:not(.tv-active) #focus-mode').filter({ hasText: /^Auto$/ }).waitFor();
          await back(); // Ambient -> shell confirmation.
          await page.locator('#exit-bar #stay:focus').waitFor();
          await native('Escape');
          await page.locator('#exit-bar').waitFor({ state: 'hidden' });
        }
      }
    }));
  } finally { await hub.close(); }
}));

test('Chromium Tizen boot waits for authorized data while SSE stalls', {
  skip: !playwrightModule, timeout: 30_000,
}, (t) => withTizenShell((shellBase) => withHub({}, ({ base }) => withChromium(async (browser) => {
  for (const status of [401, 403, 200, 'health 401']) await t.test(`${status === 'health 401' ? 'anonymous recovery health HTTP 401' : `snapshot HTTP ${status}`}`, async () => {
    const context = await browser.newContext();
    const errors = [];
    const release = deferred();
    const streamStarted = deferred();
    const failStream = deferred();
    let healthChecks = 0;
    let page;
    try {
      page = await context.newPage();
      page.setDefaultTimeout(8_000);
      page.on('pageerror', (error) => errors.push(error.message));
      await observeTizenBridge(page, base);
      await page.route('**/health', async (route) => {
        healthChecks++;
        assert.equal(route.request().url(), `${base}/health`);
        if (status === 'health 401' && healthChecks > 1) {
          await route.fulfill({ status: 401, headers: { 'access-control-allow-origin': shellBase } });
        } else await allowShellHealth(route, shellBase);
      });
      await page.route('**/api/stream?format=delta-v1', async (route) => {
        streamStarted.resolve();
        if (status === 'health 401') {
          await failStream.promise;
          await route.fulfill({ status: 503 });
        }
      });
      await page.route('**/api/snapshot', async (route) => {
        await release.promise;
        if (status === 200 || status === 'health 401') await route.continue();
        else await route.fulfill({ status });
      });
      const appLoaded = page.waitForResponse((response) => response.url() === `${base}/fleet.mjs` && response.ok());
      await page.goto(`${shellBase}/index.html`);
      await appLoaded;
      await streamStarted.promise;
      const frame = page.locator('#dashboard iframe');
      const mountId = await frame.evaluate((node) => new URL(node.src).searchParams.get('mount'));
      await page.locator('#dashboard iframe[aria-hidden="true"]').waitFor({ state: 'attached' });
      assert.deepEqual(await page.evaluate(() => [window.bridge, window.saver]), [[], []]);
      release.resolve();
      if (status === 200 || status === 'health 401') {
        await page.locator('#dashboard iframe[aria-hidden="false"]').waitFor();
        assert.deepEqual(await page.evaluate(() => [window.bridge[0], window.saver]), [{ type: 'fleet:ready', mountId }, ['off']]);
        if (status === 'health 401') {
          failStream.resolve();
          await page.locator('#manual #hub-token:focus').waitFor();
          await frame.waitFor({ state: 'detached' });
          assert.equal(await page.locator('#hub-url').inputValue(), base);
          assert.deepEqual(await page.evaluate(() => window.saver), ['off', 'on']);
        }
      } else {
        await page.locator('#manual #hub-token:focus').waitFor();
        await frame.waitFor({ state: 'detached' });
        assert.equal(await page.locator('#hub-url').inputValue(), base);
        // The shell never acquired the override, so it has nothing to release.
        assert.deepEqual(await page.evaluate(() => [window.bridge, window.saver]), [
          [{ type: 'fleet:hub-lost', mountId, authRequired: true }], [],
        ]);
      }
      assert.equal(healthChecks, status === 'health 401' ? 2 : 1, 'initial probe and at most one recheck; no sweep');
      assert.deepEqual(errors, []);
    } finally {
      release.resolve();
      failStream.resolve();
      try { await page?.unrouteAll({ behavior: 'ignoreErrors' }); }
      finally { await context.close(); }
    }
  });
}))));

test('Chromium boots the token-protected dashboard standalone and through Tizen Manual Entry', {
  skip: !playwrightModule, timeout: 35_000,
}, () => withTizenShell((shellBase) => withHub({ rich: true, flatPreview: true, authToken: 'fixture+token', maxClients: 1 },
  ({ base, request, updateInventory, server }) => withChromium(async (browser) => {
    const token = 'fixture+token';
    const query = `?${new URLSearchParams({ token })}`;
    const streamURL = `${base}/api/stream${query}&format=delta-v1`;
    const snapshotURL = `${base}/api/snapshot${query}`;
    const waitForHttp = (page, url, status = 200) => page.waitForResponse((res) => res.url() === url && res.status() === status);
    assert.equal((await request('/health', { headers: {} })).status, 401);
    await updateInventory({ intent: flatIntent });
    await withPage(browser, viewports[3], async (page) => {
      const allowStream = deferred();
      await page.route(streamURL, async (route) => { await allowStream.promise; await route.continue(); });
      try {
        const snapshot = waitForHttp(page, snapshotURL);
        const stream = waitForHttp(page, streamURL);
        assert.equal((await page.goto(classicUrl(base, query))).status(), 200);
        await snapshot;
        allowStream.resolve();
        await stream;
        await page.locator('#connection').filter({ hasText: /^Live$/ }).waitFor();
        await page.locator('.agent-row').filter({ hasText: '2 service:main' }).click();
        const intent = page.locator('.intent-text').filter({ hasText: 'Check the signed release' });
        await intent.waitFor();
        assert.equal(await page.locator('.task-intent h4').textContent(), 'Prompt preview');
        assert.equal(await intent.innerText(), `请看：重要更新，以及次要说明！ ### Check the signed release ${literalHashes} ### literal`);
        assert.deepEqual(await intent.locator('strong, em, code').allTextContents(), ['重要更新', '次要说明', 'signed release', '### literal']);
        await tab(page, 'Cito').click();
        const line = page.locator('#cito .signal').filter({ hasText: 'Awaiting release' });
        await line.waitFor();
        assert.ok((await line.innerText()).endsWith(`service blocked: ### Awaiting release ${literalHashes} ### literal`));
        assert.equal(await line.locator('strong').innerText(), 'release');
        assert.equal(await line.locator('code').innerText(), '### literal');
      } finally {
        allowStream.resolve();
        await page.unrouteAll({ behavior: 'ignoreErrors' });
      }
    });

    const holder = new AbortController();
    const context = await browser.newContext({ viewport: { width: 1440, height: 850 } });
    const errors = [];
    const denials = [];
    const probes = [];
    let streams = 0;
    let phase = 'boot';
    let sse;
    server.on('request', (req, res) => {
      if (req.url.split('?')[0] === '/api/stream') sse = res;
    });
    const releaseInitial = deferred();
    const releaseRepeated = deferred();
    const releaseRecovery = deferred();
    const replacement = 'http://192.0.2.51:39001';
    let page;
    try {
      page = await context.newPage();
      page.setDefaultTimeout(8_000);
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('response', (res) => {
        const url = new URL(res.url());
        if ([401, 403].includes(res.status()) && url.pathname !== '/health') denials.push([url.pathname, res.status()]);
      });
      const occupied = await request('/api/stream', { signal: holder.signal });
      assert.equal(occupied.status, 200);
      const holderClosed = new Promise((resolve) => sse.once('close', resolve));
      const draining = (async () => {
        try { for await (const _chunk of occupied.body) { /* Keep the client slot occupied. */ } }
        catch (error) { if (!holder.signal.aborted) throw error; }
      })();
      await observeTizenBridge(page, base);
      await page.route('**/health', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        probes.push([url.origin, url.search, request.headers().authorization]);
        if (phase === 'moved') {
          assert.ok(url.origin === base || /^http:\/\/192\.0\.2\.\d+:39001$/.test(url.origin));
          if (url.origin !== replacement) return route.abort('connectionrefused');
          return route.fulfill({ status: 401, headers: { 'access-control-allow-origin': shellBase } });
        }
        assert.equal(url.origin, base);
        await allowShellHealth(route, shellBase);
      });
      await page.route(streamURL, async (route) => {
        streams++;
        if (phase === 'boot') await releaseInitial.promise;
        if (phase === 'still-overloaded') await releaseRepeated.promise;
        if (phase === 'recover') await releaseRecovery.promise;
        if (phase !== 'invalid') await route.continue(); // Leave retries pending until the snapshot decides auth.
      });
      await page.route(snapshotURL, (route) => {
        if (phase === 'still-overloaded' || phase === 'recover') return route.fulfill({ status: 503 });
        if (phase === 'invalid') return route.continue({ url: `${base}/api/snapshot?token=retired` });
        return route.continue();
      });
      const time = Date.now();
      await page.clock.install({ time });
      await page.clock.pauseAt(time + 1000);
      await page.goto(`${shellBase}/index.html`);
      await page.locator('#results button').filter({ hasText: 'Auth Required' }).waitFor();
      await page.locator('#manual-toggle').click();
      await page.locator('#hub-url').fill(base);
      await page.locator('#hub-token').fill(token);
      const initialSnapshot = waitForHttp(page, snapshotURL);
      await page.getByRole('button', { name: 'Connect', exact: true }).click();
      await initialSnapshot;
      const iframe = page.locator('#dashboard iframe');
      const ready = page.locator('#dashboard iframe[aria-hidden="false"]');
      const lost = page.locator('#dashboard iframe[aria-hidden="true"]');
      const connection = page.frameLocator('#dashboard iframe').locator('.wmode');
      const bridgeCount = (type, count) => page.waitForFunction(({ type, count }) =>
        window.bridge.filter((event) => event.type === type).length === count, { type, count });
      await ready.waitFor();
      assert.equal(await iframe.evaluate((frame) => new URL(frame.src).searchParams.get('token')), token);
      assert.deepEqual(probes, [[base, '', undefined], [base, '', `Bearer ${token}`]]);
      probes.length = 0;

      const overloaded = waitForHttp(page, streamURL, 503);
      const anonymous = waitForHttp(page, `${base}/health`, 401);
      releaseInitial.resolve();
      await Promise.all([overloaded, anonymous]);
      await lost.waitFor();
      await page.locator('#shell-setup:focus').waitFor();
      assert.equal(await page.locator('#setup').isVisible(), false);
      assert.deepEqual(probes, [[base, '', undefined]]);
      assert.deepEqual(denials, [], 'no unauthorized documents, assets, or modules at boot');
      assert.deepEqual(await page.evaluate(() => window.saver), ['off', 'on']);

      // A snapshot failure and a subsequent SSE failure in the same
      // unrecovered attempt must only notify the shell once.
      phase = 'still-overloaded';
      const repeatedHealth = waitForHttp(page, `${base}/health`, 401);
      await page.clock.fastForward(5000);
      await bridgeCount('fleet:hub-lost', 2);
      await repeatedHealth;
      const repeated503 = waitForHttp(page, streamURL, 503);
      releaseRepeated.resolve();
      await repeated503;
      holder.abort();
      await Promise.all([holderClosed, draining]);
      phase = 'recover';
      await page.clock.runFor(5100);
      await bridgeCount('fleet:hub-lost', 3); // Snapshot 503, with this EventSource still pending.
      const streaming = waitForHttp(page, streamURL);
      releaseRecovery.resolve();
      await streaming;
      await connection.filter({ hasText: /^Attention$/ }).waitFor();
      await ready.waitFor();
      await bridgeCount('fleet:ready', 2);
      assert.deepEqual(await page.evaluate(() => window.saver), ['off', 'on', 'off']);
      const recheck = waitForHttp(page, `${base}/health`, 401);
      sse.destroy();
      await bridgeCount('fleet:hub-lost', 4);
      await recheck;
      await page.locator('#shell-setup:focus').waitFor();
      await lost.waitFor();
      assert.equal(streams, 3, 'transport close released the shell without a new EventSource');
      assert.deepEqual(await page.evaluate(() => window.saver), ['off', 'on', 'off', 'on']);

      phase = 'invalid';
      probes.length = 0;
      await page.clock.fastForward(5000);
      await page.locator('#manual #hub-token:focus').waitFor();
      await iframe.waitFor({ state: 'detached' });
      assert.equal(await page.locator('#hub-url').inputValue(), base);
      assert.equal(await page.locator('#hub-token').inputValue(), '');
      assert.deepEqual(await page.evaluate(() => window.bridge.filter((event) => event.authRequired).map((event) => event.type)), ['fleet:hub-lost']);
      assert.deepEqual(probes, [], 'explicit auth loss does not probe or scan');
      assert.deepEqual(denials, [['/api/snapshot', 401]]);

      phase = 'ready';
      await page.locator('#hub-token').fill(token);
      await page.getByRole('button', { name: 'Connect', exact: true }).click();
      await connection.filter({ hasText: /^Attention$/ }).waitFor();
      await ready.waitFor();
      const mounted = await iframe.getAttribute('src');
      await page.evaluate((hub) => {
        window.FLEET_TIZEN_SEED = { hub, port: 39001 };
        window.webapis.network = { getIp: () => '192.0.2.20' };
      }, base);
      phase = 'moved';
      probes.length = 0;
      const unreachable = page.waitForEvent('requestfailed', { predicate: (req) => req.url() === `${base}/health` });
      sse.destroy();
      await unreachable;
      await lost.waitFor();
      await page.clock.runFor(500);
      await page.locator('#results button').filter({ hasText: `Unverified / Auth Required — ${replacement}` }).waitFor();
      assert.equal(await iframe.getAttribute('src'), mounted, 'an auth candidate never replaces the current frame');
      assert.equal(await page.locator('#manual').isVisible(), false);
      assert.equal(probes.length, 256, 'one current-origin recheck, then one sweep of the current origin and /24');
      assert.equal(new Set(probes.map(([origin]) => origin)).size, 255);
      assert.ok(probes.every(([, query, auth]) => !query && auth === undefined), 'recovery never replays a token');
      assert.deepEqual(errors, []);
    } finally {
      holder.abort();
      releaseInitial.resolve();
      releaseRepeated.resolve();
      releaseRecovery.resolve();
      try { await page?.unrouteAll({ behavior: 'ignoreErrors' }); }
      finally { await context.close(); }
    }
  }))));

test('Chromium Tizen retries a reachable 503 outage and hot-swaps after address loss', {
  skip: !playwrightModule, timeout: 30_000,
}, () => withTizenShell((shellBase) => withHub({}, ({ base, close }) => withHub({}, ({ base: replacement }) =>
  withChromium(async (browser) => {
    const context = await browser.newContext();
    const errors = [];
    const probes = [];
    const saturate = deferred();
    let phase = 'boot';
    let page;
    try {
      page = await context.newPage();
      page.setDefaultTimeout(8_000);
      page.on('pageerror', (error) => errors.push(error.message));
      await observeTizenBridge(page, base, { recent: [replacement] });
      await page.route(`${base}/api/stream?format=delta-v1`, async (route) => {
        if (phase === 'moved') { await route.continue(); return; }
        await saturate.promise;
        await route.fulfill({ status: 503 });
      });
      await page.route('**/health', async (route) => {
        const origin = new URL(route.request().url()).origin;
        probes.push([phase, origin]);
        if ((origin === replacement && phase === 'boot') || (origin === base && phase === 'saturated')) {
          await route.fulfill({ status: 503, headers: { 'access-control-allow-origin': shellBase } });
        } else if (origin === base && phase === 'moved') await route.abort('connectionrefused');
        else {
          assert.ok(origin === base || origin === replacement, `unexpected probe: ${origin}`);
          await allowShellHealth(route, shellBase);
        }
      });
      const time = Date.now();
      await page.clock.install({ time });
      await page.clock.pauseAt(time + 1000);
      await page.goto(`${shellBase}/index.html`);
      const iframe = page.locator('#dashboard iframe');
      const frame = page.frameLocator('#dashboard iframe');
      await page.locator('#dashboard iframe[aria-hidden="false"]').waitFor(); // Authorized snapshot while SSE is pending.
      const originalMount = await iframe.evaluate((node) => new URL(node.src).searchParams.get('mount'));
      assert.deepEqual(new Set(probes.map(([, origin]) => origin)), new Set([base, replacement]));
      probes.length = 0;

      phase = 'saturated';
      const unavailable = page.waitForResponse((response) => response.url() === `${base}/health` && response.status() === 503);
      saturate.resolve(); // SSE and the subsequent health probe both return HTTP 503.
      await unavailable;
      await frame.locator('.wmode').filter({ hasText: /^Offline$/ }).waitFor({ state: 'attached' });
      await page.locator('#dashboard iframe[aria-hidden="true"]').waitFor();
      await page.clock.fastForward(4999);
      assert.deepEqual(probes, [['saturated', base]], 'a reachable 503 does not spend the sweep');
      assert.deepEqual(await page.evaluate(() => window.saver), ['off', 'on']);

      phase = 'moved';
      await close(); // The old address is now unreachable, with no intervening snapshot.
      const failed = (path) => page.waitForEvent('requestfailed', { predicate: (request) => request.url() === base + path });
      const failures = Promise.all(['/api/stream?format=delta-v1', '/api/snapshot', '/health'].map(failed));
      await page.clock.fastForward(1);
      await failures;
      await page.clock.runFor(500); // Run the shell's 300ms recovery delay.
      await page.waitForFunction((expected) => {
        const current = document.querySelector('#dashboard iframe[aria-hidden="false"]');
        return current && new URL(current.src).origin === expected;
      }, replacement);
      await frame.locator('.wmode').filter({ hasText: /^Auto$/ }).waitFor();
      const newMount = await iframe.evaluate((node) => new URL(node.src).searchParams.get('mount'));
      assert.notEqual(newMount, originalMount);
      assert.deepEqual(probes, [['saturated', base], ['moved', base], ['moved', base], ['moved', replacement]]);
      assert.deepEqual(await page.evaluate(() => window.bridge.filter(({ type }) => type !== 'fleet:power-state')), [
        { type: 'fleet:ready', mountId: originalMount }, { type: 'fleet:hub-lost', mountId: originalMount },
        { type: 'fleet:hub-lost', mountId: originalMount }, { type: 'fleet:ready', mountId: newMount },
      ]);
      assert.deepEqual(await page.evaluate(() => window.saver), ['off', 'on', 'off']);
      assert.deepEqual(errors, []);
    } finally {
      saturate.resolve();
      try { await page?.unrouteAll({ behavior: 'ignoreErrors' }); }
      finally { await context.close(); }
    }
  })))));

test('Chromium advances tool elapsed across Cito-only SSE and resets for a new tool', {
  skip: !playwrightModule, timeout: 30_000,
}, () => withHub({}, async ({ request }) => {
  const initial = await (await request('/api/snapshot')).json();
  const withTool = (id, elapsed_ms) => ({ ...initial, panels: initial.panels.map((panel) => panel.panel_key === panelKey ?
    { ...panel, detail: { ...panel.detail, in_flight: [{ id, name: 'build', elapsed_ms }],
      git: { ...panel.detail.git, wt: 'true' }, tools: [{ name: 'lint', err: 'true' }, { name: 'test', is_error: 'true' }] } } : panel) });
  let publish;
  let dbStatus = 'disabled';
  const hub = createHttpServer({ version: packageVersion, citoPollMs: 100, heartbeatMs: 50, rexCollector: {
    getSnapshot: () => withTool('first', 10_000), subscribe: (send) => { publish = send; return () => {}; },
    setConnectedClients: () => {}, wake: async () => {},
  }, citoCollector: { observe: () => ({ daemon: true, hostId: 'workstation', db_status: dbStatus, nowMs: Date.now() }) } });
  try {
    await listenWithHandover(hub.server, { bind: loopback, port: 0 });
    const base = `http://${loopback}:${hub.server.address().port}`;
    await withChromium((browser) => withPage(browser, viewports[3], async (page) => {
      const time = Date.now();
      await page.clock.install({ time });
      await page.clock.pauseAt(time + 1000);
      await openDashboard(page, base, false);
      await page.locator('.agent-row').filter({ hasText: '2 service:main' }).click();
      const read = async () => parseFloat(await page.locator('.tool-time').first().textContent());
      assert.equal(await read(), 10);
      assert.equal(await page.locator('.git-status').textContent(), '±3 +48/−12');
      assert.deepEqual(await page.locator('.tool-trail li').allTextContents(), ['build (running)10.0s', 'lint', 'test']);
      await page.clock.runFor(2400);
      const before = await read();
      assert.ok(before >= 12, `ticker did not advance: ${before}`);
      dbStatus = 'degraded';
      await page.locator('#cito .cito-status').getByText('STALE').waitFor();
      assert.equal(await page.locator('#connection').textContent(), 'Live');
      assert.ok(await read() >= before, 'Cito-only revision reset elapsed');
      publish(withTool('second', 1500)); // Same name; the run identity changes.
      await page.locator('.tool-time').first().filter({ hasText: /^1\.5s$/ }).waitFor();
      await page.locator('#pause').click();
      await page.clock.runFor(2500);
      assert.equal(await read(), 1.5, 'paused tool elapsed advanced');
      await page.locator('#pause').click();
      await page.locator('#connection').filter({ hasText: /^Live$/ }).waitFor();
      const resumed = withTool('first', 10_000);
      const stale = { ...resumed, stale: true, panels: resumed.panels.map((panel) => panel.panel_key === panelKey ?
        { ...panel, stale: true } : panel) };
      dbStatus = 'disabled';
      publish(stale);
      await page.locator('.wb-stale').waitFor();
      const staleElapsed = await read();
      await page.clock.runFor(2000);
      assert.equal(await read(), staleElapsed, 'cached Rex panel cannot extrapolate tool elapsed');
      assert.equal(await page.locator('#connection').textContent(), 'Stale inventory');
      publish(resumed);
      await page.locator('.wb-stale').waitFor({ state: 'detached' });
      assert.equal(await read(), staleElapsed, 'repeated sample does not charge the stale interval');
      await page.clock.runFor(2000);
      assert.ok(await read() >= staleElapsed + 1, 'fresh panel resumes extrapolation');
    }));
  } finally { await hub.close(); }
}));

test('Chromium short landscape TV keeps routes visible across equivalent SSE frames; interactive dock stays collapsed', {
  skip: !playwrightModule, timeout: 30_000,
}, () => {
  const now = Date.now();
  const viewport = [1133, 600, false, 1, false];
  return withHub({ rich: true, releaseChecks: true, citoNow: () => now }, ({ base, request, updateInventory }) =>
    withChromium(async (browser) => {
      await withPage(browser, viewport, async (page) => {
        await openDashboard(page, base, true);
        const dock = page.locator('#cito');
        const routes = dock.locator('.cito-route-list');
        await routes.waitFor();
        const before = await (await request('/api/snapshot')).json();
        const checkRoutes = async () => {
          assert.equal(await dock.evaluate((node) => node.classList.contains('collapsed')), false);
          assert.notEqual(await routes.evaluate((node) => getComputedStyle(node).display), 'none');
          assert.ok(await routes.locator('.cito-canonical-route:visible').count());
        };
        await checkRoutes();
        for (const panelRem of [3, 4, 5]) {
          await updateInventory({ panelRem });
          // The reminder counter acknowledges this SSE frame without changing the Cito render key.
          await page.locator(`[data-counter="reminders"][data-count="${panelRem}"]`).waitFor();
          await checkRoutes();
        }
        const after = await (await request('/api/snapshot')).json();
        assert.ok(after.snapshot_rev >= before.snapshot_rev + 3);
        assert.deepEqual(after.cito, before.cito);
      });
      await withPage(browser, viewport, async (page) => {
        await openDashboard(page, base, false);
        const expand = page.locator('#cito.collapsed').getByRole('button', { name: 'Expand', exact: true });
        await expand.click();
        await page.locator('#workbench > #cito:not(.collapsed) .cito-route-list').waitFor();
        assert.equal(await tab(page, 'Cito').getAttribute('aria-pressed'), 'true');
      });
    }));
});

test('Chromium pulses once for a qualified OSC receipt and its SQLite delivery, then pulses a distinct signal', {
  skip: !playwrightModule, timeout: 25_000,
}, () => withHub({ rich: true, releaseChecks: true, citoPollMs: 250, initialInventory: { citoTx: [] } },
  ({ base, citoDb, request, updateInventory }) => withChromium((browser) => withPage(browser, viewports[1], async (page) => {
    const handlers = new Map();
    let detailRecord;
    const terminal = { setProgramStatus() {}, write(frame) {
      const match = /^\x1b\]7501;(.+)\x1b\\$/.exec(frame);
      assert.ok(match, 'bridge emitted a framed OSC 7501 record');
      const fields = Object.fromEntries(match[1].split(':').map((pair) => [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)]));
      if (fields.id === 'pi/detail' && fields.state !== 'clear') {
        detailRecord = { app: fields.app, id: fields.id, msg: Buffer.from(fields.msg, 'base64').toString('utf8') };
      }
    } };
    const ctx = { hasUI: true, mode: 'tui', cwd: join(citoDb, '..'),
      sessionManager: { getBranch: () => [], getSessionId: () => 'alice-session' },
      ui: { setFooter(factory) { factory?.({ terminal }, {}, { getExtensionStatuses: () => new Map() }); } } };
    let now = Date.now();
    rexStatusBridge({ on: (name, handler) => handlers.set(name, handler) }, {
      wallClock: () => now, runGit: async () => { throw new Error('No Git repository in fixture'); },
    });
    const emit = (name, fields) => handlers.get(name)({ type: name, ...fields }, ctx);
    const report = async (id) => {
      emit('tool_execution_end', { toolName: 'cito_send', toolCallId: id,
        result: { structuredContent: { signal_id: `work:${id}`, to: 'vector' } } });
      assert.deepEqual(JSON.parse(detailRecord.msg).cito_tx[0], { sig: id, hub: 'work', to: 'vector', ts: now });
      await updateInventory({ panelRem: id === first ? 3 : 4, editInventory(inventory, endpoint) {
        if (endpoint === 'buildbox') {
          const { records } = inventory.panels.panel;
          records[records.findIndex(({ id }) => id === 'pi/detail')] = detailRecord;
        }
      } });
    };
    const write = (id, message) => execFileSync('sqlite3', ['-init', devNull, '-batch', '-bail', citoDb, `
      INSERT INTO local_signals VALUES ('work','${id}','vector','alice','Alice','${message}',
        '${new Date(now).toISOString()}',0,NULL,'RECEIVED',NULL);
    `], { timeout: 2_000 });
    const first = 'sig_0abc', second = 'sig_0abd';
    const receiptKey = (id) => JSON.stringify(['work', id]);
    const seededIds = new Set((await (await request('/api/snapshot')).json()).cito.signals.map(({ id }) => id));
    const assertReceipts = async (expected) => {
      const { cito } = await (await request('/api/snapshot')).json();
      const rows = cito.signals.filter(({ id }) => !seededIds.has(id));
      assert.deepEqual(rows.map(({ id, source }) => [id, source]), expected.map(([id, source]) => [receiptKey(id), source]));
      assert.ok(rows.every(({ hub, fromActor, toActor }) => hub === 'work' && cito.routes.some(({ from, to }) =>
        (from === fromActor && to === toActor) || (to === fromActor && from === toActor))));
    };
    try {
      await emit('session_start');
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await page.addInitScript(() => {
        window.citoPacketCount = 0;
        new MutationObserver((records) => {
          for (const record of records) for (const node of record.addedNodes) {
            if (node.matches?.('#cito .packet')) window.citoPacketCount++;
          }
        }).observe(document, { childList: true, subtree: true });
      });
      const graph = page.locator('#cito svg.cito-constellation:not(.stale)');
      const count = () => page.evaluate(() => window.citoPacketCount);
      const expectPulse = async (expected) => {
        await page.waitForFunction((total) => window.citoPacketCount >= total, expected);
        await graph.locator('.packet').waitFor({ state: 'detached' });
        assert.equal(await count(), expected);
      };
      await openDashboard(page, base, true);
      await graph.waitFor();
      assert.equal(await count(), 0, 'initial ledger seeds pulse history');

      now = Date.now();
      await report(first);
      await expectPulse(1);
      await assertReceipts([[first, 'osc']]);
      write(first, 'First SQLite delivery');
      await page.locator('#cito .signal-preview').getByText('First SQLite delivery').waitFor();
      await assertReceipts([[first, 'sqlite']]);
      assert.equal(await count(), 1, 'SQLite replaces the OSC envelope without replaying it');

      now = Math.max(Date.now(), now + 1);
      write(second, 'Distinct SQLite delivery');
      await page.locator('#cito .signal-preview').getByText('Distinct SQLite delivery').waitFor();
      await expectPulse(2);
      await assertReceipts([[second, 'sqlite'], [first, 'sqlite']]);
      await report(second);
      await page.locator('[data-counter="reminders"][data-count="4"]').waitFor();
      await assertReceipts([[second, 'sqlite'], [first, 'sqlite']]);
      assert.equal(await count(), 2, 'an OSC report of the second SQLite receipt does not replay');
    } finally { emit('session_shutdown'); }
  }))));

test('Chromium TV Pause suppresses packet pulses without freezing telemetry clocks', {
  skip: !playwrightModule, timeout: 25_000,
}, () => withHub({ rich: true, releaseChecks: true }, ({ base, citoDb }) => withChromium((browser) =>
  withPage(browser, viewports[1], async (page) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const time = Date.now();
    await page.clock.install({ time });
    await page.clock.pauseAt(time + 1000);
    await openDashboard(page, base, true);
    await page.locator('.agent-row[data-state="blocked"]').first().click();
    const graph = page.locator('#cito .cito-constellation');
    await graph.waitFor();
    const packet = graph.locator('.packet');
    const pause = page.locator('#pause');
    const elapsed = async () => parseFloat(await page.locator('.tool-time').first().textContent());
    const signal = async (name) => {
      execFileSync('sqlite3', ['-init', devNull, '-batch', '-bail', citoDb, `
        INSERT INTO local_signals VALUES ('work','${name}','alice','vector','Vector','${name}',
          strftime('%Y-%m-%dT%H:%M:%fZ','now'),0,NULL,'RECEIVED',NULL);
      `], { timeout: 2000 });
      const row = page.locator('#cito .cito-signal').filter({ hasText: name });
      await row.waitFor();
      return row.locator('.cito-age');
    };
    await signal('Before Pause');
    await packet.waitFor();
    await pause.click();
    assert.equal(await packet.count(), 0, 'Pause removes the packet already in flight');
    const age = await signal('During Pause');
    assert.equal(await packet.count(), 0, 'Pause suppresses new pulses on a live route');
    await page.clock.setSystemTime(Number(await age.getAttribute('data-ts')));
    const priorAge = await age.textContent();
    const priorTool = await elapsed();
    await page.clock.runFor(2500);
    assert.ok(await elapsed() > priorTool, 'TV Pause does not freeze elapsed tools');
    assert.notEqual(await age.textContent(), priorAge, 'TV Pause does not freeze Cito ages');
    await pause.click();
    assert.equal(await packet.count(), 0, 'Resume does not replay suppressed pulses');
    await signal('After Resume');
    await packet.waitFor();
  }))));

test('Chromium keeps clipped Cito signal ages advancing across a Rex-only SSE update', {
  skip: !playwrightModule, timeout: 20_000,
}, () => {
  let t0;
  return withHub({ rich: true, ledgerClip: true, citoNow: () => (t0 ??= Date.now()) }, ({ base, request, updateInventory }) => withChromium((browser) =>
    withPage(browser, viewports[3], async (page) => {
      const before = await (await request('/api/snapshot')).json();
      assert.equal(before.cito.now_ms, t0);
      assert.ok(before.cito.topology_counts.omitted_active_routes > 0);
      assert.equal(before.cito.signals.length, 30, 'retained ledger excludes older receipts');
      const { ts: signalTs } = before.cito.signals.find(({ text }) => text.includes('Ready'));
      const ts = typeof signalTs === 'number' ? signalTs : Date.parse(signalTs);
      assert.ok(Number.isFinite(ts));
      await page.clock.install({ time: ts - 1000 });
      await page.clock.pauseAt(ts);
      await openDashboard(page, base, false);
      const signal = page.locator('#cito .cito-signal').filter({ hasText: 'Ready for review' });
      const age = signal.locator('.cito-age');
      assert.equal(Number(await age.getAttribute('data-ts')), ts);
      const row = page.locator('.agent-row').filter({ hasText: '2 service:main' });
      await row.locator('.row-state').filter({ hasText: /Blocked/ }).waitFor();
      await row.click();
      await page.clock.runFor(2000);
      assert.equal(await age.textContent(), '2s ago');
      // Advance the display wall clock without a timer tick: the incoming render
      // must supply the new age itself, rather than waiting for the next tick.
      await page.clock.setSystemTime(ts + 3000);
      await updateInventory({ panelState: 'done', model: 'Rex updated' });
      await page.locator('#detail .wb-model').filter({ hasText: 'Rex updated' }).waitFor();
      const after = await (await request('/api/snapshot')).json();
      assert.ok(after.snapshot_rev > before.snapshot_rev);
      assert.deepEqual(after.cito, before.cito, 'only Rex changed');
      assert.equal(await age.textContent(), '3s ago');
    })));
});

test('Chromium recovers SSE omissions without applying an older full snapshot', {
  skip: !playwrightModule, timeout: 30_000,
}, () => withHub({ rich: true }, async ({ request }) => {
  const seed = await (await request('/api/snapshot')).json();
  const panel = seed.panels.find((panel) => panel.panel_key === panelKey);
  const name = 'service blocked: release coordination and signed artifact verification';
  const actor = `**${name}**`;
  const before = { ...panel, state: 'working', repo_name: actor };
  const reason = '### Awaiting **approval** [receipt](https://example.com/build) and a rollback decision.';
  const events = deltaEvents([before], [{ ...before, state: 'blocked', message: reason }], seed.events, seed.generated_at_ms);
  const initial = { ...seed, panels: seed.panels.map((panel) => panel.panel_key === panelKey ?
    { ...panel, focused: false, effective_state: 'working', display_state: 'working', detail: { ...panel.detail,
      cito_tx: panel.detail.cito_tx.map((signal) => ({ ...signal, ts: new Date().toISOString() })) } } : panel), events };
  let publish;
  const hub = createHttpServer({ version: packageVersion, heartbeatMs: 50, rexCollector: {
    getSnapshot: () => initial, subscribe: (send) => { publish = send; return () => {}; },
    setConnectedClients: () => {}, wake: async () => {},
  } });
  try {
    await listenWithHandover(hub.server, { bind: loopback, port: 0 });
    const base = `http://${loopback}:${hub.server.address().port}`;
    const observation = (intent, { fat = false, focused = false, departed = false } = {}) => ({ ...initial,
      panels: initial.panels.flatMap((panel) => panel.panel_key !== panelKey ? [panel] : departed ? [] : [{ ...panel, focused,
        detail: { ...panel.detail, intent, ...(fat ? { transport_padding: 'x'.repeat(300_000) } : {}) } }]),
    });
    await withChromium((browser) => withPage(browser, viewports[3], async (page) => {
      await page.clock.install();
      await openDashboard(page, base, false);
      const pick = page.locator('.agent-row').filter({ hasText: '2 service:main' });
      await pick.click();
      const pulseRow = page.locator('#pulse li').first();
      assert.ok((await pulseRow.textContent()).endsWith(`${name} blocked: Awaiting approval receipt and a rollback decision.`));
      assert.deepEqual(await pulseRow.locator('strong').allTextContents(), [name, 'approval']);
      const elapsed = page.locator('.tool-time').first();
      const before = Number.parseFloat(await elapsed.textContent());
      const graph = page.locator('#cito .cito-constellation, #cito .cito-route-list');
      await graph.evaluate((node) => node.setAttribute('data-tick-witness', 'true'));
      const signalAge = page.locator('#cito .cito-age').first();
      const beforeAge = await signalAge.textContent();
      await page.clock.fastForward(2200);
      assert.ok(Number.parseFloat(await elapsed.textContent()) > before);
      assert.notEqual(await signalAge.textContent(), beforeAge);
      assert.equal(await graph.getAttribute('data-tick-witness'), 'true');
      for (const [width, height] of [viewports[3], viewports[4], viewports[5], viewports[8]]) {
        await page.setViewportSize({ width, height });
        await pulseRow.scrollIntoViewIfNeeded();
        const glyph = await pulseRow.evaluate((row) => {
          const icon = row.querySelector('.ico');
          const copy = row.lastElementChild;
          const { width, height } = icon.getBoundingClientRect();
          const svg = icon.querySelector('svg').getBoundingClientRect();
          return { width, height, svgSize: [svg.width, svg.height], em: parseFloat(getComputedStyle(icon).fontSize),
            wraps: copy.getBoundingClientRect().height > parseFloat(getComputedStyle(copy).lineHeight) };
        });
        assert.ok(glyph.wraps && glyph.width === glyph.height && glyph.height === glyph.em && glyph.height >= 14,
          `${width}×${height}: ${JSON.stringify(glyph)}`);
        assert.deepEqual(glyph.svgSize, [glyph.width, glyph.height]);
      }
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.locator('#pause').click();
      const frozen = await elapsed.textContent();
      await page.clock.fastForward(2200);
      assert.equal(await elapsed.textContent(), frozen);
      await page.locator('#pause').click();
      await page.locator('#connection').filter({ hasText: /^Live$/ }).waitFor();
      await page.locator('#host-filter').selectOption({ label: 'runner' });
      await page.getByText('Selected panel is outside the current filter').waitFor();
      await page.locator('#host-filter').selectOption('all');
      const ready = deferred();
      const release = deferred();
      const applied = deferred();
      const releaseFull = deferred();
      let reads = 0;
      const intercept = async (route) => {
        const index = ++reads;
        if (index === 2) {
          await releaseFull.promise;
          await route.continue();
          return;
        }
        const response = await route.fetch();
        const { snapshot_rev } = await response.json();
        ready.resolve(snapshot_rev);
        await release.promise;
        await route.fulfill({ response });
        applied.resolve();
      };
      await page.route('**/api/snapshot', intercept);
      try {
        publish(observation('Old recovery result', { fat: true }));
        await page.getByText('Detail omitted from this update').waitFor();
        await page.getByText('Nunc memory omitted from this update').waitFor();
        await page.getByText('Fleet transitions omitted from this update').waitFor();
        assert.match(await page.locator('#connection').textContent(), /Update truncated/);
        const old = await ready.promise;
        publish(observation('Newer SSE result'));
        await page.locator('.intent-text').getByText('Newer SSE result').waitFor();
        release.resolve();
        await applied.promise;
        // Give the browser a paint cycle to process the released response.
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.equal(await page.locator('.intent-text').textContent(), 'Newer SSE result');
        assert.equal(old, 1);
        assert.equal(reads, 1);

        await page.clock.fastForward(15_000);
        await page.locator('#cito .cito-expand').focus();
        publish(observation('Recovered full result', { fat: true, focused: true }));
        await page.getByText('Panel inventory omitted from this update').last().waitFor();
        await page.getByText('Cito topology omitted from this update').waitFor();
        await tab(page, 'Cito').and(page.locator(':focus')).waitFor();
        releaseFull.resolve();
        await page.locator('.intent-text').getByText('Recovered full result').waitFor();
        assert.equal(await pick.getAttribute('aria-pressed'), 'true');
        const restored = await (await fetch(base + '/api/snapshot')).json();
        assert.equal(restored.snapshot_rev, old + 2);
        assert.equal(reads, 2);

        // Real hub comment heartbeats do not verify snapshot liveness.
        await page.clock.fastForward(36_000);
        await page.locator('#connection').filter({ hasText: 'Offline · reconnecting…' }).waitFor();
        const offlineElapsed = await elapsed.textContent();
        assert.match(offlineElapsed, /s$/);
        await page.clock.runFor(2000);
        assert.equal(await elapsed.textContent(), offlineElapsed);
        await page.clock.fastForward(5000);
        await page.locator('#connection').filter({ hasText: /^Live$/ }).waitFor();
        publish(observation('', { departed: true }));
        await page.getByText('Selected panel departed').waitFor();
      } finally {
        release.resolve();
        releaseFull.resolve();
        await page.unroute('**/api/snapshot', intercept);
      }
    }));
  } finally { await hub.close(); }
}));

test('Chromium retries a fatal SSE close independently of the snapshot and sprite fetches', {
  skip: !playwrightModule, timeout: 20_000,
}, () => withHub({}, ({ base }) => withChromium(async (browser) => {
  // The first stream response is deliberately an HTTP error. Keep it out of
  // the normal zero-network-error harness but still fail on uncaught JS errors.
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const pageErrors = [];
  const release = deferred();
  const snapshotStarted = deferred();
  let streams = 0;
  let sprites = 0;
  let page;
  try {
    page = await context.newPage();
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.clock.install();
    await page.route('**/api/stream?format=delta-v1', async (route) => {
      if (++streams !== 1) return route.continue();
      await snapshotStarted.promise;
      await route.fulfill({ status: 503 });
    });
    await page.route('**/api/sprites', (route) => ++sprites <= 2 ? route.fulfill({ json: { v: 1 } }) : route.continue());
    await page.route('**/api/snapshot', async (route) => {
      if (streams > 1) return route.continue();
      const response = await route.fetch();
      snapshotStarted.resolve();
      await release.promise;
      await route.fulfill({ response });
    });
    const aborted = page.waitForEvent('requestfailed', { predicate: (req) => req.url() === `${base}/api/snapshot` });
    const spritesReady = page.waitForResponse((res) => res.url() === `${base}/api/sprites` && sprites === 3);
    await page.goto(classicUrl(base));
    const offline = page.locator('#connection').filter({ hasText: 'Offline · reconnecting…' });
    await offline.waitFor();
    await aborted;
    release.resolve();
    await spritesReady;
    assert.equal(streams, 1, 'the independent sprite retries finished during SSE backoff');
    assert.equal(await page.locator('.agent-row').count(), 0, 'retired fallback must not bootstrap the dashboard');
    for (const [width, height] of [[390, 844], [744, 1133], [820, 1180]]) {
      await page.setViewportSize({ width, height });
      const geometry = await offline.evaluate((node) => {
        const header = node.closest('.masthead');
        const within = (inner, outer) => inner.left >= outer.left - 1 && inner.right <= outer.right + 1 &&
          inner.top >= outer.top - 1 && inner.bottom <= outer.bottom + 1;
        const range = document.createRange();
        range.selectNodeContents(node);
        const statusFits = within(range.getBoundingClientRect(), node.getBoundingClientRect()) &&
          within(node.getBoundingClientRect(), header.getBoundingClientRect());
        const word = 'reconnecting…';
        const start = node.textContent.indexOf(word);
        range.setStart(node.firstChild, start);
        range.setEnd(node.firstChild, start + word.length);
        const counts = header.querySelector('#fleet-counts');
        return { rows: getComputedStyle(header).gridTemplateRows.split(' ').length,
          wordLines: range.getClientRects().length, statusFits,
          clippedCounters: [...counts.querySelectorAll('li:not([hidden])')].filter((li) =>
            !within(li.getBoundingClientRect(), counts.getBoundingClientRect())).map((li) => li.title) };
      });
      assert.deepEqual(geometry, { rows: width < 744 ? 2 : 1, wordLines: 1, statusFits: true, clippedCounters: [] },
        `${width}×${height} offline masthead`);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(streams, 1, 'still in SSE backoff');
    await page.clock.fastForward(5000);
    await page.locator('#connection').filter({ hasText: /^Live$/ }).waitFor();
    assert.equal(streams, 2);
    await page.waitForFunction(() => {
      const canvas = document.querySelector('.agent-row canvas');
      return canvas && canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.some(Boolean);
    });
    assert.equal(sprites, 3);
    assert.deepEqual(pageErrors, []);
  } finally {
    snapshotStarted.resolve();
    release.resolve();
    try { await page?.unrouteAll({ behavior: 'ignoreErrors' }); }
    finally { await context.close(); }
  }
})));

test('Chromium visits the real local fleet on an isolated listener', {
  skip: !liveHost && 'Set FLEET_SMOKE_LIVE_HOST=1 for passive local collection', timeout: 90_000,
}, () => {
  assert.ok(playwrightModule, 'Set FLEET_PLAYWRIGHT_MODULE for live-host Chromium verification');
  return withHub({ live: true }, ({ base, health }) => withChromium(async (browser) => {
    assert.ok(health.hosts_reachable > 0);
    for (const viewport of viewports) await withPage(browser, viewport, async (page) => {
      const [width, , tv] = viewport;
      await openFleet(page, base, tv ? '?mode=tv' : '?view=stage');
      const agents = tv ? '.wrow' : width < 1024 ? '.person' : '.dir-row';
      await page.locator(agents).first().waitFor();
      await assertFleetWidth(page);
      if (!tv) {
        for (const view of ['Vectl', 'Cito', 'Hosts']) {
          await fleetTab(page, view).click();
          await assertFleetWidth(page);
        }
      }
      await openDashboard(page, base, viewport[2]);
      assert.ok(await page.locator('.agent-row').count() > 0, 'Real Rex must supply agent panels');
      if (!viewport[2]) for (const view of ['Plan', 'Cito', 'Hosts', 'Inspect']) {
        await tab(page, view).click();
        await page.getByRole('region', { name: view, exact: true }).waitFor();
      }
      assert.ok(await page.locator('#cito .signal').count() <= (viewport[2] ? 2 : 30));
    });
  }));
});

test('Dockerfile declares runtime copies, a non-root entrypoint and no npm installation', async () => {
  const dockerfile = (await readFile(new URL('Dockerfile', root), 'utf8')).replace(/\\\r?\n\s*/g, ' ');
  assert.deepEqual(dockerfile.match(/^FROM .+$/gm), ['FROM node:22-bookworm-slim']);
  assert.match(dockerfile, /^RUN apt-get update\s+&& apt-get install\b[^\n]*\bsqlite3\b[^\n]*\bca-certificates\b[^\n]*&& rm -rf \/var\/lib\/apt\/lists\/\*$/m);
  assert.deepEqual(new Set(dockerfile.match(/^COPY .+$/gm)), new Set([
    'COPY package.json ./', 'COPY bin/ ./bin/', 'COPY src/ ./src/', 'COPY web/ ./web/', 'COPY extensions/ ./extensions/',
  ]));
  assert.match(dockerfile, /^USER node$/m);
  assert.match(dockerfile, /^EXPOSE 4790\/tcp$/m);
  assert.match(dockerfile, /^ENTRYPOINT \["node", "bin\/fleet-hub\.mjs"\]$/m);
  assert.doesNotMatch(dockerfile, /\bnpm\s+(?:install|i|ci)\b|\bdocker[ -]compose\b/i);
  const patterns = new Set((await readFile(new URL('.dockerignore', root), 'utf8')).trim().split(/\r?\n/));
  for (const ignored of ['.git', '.vectl', 'node_modules', 'coverage', 'dist', 'tmp', '*.log', '.DS_Store', '.env*']) {
    assert.ok(patterns.has(ignored) || patterns.has(`**/${ignored}`), `.dockerignore must exclude ${ignored}`);
  }
});
