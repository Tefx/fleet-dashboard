# Fleet Dashboard — Architecture Contract (Pre-Reviewed Baseline)

Status: Pre-reviewed architecture baseline (`pathway-auditor` + `uiux-auditor` closed; Phase 1 implementation pending).

---

## 1. Boundary Anchor & Scope Classification

### 1.1 Ownership Split
- **This repository (`fleet-dashboard`)**: Self-contained Node `>=20.11` package (`dependencies: {}`, exposing `"pi": { "extensions": ["./extensions/rex-status-bridge.ts"] }`) that owns the full producer-to-display observability stack:
  - **Producer (`extensions/rex-status-bridge.ts`)**: Bundled Pi extension emitting OSC 7501 `program_status` records (`pi/meta`, `pi/detail`, `pi/nunc`, `vectl/plan`, `<= 1800B` UTF-8 per record, with C7 credential/shell-arg redaction), directly sharing `src/core/{host-sys,persona}.mjs` so producer and consumer schemas evolve together with zero drift.
  - **Shared Core (`src/core/*`)**: Pure, ANSI-free and DOM-free domain substrate consumed by both the graphical web hub (`bin/fleet-hub.mjs`) and the planned Phase 2/3 terminal HUD client (`bin/fleet-tui.mjs`).
  - **Read-Only Hub & Web UI (`src/collectors/*`, `src/server/*`, `web/`, `Dockerfile`)**: Standalone HTTP/SSE server, zero-build ES2020 graphical web frontend, single `Dockerfile`, and deterministic `node --test` suite.
  - Never references external dotfiles or shares `/tmp` cache/lock files with legacy local HUDs during parallel transition.
- **Personal dotfiles (thin consumer only)**: Keeps only local keybinding/window-orchestration config (`init.lua`) and installs/references `fleet-dashboard` as a Pi package/CLI once ready. During Phase 1 parallel rollout, existing local Rex terminal HUDs continue running undisturbed.
- **Optional ecosystem integrations (zero hard dependencies)**:
  - `pi-larva`, `vectl`, `pi-nunc`, and `cito` MUST NEVER be hard runtime dependencies or imported directly. Each is probed optionally and degrades cleanly when absent (`persona` -> default engineer, `subagents` -> `[]`, `vectl/plan` -> omitted, `pi/nunc` -> omitted, `cito.lifecycle` -> `"unloaded"`).
  - Never render intrusive install nag banners on main/TV views; surface quiet availability flags in `GET /health` (`integrations: { larva, vectl, nunc, cito }`) and understated muted copy only when a user explicitly opens an empty optional tab (`Plan` / `Cito`).

### 1.2 Hard Non-Goals (Permanent)
1. **Read-only API boundary**: No focus-jump, keystroke, window-control, restart, or terminal-capture (`rex capture`) endpoints. Only `GET` and `HEAD` are accepted.
2. **No secondary `--privacy` mode**: Rely on upstream secret redaction; do not add a duplicate redaction flag or projection state machine. Fixed minimal schema projection applies uniformly.
3. **Zero interference with local terminal HUDs**: Existing local Rex terminal HUD sessions remain completely untouched and independent.

### 1.3 Phase 1 Deferred Scope (Not Built Now; Keep Clean Seams)
- Hub/host auto-discovery (Phase 1 uses explicit `--hosts` / `--config`).
- `docker-compose` / NAS-specific packaging (Phase 1 ships native CLI + single `Dockerfile`).
- Frontend bundler toolchain (Phase 1 ships zero-build ES2020 modules).
- Standalone `libghostty` wrapper (future optional `/api/stream` consumer).

---

## 2. Binding Contract (`MUST`)

