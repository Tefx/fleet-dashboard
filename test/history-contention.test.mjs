import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { client } from '../src/history/chrnx.mjs';

test('host history retries Busy reads and pre-publication write fences only', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'fleet-history-busy-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const chrnxBin = join(dir, 'cli.cjs');
  const db = join(dir, 'calls');
  await writeFile(chrnxBin, `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require('node:fs');
const [verb, db, mode] = process.argv.slice(2);
appendFileSync(db, verb + '\\n');
const calls = readFileSync(db, 'utf8').trim().split('\\n').length;
if (mode === 'recover' && calls > 1) console.log('{"ok":true}');
else {
  const error = {kind:'Busy', operation:'database', detail:'database fence', artifact:null, settlement:null};
  if (mode === 'corrupt') error.kind = 'Corrupt';
  if (mode === 'sqlite') error.detail = 'WAL';
  if (mode === 'unsettled') error.settlement = 'Unsettled';
  console.error(JSON.stringify(mode === 'confirmed' ? {effect:'Confirmed', delivery_error:error} : error));
  process.exitCode = 1;
}
`, { mode: 0o700 });
  const run = client({ chrnxBin, db });
  const calls = async () => (await readFile(db, 'utf8')).trim().split('\n');

  for (const verb of ['reduce', 'commit', 'rotate']) {
    await writeFile(db, '');
    assert.deepEqual(await run(verb, ['recover']), { ok: true });
    assert.deepEqual(await calls(), [verb, verb]);
  }
  for (const [verb, mode, error] of [['commit', 'sqlite', /Busy/], ['commit', 'unsettled', /Busy/],
    ['rotate', 'confirmed', /Confirmed/], ['init', 'busy', /Busy/], ['ls', 'corrupt', /Corrupt/]]) {
    await writeFile(db, '');
    await assert.rejects(run(verb, [mode]), error);
    assert.deepEqual(await calls(), [verb]);
  }
  await writeFile(db, '');
  await assert.rejects(run('ls', ['busy']), /Busy/);
  const count = (await calls()).length;
  assert.ok(count > 1 && count <= 6);
});
