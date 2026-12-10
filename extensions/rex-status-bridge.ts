import { statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

const EXPECTED_BUILD = '0.10.2';
const LOADED_MTIME = Symbol.for('fleet.rexStatusBridge.loadedMtime');
const implPath = join(dirname(fileURLToPath(import.meta.url)), 'rex-status-bridge.mjs');
const mtimeMs = (() => { try { return statSync(implPath).mtimeMs; } catch { return 0; } })();
const prevMtime = (globalThis as Record<symbol, number | undefined>)[LOADED_MTIME];
(globalThis as Record<symbol, number | undefined>)[LOADED_MTIME] = mtimeMs;

const base = await import('./rex-status-bridge.mjs');
const staleCache = mtimeMs > 0 && ((prevMtime !== undefined && prevMtime !== mtimeMs) || base.BRIDGE_BUILD !== EXPECTED_BUILD);
const impl = staleCache
  ? await import(`${pathToFileURL(implPath).href}?mtime=${mtimeMs}`)
  : base;

export const summarizeToolCall = impl.summarizeToolCall;
export default function rexStatusBridge(pi: ExtensionAPI): void {
  impl.default(pi);
}
