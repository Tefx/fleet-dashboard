import assert from 'node:assert/strict';
import test from 'node:test';
import { trendsWindowLink } from '../web/host-history.mjs';

const initial = new URLSearchParams('view=hosts&history=1&domain=host&host=old&metric=cpu_pct&cursor_ms=77&mode=tv&mount=wall&embed=tizen');
test('Trends share links keep a selected minute, metric and TV context', () => {
  const href = trendsWindowLink(initial, '?token=a%2Bb', { host: 'server', metric: 'mem_pct', time: 4321, start: 1000, end: 9500 });
  const url = new URL(href, 'https://hub.example');
  assert.deepEqual(Object.fromEntries(url.searchParams), { view: 'trends', mode: 'tv', mount: 'wall', embed: 'tizen',
    token: 'a+b', host: 'server', metric: 'mem_pct', cursor_ms: '4321', start_ms: '1000', end_ms: '9500' });
});
test('whole fleet links drop host scope and a cursor outside a new window is cleared', () => {
  const build = host => new URL(trendsWindowLink(initial, '', { host, metric: 'cpu_pct', time: 100, start: 10, end: 100 }), 'https://hub.example');
  assert.equal(build('server').searchParams.has('cursor_ms'), false);
  for (const key of ['domain', 'metric', 'host', 'history', 'cursor_ms']) assert.equal(build('').searchParams.has(key), false);
});
