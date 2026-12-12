import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { webcrypto } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as settle } from 'node:timers/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { inflateSync } from 'node:zlib';

const root = fileURLToPath(new URL('../deploy/tizen/', import.meta.url));
const read = name => readFileSync(join(root, name), 'utf8');
const html = read('index.html');
const discoveryScript = read('lan-discovery.js');
const shellScript = read('tizen-shell.js');
const saved = 'https://rex.example.com';
const local = 'http://192.168.1.50:39001';
const moved = 'http://192.168.1.51:39001';
const health = () => Response.json({ ok: true, app: 'fleet-hub' });
const status = code => new Response(null, { status: code });
const missing = () => { throw new TypeError('Unreachable'); };

function clock() {
  const timers = new Map();
  let now = 0;
  let sequence = 0;
  return {
    performance: { now: () => now },
    setTimeout(fn, ms) { timers.set(++sequence, { fn, when: now + ms }); return sequence; },
    clearTimeout(id) { timers.delete(id); },
    pendingTimers: () => timers.size,
    async tick(ms) {
      const end = now + ms;
      await settle();
      for (;;) {
        const next = [...timers].filter(([, task]) => task.when <= end).sort((a, b) => a[1].when - b[1].when)[0];
        if (!next) break;
        const [id, task] = next;
        timers.delete(id);
        now = task.when;
        task.fn();
        await settle();
      }
      now = end;
    },
  };
}

function eventTarget() {
  const handlers = new Map();
  return {
    addEventListener(type, fn) {
      if (!handlers.has(type)) handlers.set(type, []);
      handlers.get(type).push(fn);
    },
    emit(type, fields) {
      const event = { prevented: false, preventDefault() { this.prevented = true; }, ...fields };
      for (const fn of handlers.get(type) || []) fn(event);
      return event;
    },
  };
}

// Exercise the real scripts with platform-only doubles. Use the shipped HTML for
// control order and initial visibility rather than restating the shell markup.
function dom() {
  const ids = new Map();
  const document = { ...eventTarget(), hidden: false, activeElement: null, getElementById: id => ids.get(id), createElement };
  function createElement(tag) {
    const attrs = new Map();
    let text = '';
    return {
      ...eventTarget(), tagName: tag.toUpperCase(), hidden: false, value: '', children: [], dataset: {}, parent: null,
      get textContent() { return text; },
      set textContent(value) { text = value; for (const child of [...this.children]) child.remove(); },
      setAttribute(key, value) { attrs.set(key, value); },
      getAttribute(key) { return attrs.get(key); },
      toggleAttribute(key, on) { if (on) attrs.set(key, ''); else attrs.delete(key); },
      focus() { document.activeElement = this; },
      appendChild(child) { child.parent = this; this.children.push(child); },
      remove() { this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; },
      contains(child) { return child === this || this.children.some(node => node.contains(child)); },
      closest(selector) { assert.equal(selector, '[hidden]'); return this.hidden ? this : this.parent?.closest(selector); },
      querySelectorAll(selector) {
        assert.equal(selector, 'button, input');
        return this.children.flatMap(child => ['BUTTON', 'INPUT'].includes(child.tagName) ? [child] : child.querySelectorAll(selector));
      },
      ...(tag === 'iframe' ? { contentWindow: { messages: [], postMessage(data, target) { this.messages.push({ ...data, target }); } } } : {}),
    };
  }
  const stack = [];
  for (const [, closing, tag, attrs] of html.matchAll(/<(\/?)([a-z][\w-]*)([^>]*)>/g)) {
    if (closing) { assert.equal(stack.pop().tagName.toLowerCase(), tag); continue; }
    const el = createElement(tag);
    const id = /\bid="([^"]+)"/.exec(attrs)?.[1];
    if (id) { ids.set(id, el); el.id = id; }
    if (tag === 'html') document.documentElement = el;
    el.hidden = /\bhidden\b/.test(attrs);
    stack[stack.length - 1]?.appendChild(el);
    if (!['meta', 'link', 'input', 'img'].includes(tag)) stack.push(el);
  }
  return document;
}