### 2.1 Repository Layout
```text
fleet-dashboard/
├── package.json                 # "type": "module", engines.node >= 20.11.0, dependencies: {}, pi.extensions: ["./extensions/rex-status-bridge.ts"]
├── Dockerfile                   # Single multi-arch image (linux/arm64, linux/amd64), sqlite3, non-root
├── README.md
├── AGENTS.md
├── docs/ARCHITECTURE.md
├── extensions/
│   └── rex-status-bridge.ts     # Canonical Pi OSC 7501 producer (shares src/core/{host-sys,persona}.mjs; zero hard deps on larva/vectl/nunc/cito)
├── bin/
│   ├── fleet-hub.mjs            # CLI entry, config load, same-UID native version handover, graceful shutdown
│   └── fleet-tui.mjs            # Phase 2/3 planned: terminal HUD client sharing src/core/* (direct or --hub <url>)
├── src/
│   ├── core/
│   │   ├── normalize.mjs        # Composite panel_key = JSON.stringify([host_id, block_id]), effectivePanelState, deltaEvents
│   │   ├── persona.mjs          # Persona icon/archetype taxonomy and deterministic callsign assignment
│   │   ├── sprites.mjs          # 20x20 pixel-art matrices (6 archetypes x 5 states x 2 frames) + palette + ETag
│   │   ├── ring-buffer.mjs      # 60 slots x 15s = 15m monotonic HostHistoryRing with null gap semantics
│   │   └── cito-model.mjs       # Bare v1 mesh decoder, SID-first binding, bounded dual-rail layout & previews
│   ├── collectors/
│   │   ├── rex-collector.mjs    # --autostart=false single-flight collector, debounced events, 0-client idle sleep
│   │   ├── host-sys.mjs         # Pure in-memory monotonic host CPU/RAM/Load sampler (macOS + Linux /proc)
│   │   └── cito-collector.mjs   # Passive /health + WAL-copy SQLite reader + osc_only/disabled degradation
│   └── server/http-server.mjs   # GET/HEAD router, Host DNS-rebinding allowlist, static ETag table, SSE backpressure
├── web/
│   ├── index.html               # Supports ?mode=tv wallboard and default responsive interactive mode
│   ├── styles.css               # Gallery Dark matte tokens, 1080p TV grid, >=1024px / <1024px breakpoints
│   ├── app.mjs                  # EventSource sync, 35s heartbeat watchdog, textContent-only DOM updates
│   ├── focus-controller.mjs     # Single FocusState machine, D-pad & Tizen key 10009 handling, 10m idle dim
│   ├── canvas-widgets.mjs       # Offscreen 20x20 sprite cache (integer scale) + 15m CPU/RAM sparklines
│   └── cito-graph.mjs           # SVG cubic-Bezier dual-rail topology, layered strokes, stale freeze
├── deploy/                      # Phase 2 optional: tizen/ (.wgt wrapper) + systemd/ (cage kiosk)
└── test/                        # Zero-dependency node --test deterministic suite
```

### 2.2 CLI, Configuration & Native Handover
- Precedence: `CLI flags > --config JSON > defaults`.
- Flags:
  - `--bind <addr>` (default `127.0.0.1`; pass `0.0.0.0` or LAN IP for TV/container access)
  - `--port <port>` (default `4790`)
  - `--hosts <id>=<endpoint>,...` (default `local=local`; allows `local`, `unix:///...`, `https://<rex-host>`, or registered `rex hosts` labels; rejects bare `ssh://` URIs that could implicitly spawn a remote Rex server)
  - `--config <path>`
  - `--cito-db <auto|off|path>` (default `auto`), `--cito-port <port>`, `--cito-host <host_id>`
  - `--rex-bin <path>`
  - `--max-clients <1..64>` (default `16`)
  - `--allowed-hosts <csv>`, optional `--auth-token <secret>` (LAN/Tailnet defaults to no auth)
  - `--version` / `-v`
- `GET /health` exposes `{ ok: true, app: "fleet-hub", pid, version, collector_mode, bootstrapping, connected_clients, max_clients, hosts_reachable, hosts_total, rex_available, cito_lifecycle, cito_db_status }`.
- Native non-container `EADDRINUSE` handover probes `/health` on the matching address family; only when `app === "fleet-hub"`, `version !== currentVersion`, and `pid` belongs to the current UID does it send `SIGTERM` and wait up to `3s` to rebind. Inside containers (`/.dockerenv`) or on foreign services, fail closed immediately.

