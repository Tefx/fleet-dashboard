(function () {
  'use strict';

  const lan = window.FleetLanDiscovery;
  const $ = id => document.getElementById(id);
  const BOOT_MS = 6000;
  const EXIT_MS = 8000;
  const RECOVERY_DELAY_MS = 300;
  const HUB_KEY = 'fleet.tizen.hub';
  const RECENT_KEY = 'fleet.tizen.recent';
  const IP_KEY = 'fleet.tizen.ip';
  const THEME_KEY = 'fleet.tizen.theme';
  const AWAKE_KEY = 'fleet.tizen.awake';
  const awakeModes = ['Smart', 'Always On', 'System Default'];
  const keysByCode = {
    13: 'Enter', 33: 'ChannelUp', 34: 'ChannelDown', 37: 'ArrowLeft', 38: 'ArrowUp', 39: 'ArrowRight', 40: 'ArrowDown',
    8: 'Back', 27: 'Back', 10009: 'Back', 113: 'Setup', 10135: 'Setup',
    19: 'MediaPlayPause', 415: 'MediaPlayPause', 10252: 'MediaPlayPause',
    427: 'ChannelUp', 428: 'ChannelDown',
  };
  const forwardedKeys = new Set(Object.values(keysByCode));

  function read(key) {
    try { return window.localStorage.getItem(key); } catch (_) { return null; }
  }
  function save(key, value) {
    try { window.localStorage.setItem(key, value); } catch (_) { /* Storage can be disabled. */ }
  }
  function recent() {
    try {
      const hubs = JSON.parse(read(RECENT_KEY));
      return Array.isArray(hubs) ? hubs.slice(0, 3) : [];
    } catch (_) { return []; }
  }

  let theme = read(THEME_KEY) === 'dark' ? 'dark' : 'light';
  let awake = read(AWAKE_KEY);
  if (!awakeModes.includes(awake)) awake = awakeModes[0];
  let mount = null;
  let overlay = null;
  let operation = null;
  let exitTimer;
  let exiting = false;
  let saverDisabled = false;

  function applyDisplay() {
    document.documentElement.dataset.theme = theme;
    $('theme').textContent = `Theme: ${theme === 'dark' ? 'Obsidian' : 'Paper'}`;
    $('awake').textContent = `Screen Awake: ${awake}`;
  }

  function syncSaver() {
    const disable = !exiting && !document.hidden && mount?.phase === 'ready' &&
      (awake === 'Always On' || (awake === 'Smart' && !mount.dim));
    if (disable === saverDisabled) return;
    try {
      const api = window.webapis?.appcommon;
      const states = api?.AppCommonScreenSaverState;
      if (!states) return;
      saverDisabled = disable;
      api.setScreenSaver(disable ? states.SCREEN_SAVER_OFF : states.SCREEN_SAVER_ON, () => {}, () => {
        if (saverDisabled === disable) saverDisabled = !disable;
      });
    } catch (_) { saverDisabled = !disable; }
  }

  function syncFocus() {
    const active = mount?.phase === 'ready' && !overlay && !document.hidden && !exiting;
    $('current-hub').hidden = mount?.phase !== 'ready';
    $('current-hub').textContent = mount?.phase === 'ready' ? mount.origin : '';
    $('shell-setup').hidden = Boolean(overlay || active || mount?.phase === 'booting');
    if (mount) {
      mount.frame.toggleAttribute('data-inactive', !active);
      mount.frame.setAttribute('aria-hidden', String(!active));
    }
    if (document.hidden || exiting) return;
    if (overlay === 'setup') $('scan').focus();
    else if (overlay === 'exit') $('stay').focus();
    else if (active) mount.frame.focus();
    else if (mount?.phase === 'booting') $('shell-controls').focus();
    else $('shell-setup').focus();
  }

  function cancelOperation() {
    if (!operation) return;
    const current = operation;
    operation = null;
    current.abort();
    if (overlay === 'setup') $('status').textContent = 'Search cancelled. Select Scan LAN to try again.';
  }

  function disclose(open) {
    $('manual').hidden = !open;
    $('manual-toggle').setAttribute('aria-expanded', String(open));
    if (!open) {
      $('hub-token').value = '';
      $('hub-url').value = '';
    }
  }

  function setOverlay(next) {
    cancelOperation();
    clearTimeout(exitTimer);
    overlay = next;
    $('setup').hidden = next !== 'setup';
    $('exit-bar').hidden = next !== 'exit';
    $('close-setup').hidden = mount?.phase !== 'ready';
    if (next !== 'setup') disclose(false);
    if (next === 'exit') exitTimer = setTimeout(() => setOverlay(null), EXIT_MS);
    syncFocus();
  }

  function setup(message) {
    setOverlay('setup');
    $('status').textContent = message;
  }

  function send(type, payload) {
    if (mount?.phase === 'ready') {
      mount.frame.contentWindow.postMessage({ type, mountId: mount.id, ...payload }, mount.origin);
    }
  }

  function retire() {
    if (!mount) return;
    clearTimeout(mount.bootTimer);
    const frame = mount.frame;
    mount = null;
    syncSaver();
    frame.remove();
  }

  function expireBoot(pending) {
    if (mount !== pending || pending.phase !== 'booting') return;
    retire();
    $('launch').hidden = true;
    if (overlay !== 'setup') {
      setup('The dashboard did not become ready. Check the hub address or re-enter its access token in Manual Entry.');
    }
  }

  function connect(origin, token) {
    cancelOperation();
    retire();
    const id = Array.from(crypto.getRandomValues(new Uint32Array(4)), part => part.toString(16).padStart(8, '0')).join('');
    const frame = document.createElement('iframe');
    frame.title = 'Fleet Dashboard';
    frame.tabIndex = -1;
    frame.referrerPolicy = 'no-referrer';
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    const url = new URL('/', origin);
    url.search = new URLSearchParams({ mode: 'tv', embed: 'tizen', mount: id, theme });
    if (token) url.searchParams.set('token', token);
    frame.src = url.href;
    const pending = { id, origin, frame, hasToken: Boolean(token), phase: 'booting', dim: false, scanned: false,
      deadline: performance.now() + BOOT_MS };
    mount = pending;
    $('launch').hidden = false;
    setOverlay(null);
    pending.bootTimer = setTimeout(() => expireBoot(pending), BOOT_MS);
    $('dashboard').appendChild(frame);
  }

  function scanTargets() {
    const seed = window.FLEET_TIZEN_SEED;
    let ip;
    try { ip = window.webapis?.network?.getIp(); } catch (_) { /* No live network address. */ }
    const previousIp = read(IP_KEY);
    if (lan.ipv4Prefix(ip)) save(IP_KEY, ip);
    return lan.targets({ saved: read(HUB_KEY), seed: typeof seed === 'string' ? seed : seed?.hub,
      recent: recent(), ip, previousIp, prefixes: seed?.prefixes, port: seed?.port });
  }

  function renderResults(candidates) {
    const list = $('results');
    list.textContent = '';
    list.hidden = candidates.length === 0;
    for (const candidate of candidates) {
      const li = document.createElement('li');
      const button = document.createElement('button');
      const ready = candidate.state === 'ready';
      button.type = 'button';
      button.dataset.result = candidate.state;
      button.textContent = `${ready ? 'Verified Ready Hub' : 'Unverified / Auth Required'} — ${candidate.origin}`;
      button.addEventListener('click', () => {
        cancelOperation();
        if (ready) connect(candidate.origin);
        else {
          disclose(true);
          $('hub-url').value = candidate.origin;
          $('hub-token').value = '';
          $('status').textContent = 'Enter the access token for this hub.';
          $('hub-token').focus();
        }
      });
      li.appendChild(button);
      list.appendChild(li);
    }
    $('status').textContent = candidates.length ? 'Select a hub.' : 'No Verified Hub. Scan again or use Manual Entry.';
  }

  function unique(candidates) {
    return candidates.length === 1 && candidates[0].state === 'ready' ? candidates[0].origin : null;
  }

  async function discover() {
    cancelOperation();
    if (document.hidden || exiting) return;
    const controller = new AbortController();
    operation = controller;
    const hadResultFocus = $('results').contains(document.activeElement);
    renderResults([]);
    if (hadResultFocus) $('scan').focus();
    $('status').textContent = 'Scanning LAN for Fleet Hub…';
    const candidates = await lan.scan(scanTargets(), { signal: controller.signal });
    if (operation !== controller) return;
    operation = null;
    const found = unique(candidates);
    if (found) connect(found);
    else renderResults(candidates);
  }

  async function manualConnect(event) {
    event.preventDefault();
    cancelOperation();
    if (document.hidden || exiting) return;
    const origin = lan.origin($('hub-url').value);
    if (!origin) {
      $('status').textContent = 'Enter an HTTP or HTTPS hub URL without a path, query, or credentials.';
      $('hub-url').focus();
      return;
    }
    // Never store or reuse a token, even for an IP address that has not changed.
    const token = $('hub-token').value.trim();
    $('hub-token').value = '';
    const controller = new AbortController();
    operation = controller;
    $('status').textContent = 'Checking this hub…';
    const result = await lan.probe(origin, { signal: controller.signal, token });
    if (operation !== controller) return;
    operation = null;
    if (result.state === 'ready') connect(origin, token);
    else {
      $('status').textContent = result.state === 'auth' ? 'Access denied. Enter the access token for this hub.' :
        'No Verified Hub at this address. Check the URL and try again.';
      (result.state === 'auth' ? $('hub-token') : $('hub-url')).focus();
    }
  }

  function delay(ms, signal) {
    return new Promise(resolve => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', finish);
        resolve();
      };
      const timer = setTimeout(finish, ms);
      signal.addEventListener('abort', finish, { once: true });
    });
  }

  function requestAuth(origin) {
    retire();
    $('launch').hidden = true;
    setup('The hub requires authentication. Re-enter its access token in Manual Entry.');
    disclose(true);
    if (lan.origin($('hub-url').value) !== origin) $('hub-token').value = '';
    $('hub-url').value = origin;
    $('hub-token').focus();
  }

  async function recover() {
    if (operation || overlay || document.hidden || exiting) return;
    const current = mount;
    const controller = new AbortController();
    const signal = controller.signal;
    operation = controller;
    const health = await lan.probe(current.origin, { signal });
    if (operation !== controller) return;
    // A hub may recover in place; a foreign HTTP response does not prove it is still here.
    if (health.hubPresent || current.scanned) {
      operation = null;
      if (health.state === 'auth' && !current.hasToken) requestAuth(current.origin);
      return;
    }
    await delay(RECOVERY_DELAY_MS, signal);
    if (operation !== controller) return;
    const candidates = await lan.scan(scanTargets(), { signal });
    if (operation !== controller) return;
    current.scanned = true;
    operation = null;
    const found = unique(candidates);
    if (found === current.origin) return;
    if (found) connect(found);
    else {
      setOverlay('setup');
      renderResults(candidates);
    }
  }

  window.addEventListener('message', event => {
    const data = event.data;
    if (!mount || event.source !== mount.frame.contentWindow || event.origin !== mount.origin ||
        data?.mountId !== mount.id || exiting) return;
    if (data.type === 'fleet:ready') {
      if (mount.phase === 'ready') return;
      if (mount.phase === 'booting' && performance.now() >= mount.deadline) {
        expireBoot(mount);
        return;
      }
      if (!overlay) cancelOperation();
      clearTimeout(mount.bootTimer);
      mount.phase = 'ready';
      mount.scanned = false;
      $('launch').hidden = true;
      save(HUB_KEY, mount.origin);
      save(RECENT_KEY, JSON.stringify([mount.origin, ...recent().filter(hub => hub !== mount.origin)].slice(0, 3)));
      $('close-setup').hidden = false;
      send('fleet:set-theme', { theme });
      syncSaver();
      if (!overlay) syncFocus();
      return;
    }
    if (data.type === 'fleet:power-state' && mount.phase === 'ready' && typeof data.dim === 'boolean') {
      mount.dim = data.dim;
      syncSaver();
    } else if (data.type === 'fleet:hub-lost') {
      if (mount.phase === 'ready') {
        mount.phase = 'lost';
        mount.dim = false;
        $('launch').hidden = true;
        $('close-setup').hidden = true;
        syncSaver();
        if (!overlay) syncFocus();
      }
      if (overlay === 'setup') return;
      if (data.authRequired === true) requestAuth(mount.origin);
      else recover();
    } else if (mount.phase === 'ready' && !overlay && !document.hidden) {
      if (data.type === 'fleet:root-back') setOverlay('exit');
      else if (data.type === 'fleet:open-hub-setup') setup('Select Scan LAN or use Manual Entry to change hubs.');
    }
  });

  document.addEventListener('keydown', event => {
    if (event.keyCode === 10182 || event.key === 'Exit' || document.hidden || exiting) return;
    const key = keysByCode[event.keyCode] || ({ Escape: 'Back', Backspace: 'Back', F2: 'Setup', Tools: 'Setup',
      PageUp: 'ChannelUp', PageDown: 'ChannelDown', MediaPlay: 'MediaPlayPause', MediaPause: 'MediaPlayPause' })[event.key] || event.key;
    if ((event.key === 'Backspace' || event.keyCode === 8) && document.activeElement?.tagName === 'INPUT') return;
    if (event.repeat && forwardedKeys.has(key) && !key.startsWith('Arrow')) {
      event.preventDefault();
      return;
    }
    if (key === 'Setup') {
      event.preventDefault();
      if (overlay !== 'setup') setup('Select Scan LAN or use Manual Entry to change hubs.');
    } else if (overlay && key === 'Back') {
      event.preventDefault();
      setOverlay(null);
    } else if (overlay && ['Tab', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(key)) {
      if (document.activeElement?.tagName === 'INPUT' && ['ArrowLeft', 'ArrowRight'].includes(key)) return;
      const controls = Array.from($(overlay === 'setup' ? 'setup' : 'exit-bar').querySelectorAll('button, input'))
        .filter(control => !control.closest('[hidden]'));
      const index = controls.indexOf(document.activeElement);
      const delta = event.shiftKey || ['ArrowLeft', 'ArrowUp'].includes(key) ? -1 : 1;
      event.preventDefault();
      controls[(index + delta + controls.length) % controls.length]?.focus();
    } else if (!overlay && mount?.phase === 'ready' && forwardedKeys.has(key)) {
      event.preventDefault();
      send('fleet:tizen-key', { key, keyCode: event.keyCode || 0 });
    } else if (!overlay && key === 'Back') {
      event.preventDefault();
      if (mount?.phase === 'booting') setup('The dashboard is starting.');
      else setOverlay('exit');
    } else if (!overlay && mount?.phase === 'booting' && key === 'Tab') {
      event.preventDefault();
    }
  }, true);

  $('shell-controls').tabIndex = -1;
  $('shell-setup').addEventListener('click', () => setup('Select Scan LAN or use Manual Entry to change hubs.'));
  $('scan').addEventListener('click', () => { disclose(false); discover(); });
  $('manual').addEventListener('submit', manualConnect);
  for (const id of ['hub-url', 'hub-token']) $(id).addEventListener('input', cancelOperation);
  $('manual-toggle').addEventListener('click', () => {
    cancelOperation();
    disclose($('manual').hidden);
    if (!$('manual').hidden) $('hub-url').focus();
  });
  $('close-setup').addEventListener('click', () => setOverlay(null));
  $('stay').addEventListener('click', () => setOverlay(null));
  $('exit').addEventListener('click', () => {
    exiting = true;
    cancelOperation();
    clearTimeout(exitTimer);
    syncSaver();
    try { window.tizen.application.getCurrentApplication().exit(); }
    catch (_) {
      exiting = false;
      setup('Exit is not available. Use the TV remote to leave the app.');
      syncSaver();
    }
  });
  $('theme').addEventListener('click', () => {
    theme = theme === 'dark' ? 'light' : 'dark';
    save(THEME_KEY, theme);
    applyDisplay();
    send('fleet:set-theme', { theme });
  });
  $('awake').addEventListener('click', () => {
    awake = awakeModes[(awakeModes.indexOf(awake) + 1) % awakeModes.length];
    save(AWAKE_KEY, awake);
    applyDisplay();
    syncSaver();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      cancelOperation();
      if (overlay === 'exit') setOverlay(null);
    } else if (mount?.phase === 'lost') recover();
    syncFocus();
    syncSaver();
  });
  window.addEventListener('pagehide', () => {
    exiting = true;
    cancelOperation();
    clearTimeout(exitTimer);
    retire();
  });

  const input = window.tizen?.tvinputdevice;
  if (input) {
    for (const key of ['MediaPlayPause', 'MediaPlay', 'MediaPause', 'ChannelUp', 'ChannelDown', 'Tools']) {
      try { input.registerKey(key); } catch (_) { /* Availability varies by model. */ }
    }
  }
  applyDisplay();
  setup('Looking for Fleet Hub.');
  discover();
}());
