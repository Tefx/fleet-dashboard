#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { createMcpServer } from '../src/mcp/server.mjs';

const { values } = parseArgs({ options: {
  hub: { type: 'string', default: 'http://127.0.0.1:4790' },
  bind: { type: 'string', default: '127.0.0.1' }, port: { type: 'string', default: '4791' },
  'allowed-hosts': { type: 'string' }, 'allowed-origins': { type: 'string' },
  'cito-messages-config': { type: 'string' },
  help: { type: 'boolean', short: 'h' },
} });
if (values.help) {
  console.log('fleet-mcp [--hub <http(s) origin>] [--bind <address>] [--port <port>] [--allowed-hosts <hosts>] [--allowed-origins <origins>] [--cito-messages-config <file>]');
} else {
  const port = Number(values.port);
  if (!/^\d+$/.test(values.port) || port < 1 || port > 65535) throw new TypeError('Invalid --port');
  const list = value => (value ?? '').split(',').map(item => item.trim()).filter(Boolean);
  const configPath = values['cito-messages-config'] ?? process.env.FLEET_CITO_MESSAGES_CONFIG;
  const citoMessages = configPath ? JSON.parse(readFileSync(configPath, 'utf8')) : {};
  const server = createMcpServer({ hub: values.hub, allowedHosts: [values.bind, ...list(values['allowed-hosts'])],
    allowedOrigins: list(values['allowed-origins']), citoMessages });
  server.listen(port, values.bind, () => console.log('Fleet MCP is listening on %s port %d at /mcp', values.bind, port));
  const stop = () => server.close();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
