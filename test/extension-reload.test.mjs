import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

test('a cached Pi entry activates the updated bridge and its transitive sensor modules', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'fleet-pi-reload-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = new URL('../', import.meta.url);
  for (const dir of ['extensions', 'src']) {
    await cp(new URL(dir, source), join(root, dir), { recursive: true });
  }
  const manifest = JSON.parse(await readFile(new URL('package.json', source), 'utf8'));
  const bridge = 'extensions/rex-status-bridge.mjs';
  const paths = [bridge, 'src/collectors/host-sys.mjs', 'src/core/host-sys.mjs',
    'src/collectors/linux-sensors.mjs', 'src/collectors/darwin-sensors.mjs'];
  const sources = await Promise.all(paths.map(path => readFile(join(root, path), 'utf8')));
  // Reproduce a long-lived Pi that already imported the previous release without a query.
  await import(pathToFileURL(join(root, bridge)).href);
  const { default: activate } = await import(pathToFileURL(join(root, manifest.pi.extensions[0])).href);
  const loaded = [];
  const record = value => loaded.push(value);
  process.on(root, record);
  t.after(() => process.off(root, record));
  for (const revision of [1, 2]) {
    const expected = paths.map(path => revision + ':' + path);
    for (const [index, path] of paths.entries()) {
      const marker = '\nprocess.emit(' + JSON.stringify(root) + ', ' + JSON.stringify(expected[index]) + ');\n';
      await writeFile(join(root, path), sources[index] + marker);
    }
    loaded.length = 0;
    await activate({ on() {} });
    assert.deepEqual(loaded.sort(), expected.sort());
    loaded.length = 0;
    const events = [];
    await activate({ on: name => events.push(name) });
    assert.ok(events.includes('session_start'));
    assert.deepEqual(loaded, []);
  }
});
