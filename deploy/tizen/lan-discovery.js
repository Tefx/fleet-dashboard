(function () {
  'use strict';

  const MAX_BYTES = 64 * 1024;
  const PROBE_MS = 500;
  const CONCURRENCY = 24;
  const DEFAULT_PORT = 4790;

  function origin(value) {
    if (typeof value !== 'string') return null;
    try {
      const url = new URL(value.trim());
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
          url.pathname !== '/' || url.search || url.hash) return null;
      return url.origin;
    } catch (_) { return null; }
  }

  function ipv4Prefix(value) {
    if (typeof value !== 'string') return null;
    const parts = value.split('.');
    if (parts.length !== 4 || !parts.every(part => /^(0|[1-9][0-9]{0,2})$/.test(part) && Number(part) <= 255)) return null;
    const first = Number(parts[0]);
    if (first === 0 || first === 127 || first >= 224) return null;
    return parts.slice(0, 3).join('.');
  }

  function targets({ saved, seed, recent = [], ip, previousIp, prefixes = [], port = DEFAULT_PORT }) {
    const subnet = ipv4Prefix(ip) || ipv4Prefix(previousIp);
    const subnets = subnet ? [subnet] : (Array.isArray(prefixes) ? prefixes : [])
      .map(prefix => ipv4Prefix(`${prefix}.0`)).filter(Boolean);
    const scanPort = Number.isInteger(port) && port >= 1 && port <= 65535 ? port : DEFAULT_PORT;
    const hosts = new Set([saved, seed, ...recent.slice(0, 3)].map(origin).filter(Boolean));
    const suffix = scanPort === 80 ? '' : `:${scanPort}`;
    for (const prefix of new Set(subnets)) {
      for (let host = 1; host <= 254; host++) hosts.add(`http://${prefix}.${host}${suffix}`);
    }
    return Array.from(hosts);
  }

  async function boundedJSON(response) {
    const size = response.headers.get('content-length');
    if ((size !== null && Number(size) > MAX_BYTES) || !response.body) return null;
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let bytes = 0;
    let text = '';
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) return JSON.parse(text + decoder.decode());
        bytes += chunk.value.byteLength;
        if (bytes > MAX_BYTES) return null;
        text += decoder.decode(chunk.value, { stream: true });
      }
    } finally {
      reader.releaseLock();
    }
  }

  // Token is only accepted by the single-origin, user-initiated manual probe.
  async function probe(value, { signal, token } = {}) {
    const hub = origin(value);
    let reachable = false;
    const result = state => ({ origin: hub, state, reachable });
    if (!hub || signal?.aborted) return result('none');
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, PROBE_MS);
    try {
      const response = await fetch(`${hub}/health`, {
        signal: controller.signal, redirect: 'manual', credentials: 'omit', cache: 'no-store',
        referrerPolicy: 'no-referrer',
        ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
      });
      if (controller.signal.aborted) return result('none');
      reachable = true;
      if (response.redirected || response.type === 'opaqueredirect' ||
          (response.url && new URL(response.url).origin !== hub)) return result('none');
      if (response.status === 401 || response.headers.get('www-authenticate') !== null) return result('auth');
      if (response.status !== 200) return result('none');
      const body = await boundedJSON(response);
      return result(!controller.signal.aborted && body?.ok === true && body.app === 'fleet-hub' ? 'ready' : 'none');
    } catch (_) {
      return result('none');
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      abort(); // Stop any unread body, including over-limit or rejected responses.
    }
  }

  async function scan(values, { signal } = {}) {
    const hubs = Array.from(new Set(values.map(origin).filter(Boolean)));
    const candidates = [];
    let cursor = 0;
    async function worker() {
      while (!signal?.aborted && cursor < hubs.length) {
        const index = cursor++;
        const outcome = await probe(hubs[index], { signal });
        if (outcome.state !== 'none') candidates[index] = outcome;
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, hubs.length) }, worker));
    return signal?.aborted ? [] : candidates.filter(Boolean);
  }

  window.FleetLanDiscovery = Object.freeze({ origin, ipv4Prefix, targets, probe, scan });
}());
