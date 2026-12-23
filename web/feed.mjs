export function openSnapshotStream(query) {
  const params = new URLSearchParams(query);
  params.set('format', 'delta-v1');
  return new EventSource('/api/stream?' + params);
}

// Changed paths replace existing JSON values. Copy each ancestor at most once
// so a group of changes to one panel never mutates the previous observation.
export function applyDelta(base, delta) {
  if (!Number.isSafeInteger(base?.snapshot_rev) || delta?.base_rev !== base.snapshot_rev ||
      !Number.isSafeInteger(delta.snapshot_rev) || delta.snapshot_rev <= delta.base_rev ||
      !Array.isArray(delta.changes)) return null;
  let result = { ...base };
  const copies = new Set([result]);
  for (const change of delta.changes) {
    if (!Array.isArray(change) || change.length !== 2 || !Array.isArray(change[0])) return null;
    const [path, value] = change;
    if (!path.length) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
      result = { ...value };
      copies.add(result);
      continue;
    }
    let node = result;
    for (let i = 0; i < path.length; i++) {
      const key = path[i];
      if (Array.isArray(node)) {
        if (!Number.isSafeInteger(key) || key < 0 || key >= node.length) return null;
      } else if (typeof key !== 'string' || key === '__proto__' || key === 'constructor' ||
          key === 'prototype' || !Object.prototype.hasOwnProperty.call(node, key)) return null;
      if (i === path.length - 1) {
        node[key] = value;
      } else {
        let child = node[key];
        if (child === null || typeof child !== 'object') return null;
        if (!copies.has(child)) {
          child = Array.isArray(child) ? child.slice() : { ...child };
          copies.add(child);
          node[key] = child;
        }
        node = child;
      }
    }
  }
  result.snapshot_rev = delta.snapshot_rev;
  return result;
}

export function listenForSnapshots(source, validSnapshot, receive, restart) {
  // HTTP recovery can be newer or more complete than this SSE connection.
  // Only observations delivered on the connection can establish its baseline.
  let baseline;
  source.addEventListener('snapshot', (event) => {
    let next;
    try { next = JSON.parse(event.data); } catch { return; }
    if (!validSnapshot(next) || (next.snapshot_rev ?? -1) < (baseline?.snapshot_rev ?? -1)) return;
    baseline = next;
    receive(next);
  });
  source.addEventListener('delta', (event) => {
    let next;
    try { next = applyDelta(baseline, JSON.parse(event.data)); } catch { /* Request a fresh baseline below. */ }
    if (!next || !validSnapshot(next)) {
      restart();
      return;
    }
    baseline = next;
    receive(next);
  });
}

// Keep a last good observation while reconnecting. Use an authenticated
// full snapshot only to bootstrap or to recover sections shed by SSE.
export function createFeed({ query, validSnapshot, onUpdate, hidden = () => document.hidden }) {
  let feed,
    retry,
    snapshot = null,
    lost = false,
    paused = false,
    authRequired = false;
  const now = () => performance.now();
  const WATCHDOG_MS = 35000;
  function refresh() {
    onUpdate(snapshot, { connected: !!feed?.streamLive, paused, lost, authRequired });
  }
  function disconnect() {
    clearTimeout(retry);
    if (!feed) return;
    clearTimeout(feed.watchdog);
    clearTimeout(feed.recoveryTimer);
    feed.source.close();
    feed.fallback.abort();
    feed.recovery?.abort();
    feed = undefined;
  }

  function connect(retrying = false) {
    disconnect();
    // An automatic retry has no new evidence yet. Wait for the result
    // before telling an embedded TV to probe or search for another hub.
    if (retrying !== true) refresh();
    if (hidden() || paused || authRequired) return;
    const source = openSnapshotStream(query);
    const run = { source, fallback: new AbortController(), streamLive: false, revision: -1, nextRecovery: 0 };
    feed = run;
    function offline() {
      run.streamLive = false;
      lost = true;
      refresh();
    }
    function restart() {
      if (feed !== run) return;
      disconnect();
      offline();
      if (!paused && !authRequired && !hidden()) retry = setTimeout(() => connect(true), 5000);
    }
    function watchdog() {
      clearTimeout(run.watchdog);
      const deadline = now() + WATCHDOG_MS;
      const check = () => {
        const remaining = deadline - now();
        if (remaining <= 0) restart();
        else run.watchdog = setTimeout(check, Math.ceil(remaining));
      };
      run.watchdog = setTimeout(check, WATCHDOG_MS);
    }
    function commit(next) {
      run.revision = next.snapshot_rev ?? -1;
      snapshot = next;
      lost = false;
      refresh();
    }

    function recover() {
      if (
        feed !== run ||
        !run.streamLive ||
        run.recovery ||
        run.recoveryTimer ||
        run.revision < 0 ||
        run.attempted === run.revision ||
        !Array.isArray(snapshot?.omitted_sections) ||
        !snapshot.omitted_sections.length
      )
        return;
      const wait = run.nextRecovery - now();
      if (wait > 0) {
        run.recoveryTimer = setTimeout(() => {
          run.recoveryTimer = undefined;
          recover();
        }, Math.ceil(wait));
        return;
      }
      const revision = (run.attempted = run.revision);
      const abort = (run.recovery = new AbortController());
      run.nextRecovery = now() + 15000;
      const deadline = setTimeout(() => abort.abort(), 4000);
      fetch('/api/snapshot' + query, { signal: abort.signal })
        .then(async (response) => {
          if (!response.ok) return;
          const next = await response.json();
          if (
            feed === run &&
            run.streamLive &&
            validSnapshot(next) &&
            !next.frame_truncated &&
            !next.omitted_sections?.length &&
            next.snapshot_rev >= revision &&
            next.snapshot_rev >= run.revision
          )
            commit(next);
        })
        .catch(() => {
          /* The truncated frame remains explicitly incomplete. */
        })
        .finally(() => {
          clearTimeout(deadline);
          run.recovery = undefined;
          recover();
        });
    }

    // EventSource discards comment heartbeats. Only a valid observation
    // verifies liveness, independently of the fallback and recovery requests.
    watchdog();
    listenForSnapshots(source, validSnapshot, (next) => {
      if (feed !== run) return;
      run.streamLive = true;
      lost = false;
      run.fallback.abort();
      watchdog();
      // Skip duplicate publications and avoid replacing an already recovered
      // snapshot with a partial copy of the same observation.
      const duplicate = next.snapshot_rev === run.revision && (!snapshot?.frame_truncated || next.frame_truncated);
      if ((next.snapshot_rev ?? -1) < run.revision || duplicate) refresh();
      else commit(next);

      recover();
    }, restart);
    // Retire the whole attempt on SSE failure. A fallback may bootstrap the
    // shell only while its own attempt is still current.
    source.onerror = restart;
    fetch('/api/snapshot' + query, { signal: run.fallback.signal })
      .then(async (response) => {
        if (feed !== run || run.streamLive) return;
        if (response.status === 401 || response.status === 403) {
          disconnect();
          authRequired = true;
          lost = true;
          refresh();

          return;
        }
        if (!response.ok) {
          offline();
          return;
        }
        const next = await response.json();
        if (feed !== run || run.streamLive || !validSnapshot(next)) return;
        commit(next);
      })
      .catch(() => {
        if (feed === run && !run.streamLive) offline();
      });
  }

  return {
    connect: () => connect(),
    disconnect,
    pause(value) {
      paused = value;
      connect();
    },
    retry() {
      authRequired = false;
      paused = false;
      connect();
    },
  };
}