function harness({ route = missing, settings = new Map(), seed, ip, shell = false, apis = true } = {}) {
  const time = clock();
  const calls = [];
  const saver = [];
  const exits = [];
  const registered = [];
  const window = {
    ...eventTarget(), FLEET_TIZEN_SEED: seed,
    localStorage: { getItem: key => settings.get(key) ?? null, setItem: (key, value) => settings.set(key, value) },
  };
  if (apis) {
    window.webapis = {
      network: { getIp: () => typeof ip === 'function' ? ip() : ip },
      appcommon: { AppCommonScreenSaverState: { SCREEN_SAVER_OFF: 0, SCREEN_SAVER_ON: 1 }, setScreenSaver: value => saver.push(value) },
    };
    window.tizen = {
      tvinputdevice: { registerKey: key => registered.push(key) },
      application: { getCurrentApplication: () => ({ exit: () => exits.push('exit') }) },
    };
  }
  const document = shell ? dom() : undefined;
  const context = { window, document, ...time, URL, URLSearchParams, TextDecoder, AbortController, crypto: webcrypto,
    fetch(url, options) { calls.push({ url, options }); return route(url, options); } };
  runInNewContext(discoveryScript, context, { filename: 'lan-discovery.js' });
  if (shell) runInNewContext(shellScript, context, { filename: 'tizen-shell.js' });
  const $ = id => document.getElementById(id);
  const frame = () => $('dashboard').children[0];
  function signal(type, overrides = {}, frameOverride = frame()) {
    const url = new URL(frameOverride.src);
    window.emit('message', {
      origin: url.origin, source: frameOverride.contentWindow, data: { type, mountId: url.searchParams.get('mount') }, ...overrides,
    });
  }
  return { lan: window.FleetLanDiscovery, window, document, settings, calls, saver, exits, registered, $, frame, signal,
    tick: time.tick, pendingTimers: time.pendingTimers, key: (keyCode, key) => document.emit('keydown', { keyCode, key }),
    hide(hidden) { document.hidden = hidden; document.emit('visibilitychange'); } };
}

function waitForAbort(signal) {
  return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('Aborted')), { once: true }));
}

function hold() {
  let release;
  const promise = new Promise(resolve => { release = resolve; });
  return { promise, release };
}

function assertAnonymous(calls) {
  for (const { url, options } of calls) {
    assert.equal(new URL(url).search, '');
    assert.equal(options.headers, undefined);
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'manual');
  }
}

test('targets keep saved, seed and three recent origins before the current, prior or fallback /24', () => {
  const { lan } = harness();
  const recent = ['https://one.example.com', 'https://two.example.com', 'https://three.example.com', 'https://four.example.com'];
  const options = { seed: local, saved, recent, port: 39001, ip: '192.168.1.2', previousIp: '192.168.2.2', prefixes: ['192.168.3'] };
  const targets = Array.from(lan.targets(options));
  assert.deepEqual(targets.slice(0, 5), [saved, local, ...recent.slice(0, 3)]);
  assert.equal(targets.length, 258); // The seed is already in the sweep.
  assert.equal(targets[5], 'http://192.168.1.1:39001');
  assert.equal(targets[targets.length - 1], 'http://192.168.1.254:39001');
  assert.ok(lan.targets({ ...options, ip: '0.0.0.0' }).includes('http://192.168.2.1:39001'));
  assert.ok(lan.targets({ ...options, ip: 'IPv6', previousIp: null }).includes('http://192.168.3.1:39001'));
  assert.equal(lan.targets({ port: 80, seed: 'http://192.168.1.1:80', ip: '192.168.1.10' }).length, 254);
  assert.equal(lan.origin('https://alice:secret@rex.example.com'), null);
  assert.equal(lan.origin(`${saved}/?token=example`), null);
});

test('only verified health, 401, and 503 indicate a potentially present hub', async () => {
  const cases = [
    [health, 'ready', true], [() => status(401), 'auth', true],
    [() => new Response(null, { status: 403, headers: { 'WWW-Authenticate': 'Bearer' } }), 'none', false],
    [() => status(503), 'none', true], [() => new Response('{'), 'none', false],
    [() => Response.json({ app: 'fleet-hub', ok: 1 }), 'none', false],
    [() => Response.json({ ok: true, app: 'other' }), 'none', false], [missing, 'none', false],
    [() => status(302), 'none', false], [() => status(404), 'none', false],
    [() => ({ type: 'opaqueredirect', status: 0 }), 'none', false],
    [() => ({ redirected: true, status: 200 }), 'none', false],
    [() => ({ url: `${moved}/health`, status: 200 }), 'none', false],
  ];
  for (const [route, state, hubPresent] of cases) {
    const { lan, calls } = harness({ route });
    assert.deepEqual({ ...await lan.probe(local) }, { origin: local, state, hubPresent });
    assertAnonymous(calls);
  }
});

test('probe enforces the byte cap for advertised, chunked and exact-limit JSON', async () => {
  const limit = 64 * 1024;
  const base = JSON.stringify({ ok: true, app: 'fleet-hub' });
  for (const [delta, expected] of [[0, 'ready'], [1, 'none']]) {
    const route = () => new Response(new ReadableStream({ start(stream) {
      stream.enqueue(new TextEncoder().encode(base));
      stream.enqueue(new Uint8Array(limit - base.length + delta).fill(32));
      stream.close();
    } }));
    const { lan } = harness({ route });
    assert.equal((await lan.probe(local)).state, expected);
  }
  const { lan } = harness({ route: () => new Response(base, { headers: { 'Content-Length': String(limit + 1) } }) });
  assert.equal((await lan.probe(local)).state, 'none');
});

