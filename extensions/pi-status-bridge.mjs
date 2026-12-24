import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';

function sourceRevision() {
  const hash = createHash('sha256');
  for (const folder of ['./', '../src/core/', '../src/collectors/']) {
    const directory = new URL(folder, import.meta.url);
    for (const name of readdirSync(directory).sort()) {
      if (!name.endsWith('.mjs')) continue;
      hash.update(folder + name + '\0');
      hash.update(readFileSync(new URL(name, directory)));
      hash.update('\0');
    }
  }
  return hash.digest('hex');
}

// Pi can retain the entry module across /reload. Load the implementation inside the factory.
export default async function activate(pi) {
  const entry = new URL('./rex-status-bridge.mjs', import.meta.url);
  entry.searchParams.set('fleetReload', sourceRevision());
  const bridge = await import(entry.href);
  return bridge.default(pi);
}
