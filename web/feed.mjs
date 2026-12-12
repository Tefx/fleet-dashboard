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
    const source = new EventSource('/api/stream' + query);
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
      run.nextRecovery = now() + 1000;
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
    source.addEventListener('snapshot', (event) => {
      if (feed !== run) return;
      let next;
      try {
        next = JSON.parse(event.data);
      } catch {
        return;
      }
      if (!validSnapshot(next) || (next.snapshot_rev ?? -1) < run.revision) return;
      run.streamLive = true;
      lost = false;
      run.fallback.abort();
      watchdog();
      // Skip duplicate publications and avoid replacing an already recovered
      // snapshot with a partial copy of the same observation.
      if (
        next.snapshot_rev !== undefined &&
        next.snapshot_rev === run.revision &&
        (!snapshot?.frame_truncated || next.frame_truncated)
      )
        refresh();
      else commit(next);

      recover();
    });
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