test('workers cap active probes at 24, time out at 500ms, and abort the pipeline without queued requests', async () => {
  const abort = new AbortController();
  let inflight = 0;
  let peak = 0;
  const { lan, calls, tick } = harness({ route: async (_, { signal }) => {
    peak = Math.max(peak, ++inflight);
    try { await waitForAbort(signal); } finally { inflight--; }
  } });
  const pending = lan.scan(Array.from({ length: 30 }, (_, i) => `http://192.168.1.${i + 1}:39001`), { signal: abort.signal, token: 'unused' });
  await tick(499);
  assert.equal(calls.length, 24);
  assert.equal(inflight, 24);
  assert.ok(calls.every(call => !call.options.signal.aborted));
  await tick(1);
  assert.equal(calls.length, 30);
  assert.ok(calls.slice(0, 24).every(call => call.options.signal.aborted));
  assert.equal(peak, 24);
  abort.abort();
  assert.equal((await pending).length, 0);
  assert.equal(inflight, 0);
  assertAnonymous(calls);
});

test('auto-connect waits for the full sweep and an auth candidate prevents automatic selection', async () => {
  const last = hold();
  const hub = harness({ shell: true, seed: { hub: local, port: 39001 }, ip: '192.168.1.2',
    route: url => url === `${local}/health` ? health() : url.includes('.254:') ? last.promise : missing() });
  await settle();
  assert.equal(hub.calls.length, 254);
  assert.equal(hub.frame(), undefined);
  last.release(status(401));
  await settle();
  assert.equal(hub.frame(), undefined);
  assert.deepEqual(hub.$('results').children.map(li => li.children[0].textContent), [
    `Verified Ready Hub — ${local}`, 'Unverified / Auth Required — http://192.168.1.254:39001',
  ]);
  hub.$('results').children[0].children[0].emit('click');
  assert.equal(new URL(hub.frame().src).origin, local);
  assertAnonymous(hub.calls);
});

test('Back, hiding and page exit cancel active probes without accepting late results', async () => {
  for (const cause of ['back', 'hidden', 'pagehide']) {
    const hub = harness({ shell: true, seed: { port: 39001 }, ip: '192.168.1.2',
      route: (_, { signal }) => waitForAbort(signal) });
    assert.equal(hub.calls.length, 24);
    if (cause === 'back') hub.key(10009);
    if (cause === 'hidden') hub.hide(true);
    if (cause === 'pagehide') hub.window.emit('pagehide');
    assert.ok(hub.calls.every(call => call.options.signal.aborted));
    await settle();
    assert.equal(hub.frame(), undefined);
    assert.equal(hub.calls.length, 24);
  }
});

test('manual auth needs explicit credentials, rejects redirects, and never persists/replays tokens', async () => {
  const token = 'example-token';
  let redirect = true;
  const route = (url, options) => {
    if (url.startsWith(saved)) {
      if (!options.headers) return status(401);
      assert.equal(options.headers.Authorization, `Bearer ${token}`);
      return redirect ? { type: 'opaqueredirect', status: 0 } : health();
    }
    return url.startsWith(moved) ? health() : missing();
  };
  const hub = harness({ shell: true, seed: saved, route });
  await settle();
  hub.$('results').children[0].children[0].emit('click');
  assert.equal(hub.$('manual').hidden, false);
  assert.equal(hub.$('hub-url').value, saved);
  assert.equal(hub.document.activeElement, hub.$('hub-token'));
  const submit = async () => {
    hub.$('hub-token').value = token;
    hub.$('manual').emit('submit');
    await settle();
  };
  await submit();
  assert.equal(hub.frame(), undefined);
  assert.equal(hub.calls.length, 2);
  assert.equal(hub.calls[1].options.redirect, 'manual');
  redirect = false;
  await submit();
  const url = new URL(hub.frame().src);
  assert.equal(url.origin, saved);
  assert.equal(url.searchParams.get('token'), token);
  assert.equal(hub.frame().referrerPolicy, 'no-referrer');
  hub.signal('fleet:ready');
  assert.ok([...hub.settings.values()].every(value => !value.includes(token)));

  const rebooted = harness({ shell: true, settings: hub.settings, seed: moved, route });
  await settle();
  assertAnonymous(rebooted.calls);
  assert.equal(rebooted.frame(), undefined); // Ready DHCP address plus remembered auth address.
  rebooted.$('results').children[1].children[0].emit('click');
  assert.equal(new URL(rebooted.frame().src).searchParams.has('token'), false);
});

