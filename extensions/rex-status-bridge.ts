import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import rexStatusBridgeImpl from './rex-status-bridge.mjs';
export * from './rex-status-bridge.mjs';
export default function rexStatusBridge(pi: ExtensionAPI): void {
  rexStatusBridgeImpl(pi);
}
