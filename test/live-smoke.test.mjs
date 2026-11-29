import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { createServer, get } from 'node:http';
import { devNull, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadConfig, listenWithHandover } from '../bin/fleet-hub.mjs';
import { createCitoCollector, resolveCitoPort } from '../src/collectors/cito-collector.mjs';
import { createRexCollector, parseHostsSpec } from '../src/collectors/rex-collector.mjs';
import { createHttpServer } from '../src/server/http-server.mjs';

const root = new URL('../', import.meta.url);
const web = new URL('web/', root);
const { version: packageVersion } = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
const loopback = '127.0.0.1';
const installNag = /\b(?:install|enable|set up)\b[^.!?<\n]{0,60}\b(?:pi-larva|larva|vectl|pi-nunc|nunc|cito)\b/i;
const playwrightModule = process.env.FLEET_PLAYWRIGHT_MODULE;
const liveHost = process.env.FLEET_SMOKE_LIVE_HOST === '1';
const panelKey = '["workstation","panel"]';
// Nine sizes: the portrait tablet tier has two distinct widths to exercise.
const viewports = [[3840, 2160, true, 1, false, 440], [1920, 1080, true, 2, false, 256],
  [1440, 850, true, 2, false, 170], [1280, 800, false, 2, false, 200], [1210, 834, false, 2, true, 180],
  [1133, 744, false, 2, true, 156], [820, 1180, false, 2, true], [744, 1133, false, 2, true],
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
const plainReview = 'Ready for review. Match *worker_[ab].log. Check worker.mjs before deploying the release checklist and replication…';
const literalHashes = 'issue #123, C#, F#, #tag, foo # bar';
const flatIntent = `请看：**重要更新**，以及*次要说明*！ ### Check the **signed release** ${literalHashes} \`### literal\``;
const flatSignal = `service blocked: ### Awaiting **release** ${literalHashes} \`### literal\``;
const globSignals = [
  ['Upgrade to [v1.2]*…', 'Upgrade to [v1.2]…'],
  ['**worker.mjs', 'worker.mjs'],
  ['Artifacts: worker[12].mjs*', 'Artifacts: worker[12].mjs*'],
  ['Artifacts: worker[12].mjs*…', 'Artifacts: worker[12].mjs*…'],
  ['Artifacts: worker{dev,prod}.mjs*', 'Artifacts: worker{dev,prod}.mjs*'],
  ['Artifacts: worker{dev,prod}.mjs*…', 'Artifacts: worker{dev,prod}.mjs*…'],
  ['Artifacts: [v1.2].txt*', 'Artifacts: [v1.2].txt*'],
  ['Artifacts: *.tar.gz*…', 'Artifacts: *.tar.gz*…'],
  ['Artifacts: *.tar.gz*', 'Artifacts: *.tar.gz*'],
  ['Artifacts: release*.tar.gz*…', 'Artifacts: release*.tar.gz*…'],
  ['Artifacts: release*.tar.gz*', 'Artifacts: release*.tar.gz*'],
  ['Artifacts: worker.[ch]*…', 'Artifacts: worker.[ch]*…'],
  ['Artifacts: worker.[ch]*', 'Artifacts: worker.[ch]*'],
  ['Artifacts: worker.{js,mjs}*…', 'Artifacts: worker.{js,mjs}*…'],
  ['src/*.tar.gz*', 'src/*.tar.gz*'],
  ['Clipped*…', 'Clipped…'],
  ['Clipped*', 'Clipped'],
  ['*test.mjs and logs*…', 'test.mjs and logs…', ['EM', 'test.mjs and logs']],
  ['*Review src/**/foo.mjs* and src/*.mjs* now', 'Review src/**/foo.mjs* and src/*.mjs now', ['EM', 'Review src/**/foo.mjs* and src/*.mjs']],
  ['*Review src/**/foo.mjs* and tests* now', 'Review src/**/foo.mjs* and tests now', ['EM', 'Review src/**/foo.mjs* and tests']],
  ['*Review src/**/foo.mjs* now', 'Review src/**/foo.mjs now', ['EM', 'Review src/**/foo.mjs']],
  ['*Review src/*.mjs* and *other*', 'Review src/*.mjs and other', ['EM', 'Review src/*.mjs'], ['EM', 'other']],
  ['*Review src/*.mjs* and **scan src/*.mjs* for tests**', 'Review src/*.mjs and scan src/*.mjs* for tests',
    ['EM', 'Review src/*.mjs'], ['STRONG', 'scan src/*.mjs* for tests']],
  ['*Review src/*.mjs*?', 'Review src/*.mjs?', ['EM', 'Review src/*.mjs']],
  ['**Review src/*.mjs**?', 'Review src/*.mjs?', ['STRONG', 'Review src/*.mjs']],
];
const sysFields = { cpu_pct: 87, mem_pct: 75, mem_used_bytes: 6 * 2 ** 30, mem_total_bytes: 8 * 2 ** 30,
  load1: 4.25, cores: 4, swap_gb: 1.5, pressure: 'critical' };
const detail = { intent: '### Validate the **release build** against the `deployment checklist` and confirm the rollback procedure. 审核：**发布 `service.mjs`**，完成。',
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
  panelState = rich ? 'blocked' : 'working' }) {
  const record = (id, fields) => ({ app: 'pi', id, msg: JSON.stringify({ v: 1, ...fields }) });
  const row = { session_id: 'work', session_label: sessionLabel, window_id: 'service', window_index: 2,
    program_status_ok: true, process_ok: true };
  const status = (state, title, age = 125) => ({ app: 'pi', state, title, updated_at: new Date(Date.now() - age * 1000).toISOString() });
  const reported = summaryOnly ? { ...detail, intent, subagents: [] } : !rich ? { ...detail, intent } : { ...detail, intent,
    usage: { ...detail.usage, ctx_tok: 68400, win_tok: 200000, turns: 142, in_tok: 45200, out_tok: 12400 }, subagents: [...detail.subagents,
    { id: 'review-run.jsonl', persona: 'software-engineer', status: 'running', active_tool: 'read', age_s: 35 },
    { id: 'check-run.jsonl', persona: 'frontend-engineer', status: 'running', active_tool: 'test', age_s: 30 }] };
  const panels = endpoint !== 'buildbox' ? {} : {
    panel: { ...row, focused: true, foreground: { cwd: panelCwd, pid: 74 }, records: [status(panelState, 'Agent work'),
      record('pi/meta', { sid: 'alice-session', larva: true, persona: spotlightPlan ? 'orchestrator' : 'software-engineer', branch: 'main', model,
        think: 'high', ctx: rich ? 34 : 50, cache: rich ? 88 : 20, cost: rich ? 122.71 : 1.25, sub: rich ? 3 : 1, rem: 2, mesh: 'Alice (1)',
        ...(rich ? { blocked_kind: blocker } : {}), sys: { ...sysFields, ...(rich ? { load1: 13.1, swap_gb: 3.6 } : {}), ts: Date.now() } }),
      record('pi/detail', reported), record('vectl/plan', rich ? spotlightPlan ?? densePlan : plan),
      record('pi/nunc', { count: rich ? denseSlots.length : slots.length, slots: rich ? denseSlots : slots })] },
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
          sleeps ? (i === 3 || phoneMission ? 1300 : 1190) : 125), record('pi/meta', {
          persona: agentCwd === cwd ? 'software-engineer' : state === 'idle' ? idlePersonas[i % idlePersonas.length] : personas[i],
          branch: 'main', ...(endpoint === 'runner' && i === 1 ? { think: 'xhigh' } : {}),
          ctx: 13 + i, last: 'Checking build artifacts', ...(i === 0 && endpoint !== 'buildbox' ? {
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

function seedCito(db, { empty, tabletHandoffs, globPreviews, flatPreview, releaseChecks, ledgerClip, denseTvMesh, denseTabletMesh }) {
  const receipt = "'Build receipt '||i";
  const preview = globPreviews ? `CASE i
  ${globSignals.map(([source], i) => `WHEN ${i + 1} THEN '${source.replaceAll("'", "''")}'`).join('\n  ')}
  ELSE ${receipt} END` : receipt;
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
INSERT INTO local_signals SELECT 'work','build-'||i,'carol','bob','Bob',${preview},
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
${denseTvMesh === 'quiet' ? `
UPDATE local_signals SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ','now','-2 hours'), acknowledged_at_ms = 1
  WHERE signal_id NOT IN ('release-2', 'release-3', 'sent-review');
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
async function withHub({ rich = false, live = false, quietCitoDb, tabletHandoffs = false, globPreviews = false,
  flatPreview = false, releaseChecks = false, ledgerClip = false, denseTvMesh = false, denseTabletMesh = false,
  citoNow, authToken, maxClients } = {}, run) {
  const scratch = await mkdtemp(join(tmpdir(), 'fleet-live-'));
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
      await writeFile(`${path}.next`, JSON.stringify(inventory));
      await rename(`${path}.next`, path);
    }));
    let config;
    if (live) config = { ...await loadConfig([]), bind: loopback, port: 0 };
    else {
      await updateInventory();
      const rexBin = join(scratch, 'rex');
      const citoDb = join(scratch, 'state.sqlite');
      await writeFile(rexBin, `#!/bin/sh
[ "$1 $2" = '--autostart=false -S' ] || exit 2
case "$3" in buildbox|runner|archive) ;; *) exit 2 ;; esac
case "$4" in
  events) exit 0 ;;
  --timeout) exec /bin/cat "$FLEET_SMOKE_INVENTORY/$3" ;;
  *) exit 2 ;;
esac
`, { mode: 0o700 });
      if (rich || quietCitoDb === 'sqlite') seedCito(citoDb, { empty: Boolean(quietCitoDb), tabletHandoffs, globPreviews,
        flatPreview, releaseChecks, ledgerClip, denseTvMesh, denseTabletMesh });
      cito = createServer((_req, res) => res.writeHead(rich ? 200 : 503).end(rich ? '{"ok":true}' : ''));
      await listenWithHandover(cito, { bind: loopback, port: 0 });
      const hosts = parseHostsSpec(['workstation=buildbox', ...(rich ? ['runner=runner', 'archive-node=archive'] : [])].join(','));
      config = { bind: loopback, port: 0, hosts, rexBin, citoDb, citoPort: cito.address().port, citoHost: 'workstation',
        pollMs: rich ? 400 : undefined, env: { ...process.env, HOME: scratch, TMPDIR: scratch, FLEET_SMOKE_INVENTORY: scratch } };
    }
    rexCollector = createRexCollector(config);
    const citoPort = await resolveCitoPort(config);
    assert.notEqual(citoPort, 4790, 'Smoke collection must not contact the default fleet hub');
    const citoCollector = createCitoCollector({ ...config, citoPort, citoHostId: config.citoHost, now: citoNow });
    hub = createHttpServer({ authToken, maxClients, ...config, rexCollector, citoCollector, version, heartbeatMs: 50 });
    await listenWithHandover(hub.server, config);
    await rexCollector.start();
    const base = `http://${loopback}:${hub.server.address().port}`;
    const request = (path, options) => fetch(base + path, { signal: AbortSignal.timeout(4_000),
      ...(authToken ? { headers: { Authorization: `Bearer ${authToken}` } } : {}), ...options });
    const health = await (await request('/health')).json();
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
  assert.deepEqual({ ...panel.detail, in_flight: [running] }, { v: 1, ...detail });
  assert.deepEqual(panel.plan, { v: 1, ...plan, complete: false });
  assert.deepEqual(panel.nunc.slots, slots);
  const { cito } = snapshot;
  assert.equal(cito.unread_count, 1);
  assert.deepEqual(cito.rails.local.map(({ label }) => label), ['Serpens']);
  assert.deepEqual(cito.rails.remote.map(({ label }) => label), ['@Human']);
  assert.equal(cito.edges.length, 1);
  assert.equal(cito.edges[0].recent, true);
  assert.equal(cito.panel_bindings[panelKey][0].unread_count, 1);
  assert.deepEqual(cito.signals.map(({ from_label, to_label, unread, acknowledged, text }) =>
    [from_label, to_label, unread, acknowledged, text]), [['Serpens', '@Human', false, false, 'Build ready']]);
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
      const contentTypes = { html: /^text\/html\b/, css: /^text\/css\b/, mjs: /^text\/javascript\b/ };
      const assets = (await readdir(web)).map((asset) => [`/${asset}`, new URL(asset, web)]);
      assets.push(['/api/persona.mjs', new URL('src/core/persona.mjs', root)]);
      for (const [asset, source] of assets) {
        const response = await request(asset);
        assert.equal(response.status, 200, asset);
        assert.match(response.headers.get('content-type'), contentTypes[asset.split('.').pop()], asset);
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
  try {
    const page = await context.newPage();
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
  } finally { await context.close(); }
  assert.deepEqual(errors, []);
}

async function openDashboard(page, base, tv) {
  assert.equal((await page.goto(base + (tv ? '/?mode=tv' : '/'))).status(), 200);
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
    for (const node of all('.row-headline,.intent-text,.callout,.tool-trail,.slot-id + span,.pulse li,.cito-signals')) {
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
        check(/(?:Idle|\d+[smh])/.test(metrics.textContent) && metrics.scrollWidth <= metrics.clientWidth + 1 &&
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
      if (tv) check(Boolean(topology) === (innerWidth >= 1920), 'wrong TV constellation admission');
      if (innerWidth < 520) check(Boolean(routes), 'phone did not fall back to a single route column');
      if (topology && dockFloor) check(onScreen(topology) && within(box(topology), box(cito)), 'topology clipped');
      if (tv) for (const signal of all('#cito .signal')) check(onScreen(signal), 'TV signal clipped');
      if (topology) {
        const graphWidth = topology.viewBox.baseVal.width;
        const target = Math.floor(box(cito).width);
        check(graphWidth <= target && graphWidth >= target - 20, `Cito width does not track the dock: ${graphWidth}`);
        for (const text of all('#cito svg text')) {
          const projectedSize = parseFloat(getComputedStyle(text).fontSize) * text.getScreenCTM().a;
          const floor = tv && innerHeight >= 1080 ? (innerWidth >= 2560 ? 24 : 16) : 12;
          check(projectedSize >= (innerWidth >= 2560 ? 22 : floor - 0.1) && (innerWidth < 2560 || projectedSize <= 32) &&
            within(box(text), box(topology)),
            `small or clipped Cito label: ${text.textContent} (${projectedSize.toFixed(2)}px; floor ${floor}px)`);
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
        check(reading && onScreen(reading) && within(box(reading), box(readings)) &&
          (tv || box(reading).bottom <= box(one('#views')).top), `clipped or missing host reading: ${pattern}`);
      }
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
        const host = one('.wb-head > .host-col');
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
      check(all('.subagents tbody tr').some((el) => box(el).height >= 18 && onScreen(el)), 'no visible subagent row');
      check(!one('#detail canvas'), 'duplicate detail sprite');
      const needle = one('#pulse .seismograph');
      check(needle && box(needle).height === 16 && needle.width > 0, 'missing Fleet Pulse seismograph');
      check(one('.action-ticket')?.textContent.startsWith('Question'), 'missing urgent action ticket');
      const diff = one('.git-balance');
      check(diff && box(diff).width === 36 && box(diff).height === 4 && Math.abs(box(diff.firstElementChild).width - 28.8) < 0.1,
        'Git balance is not proportional');
      const memory = all('#inspect h4').find((el) => el.textContent.startsWith('Nunc memory'));
      const pulse = all('#inspect h4').find((el) => el.textContent === 'Fleet Pulse');
      check(memory && pulse && (!tv || (onScreen(memory) && onScreen(pulse) && all('.pulse li').some(onScreen))), 'Nunc or Fleet Pulse not visible');
      if (tv) {
        const [ctx, turns] = all('.vitals-strip dd');
        check(turns?.textContent === '142 · 45.2k / 88% / 12.4k', 'fixture is missing dense usage');
        check(ctx?.textContent === '68.4k / 200.0k · 34%', 'fixture is missing dense context usage');
        if (innerWidth === 1440 && innerHeight === 850) {
          const strip = one('.vitals-strip');
          const values = all('.vitals-strip dd');
          const line = ctx && box(ctx);
          check(cost && box(cost).width >= 76, `compact TV cost below 76px: ${cost && box(cost).width}px`);
          check(line && values.length === 4 && values.every((el) => Math.abs(box(el).top - line.top) <= 1 &&
            box(el).height <= line.height + 1 && el.scrollWidth <= el.clientWidth && onScreen(el) && within(box(el), box(strip))) &&
            line.height <= 18,
          `compact TV vitals do not fit on one row: ${values.map((el) => `${el.scrollWidth}/${el.clientWidth}px`).join(', ')}`);
        }
        for (const reading of [ctx, turns]) {
          check(reading && onScreen(reading) && reading.scrollWidth <= reading.clientWidth,
            `TV vital clipped: ${reading?.textContent} (${reading?.scrollWidth}/${reading?.clientWidth}px)`);
        }
        const pulseRows = all('.pulse li');
        check(pulseRows.length === (innerHeight <= 920 ? 4 : 5) && pulseRows.every(onScreen),
          `TV Pulse rows clipped: ${pulseRows.filter(onScreen).length}/${pulseRows.length} fit`);
        check(!one('#inspect .spotlight-plan'), 'an engineer’s repo plan stole TV spotlight space');
        check(onScreen(one('.trail h4')) && all('.trail li').every(onScreen), 'TV tool trail is clipped');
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
    assert.ok(await topology.locator('.cito-actor').count() <= 6);
    await topology.locator('.cito-actor image').first().waitFor({ state: 'attached' });
    const badges = topology.locator('.edge-unread-badge rect');
    assert.ok(await badges.count() > 0);
    await assertBadgeSeparation(badges);
    assert.match(await topology.locator('.edge-unread-badge text').first().textContent(), /^•\d+$/);
  } else {
    await page.locator('#cito .cito-constellation, #cito .cito-route-list').waitFor({ state: 'visible' });
    if (width < 520 || (tv && width === 1440) || height < 620) assert.ok(await routes.isVisible());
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
  assert.match(handles[0], /^(?:◇ peer · #[0-9a-f]{4}|@Human)$/);
  assert.match(handles[1], /^λ Serpens/);
  assert.equal(title, `${await review.locator('.cito-age').textContent()} · ${handles.join(' → ')} · Unread · ${plainReview}`);
  assert.equal(await review.locator('.cito-arrow svg').getAttribute('viewBox'), '0 0 12 8');
  assert.equal(await review.locator('strong').textContent(), 'Ready');
  await assertVoice(review.locator('.peer-handle'), true);
}

async function assertBadgeSeparation(badges) {
  assert.equal(await badges.evaluateAll((nodes) => {
    const boxes = nodes.map((node) => node.getBoundingClientRect());
    return boxes.every((a, i) => boxes.slice(i + 1).every((b) =>
      a.right < b.left || b.right < a.left || a.bottom < b.top || b.bottom < a.top));
  }), true, 'unread badges overlap');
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

async function withChromium(run) {
  const { chromium } = await import(pathToFileURL(playwrightModule).href);
  const browser = await chromium.launch({ headless: true });
  try { await run(browser); }
  finally { await browser.close(); }
}

async function scrollToPulseEnd(page, [width, height, , dpr], nativeSnap) {
  const workbench = page.locator('#workbench');
  const alignment = await workbench.evaluate(async (port, nativeSnap) => {
    // Also bypass proximity snap to exercise the native scroll limit directly.
    if (!nativeSnap) port.style.scrollSnapType = 'none';
    port.scrollTop = 0;
    const scrolled = new Promise((resolve) => port.addEventListener('scroll', resolve, { once: true }));
    port.scrollTop = port.scrollHeight;
    const requested = port.scrollTop;
    const atLimit = requested + port.clientHeight >= port.scrollHeight - 1;
    await scrolled;
    return { requested, atLimit };
  }, nativeSnap);
  try {
    // Advance past the scroll event and the 120 ms deferred alignment.
    await page.clock.runFor(250);
    await assertPulseEnd(page, width, height, dpr, nativeSnap, alignment);
  } finally {
    if (!nativeSnap) await workbench.evaluate((port) => port.style.removeProperty('scroll-snap-type'));
  }
}

async function assertPulseEnd(page, width, height, dpr, nativeSnap, alignment) {
  const geometry = await page.locator('#workbench').evaluate((port) => {
    const { top, bottom } = port.getBoundingClientRect();
    const timeline = port.querySelector('ol.pulse');
    const rows = [...timeline.children].map((row) => row.getBoundingClientRect());
    return { dpr: devicePixelRatio, offset: port.scrollTop, hidden: rows.filter((row) => row.bottom <= top).length,
      partial: rows.filter((row) => row.top < top && row.bottom > top).map((row) => row.bottom - top),
      whole: rows.filter((row) => row.top >= top && row.bottom <= bottom).length,
      tailFits: timeline.getBoundingClientRect().bottom <= bottom };
  });
  const label = `${width}×${height} DPR ${dpr} (native snap: ${nativeSnap}): ${JSON.stringify({ ...geometry, ...alignment })}`;
  for (const host of ['workstation', 'archive-node']) {
    assert.ok(await page.locator(`#host-strip .host-name[title="${host}"]`).evaluate((name) => {
      const { top, bottom, width } = name.getBoundingClientRect();
      return width > 0 && top >= 0 && bottom <= innerHeight;
    }), `${label}: ${host} not visible`);
  }
  assert.equal(geometry.dpr, dpr, label);
  assert.ok(geometry.hidden > 0 && geometry.whole > 0 && geometry.tailFits, label);
  assert.deepEqual(geometry.partial, [], label);
  if (!nativeSnap) assert.ok(alignment.atLimit && geometry.offset < alignment.requested, label);
}

test('Chromium keeps Pulse rows whole at Workbench scroll end at DPR 1', {
  skip: !playwrightModule, timeout: 25_000,
}, () => withHub({ rich: true }, ({ base }) => withChromium(async (browser) => {
  for (const [width, height, tv, , touch, dockFloor] of viewports.filter(([w]) => [1133, 1210, 1280].includes(w))) {
    const viewport = [width, height, tv, 1, touch, dockFloor];
    await withPage(browser, viewport, async (page) => {
      await page.clock.install();
      await openDashboard(page, base, false);
      await page.locator('#workbench .pulse li').last().waitFor({ state: 'attached' });
      await scrollToPulseEnd(page, viewport, true);
    });
  }
})));

test('Chromium renders the rich fleet fixture across every wallboard and web breakpoint', {
  skip: !playwrightModule, timeout: 100_000,
}, (t) => withHub({ rich: true }, ({ base, request, updateInventory }) => withChromium(async (browser) => {
  const screenshots = await mkdtemp('/tmp/fleet-v86-png-');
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
        assert.ok(snapshot.events.length >= 10 && snapshot.cito.rails.local.length + snapshot.cito.rails.remote.length >= 8);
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
        assert.equal(await page.locator('.subagents tbody tr').count(), tv && height <= 920 ? 2 : 3);
        assert.match(await page.locator('.subagents tbody').innerText(), /build · Thinking[\s\S]*read/);
        assert.match(await page.locator('#detail').innerText(), /Build notes/);
        const cjk = page.locator('.intent-text strong').filter({ hasText: '发布' });
        assert.equal(await cjk.textContent(), '发布 service.mjs');
        assert.equal(await cjk.locator('code.md-code').textContent(), 'service.mjs');
        assert.match(await page.locator('.tool-time').last().innerText(), /^(?:85|314)ms$/);
        await assertVoice(page.locator('.tool-name'), true);
        if (tv || width >= 1024) await assertCito(page, false);
        if (!tv) await page.locator('.subagents tbody tr').first().scrollIntoViewIfNeeded();
        await assertLayout(page, viewport, 'inspect');
        assert.ok(await page.locator('#pulse .seismograph').evaluate((canvas) =>
          canvas.getContext('2d').getImageData(0, 0, canvas.width, 16).data.some(Boolean)));
        await screenshot('inspect');
        if (!tv && width === 1280) {
          await page.setViewportSize({ width: 1440, height: 850 });
          await assertLayout(page, [1440, 850, ...viewport.slice(2)], 'inspect');
          await page.setViewportSize({ width, height });
        }
        if (!tv && [1133, 1210, 1280].includes(width)) {
          for (const nativeSnap of [true, false]) {
            await scrollToPulseEnd(page, viewport, nativeSnap);
            if (nativeSnap) await screenshot('pulse-bottom');
          }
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
            const host = page.locator('.wb-head > .host-col');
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
            await page.goto(`${base}/?mode=tv&theme=dark`);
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
          const ribbon = page.locator('.mission-ribbon').filter({ hasText: /service · 2 active · 1 standby/i });
          if (tv) {
            await page.locator('#chip-filter').click(); // Active moves the mission ahead of the idle-only groups.
            const active = page.locator('.mission-ribbon').filter({ hasText: /service · 2 active · 0 standby/i });
            await active.waitFor();
            assert.match(await active.locator('.row-progress').textContent(), /v2 · 1\/7 · \+3p/);
            await page.locator('.agent-row').filter({ has: page.locator('.role-col', { hasText: /◈ orch/ }) }).click();
            assert.match(await page.locator('.forward-horizon').textContent(), /▶ v2 · 1\/7 → ○ v3 · 0\/3 → ○ v4 · 0\/6 · \+1 ahead/);
            assert.equal(await page.locator('.prior-phases').textContent(), '75 prior phases complete');
            assert.doesNotMatch(await page.locator('.forward-horizon').textContent(), /omitted/);
            await page.keyboard.press('Escape');
          } else {
            await ribbon.waitFor();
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
              await toggle.click();
            }
            assert.equal(await page.locator('.standby-hangar .standby-row:visible').count(), 1, 'raw done grace is not standby time');
            assert.match(await page.locator('.standby-row .idle-metrics').textContent(), /^Idle 16m$/);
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
          for (let i = 0; i < 3; i++) await page.locator('#chip-host').click();
          const standby = page.locator('.standby-row');
          await standby.waitFor();
          const active = page.locator('.agent-row[data-state="blocked"] .character-sprite');
          const resting = standby.locator('.character-sprite');
          const actor = page.locator('#cito .cito-actor').filter({ has: page.locator('.cito-actor-name', { hasText: /λ Serpens/ }) });
          await actor.waitFor();
          const handle = await actor.elementHandle();
          assert.equal(await actor.locator('image').count(), 0);
          assert.equal(await page.locator('.subagents .child-sprite').count(), 0);
          assert.equal(await active.evaluate((node) => node.nextElementSibling.hidden), false);
          assert.equal(await resting.evaluate((node) => node.nextElementSibling.hidden), false);
          sprites.resolve();
          await actor.locator('image').waitFor({ state: 'attached' });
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
            !node.matches('.standby-row')), true);
          assert.equal(await page.locator('#focus-mode').textContent(), 'Pinned');
          await updateInventory(); // The same key moves to recent idle; no pin steal on publication.
          await page.waitForFunction((node) => node.isConnected && /Idle 2m/.test(node.title), saved);
          assert.equal(await saved.evaluate((node) => node.getAttribute('aria-pressed')), 'true');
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
        assert.equal(await page.locator('.wb-head').evaluate((head) => getComputedStyle(head).gridTemplateAreas),
          '"repo host" "role model"');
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
        for (const [elapsed, shift] of [[0, [0, 0]], [180_100, [2, -2]], [180_000, [-2, 2]]]) {
          if (elapsed) await page.clock.fastForward(elapsed);
          const actual = await page.locator('#wall').evaluate((wall) => {
            const root = document.documentElement;
            const transform = new DOMMatrix(getComputedStyle(wall).transform);
            return [root.scrollWidth <= root.clientWidth, root.scrollHeight <= root.clientHeight, transform.e, transform.f];
          });
          assert.deepEqual(actual, [true, true, ...shift]);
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
          if (height === 744) await cito.locator('.cito-route-list').waitFor({ state: 'visible' });
          else assert.ok((await cito.boundingBox()).height >= 44);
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
        assert.deepEqual(await page.locator('#host-filter option').allTextContents(), ['All hosts', 'archive-node', 'runner', 'workstation']);
        await page.locator('.agent-row').filter({ hasText: 'Legacy workspace' }).click();
        assert.match(await page.locator('#detail').innerText(), /lint \(error\)[\s\S]*test \(error\)/);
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

test('Chromium fits whole tool rows in the ambient TV spotlight', {
  skip: !playwrightModule, timeout: 27_000,
}, () => withHub({ rich: true }, ({ base, updateInventory }) => withChromium(async (browser) => {
  const tools = ['build', 'lint', 'test'];
  const inspectTrail = (page) => page.locator('#detail').evaluate((detail) => {
    const rows = [...detail.querySelectorAll('.tool-trail li')].filter((row) => row.getClientRects().length);
    const badge = detail.querySelector('.trail .preview-heading .muted:not([hidden])');
    const bottom = detail.getBoundingClientRect().bottom;
    return { names: rows.map((row) => row.querySelector('.tool-name').textContent),
      clipped: rows.map((row) => row.getBoundingClientRect().bottom).filter((edge) => edge > bottom),
      omitted: badge?.textContent ?? null, badgeFits: !badge || badge.getBoundingClientRect().bottom <= bottom,
      pulseReserved: bottom <= document.querySelector('#inspect > #pulse').getBoundingClientRect().top };
  });
  await updateInventory({ spotlightPlan: { ...densePlan, done_phases: 0,
    pipeline: [{ id: 'v3', status: 'pending', total: 7 }] } });
  for (const viewport of [viewports[1], viewports[2]]) await withPage(browser, viewport, async (page) => {
    const [width, height] = viewport;
    const size = `${width}×${height}`;
    await openDashboard(page, base, true);
    await page.locator('.spotlight-plan h4').filter({ hasText: 'Delivery' }).waitFor();
    await page.locator('.pulse li').nth(height === 1080 ? 4 : 3).waitFor();
    const ambient = { names: ['build'], clipped: [], omitted: '+2 omitted', badgeFits: true, pulseReserved: true };
    assert.deepEqual(await inspectTrail(page), ambient, `${size} must fit one whole tool row and report two omissions`);
    // Stay in the same row-limit tier: the extra room must re-admit rows without a data or selection change.
    await page.setViewportSize({ width, height: height + 68 });
    await page.waitForFunction(() => document.querySelectorAll('.tool-trail li:not([hidden])').length > 1);
    const expanded = await inspectTrail(page);
    assert.deepEqual(expanded.names, tools.slice(0, expanded.names.length));
    assert.deepEqual(expanded.clipped, []);
    assert.equal(expanded.omitted, expanded.names.length < tools.length ? `+${tools.length - expanded.names.length} omitted` : null);
    assert.ok(expanded.badgeFits && expanded.pulseReserved);
    await page.setViewportSize({ width, height });
    await page.waitForFunction(() => document.querySelectorAll('.tool-trail li:not([hidden])').length === 1);
    assert.deepEqual(await inspectTrail(page), ambient);
    await page.locator('.agent-row[data-state="blocked"]').click();
    const pinned = await inspectTrail(page);
    assert.deepEqual(pinned.names, tools);
    assert.equal(pinned.omitted, null);
  });

  await updateInventory({ spotlightPlan: plan, intent: 'Validate the build.' });
  for (const [viewport, limit] of [[viewports[1], 2], [viewports[0], 3]]) await withPage(browser, viewport, async (page) => {
    await openDashboard(page, base, true);
    await page.getByText('Validate the build.', { exact: true }).waitFor();
    await page.locator('.spotlight-plan h4').filter({ hasText: 'Delivery' }).waitFor();
    assert.match(await page.locator('.tool-trail li:visible').first().innerText(), /build \(running\)/);
    assert.deepEqual(await inspectTrail(page), { names: tools.slice(0, limit), clipped: [],
      omitted: limit === 2 ? '+1 omitted' : null, badgeFits: true, pulseReserved: true });
  });
})));

async function assertNoRouteCrossings(mesh, view, twinsOnly = false) {
  const crossings = await mesh.evaluate((svg, twinsOnly) => {
    const paths = [...svg.querySelectorAll('.edge')].map((edge) => {
      const name = edge.textContent.replace(/ · \d+ unread$/, '');
      const d = edge.getAttribute('d');
      // Keep polyline vertices exact so a T-junction at a bend or port cannot be sampled away.
      const points = d.includes('C') ? (() => {
        const length = edge.getTotalLength(), steps = Math.ceil(length * 2);
        return Array.from({ length: steps + 1 }, (_, i) => edge.getPointAtLength(i * length / steps));
      })() : d.split(/[ML] /).slice(1).map((point) => {
        const [x, y] = point.trim().split(' ').map(Number);
        return { x, y };
      });
      return { name, points };
    });
    const cross = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    const interior = (p, a, b) => cross(a, b, p) === 0 &&
      (p.x - a.x) * (p.x - b.x) + (p.y - a.y) * (p.y - b.y) < 0;
    const sharedBend = (points, other) => points.some((p, i) => other.some((q, j) => p.x === q.x && p.y === q.y &&
      ((i > 0 && i < points.length - 1) || (j > 0 && j < other.length - 1))));
    const hits = [];
    for (const [i, { name, points }] of paths.entries()) for (const other of paths.slice(i + 1)) {
      if (twinsOnly && name.split(' → ').reverse().join(' → ') !== other.name) continue;
      const segments = other.points.slice(1);
      if ((twinsOnly && sharedBend(points, other.points)) || points.slice(1).some((b, k) => segments.some((d, j) => {
        const a = points[k], c = other.points[j];
        if (cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) return true;
        if (!twinsOnly) return false;
        return interior(a, c, d) || interior(b, c, d) || interior(c, a, b) || interior(d, a, b) ||
          interior({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, c, d);
      }))) hits.push([name, other.name]);
    }
    return hits;
  }, twinsOnly);
  assert.deepEqual(crossings, [], `${view}: crossing centerlines`);
}

function measureCitoInk(svg) {
  const actors = [...svg.querySelectorAll('.cito-actor')];
  const boxes = actors.map((actor) => [...actor.querySelectorAll('.cito-actor-name,.cito-actor-repo,circle')]
    .map((node) => node.getBoundingClientRect()));
  const rects = boxes.flat();
  const capsules = [...svg.querySelectorAll('.edge-unread-badge rect')];
  const edges = [...svg.querySelectorAll('.edge')];
  const intersects = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  const actorHits = boxes.filter((group, i) => boxes.slice(i + 1).some((other) =>
    group.some((a) => other.some((b) => intersects(a, b))))).length;
  const capsuleHits = capsules.filter((node) => rects.some((box) => intersects(node.getBoundingClientRect(), box))).length;
  const routeHits = edges.filter((edge) => {
    const transform = edge.getScreenCTM();
    const length = edge.getTotalLength();
    for (let i = 0; i <= Math.ceil(length); i++) {
      const { x, y } = edge.getPointAtLength(Math.min(i, length)).matrixTransform(transform);
      if (rects.some((box) => x > box.left && x < box.right && y > box.top && y < box.bottom)) return true;
    }
    return false;
  }).length;
  const trim = innerWidth >= 3840 ? 32 : 24;
  const paths = edges.map((edge) => {
    const matrix = edge.getScreenCTM(), length = edge.getTotalLength();
    const points = [];
    for (let at = trim; at <= length - trim; at += 1) points.push(edge.getPointAtLength(at).matrixTransform(matrix));
    return { name: edge.textContent.replace(/ · \d+ unread$/, ''), points };
  });
  const pairs = paths.flatMap(({ name, points }, i) => paths.slice(i + 1).map((other) => {
    let gap = Infinity;
    for (const a of points) for (const b of other.points) gap = Math.min(gap, Math.hypot(a.x - b.x, a.y - b.y));
    return { name, other: other.name, gap };
  }));
  const { width, height } = svg.viewBox.baseVal;
  return { width, height, actors: actors.length, capsules: capsules.length, directions: edges.length,
    actorHits, capsuleHits, routeHits, pairs };
}

async function measureTvFallback(page, height) {
  const list = page.locator('#cito .cito-route-list');
  await page.setViewportSize({ width: 1440, height });
  // An already-visible list can still contain the previous viewport's rows
  // until the resize event runs before the next animation frame.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve())));
  await list.waitFor({ state: 'visible' });
  const { total, shown, clipped, scrollOverflow, overflow } = await list.evaluate((node) => {
    const bounds = node.getBoundingClientRect();
    const visible = [...node.children].filter((row) => row.getClientRects().length);
    return { total: node.children.length, shown: visible.length, clipped: visible.filter((row) => {
      const { top, bottom } = row.getBoundingClientRect();
      return top < bounds.top || bottom > bounds.bottom;
    }).length, scrollOverflow: node.scrollHeight - node.clientHeight,
    overflow: node.closest('#cito').querySelector('.topology-overflow').textContent };
  });
  assert.ok(shown > 0 && shown <= total, `${height}px shows ${shown} routes`);
  assert.ok(clipped === 0 && scrollOverflow <= 0, `${height}px: ${clipped} clipped rows, ${scrollOverflow}px scroll overflow`);
  return { total, shown, overflow };
}

test('Chromium retains the 1080p TV constellation and fits whole fallback routes at 1440×850', {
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
    assert.equal(cito.edges.length, 12);
    assert.equal(cito.edges.filter((edge) => edge.unread && edge.bidirectional).length, 2);
    assert.equal(await constellation.locator('.edge.unread').count(), 4);
    assert.deepEqual((await constellation.locator('.edge.focused title').allTextContents()).map((title) =>
      title.replace(/ · \d+ unread$/, '').replace(/λ /g, '')).sort(),
    ['@Human → Ophidia', 'Ophidia → @Human', 'Ophidia → Vector', 'Vector → Ophidia']);
    await assertBadgeSeparation(constellation.locator('.edge-unread-badge rect'));
    await assertNoRouteCrossings(constellation, 'dense 1080p TV');
    await assertNoRouteCrossings(constellation, 'dense 1080p TV opposing lanes', true);
    const retained = await constellation.evaluate((svg) => new Set([...svg.querySelectorAll('.edge title')].map((title) =>
      title.textContent.replace(/ · \d+ unread$/, '').split(' → ').sort().join(' / '))).size);
    assert.ok(retained > 2 && retained < cito.edges.length, `${retained} rendered canonical routes`);
    assert.ok((await constellation.getAttribute('aria-label')).includes(`+${cito.edges.length - retained} active/unread omitted`));

    assert.ok(cito.edges.every((edge) => edge.recent || edge.unread));
    const measureFallback = async (height) => {
      const { total, shown, overflow } = await measureTvFallback(page, height);
      assert.equal(total, cito.edges.length);
      const hidden = total - shown;
      assert.equal(overflow, hidden ? `+${hidden} active/unread omitted` : '');
      return shown;
    };
    const compact = await measureFallback(850);
    assert.ok(compact < cito.edges.length, 'The 850px fixture must exercise route omissions');
    assert.ok(await measureFallback(920) > compact, 'A taller fallback dock must re-admit cached rows');
    assert.equal(await measureFallback(850), compact);
  }))));

test('Chromium reports clipped quiet routes separately in the 1440×850 TV fallback', {
  skip: !playwrightModule, timeout: 20_000,
}, () => withHub({ rich: true, releaseChecks: true, denseTvMesh: 'quiet' }, ({ base, request }) => withChromium((browser) =>
  withPage(browser, viewports[2], async (page) => {
    const { cito } = await (await request('/api/snapshot')).json();
    assert.equal(cito.edges.length, 12);
    const active = cito.edges.filter((edge) => edge.recent || edge.unread).length;
    assert.ok(active > 0 && active < cito.edges.length, 'the fixture must contain both active and quiet routes');
    await openDashboard(page, base, true);
    const { total, shown, overflow } = await measureTvFallback(page, 850);
    assert.equal(total, cito.edges.length);
    assert.ok(shown >= active && shown < total, `${shown} of ${total} shown, ${active} active routes`);
    assert.equal(overflow, `+${total - shown} quiet omitted`);
  }))));

test('Chromium keeps release routes clear and the narrow Cito controls and handles intact', {
  skip: !playwrightModule, timeout: 45_000,
}, () => withHub({ rich: true, releaseChecks: true }, ({ base }) => withChromium(async (browser) => {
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
            flexShrink: getComputedStyle(button).flexShrink, whiteSpace: getComputedStyle(button).whiteSpace };
        });
        assert.equal(metrics.lines, 1);
        assert.ok(metrics.inkHeight > 0 && metrics.inkHeight < metrics.height);
        assert.deepEqual([metrics.flexShrink, metrics.whiteSpace], ['0', 'nowrap']);
      }
      const mesh = page.locator('#cito svg.cito-constellation');
      if ([1133, 1210].includes(width)) {
        assert.equal(await mesh.locator('.edge.unread').count(), 4);
        await assertNoRouteCrossings(mesh, `${width} unselected dock`);
        await page.locator('.agent-row[data-state="blocked"]').filter({ hasText: '2 release-checks:main' }).click();
        await mesh.locator('.edge.unread.focused').first().waitFor({ state: 'attached' });
        assert.equal(await mesh.locator('.edge.unread').count(), 4);
        await assertNoRouteCrossings(mesh, `${width} selected dock`);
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
      const verifyGaps = ({ pairs }) => {
        for (const { name, other, gap } of pairs) {
          assert.ok(Number.isFinite(gap) && gap >= (width >= 3840 ? 10 : 6), `${width}: ${name} / ${other} gap ${gap}px`);
        }
      };
      if ([1210, 1133].includes(width)) {
        // Check the same compact shared-endpoint mesh in a real browser content box.
        const compact = page.locator('#compact-route-fixture');
        try {
          await page.evaluate(async (width) => {
            const { renderCito } = await import('/cito-graph.mjs');
            const scope = (hub, id) => JSON.stringify(['listener', hub, id]);
            const a = scope('a', 'shared'), b = scope('b', 'shared'), h = scope('a', 'owner');
            const model = { rails: { local: [{ id: h, kind: 'human' }] }, panel_bindings: {
              atlas: [{ hub: 'a', listener_id: 'shared' }], vector: [{ hub: 'b', listener_id: 'shared' }],
            }, edges: [{ from: a, to: h, unread_count: 3, bidirectional: true },
              { from: b, to: h, unread_count: 2, bidirectional: true }, { from: a, to: b, recent: true }] };
            const panels = [{ panel_key: 'atlas', callsign: 'Atlas', repo_name: 'release-checks', mission_key: 'release' },
              { panel_key: 'vector', callsign: 'Vector', mission_key: 'release' }];
            const dock = document.createElement('section');
            dock.id = 'compact-route-fixture';
            dock.style.cssText = `position:absolute;top:0;left:0;width:${width}px;background:var(--ground)`;
            document.body.append(dock);
            renderCito(dock, model, false, true, { panels, width, height: 160, full: false });
          }, width === 1210 ? 535 : 520);
          const compactInk = await compact.locator('svg.topology').evaluate(measureCitoInk);
          assert.ok(compactInk.pairs.some(({ name, other }) => name === '@Human → ◇ Vector' && other === '◇ Atlas → ◇ Vector'),
            `${width}: missing adjacent route witnesses`);
          assert.equal(compactInk.directions, 5);
          verifyGaps(compactInk);
        } finally { await compact.evaluateAll((nodes) => nodes.forEach((node) => node.remove())); }
      }
      if (width === 1133) {
        // The uncapped ledger takes this expanded view below the SVG height floor.
        const routes = page.locator('#cito .cito-route-list');
        assert.ok(await routes.isVisible());
        assert.equal(await mesh.count(), 0);
        assert.equal(await routes.getByText(/two-way · •4 unread/).count(), 2);
        assert.equal(await routes.getByLabel('λ Ophidia to Vector', { exact: true }).count(), 1);
        return;
      }
      await mesh.locator('.cito-actor-repo').getByText('release-checks', { exact: true }).waitFor({ state: 'attached' });
      await assertNoRouteCrossings(mesh, `${width} ${tv ? 'TV dock' : 'expanded Cito'}`);
      const ink = await mesh.evaluate(measureCitoInk);
      const paired = ink.pairs.filter(({ name, other }) => name.split(' → ').reverse().join(' → ') === other);
      assert.equal(paired.length, 2, `${width}: two bidirectional routes`);
      assert.ok(ink.directions >= 5 && ink.capsules >= 2, `${width}: ${JSON.stringify(ink)}`);
      assert.deepEqual([ink.capsuleHits, ink.routeHits], [0, 0], `${width}: ${JSON.stringify(ink)}`);
      verifyGaps(ink);
    });
  }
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
    const twins = ink.pairs.filter(({ name, other }) => name.split(' → ').reverse().join(' → ') === other);
    assert.deepEqual([ink.width, ink.height], drawable, `${mode}: drawable dimensions`);
    assert.deepEqual([ink.actors, ink.directions, ink.capsules, twins.length], [actors, actors * 2, actors, actors], mode);
    assert.ok(twins.every(({ gap }) => Number.isFinite(gap) && gap > 0), `${mode}: opposing lanes retrace each other`);
    await assertNoRouteCrossings(mesh, `${mode} opposing lanes`, true);
    assert.deepEqual([ink.actorHits, ink.capsuleHits, ink.routeHits], [0, 0, 0], mode);
    await assertBadgeSeparation(mesh.locator('.edge-unread-badge rect'));
    const underlays = mesh.locator('path.edge-underlay[stroke="var(--ground)"] + path.edge');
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
      await assertMesh(page, dock, mode, 6, [563, 167]);
      assert.match(await dock.getAttribute('aria-label'), /\+2 active\/unread omitted/);
      assert.equal(await dock.locator('.edge.focused').count() > 0, selected, mode);
    }
  });
  for (const [index, drawable] of [[4, [563, 380]], [5, null], [6, [796, 982]], [7, [720, 935]]]) {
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

test('Chromium preserves SQLite Cito glob previews in both rows and tooltips', {
  skip: !playwrightModule, timeout: 20_000,
}, () => withHub({ rich: true, globPreviews: true }, ({ base }) => withChromium((browser) =>
  withPage(browser, viewports[3], async (page) => {
    await openDashboard(page, base, false);
    await page.locator('.agent-row').filter({ hasText: '2 service:main' }).click();
    await page.locator('.cito-expand').click();
    await assertCito(page, true);
    const rows = await page.locator('#cito .signal').evaluateAll((nodes) => nodes.map((row) => {
      const prose = row.lastElementChild;
      return { plain: prose.textContent, emphasis: [...prose.querySelectorAll('em,strong')]
        .map((node) => [node.tagName, node.textContent]), line: row.textContent, title: row.title };
    }));
    for (const [source, plain, ...emphasis] of globSignals) {
      const row = rows.find((row) => row.plain === plain && row.emphasis[0]?.[0] === emphasis[0]?.[0]);
      assert.ok(row, source);
      assert.deepEqual(row.emphasis, emphasis, source);
      assert.ok(row.title.endsWith(` · ${plain}`), source);
      assert.ok(row.line.endsWith(plain) && !row.line.includes('╌●▶'), source);
    }
  }))));

test('Chromium keeps four SQLite local handoffs readable in both landscape tablet docks', {
  skip: !playwrightModule, timeout: 30_000,
}, () => withHub({ rich: true, tabletHandoffs: true }, ({ base, request }) => withChromium(async (browser) => {
  const screenshots = await mkdtemp('/tmp/fleet-png-');
  try {
    for (const viewport of viewports.filter(([width]) => width === 1210 || width === 1133)) {
      await withPage(browser, viewport, async (page) => {
        await openDashboard(page, base, false);
        await page.locator('[data-counter="unread_count"]').filter({ hasText: /^4$/ }).waitFor();
        const { cito } = await (await request('/api/snapshot')).json();
        assert.equal(cito.source, 'sqlite');
        assert.deepEqual([cito.rails.local.length, cito.rails.remote.length], [6, 6]);
        const local = new Set(cito.rails.local.map(({ id }) => id));
        const unread = cito.edges.filter((edge) => edge.unread);
        assert.equal(unread.length, 4);
        assert.ok(unread.every(({ from, to }) => local.has(from) && local.has(to)));

        const routes = page.locator('#cito .cito-canonical-route').filter({ hasText: /•1 unread/ });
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
  skip: !playwrightModule, timeout: 35_000,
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
        if (i === 6) {
          await page.locator('html.quiet-gallery').waitFor({ state: 'attached' });
          assert.equal(await page.locator('#gallery-dateline').textContent(), 'All 0 agents nominal · Next timer —');
          assert.equal(await page.locator('html.gallery-dim').count(), 0);
          await page.keyboard.press('Escape');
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
      await page.locator('#pause').click();
      const awake = await themeReadings(page);
      assert.equal(await page.locator('html.quiet-gallery, html.gallery-dim').count(), 0);
      assert.equal(awake.ground, 'rgb(244, 241, 234)');
      assert.equal(awake.transition, '0s');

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
      assert.deepEqual([cito.rails.local, cito.rails.remote, cito.edges, cito.signals], [[], [], [], []]);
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
        await page.route('**/api/stream', (route) => route.fulfill({ contentType: 'text/event-stream', body: ': offline\n\n' }));
        await page.goto(base);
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
    const citoCollector = createCitoCollector({ citoPort: daemon.address().port, citoDb });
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
        await run({ advance, dim: page.locator('html.gallery-dim'), mesh: page.locator('#cito svg.topology'),
          stale: page.locator('#cito .cito-status').getByText('STALE', { exact: true }) });
        assert.equal(await page.locator('#connection').textContent(), 'Live');
      });
      await onTv(async ({ advance, dim, mesh, stale }) => {
        await mesh.waitFor();
        await assertCitoState('running', 'ok', 'sqlite');
        await advance(10);
        await dim.waitFor({ state: 'attached' });
        daemonStatus = 503;
        await stale.waitFor({ state: 'visible' });
        assert.equal(await mesh.isVisible(), true);
        assert.match(await mesh.getAttribute('class'), /\bstale\b/);
        assert.equal(await dim.count(), 0, 'Cito loss must wake the TV without advancing the clock');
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
  await page.goto(`${base}/?mode=tv&theme=light`);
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

test('Chromium exercises the Tizen shell and dashboard across the iframe bridge', {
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
    const page = await browser.newPage();
    page.setDefaultTimeout(8_000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const release = deferred();
    const streamStarted = deferred();
    const failStream = deferred();
    let healthChecks = 0;
    try {
      await observeTizenBridge(page, base);
      await page.route('**/health', async (route) => {
        healthChecks++;
        assert.equal(route.request().url(), `${base}/health`);
        if (status === 'health 401' && healthChecks > 1) {
          await route.fulfill({ status: 401, headers: { 'access-control-allow-origin': shellBase } });
        } else await allowShellHealth(route, shellBase);
      });
      await page.route('**/api/stream', async (route) => {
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
      const appLoaded = page.waitForResponse((response) => response.url() === `${base}/app.mjs` && response.ok());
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
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await page.close();
    }
  });
}))));

test('Chromium boots the token-protected dashboard standalone and through Tizen Manual Entry', {
  skip: !playwrightModule, timeout: 35_000,
}, () => withTizenShell((shellBase) => withHub({ rich: true, flatPreview: true, authToken: 'fixture+token', maxClients: 1 },
  ({ base, request, updateInventory, server }) => withChromium(async (browser) => {
    const token = 'fixture+token';
    const query = `?${new URLSearchParams({ token })}`;
    const streamURL = `${base}/api/stream${query}`;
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
        assert.equal((await page.goto(base + '/' + query)).status(), 200);
        await snapshot;
        allowStream.resolve();
        await stream;
        await page.locator('#connection').filter({ hasText: /^Live$/ }).waitFor();
        await page.locator('.agent-row').filter({ hasText: '2 service:main' }).click();
        const intent = page.locator('.intent-text').filter({ hasText: 'Check the signed release' });
        assert.equal(await intent.innerText(), `请看：重要更新，以及次要说明！ Check the signed release ${literalHashes} ### literal`);
        assert.deepEqual(await intent.locator('strong, em, code').allTextContents(), ['重要更新', '次要说明', 'signed release', '### literal']);
        await tab(page, 'Cito').click();
        const line = page.locator('#cito .signal').filter({ hasText: 'Awaiting release' });
        await line.waitFor();
        assert.ok((await line.innerText()).endsWith(`service blocked: Awaiting release ${literalHashes} ### literal`));
        assert.equal(await line.locator('strong').innerText(), 'release');
        assert.equal(await line.locator('code').innerText(), '### literal');
      } finally {
        allowStream.resolve();
        await page.unrouteAll({ behavior: 'ignoreErrors' });
      }
    });

    const holder = new AbortController();
    const page = await browser.newPage({ viewport: { width: 1440, height: 850 } });
    page.setDefaultTimeout(8_000);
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
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('response', (res) => {
      const url = new URL(res.url());
      if ([401, 403].includes(res.status()) && url.pathname !== '/health') denials.push([url.pathname, res.status()]);
    });
    try {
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
      const connection = page.frameLocator('#dashboard iframe').locator('#connection');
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
      await connection.filter({ hasText: /^Live$/ }).waitFor();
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
      await connection.filter({ hasText: /^Live$/ }).waitFor();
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
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await page.close();
    }
  }))));

test('Chromium Tizen retries a reachable 503 outage and hot-swaps after address loss', {
  skip: !playwrightModule, timeout: 30_000,
}, () => withTizenShell((shellBase) => withHub({}, ({ base, close }) => withHub({}, ({ base: replacement }) =>
  withChromium(async (browser) => {
    const page = await browser.newPage();
    page.setDefaultTimeout(8_000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const probes = [];
    const saturate = deferred();
    let phase = 'boot';
    try {
      await observeTizenBridge(page, base, { recent: [replacement] });
      await page.route(`${base}/api/stream`, async (route) => {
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
      await frame.locator('#connection').filter({ hasText: /^Offline · reconnecting…$/ }).waitFor({ state: 'attached' });
      await page.locator('#dashboard iframe[aria-hidden="true"]').waitFor();
      await page.clock.fastForward(4999);
      assert.deepEqual(probes, [['saturated', base]], 'a reachable 503 does not spend the sweep');
      assert.deepEqual(await page.evaluate(() => window.saver), ['off', 'on']);

      phase = 'moved';
      await close(); // The old address is now unreachable, with no intervening snapshot.
      const failed = (path) => page.waitForEvent('requestfailed', { predicate: (request) => request.url() === base + path });
      const failures = Promise.all(['/api/stream', '/api/snapshot', '/health'].map(failed));
      await page.clock.fastForward(1);
      await failures;
      await page.clock.runFor(500); // Run the shell's 300ms recovery delay.
      await page.waitForFunction((expected) => {
        const current = document.querySelector('#dashboard iframe[aria-hidden="false"]');
        return current && new URL(current.src).origin === expected;
      }, replacement);
      await frame.locator('#connection').filter({ hasText: /^Live$/ }).waitFor();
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
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await page.close();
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
    }));
  } finally { await hub.close(); }
}));

test('Chromium keeps clipped Cito signal ages advancing across a Rex-only SSE update', {
  skip: !playwrightModule, timeout: 20_000,
}, () => {
  let t0;
  return withHub({ rich: true, ledgerClip: true, citoNow: () => (t0 ??= Date.now()) }, ({ base, request, updateInventory }) => withChromium((browser) =>
    withPage(browser, viewports[3], async (page) => {
      const before = await (await request('/api/snapshot')).json();
      assert.equal(before.cito.now_ms, t0);
      assert.ok(before.cito.omitted_active_routes > 0);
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
  const longPulseCopy = 'Check the signed artifacts and compare the deployment checklist with the rollback notes before resuming the release.';
  const initial = { ...seed, panels: seed.panels.map((panel) => panel.panel_key === panelKey ?
    { ...panel, focused: false, effective_state: 'working', display_state: 'working', detail: { ...panel.detail,
      cito_tx: panel.detail.cito_tx.map((signal) => ({ ...signal, ts: new Date().toISOString() })) } } : panel),
  events: [...seed.events, { panel_key: panelKey, ts: seed.generated_at_ms, kind: 'blocked',
    to: 'blocked', text: `service blocked: ### Awaiting **release** [receipt](https://example.com/build). ${longPulseCopy}` }] };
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
      assert.ok((await pulseRow.textContent()).endsWith(`service blocked: Awaiting release receipt. ${longPulseCopy}`));
      assert.equal(await pulseRow.locator('strong').textContent(), 'release');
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

        publish(observation('Recovered full result', { fat: true, focused: true }));
        await page.getByText('Panel inventory omitted from this update').last().waitFor();
        await page.getByText('Cito topology omitted from this update').waitFor();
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
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  const release = deferred();
  let streams = 0;
  let sprites = 0;
  try {
    await page.clock.install();
    await page.route('**/api/stream', (route) => ++streams === 1 ? route.fulfill({ status: 503 }) : route.continue());
    await page.route('**/api/sprites', (route) => ++sprites === 1 ? route.fulfill({ json: { v: 1 } }) : route.continue());
    await page.route('**/api/snapshot', async (route) => { await release.promise; await route.continue(); });
    await page.goto(base);
    const offline = page.locator('#connection').filter({ hasText: 'Offline · reconnecting…' });
    await offline.waitFor();
    release.resolve();
    await page.locator('.agent-row').filter({ hasText: '2 service:main' }).waitFor();
    await page.locator('#fleet-counts [data-counter="working"]').filter({ hasText: /^[1-9]\d*$/ }).waitFor();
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
    assert.equal(streams, 1, 'fallback completed before retry');
    await page.clock.fastForward(5000);
    await page.locator('#connection').filter({ hasText: /^Live$/ }).waitFor();
    assert.equal(streams, 2);
    await page.waitForFunction(() => {
      const canvas = document.querySelector('.agent-row canvas');
      return canvas && canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.some(Boolean);
    });
    assert.equal(sprites, 2);
    assert.deepEqual(pageErrors, []);
  } finally {
    release.resolve();
    await page.close();
  }
})));

test('Chromium visits the real local fleet on an isolated listener', {
  skip: !liveHost && 'Set FLEET_SMOKE_LIVE_HOST=1 for passive local collection', timeout: 90_000,
}, () => {
  assert.ok(playwrightModule, 'Set FLEET_PLAYWRIGHT_MODULE for live-host Chromium verification');
  return withHub({ live: true }, ({ base, health }) => withChromium(async (browser) => {
    assert.ok(health.hosts_reachable > 0);
    for (const viewport of viewports) await withPage(browser, viewport, async (page) => {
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

test('Docker image copies only runtime files and runs the hub without npm installs or root', async () => {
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