test('readiness validates all three authority coordinates; timeout reclaims shell focus', async () => {
  const hub = harness({ shell: true, seed: local, route: health });
  await settle();
  const frame = hub.frame();
  const url = new URL(frame.src);
  assert.equal(url.origin, local);
  assert.deepEqual(Object.fromEntries(url.searchParams), { mode: 'tv', embed: 'tizen', mount: url.searchParams.get('mount'), theme: 'light' });
  assert.ok(url.searchParams.get('mount'));
  assert.equal(hub.document.activeElement, hub.$('shell-controls'));
  for (const overrides of [{ source: {} }, { origin: moved }, { data: { type: 'fleet:ready', mountId: 'old' } }]) {
    hub.signal('fleet:ready', overrides);
    assert.equal(hub.document.activeElement, hub.$('shell-controls'));
    assert.equal(frame.contentWindow.messages.length, 0);
  }
  hub.signal('fleet:hub-lost'); // A recoverable health response must not disarm boot expiry.
  await hub.tick(5999);
  assert.equal(hub.frame(), frame);
  await hub.tick(1);
  assert.equal(hub.frame(), undefined);
  assert.equal(hub.$('setup').hidden, false);
  assert.equal(hub.document.activeElement, hub.$('scan'));
  hub.signal('fleet:ready', {}, frame);
  assert.equal(hub.document.activeElement, hub.$('scan'));
});

test('valid bridge messages drive focus, exact-origin forwarding, overlays, exit and screen protection', async () => {
  const hub = harness({ shell: true, seed: local, route: health });
  await settle();
  const frame = hub.frame();
  const mountId = new URL(frame.src).searchParams.get('mount');
  hub.signal('fleet:ready');
  assert.equal(hub.document.activeElement, frame);
  assert.deepEqual(hub.saver, [0]);
  assert.equal(hub.key(10182, 'Exit').prevented, false);
  assert.ok(!hub.registered.includes('Exit'));
  assert.equal(hub.key(427).prevented, true);
  assert.deepEqual(frame.contentWindow.messages, [
    { type: 'fleet:set-theme', mountId, theme: 'light', target: local },
    { type: 'fleet:tizen-key', mountId, key: 'ChannelUp', keyCode: 427, target: local },
  ]);
  hub.signal('fleet:power-state', { origin: moved, data: { mountId, type: 'fleet:power-state', dim: true } });
  assert.deepEqual(hub.saver, [0]);
  hub.signal('fleet:power-state', { data: { mountId, type: 'fleet:power-state', dim: true } });
  assert.deepEqual(hub.saver, [0, 1]);
  hub.signal('fleet:open-hub-setup');
  assert.equal(frame.getAttribute('aria-hidden'), 'true');
  assert.equal(hub.document.activeElement, hub.$('scan'));
  hub.key(39);
  assert.equal(hub.document.activeElement, hub.$('theme'));
  hub.$('theme').emit('click');
  assert.equal(hub.settings.get('fleet.tizen.theme'), 'dark');
  assert.deepEqual(frame.contentWindow.messages[2], { type: 'fleet:set-theme', mountId, theme: 'dark', target: local });
  hub.$('awake').emit('click');
  hub.$('awake').emit('click');
  hub.$('awake').emit('click');
  assert.deepEqual(hub.saver, [0, 1, 0, 1]);
  hub.key(10009);
  assert.equal(hub.document.activeElement, frame);
  hub.signal('fleet:power-state', { data: { mountId, type: 'fleet:power-state', dim: false } });
  hub.hide(true);
  hub.hide(false);
  assert.deepEqual(hub.saver, [0, 1, 0, 1, 0, 1, 0]);
  hub.signal('fleet:root-back');
  assert.equal(hub.document.activeElement, hub.$('stay'));
  await hub.tick(7999);
  assert.equal(hub.$('exit-bar').hidden, false);
  await hub.tick(1);
  assert.equal(hub.$('exit-bar').hidden, true);
  assert.equal(hub.document.activeElement, frame);
  hub.signal('fleet:root-back');
  hub.key(10009);
  assert.equal(hub.$('exit-bar').hidden, true);
  hub.signal('fleet:root-back');
  hub.$('exit').emit('click');
  assert.deepEqual(hub.exits, ['exit']);
  assert.equal(hub.saver[hub.saver.length - 1], 1);
});