### 2.3 Read-Only HTTP/SSE Wire Contract & `FleetSnapshot`
- Accept only `GET` and `HEAD` (`405` otherwise). Same-origin serving (no wildcard CORS).
- Strict `Host` header allowlist (`localhost`, local interface IPs, `os.hostname()`, `<hostname>.local`, configured hostnames, `--allowed-hosts`; `421` otherwise).
- Static files served from a closed constant allowlist with content-hash `ETag`.
- Endpoints:
  1. `GET /health`: O(1) in-memory status (never wakes `idle_sleep`).
  2. `GET /api/sprites`: `{ v: 1, etag, width: 20, height: 20, palette, sprites }` with `If-None-Match` `304` and `Cache-Control: public, max-age=86400, must-revalidate`.
  3. `GET /api/snapshot`: Latest `FleetSnapshot` (`Cache-Control: no-store`); wakes `idle_sleep` single-flight up to `2500ms`, distinguishing cold start (`bootstrapping: true`) from expired cache (`stale: true`).
  4. `GET /api/stream`: SSE stream (`HEAD` checks admission without occupying a slot; `GET` reserves a slot before wake wait, `503` + `Retry-After: 5` when full). Initial `event: snapshot` (`id: <seq>`), subsequent idempotent full snapshots throttled `<= 1 Hz` (`<= 256 KB` serialized cap; shed non-focused idle `detail` and set `frame_truncated: true` if exceeded). `: heartbeat <mono_ms>` every `15s`. Backpressure (`write() === false`) coalesces intermediate frames until `drain`; destroy stalled clients after `15s`.
- Core invariants:
  - Injective cross-host key: `panel_key = JSON.stringify([host_id, block_id])`.
  - Stateless server-side `done` window (`age_sec < 300`; no shared mutable `unreadDoneIds` across viewers).
  - `HostHistoryRing`: `60 x 15s = 15m` monotonic slots accepting samples where `-5000ms <= (nowMs - sys.ts) <= 45000ms` and `sys.ts` advances. Sleep, offline, and `eco` periods MUST encode `null` gaps (never zero-fill or forward-fill).

### 2.4 Collectors & Cito Passive Degradation
- **Rex Collector**: Spawns `rex --autostart=false [-S <endpoint>] --timeout 4s do --json -e <COLLECT_LUA>` with `5000ms` hard kill and stripped `REX_SESSION`/`REX_WINDOW`/`REX_BLOCK`/`REX_SERVER`/`REX_CLIENT` env vars. Reuses `session.attach`'s returned `view` (no redundant `session.view` RPC) and surfaces explicit `program_status_ok`/`process_ok` flags so partial RPC timeouts preserve the prior snapshot + `stale: true` without false transitions. Enters `idle_sleep` after `30s` with `0` connected clients (terminating `rex events`, pausing polls, resetting local CPU delta baseline).
- **Cito Collector**: Decodes bare v1 `pi/meta.mesh` (already stripped of `"Cito · "` prefix by the bridge). Binds panels by exact non-truncated `sid === listener.session_id` first, falling back to `pid` only when `sid` is absent and `panel.host_id === citoHostId`. Uses `?immutable=1` when no `-wal` exists, or clones `db + db-wal` (never `-shm`) into `os.tmpdir()` with pre/post `(dev, ino, size, mtimeNs, ctimeNs)` verification and `LIMIT 200` bounds. When DB/`sqlite3` is absent (e.g., RPi), degrades cleanly to `db_status: "absent", source: "osc_only"` without false `degraded` alerts. On `stale` or `degraded`, frontend freezes packet animations and renders dashed edges + `STALE` badge.

### 2.5 Graphical UI/UX Contract (`?mode=tv` + Responsive Web)
- **Browser & ES2020 Baseline**: Phase 1 targets Samsung The Frame (2021+ Samsung Internet M85+), RPi Chromium Kiosk (`cage -- chromium --kiosk`), Safari, and desktop browsers; Phase 2 `.wgt` targets 2022+ Tizen 6.5+ (M85+). Strict ES2020 + progressive CSS (`height: 100vh; height: 100dvh;`); forbid `.at()`, `Object.hasOwn`, `structuredClone`, `toSorted`, `Intl.Segmenter`, `/v` regex, `:has()`, `color-mix()`, CSS nesting, `backdrop-filter: blur()`, and SVG `<feGaussianBlur>`. Use `textContent` / Canvas `fillText` exclusively (never `innerHTML`).
- **16:9 TV Wallboard (`?mode=tv`, 1920x1080 CSS reference)**:
  - Gallery Dark matte surfaces (`#0B0E14` canvas, `#131822` surface, `#1F2937` hairlines), 10-foot font floor (`Hero 28-32px`, `Card 22px`, `Body 18-20px`, `Badges/Axes >= 16px`).
  - Left 54%: Fixed `2 x 5` roster (max 10 cards/page) + D-pad pagination bar `[< Page k/N · +M more >]` + collapsed `[Idle K]` pill.
  - Right 46% Top 56%: Fixed-height Hero Spotlight (`120x120` 6x integer-scaled `<canvas>` pixel sprite, blocker callout, truncated intent/plan with explicit `+N omitted`, tool trail; scrollable inside Hero when `user_pinned`).
  - Right 46% Bottom 44%: Fixed geometry split between SVG Cito dual-rail topology (`<= 6` nodes/rail, `<= 12` cubic-Bezier edges, `<= 6` animated particles, `1-2` pinned unread/latest signal summary lines) and Top-3 Host 15m `<canvas>` Sparklines (CPU cyan / RAM violet, explicit `Warming up` / `eco` / `Stale` / `Offline` states).