test('a reachable 503 does not consume the DHCP sweep in the same outage', async () => {
  let state = 'ready';
  const hub = harness({ shell: true, seed: { hub: local, port: 39001 }, ip: '192.168.1.2', route: url => {
    if (url.startsWith(local)) return state === 'ready' ? health() : status(state === 'moved' ? 404 : 503);
    if (url.startsWith(moved) && state === 'moved') return health();
    return missing();
  } });
  await settle();
  const original = hub.frame();
  hub.signal('fleet:ready');
  hub.settings.set('fleet.tizen.token', 'legacy-token');
  hub.signal('fleet:open-hub-setup');
  hub.$('theme').emit('click');
  hub.key(10009);
  hub.calls.length = 0;
  state = 'busy';
  hub.signal('fleet:hub-lost');
  assert.deepEqual(hub.saver, [0, 1]);
  await hub.tick(1000);
  assert.deepEqual(hub.calls.map(call => call.url), [`${local}/health`]);
  assert.equal(hub.frame(), original);
  assert.equal(hub.document.activeElement, hub.$('shell-setup'));
  hub.calls.length = 0;
  state = 'moved';
  for (let i = 0; i < 3; i++) hub.signal('fleet:hub-lost');
  await hub.tick(299);
  assert.deepEqual(hub.calls.map(call => call.url), [`${local}/health`]);
  await hub.tick(1);
  assert.equal(hub.calls.length, 255);
  assertAnonymous(hub.calls);
  const replacement = new URL(hub.frame().src);
  assert.equal(replacement.origin, moved);
  assert.equal(replacement.searchParams.has('token'), false);
  assert.equal(replacement.searchParams.get('theme'), 'dark');
  assert.notEqual(replacement.searchParams.get('mount'), new URL(original.src).searchParams.get('mount'));
  hub.signal('fleet:ready', {}, original);
  assert.equal(hub.document.activeElement, hub.$('shell-controls'));
  hub.signal('fleet:ready');
  assert.equal(hub.document.activeElement, hub.frame());
  assert.equal(hub.settings.get('fleet.tizen.hub'), moved);
  assert.deepEqual(hub.saver, [0, 1, 0]);
});

test('loss recovery retries a cancelled sweep, but only spends one completed sweep per outage', async () => {
  let state = 'ready';
  let holdSweep = false;
  const hub = harness({ shell: true, seed: { hub: local, port: 39001 }, ip: '192.168.1.2', route: (url, { signal }) => {
    if (holdSweep && url.includes('.254:')) return waitForAbort(signal);
    if (state === 'ready' && url.startsWith(local)) return health();
    if (state !== 'ready' && url.startsWith(moved)) return health();
    if (state === 'lost' && url.includes('.52:')) return status(401);
    return missing();
  } });
  await settle();
  const frame = hub.frame();
  hub.signal('fleet:ready');
  hub.calls.length = 0;
  state = 'lost';
  hub.signal('fleet:hub-lost');
  await hub.tick(200);
  hub.key(10009);
  await hub.tick(200);
  assert.deepEqual(hub.calls.map(call => call.url), [`${local}/health`]);
  hub.key(10009);
  holdSweep = true;
  hub.signal('fleet:hub-lost');
  await hub.tick(300);
  assert.equal(hub.calls.length, 256);
  const last = hub.calls[hub.calls.length - 1];
  assert.equal(last.options.signal.aborted, false);
  hub.hide(true);
  assert.equal(last.options.signal.aborted, true);
  holdSweep = false;
  hub.hide(false);
  await hub.tick(300);
  assert.equal(hub.calls.length, 511);
  assert.equal(hub.frame(), frame);
  assert.equal(hub.$('setup').hidden, false);
  assert.equal(hub.$('results').children.length, 2);
  hub.key(10009);
  hub.signal('fleet:hub-lost');
  await hub.tick(1000);
  assert.equal(hub.calls.length, 512); // A health recheck, not a second completed sweep.
  assert.equal(hub.frame(), frame);

  state = 'ready';
  hub.signal('fleet:ready');
  assert.equal(hub.document.activeElement, frame);
  state = 'moved';
  hub.calls.length = 0;
  hub.signal('fleet:hub-lost');
  await hub.tick(300);
  assert.equal(hub.calls.length, 255);
  assert.equal(new URL(hub.frame().src).origin, moved);
  assertAnonymous(hub.calls);
});

for (const authRequired of [true, undefined]) {
  test(`boot loss opens Manual Entry without sweeping (${authRequired ? 'bridge auth flag' : '/health 401'})`, async () => {
    let denied = false;
    const hub = harness({ shell: true, seed: { hub: local, port: 39001 }, ip: '192.168.1.2', route: url =>
      url === `${local}/health` ? (denied ? status(401) : health()) : missing() });
    await settle();
    const frame = hub.frame();
    assert.equal(hub.document.activeElement, hub.$('shell-controls'));
    assert.equal(hub.pendingTimers(), 1);
    denied = true;
    hub.calls.length = 0;
    if (authRequired) {
      const mountId = new URL(frame.src).searchParams.get('mount');
      hub.signal('fleet:hub-lost', { data: { mountId, type: 'fleet:hub-lost', authRequired } });
      assert.equal(hub.$('manual').hidden, false); // No asynchronous probe needed.
    } else {
      hub.signal('fleet:hub-lost');
      assert.equal(hub.document.activeElement?.id, 'shell-controls');
    }
    assert.equal(hub.pendingTimers(), authRequired ? 0 : 2); // Boot deadline and /health probe.
    await settle();
    assert.equal(hub.pendingTimers(), 0);
    assert.equal(hub.frame(), undefined);
    assert.equal(hub.$('launch').hidden, true);
    assert.equal(hub.$('setup').hidden, false);
    assert.equal(hub.$('manual').hidden, false);
    assert.equal(hub.$('hub-url').value, local);
    assert.equal(hub.document.activeElement, hub.$('hub-token'));
    assert.equal(hub.$('status').textContent, 'The hub requires authentication. Re-enter its access token in Manual Entry.');
    hub.signal('fleet:ready', {}, frame);
    await hub.tick(6500);
    assert.equal(hub.document.activeElement, hub.$('hub-token'));
    assert.deepEqual(hub.saver, []); // Boot never owns the screen-saver lock, even after a late ready.
    assert.deepEqual(hub.calls.map(call => call.url), authRequired ? [] : [`${local}/health`]);
    assertAnonymous(hub.calls);
  });
}

test('explicit auth releases a ready frame and preempts recovery already in progress', async () => {
  for (const recovering of [false, true]) {
    let ready = true;
    const hub = harness({ shell: true, seed: { hub: local, port: 39001 }, ip: '192.168.1.2', route: (url, { signal }) =>
      ready ? (url === `${local}/health` ? health() : missing()) : waitForAbort(signal) });
    await settle();
    const frame = hub.frame();
    const mountId = new URL(frame.src).searchParams.get('mount');
    hub.signal('fleet:ready');
    assert.deepEqual(hub.saver, [0]);
    hub.calls.length = 0;
    ready = false;
    if (recovering) {
      hub.signal('fleet:hub-lost');
      assert.equal(hub.calls.length, 1);
      assert.equal(hub.calls[0].options.signal.aborted, false);
    }
    hub.signal('fleet:hub-lost', { data: { mountId, type: 'fleet:hub-lost', authRequired: true } });
    assert.deepEqual(hub.saver, [0, 1]);
    assert.equal(hub.document.activeElement?.id, 'hub-token');
    if (recovering) assert.equal(hub.calls[0].options.signal.aborted, true);
    await hub.tick(1000);
    assert.equal(hub.calls.length, Number(recovering));
    assert.equal(hub.frame(), undefined);
    assert.equal(hub.document.activeElement, hub.$('hub-token'));
  }
});

test('a token mount survives anonymous auth, scans anonymously after DHCP loss, and retires on explicit auth loss', async () => {
  let state = 'local';
  const token = 'example-token';
  const hub = harness({ shell: true, seed: { hub: local, port: 39001 }, ip: '192.168.1.2', route: (url, options) => {
    if (state === 'local' && url === `${local}/health`) return options.headers?.Authorization === `Bearer ${token}` ? health() : status(401);
    if (state === 'moved' && url === `${moved}/health`) return status(401);
    return missing();
  } });
  await settle();
  hub.$('manual-toggle').emit('click');
  hub.$('hub-url').value = local;
  hub.$('hub-token').value = token;
  hub.$('manual').emit('submit');
  await settle();
  const frame = hub.frame();
  const mountId = new URL(frame.src).searchParams.get('mount');
  hub.signal('fleet:ready');
  hub.calls.length = 0;

  hub.signal('fleet:hub-lost');
  await hub.tick(1000);
  assert.deepEqual(hub.calls.map(call => call.url), [`${local}/health`]);
  assert.equal(hub.frame(), frame);
  assert.equal(hub.$('setup').hidden, true);
  assert.equal(hub.document.activeElement, hub.$('shell-setup'));
  assert.deepEqual(hub.saver, [0, 1]);
  hub.signal('fleet:ready');
  assert.equal(hub.document.activeElement, frame);
  assert.deepEqual(hub.saver, [0, 1, 0]);

  state = 'moved';
  hub.calls.length = 0;
  hub.signal('fleet:hub-lost');
  await hub.tick(300);
  assert.equal(hub.calls.length, 255);
  assertAnonymous(hub.calls);
  assert.equal(hub.frame(), frame);
  assert.equal(hub.$('setup').hidden, false);
  assert.equal(hub.$('manual').hidden, true);
  assert.deepEqual(hub.$('results').children.map(row => row.children[0].textContent), [`Unverified / Auth Required — ${moved}`]);
  hub.key(10009);
  hub.signal('fleet:hub-lost');
  await hub.tick(1000);
  assert.equal(hub.calls.length, 256, 'recheck the old address without a second sweep');
  hub.signal('fleet:hub-lost', { data: { mountId, type: 'fleet:hub-lost', authRequired: true } });
  assert.equal(hub.frame(), undefined);
  assert.equal(hub.document.activeElement, hub.$('hub-token'));
  assert.equal(hub.$('hub-token').value, '');
  assert.equal(hub.calls.length, 256);
  assert.ok([...hub.settings.values()].every(value => !value.includes(token)));
});