- **Single Focus State Machine (`FocusState`)**:
  - `auto_carousel` (`12s` across active panels, auto-paging) -> `auto_preempt` (`blocked | error | unattended`, `10s` across urgent panels) -> `user_pinned` (triggered by D-pad, Enter, click, or on-screen `[Pause]` button; locks the visible `$S_{pre}$` spotlight key; background blockers show a non-stealing top amber banner; releases after `90s` idle unless paused; `Escape`/`Backspace`/Tizen `10009` returns to `auto_*` and yields to browser/app exit at root).
- **Burn-In & Safe Gallery Dim**: `180s` periodic `+-2px` integer `translate3d` shift inside safe padding. After `10m` continuous verified full-idle (`sseConnected && !bootstrapping && all hosts reachable & complete_inventory && working===0 && blocked===0 && cito.unread_count===0`), switch to `--gallery-dim` semantic palette tokens maintaining `>= 4.5:1` text contrast and `3px` focus ring (never root `opacity: 0.55`); wake `< 150ms` on input or activity.
- **Default Interactive Responsive Mode (`/`)**: Zero breakpoint holes — `>= 1024px` two-column desktop/tablet landscape (`46% / 54%` with `Inspect | Plan | Cito | Hosts` tabs); `< 1024px` single column (`744-1023px` 2-col cards, `< 744px` 1-col cards) + fixed bottom navigation (`>= 44x44px` touch targets, `safe-area-inset-bottom` clearance), preserving selection/tab/filter across resize.

---

## 3. Implementation Notes & Delivery Waves (`ADVISORY`)

- **Single-container RPi launch**: `Dockerfile` based on `node:22-bookworm-slim` (`sqlite3`, `ca-certificates`, non-root); mount host `rex` binary and read-only Rex config dirs with `--network host -e HOME=/tmp` so WAL staging writes to `os.tmpdir()`.
- **Canvas sharpness**: Bake 60 frames into offscreen `20x20` canvases at boot; draw with `imageSmoothingEnabled = false` at integer scale (`4x`/`6x`); cap Sparkline DPR at `2`.
- **SSE watchdog**: `35s` monotonic heartbeat watchdog + `visibilitychange` reconnect triggers immediate EventSource rebuild and full-snapshot resync.
- **Wave Plan**:
  - **Phase 1 · Wave 1**: Core modules (`normalize`, `persona`, `sprites`, `ring-buffer`, `cito-model`), canonical `extensions/rex-status-bridge.ts` (sharing `src/core/{host-sys,persona}.mjs` with zero hard deps on `larva`/`vectl`/`nunc`/`cito`, compatible with existing OSC 7501 `v: 1`), collectors (`rex`, `host-sys`, `cito`), HTTP/SSE server, and unit/integration tests.
  - **Phase 1 · Wave 2**: ES2020 `web/` graphical UI, `focus-controller` tests, ES2020/CSS static lint gate, `Dockerfile`, `README.md`, and live TV/mobile smoke tests.
  - **Phase 2/3 (Optional / Consolidation)**: `deploy/tizen/` thin `.wgt` wrapper, `deploy/systemd/fleet-kiosk.service`, and migrating the terminal HUD into `bin/fleet-tui.mjs` (direct collection or `--hub <url>`) so personal dotfiles only keep `init.lua` + package installation.