test('an old iframe auth callback does not edit a manual draft or preempt a Setup scan', async () => {
  const scan = hold();
  let scanning = false;
  const hub = harness({ shell: true, seed: local, route: () => scanning ? scan.promise : health() });
  await settle();
  const frame = hub.frame();
  const mountId = new URL(frame.src).searchParams.get('mount');
  hub.signal('fleet:ready');
  hub.signal('fleet:open-hub-setup');
  hub.$('manual-toggle').emit('click');
  hub.$('hub-url').value = moved;
  hub.$('hub-token').value = 'draft-token';
  const authLost = () => hub.signal('fleet:hub-lost', { data: { mountId, type: 'fleet:hub-lost', authRequired: true } }, frame);
  authLost();
  assert.equal(hub.$('hub-url').value, moved);
  assert.equal(hub.$('hub-token').value, 'draft-token');
  assert.equal(hub.document.activeElement, hub.$('hub-url'));
  scanning = true;
  hub.$('scan').emit('click');
  const pending = hub.calls[hub.calls.length - 1];
  authLost();
  assert.equal(pending.options.signal.aborted, false);
  assert.equal(hub.$('status').textContent, 'Scanning LAN for Fleet Hub…');
  scan.release(status(404));
  await settle();
  assert.match(hub.$('status').textContent, /No Verified Hub/);
});

test('401 on current health returns to manual setup without scanning; missing Samsung APIs degrade gracefully', async () => {
  let denied = false;
  const hub = harness({ shell: true, seed: local, apis: false, route: () => denied ? status(401) : health() });
  await settle();
  hub.signal('fleet:ready');
  denied = true;
  hub.signal('fleet:hub-lost');
  await hub.tick(1000);
  assert.equal(hub.calls.length, 2);
  assert.equal(hub.$('setup').hidden, false);
  assert.equal(hub.document.activeElement, hub.$('hub-token'));
  assert.equal(hub.$('hub-url').value, local);
  assertAnonymous(hub.calls);
});

test('asset generation reproduces the Fleet tab, touch and launcher icons and opaque centered TV splash', t => {
  const temp = mkdtempSync(join(tmpdir(), 'fleet-assets-test-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  execFileSync(process.execPath, [join(root, 'gen-assets.mjs'), temp]);
  const icon = readFileSync(join(temp, 'icon.png'));
  assert.deepEqual(icon, readFileSync(join(root, 'assets', 'icon.png')));
  assert.equal(icon.subarray(0, 16).toString('hex'), '89504e470d0a1a0a0000000d49484452');
  assert.deepEqual([icon.readUInt32BE(16), icon.readUInt32BE(20), icon[24], icon[25]], [512, 512, 8, 6]);
  const web = fileURLToPath(new URL('../web/', import.meta.url));
  for (const file of ['favicon.ico', 'favicon.png', 'apple-touch-icon.png', 'app-icon-192.png', 'app-icon-512.png']) {
    assert.deepEqual(readFileSync(join(temp, file)), readFileSync(join(web, file)), file);
  }
  assert.deepEqual(icon, readFileSync(join(web, 'app-icon-512.png')));
  const rgba = image => inflateSync(image.subarray(41, 41 + image.readUInt32BE(33)));
  const touch = rgba(readFileSync(join(temp, 'apple-touch-icon.png')));
  for (let y = 0; y < 180; y++) {
    for (let x = 0; x < 180; x++) assert.equal(touch[y * (180 * 4 + 1) + x * 4 + 4], 255);
  }
  assert.equal(rgba(icon)[4], 0);
  const png = readFileSync(join(temp, 'splash.png'));
  const [width, height] = [1920, 1080];
  assert.equal(png.subarray(0, 16).toString('hex'), '89504e470d0a1a0a0000000d49484452');
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [width, height]);
  assert.deepEqual([...png.subarray(24, 29)], [8, 6, 0, 0, 0]);
  assert.equal(png.toString('ascii', 37, 41), 'IDAT');
  const rows = inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)));
  const shipped = readFileSync(join(root, 'assets', 'splash.png'));
  assert.deepEqual(rows, inflateSync(shipped.subarray(41, 41 + shipped.readUInt32BE(33))));
  const stride = width * 4 + 1;
  assert.equal(rows.length, height * stride);
  let markPixels = 0;
  for (let y = 0; y < height; y++) {
    assert.equal(rows[y * stride], 0);
    for (let x = 0; x < width; x++) {
      const pixel = rows.readUInt32BE(y * stride + x * 4 + 1);
      if (pixel === 0xf8f9fcff) continue;
      assert.equal(pixel & 0xff, 255);
      assert.ok(x >= 888 && x < 1032 && y >= 468 && y < 612);
      markPixels++;
    }
  }
  assert.ok(markPixels > 19000);
});

const archiveTools = [['xmllint', '--version'], ['zip', '-v'], ['unzip', '-v']];
const missingArchiveTool = archiveTools.find(([tool, arg]) => spawnSync(tool, [arg], { stdio: 'ignore' }).status !== 0);

test('package check validates staged manifest, privileges, classic scripts and isolated seed',
  { skip: Boolean(missingArchiveTool) && `${missingArchiveTool[0]} unavailable` }, t => {
  const temp = mkdtempSync(join(tmpdir(), 'fleet-wgt-test-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const build = (...args) => execFileSync('bash', [join(root, 'build-wgt.sh'), ...args], { encoding: 'utf8' });
  const seedPath = join(root, 'seed.js');
  const seedState = () => existsSync(seedPath) ? readFileSync(seedPath) : null;
  const before = seedState();
  assert.match(build('--check', '--default-hub', saved, '--output-dir', join(temp, 'not-created')), /isolated staging verified/);
  assert.equal(existsSync(join(temp, 'not-created')), false);
  const unzip = (...args) => execFileSync('unzip', args, { encoding: 'utf8' });
  build('--default-hub', `${saved}/`, '--output-dir', temp);
  const zip = join(temp, 'FleetDashboard.zip');
  assert.equal(unzip('-p', zip, 'seed.js'), `window.FLEET_TIZEN_SEED = "${saved}";\n`);
  assert.deepEqual(execFileSync('unzip', ['-p', zip, 'assets/icon.png']), readFileSync(join(root, 'assets', 'icon.png')));
  const manifest = unzip('-p', zip, 'config.xml');
  assert.match(manifest, /required_version="6\.5"/);
  assert.match(manifest, /name="tv-samsung"/);
  for (const privilege of ['tv.inputdevice', 'internet', 'network.public']) assert.ok(manifest.includes(`/privilege/${privilege}"`));
  assert.doesNotMatch(unzip('-p', zip, 'index.html'), /type\s*=\s*"module"/i);
  build('--output-dir', temp);
  const scripts = [...unzip('-p', zip, 'index.html').matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)]
    .map(([, src]) => src).filter((src) => !src.startsWith('$WEBAPIS/'));
  assert.deepEqual(scripts, ['seed.js', 'lan-discovery.js', 'tizen-shell.js']);
  for (const script of scripts) {
    const code = unzip('-p', zip, script);
    if (script === 'seed.js') {
      const window = {};
      runInNewContext(code, { window });
      assert.deepEqual(window, {}, 'unseeded archive does not set a default hub');
    } else assert.equal(code, read(script));
  }
  assert.doesNotMatch(unzip('-Z1', zip), /README|gen-assets/);
  assert.deepEqual(seedState(), before);
  const rejected = spawnSync('bash', [join(root, 'build-wgt.sh'), '--check', '--default-hub', `${saved}/?token=example`], { encoding: 'utf8' });
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /without credentials or parameters/);
});

test('Tizen keyboard aliases reach the mounted TV and the connection label excludes credentials', async () => {
  const hub = harness({ shell: true, seed: local, route: health });
  await settle();
  const frame = hub.frame();
  hub.signal('fleet:ready');
  assert.equal(hub.$('current-hub').textContent, local);
  assert.equal(hub.key(34, 'PageDown').prevented, true);
  assert.equal(hub.key(33, 'PageUp').prevented, true);
  assert.equal(hub.key(0, 'MediaPlay').prevented, true);
  assert.deepEqual(frame.contentWindow.messages.slice(1).map(event => event.key),
    ['ChannelDown', 'ChannelUp', 'MediaPlayPause']);
  hub.document.emit('keydown', { key: 'MediaPlay', keyCode: 415, repeat: true });
  assert.equal(frame.contentWindow.messages.length, 4);
  for (const code of [37, 38, 39, 40, 13, 10009]) assert.equal(hub.key(code).prevented, true);
  hub.document.emit('keydown', { key: 'Enter', keyCode: 13, repeat: true });
  assert.deepEqual(frame.contentWindow.messages.slice(4).map(event => event.key),
    ['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown', 'Enter', 'Back']);
  hub.key(10135, 'Tools');
  assert.equal(hub.document.activeElement, hub.$('scan'));
  hub.key(40);
  assert.equal(hub.document.activeElement, hub.$('theme'));
  hub.key(10009);
  assert.equal(hub.document.activeElement, frame);
});
