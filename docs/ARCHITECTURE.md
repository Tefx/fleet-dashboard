# Fleet Dashboard — Architecture Contract (v0.5.0)

This document describes the v0.5.0 release contract. See `docs/DESIGN.md` for the detailed The Frame Passe-Partout visual and interaction specification.

---

## 1. Boundary Anchor & Scope Classification

### 1.1 Ownership Split
- **This repository (`fleet-dashboard`)**: Self-contained Node `>=20.11` package (`dependencies: {}`, exposing `"pi": { "extensions": ["./extensions/rex-status-bridge.ts"] }`) that owns the full producer-to-display observability stack:
  - **Producer (`extensions/rex-status-bridge.ts`)**: Bundled Pi extension emitting OSC 7501 `program_status` records (`pi/meta`, `pi/detail`, `pi/nunc`, `vectl/plan`, `<= 1800B` UTF-8 per record, with C7 credential/shell-arg redaction), directly sharing `src/core/{host-sys,persona}.mjs` so producer and consumer schemas evolve together with zero drift.
  - **Shared Core (`src/core/*`)**: Pure, ANSI-free and DOM-free domain substrate consumed by both the graphical web hub (`bin/fleet-hub.mjs`) and the planned Phase 2/3 terminal HUD client (`bin/fleet-tui.mjs`).
  - **Read-Only Hub & Web UI (`src/collectors/*`, `src/server/*`, `web/`, `Dockerfile`)**: Standalone HTTP/SSE server, zero-build ES2020 graphical web frontend, single `Dockerfile`, and deterministic `node --test` suite.
  - Never references external dotfiles or shares `/tmp` cache/lock files with legacy local HUDs during parallel transition.
- **npm distribution**: The manifest and README ship with `bin/`, `extensions/`, `src/`, and `web/`, for 23 files total. The optional `deploy/tizen/` wrapper, tests, architecture and design documents, the work plan, and the Dockerfile remain in the source checkout.
- **Personal dotfiles (thin consumer only)**: Keeps only local keybinding/window-orchestration config (`init.lua`) and installs or references `fleet-dashboard` as a Pi package or CLI. Existing local Rex terminal HUDs continue running independently.
- **Optional ecosystem integrations (zero hard dependencies)**:
  - `pi-larva`, `vectl`, `pi-nunc`, and `cito` MUST NEVER be hard runtime dependencies or imported directly. Each is probed optionally and degrades cleanly when absent (`persona` -> default engineer, `subagents` -> `[]`, `vectl/plan` -> omitted, `pi/nunc` -> omitted, `cito.lifecycle` -> `"unloaded"`).
  - Never render intrusive install nag banners on main/TV views; surface quiet availability flags in `GET /health` (`integrations: { larva, vectl, nunc, cito }`) and understated muted copy only when a user explicitly opens an empty optional tab (`Plan` / `Cito`).

### 1.2 Hard Non-Goals (Permanent)
1. **Read-only API boundary**: No focus-jump, keystroke, window-control, restart, or terminal-capture (`rex capture`) endpoints. Only `GET` and `HEAD` are accepted.
2. **No secondary `--privacy` mode**: Rely on upstream secret redaction; do not add a duplicate redaction flag or projection state machine. Fixed minimal schema projection applies uniformly.
3. **Zero interference with local terminal HUDs**: Existing local Rex terminal HUD sessions remain completely untouched and independent.

### 1.3 Deferred Scope
- Rex host auto-discovery (use explicit `--hosts` / `--config`). The Tizen shell's LAN scan finds dashboard hubs, not Rex hosts, and does not change collector configuration.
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
│   │   ├── sprites.mjs          # 20x20 pixel-art matrices (6 archetypes x 6 states x 2 frames) + palette + ETag
│   │   ├── ring-buffer.mjs      # 60 slots x 15s = 15m monotonic HostHistoryRing with null gap semantics
│   │   └── cito-model.mjs       # Bare v1 mesh decoder, SID-first binding, bounded dual-rail layout & previews
│   ├── collectors/
│   │   ├── rex-collector.mjs    # --autostart=false single-flight collector, debounced events, 0-client idle sleep
│   │   ├── host-sys.mjs         # Pure in-memory monotonic host CPU/RAM/Load sampler (macOS + Linux /proc)
│   │   └── cito-collector.mjs   # Passive /health + WAL-copy SQLite reader + osc_only/disabled degradation
│   └── server/http-server.mjs   # GET/HEAD router, Host DNS-rebinding allowlist, static ETag table, SSE backpressure
├── web/
│   ├── index.html               # Responsive interactive mode, ?mode=tv wallboard, ?theme=dark opt-in
│   ├── styles.css               # Daylight Cotton Paper and Gallery Obsidian palettes, responsive layout
│   ├── app.mjs                  # EventSource sync, 35s heartbeat watchdog, DOM rendering
│   ├── icons.mjs                # Monochrome SVG instrument icons built with createElementNS
│   ├── markdown-inline.mjs      # Inline Markdown rendered with DOM elements and text nodes
│   ├── focus-controller.mjs     # Single FocusState machine, D-pad & Tizen key 10009 handling, 10m idle dim
│   ├── canvas-widgets.mjs       # Offscreen 20x20 sprite cache (integer scale) + 15m CPU/RAM sparklines
│   └── cito-graph.mjs           # SVG cubic-Bezier dual-rail topology, layered strokes, stale freeze
├── deploy/tizen/                # Source-only standalone Samsung TV .wgt wrapper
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
- Accept only `GET` and `HEAD` (`405` otherwise). Same-origin serving; no wildcard CORS on `/api/snapshot` or `/api/stream`.
- `hostAllowlist` preserves loopback names and addresses, `os.hostname()`, `<hostname>.local`, configured HTTPS Rex hostnames, and explicit `--allowed-hosts` entries. For wildcard binds (`0.0.0.0` or `::`), it caches active IPs from `os.networkInterfaces()` for 5 seconds. The first check after expiry rebuilds the dynamic set: new interface IPs become valid, and departed IPs are evicted unless independently allowed. Non-wildcard binds keep static admission. Unknown `Host` values still receive `421` to defend against DNS rebinding.
- When bearer authentication is enabled, every `401` carries the RFC 7235 challenge `WWW-Authenticate: Bearer realm="fleet-hub"`, including on health, HTML, assets, and SSE.
- Static files served from a closed constant allowlist with content-hash `ETag`.
- Endpoints:
  1. `GET /health`: O(1) in-memory status (never wakes `idle_sleep`).
  2. `GET /api/sprites`: `{ v: 1, etag, width: 20, height: 20, palette, sprites }` with `If-None-Match` `304` and `Cache-Control: public, max-age=86400, must-revalidate`.
  3. `GET /api/snapshot`: Latest `FleetSnapshot` (`Cache-Control: no-store`); wakes `idle_sleep` single-flight up to `2500ms`, distinguishing cold start (`bootstrapping: true`) from expired cache (`stale: true`).
  4. `GET /api/stream`: SSE stream (`HEAD` checks admission without occupying a slot; `GET` reserves a slot before wake wait, `503` + `Retry-After: 5` when full). Sends an initial `event: snapshot`, then idempotent snapshot events throttled to at most `1 Hz`. The serialized snapshot payload is capped at `256 KiB`. `: heartbeat <mono_ms>` is sent every `15s`. Backpressure (`write() === false`) coalesces intermediate frames until `drain`; destroy stalled clients after `15s`.
- Snapshot revision and omissions: `snapshot_rev` identifies the hub snapshot revision, including changes originating in Cito rather than Rex. A size-limited frame sets `frame_truncated: true` and names the sections it dropped in `omitted_sections`. Consumers must distinguish omitted data from known-empty data; omitted inventory is not complete inventory.
- Core invariants:
  - Injective cross-host key: `panel_key = JSON.stringify([host_id, block_id])`.
  - Stateless server-side `done` window (`age_sec < 300`; no shared mutable `unreadDoneIds` across viewers).
  - `HostHistoryRing`: `60 x 15s = 15m` monotonic slots accepting samples where `-5000ms <= (nowMs - sys.ts) <= 45000ms` and `sys.ts` advances. Sleep, offline, and `eco` periods MUST encode `null` gaps (never zero-fill or forward-fill).

### 2.4 Collectors & Cito Passive Degradation
- **Rex Collector**: Spawns `rex --autostart=false [-S <endpoint>] --timeout 4s do --json -e <COLLECT_LUA>` with `5000ms` hard kill and stripped `REX_SESSION`/`REX_WINDOW`/`REX_BLOCK`/`REX_SERVER`/`REX_CLIENT` env vars. Reuses `session.attach`'s returned `view` (no redundant `session.view` RPC) and surfaces explicit `program_status_ok`/`process_ok` flags so partial RPC timeouts preserve the prior snapshot + `stale: true` without false transitions. Enters `idle_sleep` after `30s` with `0` connected clients (terminating `rex events`, pausing polls, resetting local CPU delta baseline).
- **Cito Collector**: Decodes bare v1 `pi/meta.mesh` (already stripped of `"Cito · "` prefix by the bridge). Binds panels by exact non-truncated `sid === listener.session_id` first, falling back to `pid` only when `sid` is absent and `panel.host_id === citoHostId`. Uses `?immutable=1` when no `-wal` exists, or clones `db + db-wal` (never `-shm`) into `os.tmpdir()` with pre/post `(dev, ino, size, mtimeNs, ctimeNs)` verification and `LIMIT 200` bounds. SQLite status (`db_status`) is `disabled` when reads are turned off or SQLite is unavailable, `ok` after a successful read, `stale` when a consistent read could not be obtained, and `degraded` when a read failed. Data provenance (`source`) is separate: `sqlite` for SQLite-backed data, `osc_only` for OSC fallback, or `disabled` when the database is explicitly disabled. Missing optional SQLite support does not generate a false degradation alert. On `stale` or `degraded`, the frontend freezes packet animations and renders dashed edges and a `STALE` badge.

### 2.5 Graphical UI/UX Contract (`?mode=tv` + Responsive Web)
- **Browser & ES2020 Baseline**: The browser targets Samsung The Frame (2021+ Samsung Internet M85+), Raspberry Pi Chromium kiosk (`cage -- chromium --kiosk`), Safari, and desktop browsers. The optional `.wgt` targets `tv-samsung` 6.5+. Strict ES2020 + progressive CSS (`height: 100vh; height: 100dvh;`); forbid `.at()`, `Object.hasOwn`, `structuredClone`, `toSorted`, `Intl.Segmenter`, `/v` regex, `:has()`, `color-mix()`, CSS nesting, `backdrop-filter: blur()`, and SVG `<feGaussianBlur>`. Write text with `textContent`, text nodes, or Canvas `fillText` (never `innerHTML`). Build SVG icons with `web/icons.mjs` and project inline Markdown into DOM nodes with `web/markdown-inline.mjs`. Full-width CJK punctuation (`：，。、；！？（）【】「」《》`) permits emphasis to open and close at those boundaries, including handling clipped delimiters without changing interior characters in identifiers, paths, or globs.
- **The Frame Passe-Partout**: Daylight Cotton Paper (`#F4F1EA`) is the default. Gallery Obsidian is opt-in with `?theme=dark`, independently of layout. Use two system font voices: `--font-sans` for editorial structure, controls, and prose; `--font-mono` with tabular numerals for telemetry and technical identifiers. Do not download fonts.
- **16:9 TV Wallboard (`?mode=tv`, 1920x1080 CSS reference)**:
  - Left Stage: Full-width single-column roster. Pack active rows first, then fill the remaining height with single-line idle rows. Keep integer-scaled sprites in active rows only and dock the 15-minute host sparklines below the roster.
  - Right Workbench: Combined Inspect and Plan for the focused panel, with vitals, blockers, task intent, live subagents, tool trail, and Fleet Pulse. The workbench owns vertical scrolling when pinned; it does not repeat the roster sprite.
  - Right-bottom Cito Mesh: Dual-rail SVG topology and pinned signal previews. In TV mode, hide the dock when there is neither Cito data nor a stale or degraded status to show. See `docs/DESIGN.md` for viewport budgets and the 10-foot typography floors.
- **Single Focus State Machine (`FocusState`)**:
  - `auto_carousel` (`12s` across active panels, auto-paging) -> `auto_preempt` (`blocked | error | unattended`, `10s` across urgent panels) -> `user_pinned` (locks the visible spotlight key; background blockers show a banner without stealing focus). Freeze the `90s` inactivity lease while paused or while Setup/Exit is open, and re-arm it when the overlay closes if playback is not paused.
- **10-foot TV remote navigation**: Waking or returning to Stage chooses the visible spotlight, then the first visible row, then the first Masthead recovery control. In **Stage**, Up/Down traverses rows and page edges; Right enters **Workbench**, and Up from the first row of the first page enters **Masthead**. Workbench Up/Down scrolls within its bounds, and Left returns to Stage. In Masthead, Left/Right moves among inline `[Group]`, `[Show]`, and `[Host]` cycle chips (`Host` at most `14ch`), and Enter cycles the focused chip. In `embed=tizen`, `[Setup]` opens Hub & Display Setup. Down returns to Stage. The interactive layout keeps its native selectors.
  - `MediaPlayPause` toggles Pause/Resume globally. `ChannelUp` goes to the previous page and `ChannelDown` goes to the next, without wrapping and with focus on the first row of the destination page.
  - `Back` (`Escape`, `Backspace`, or Tizen `10009`) unwinds in order: (1) close Setup/Exit and restore prior focus without changing Pause; (2) return from Workbench or Masthead to Stage; (3) release Stage pin/Pause and return to ambient; (4) at the embedded ambient root, show the shell's Stay / Exit to TV confirmation. The OS handles the separate physical Exit key.
- **Burn-In & Safe Gallery Dim**: `180s` periodic `+-2px` integer `translate3d` shift inside safe padding. After `10m` continuous verified full-idle (`sseConnected && !bootstrapping && all hosts reachable & complete_inventory && working===0 && blocked===0 && cito.unread_count===0`), switch to `--gallery-dim` semantic palette tokens maintaining `>= 4.5:1` text contrast and `3px` focus ring (never root `opacity: 0.55`); wake `< 150ms` on input or activity.
- **Default Interactive Responsive Mode (`/`)**: At `>= 1024px`, show Left Stage and Right Workbench side by side with `Inspect | Plan | Cito | Hosts` tabs. Below `1024px`, show full-width single-column views with fixed bottom navigation (`Stage | Inspect | Plan | Cito | Hosts`), `>= 44x44px` touch targets, and `safe-area-inset-bottom` clearance. Preserve selection, tab, and filters across resize.

### 2.6 Standalone Tizen Shell (`deploy/tizen/`)
- **Packaging and display:** The `tv-samsung` 6.5+ wrapper uses classic scripts and loads the hosted TV dashboard in an iframe. `build-wgt.sh` stages the app or builds a signed `.wgt` with a Tizen signing profile. The build generates a `512×512` PNG icon and a `1920×1080` PNG splash. See [the sideload guide](../deploy/tizen/README.md). The shell owns `webapis.appcommon.setScreenSaver`: Smart responds to the dashboard's dim state, Always On keeps the screen awake while the shell has authority, and System Default leaves control to the OS. Release the override on hide, exit, loss of authority, or hub swap; fall back to the system default if the API is unavailable.
- **Zero-typing LAN discovery:** A bounded IPv4 `/24` scan uses `webapis.network.getIp()` and credential-free, non-redirecting `GET /health` probes. A `200` JSON response with `ok: true` and `app: "fleet-hub"` is **Verified Ready Hub**; `401` is **Unverified / Auth Required**, not proof of identity; all other outcomes are **No Verified Hub**. Auto-connect only after the sweep settles with one verified ready hub and no other candidates. Never send saved bearer tokens on discovery probes, to redirect targets, or to a new address after a DHCP move. Authenticated hubs require explicit selection and re-authentication. On a lost-hub signal, check the current `/health` before scanning: reachable hub/SSE saturation is not address loss. Only switch automatically to a unique unauthenticated ready hub.
- **Shell–iframe bridge:** Mount with `?mode=tv&embed=tizen&mount=<id>&theme=light|dark`. The shell retains focus until it accepts `fleet:ready` from the current iframe window, exact hub origin, and matching `mountId`; reclaim focus if readiness does not arrive within 6 seconds. The shell sends `fleet:tizen-key` and `fleet:set-theme` to the exact hub origin. The embedded dashboard checks the parent window and mount ID and uses the same dispatcher for native and forwarded keys. The dashboard sends mount-tagged, non-secret `fleet:ready`, `fleet:root-back`, `fleet:open-hub-setup`, `fleet:power-state` (including `dim`), and `fleet:hub-lost`; the shell checks source, origin, and mount ID before acting. No bridge message carries a bearer token.
- **Theme persistence:** The shell stores Paper or Obsidian in `fleet.tizen.theme`, independent of hub IP. In standalone `?mode=tv`, press `T` to toggle Paper and Obsidian and save the preference in `fleet.tv.theme`; loading with an explicit `?theme=light|dark` override does not overwrite it.

---

## 3. Implementation Notes & Delivery Waves (`ADVISORY`)

- **Single-container RPi launch**: `Dockerfile` based on `node:22-bookworm-slim` (`sqlite3`, `ca-certificates`, non-root); mount host `rex` binary and read-only Rex config dirs with `--network host -e HOME=/tmp` so WAL staging writes to `os.tmpdir()`.
- **Canvas sharpness**: Bake 72 frames into offscreen `20x20` canvases at boot; draw with `imageSmoothingEnabled = false` at integer scale (`2x`, `3x`, or `6x`); cap sparkline DPR at `2`.
- **SSE watchdog**: `35s` monotonic heartbeat watchdog + `visibilitychange` reconnect triggers immediate EventSource rebuild and full-snapshot resync.
- **Wave Plan**:
  - **Phase 1 · Wave 1**: Core modules (`normalize`, `persona`, `sprites`, `ring-buffer`, `cito-model`), canonical `extensions/rex-status-bridge.ts` (sharing `src/core/{host-sys,persona}.mjs` with zero hard deps on `larva`/`vectl`/`nunc`/`cito`, compatible with existing OSC 7501 `v: 1`), collectors (`rex`, `host-sys`, `cito`), HTTP/SSE server, and unit/integration tests.
  - **Phase 1 · Wave 2**: ES2020 `web/` graphical UI, `focus-controller` tests, ES2020/CSS static lint gate, `Dockerfile`, `README.md`, and live TV/mobile smoke tests.
  - **Phase 2 · Parity Upgrade (`v3` + `v4`)**: Full telemetry, pixel-art sprite, Cito weighted-barycenter, and high-density UI/UX parity with the established terminal Fleet HUD (see Section 4).
  - **v0.5.0 · Samsung TV**: Source-only Tizen `.wgt` wrapper, hub discovery and DHCP recovery, and three-zone TV remote controls (Sections 2.3, 2.5, and 2.6).
  - **Deferred**: `deploy/systemd/fleet-kiosk.service` and migrating the terminal HUD into `bin/fleet-tui.mjs` (direct collection or `--hub <url>`) so personal dotfiles only keep `init.lua` + package installation.

---

## 4. Terminal HUD Visual & Telemetry Parity Baseline (Phases `v3` & `v4`)

Section 2.5 and `docs/DESIGN.md` supersede this baseline where the v0.5.0 layout or visual treatment differs.

To eliminate blank-page regression against the established terminal Fleet HUD, Phases `v3` and `v4` enforce a **Dual-Ledger Parity Baseline (`Port-Then-Trim`)** while preserving every Phase 1 read-only, zero-dependency, and ES2020/M85 constraint:

### 4.1 Explicit Deletion Ledger (Retained Non-Goals Only)
- Interactive terminal-mutation actions (`focus-jump`, `keystroke`, `rex capture`, pane split/zoom orchestration) remain permanently excluded from HTTP/SSE (`GET`/`HEAD` only).
- ANSI/Kitty escape rendering remains excluded from `src/core/*` and `src/collectors/*` (deferred to Phase 3 `bin/fleet-tui.mjs`).

### 4.2 Preserved Parity Baseline (`MUST` Port & Render)
1. **Rich 28-Color 20x20 Pixel-Art Sprites & Callsigns (`src/core/sprites.mjs`, `src/core/persona.mjs`)**:
   - Port the full 28-color outlined `20x20` pixel-art sprite matrices across all 6 archetypes (`commander`, `architect`, `forgemaster`, `crab`, `detective`, `engineer`) and **6 states x 2 frames = 72 frames** (`working`, `sub_wait` with animated radio waves, `idle` with sleep bubbles, `blocked` with alternating red/amber beacons, `done` with celebratory stars/medals, and `sleep` for stale/offline).
   - Port deterministic FNV-1a project-affinity `CALLSIGN_POOLS` (`Aurelius`, `Brunel`, `Vulcan`, `Ferrum`, `Holmes`, `Pythia`, `Prism`, `Atlas`, `Turing`, `Socrates`, `Nova`) and `assignAgentCallsigns` with stable Roman numeral suffixes (`I`, `II`, `III`) ordered by `(block_id, host_id, session_id)` plus compact role badges (`personaBadge`: icon, short role, archetype).
2. **Full `v: 1` Producer, Collector & Normalization Telemetry (`extensions/rex-status-bridge.mjs`, `src/core/*`, `src/collectors/*`)**:
   - **Producer (`extensions/rex-status-bridge.mjs`)**: Emit complete OSC 7501 `v: 1` telemetry matching existing terminal HUD producers (`<= 1800B` UTF-8 per record, C7 pre-clip redaction preserved):
     - `pi/meta`: `sid`, `blocked_kind`, `larva`, `persona`, `sub`, `rem`, `nunc`, `nunc_count`, `mesh`, `ctx`, `win`, `cache`, `cost`, `model`, `provider`, `think`, `branch`, `tool`, `last`, and rich `sys` (`cpu_pct`, `mem_pct`, `mem_used_bytes`, `mem_total_bytes`, `load1`, `cores`, `swap_gb`, `pressure`, `ts`).
     - `pi/detail`: `intent`, `in_flight` (`id, name, summary, started_at`), `tools` (`name, summary, ms, err` via semantic `summarizeToolCall`), `subagents` (`id, persona, status, active_tool, thinking, age_s` probed passively from global supervisor symbol with tool-receipt fallback), `git` (`dirty, ins, del, wt` sampled non-blockingly with `10s` cooldown via `git --no-optional-locks`), `usage` (`turns, ctx_tok, win_tok, in_tok, out_tok, cache_tok`), and `cito_tx`.
     - `vectl/plan`: `project, done_phases, total_phases, done_steps, total_steps, rem_done_steps, rem_claimed_steps, rem_total_steps, more_phases, pipeline, active: { id, name, status, done, claimed, total, steps: [{ id, name, status, agent, locked, depends_on }], omitted_steps }, last_phase`.
   - **Collectors & Normalization (`src/collectors/{host-sys,rex-collector,cito-collector}.mjs`, `src/core/{host-sys,normalize,cito-model}.mjs`)**:
     - Surface `load1`, `cores`, `swap_gb`, and `pressure` (`normal | warn | critical`) in `host-sys` and `classifyHostLoad` (`offline | overloaded | elevated | stale | unavailable | eco | nominal`).
     - Extract `cwd`, `repo_name` (from `cwd` basename or `window_label`), `window_index`, and same-window `companions` (`vectl-top`, `shell`) in `rex-collector.mjs`.
     - Derive `display_state` (`blocked | error | unattended | working | sub_wait | rem_wait | done | idle`) alongside `effective_state`, assign deterministic `callsign` across the fleet, and enrich `deltaEvents` (`Fleet Pulse`) with human-readable transitions (`joined`, `started working`, `blocked`, `finished`, `+K Vectl step`, `spawned N subagents`, `error`).
     - Port weighted-barycenter dual-rail ordering, per-panel `panel_bindings` (`hub, listener_id, public_id, unread_count`), per-edge `unread / unread_count / bidirectional / recent`, and up to `30` recent signal envelopes (`from, to, from_label, to_label, ts, unread, acknowledged, text`) in `cito-model.mjs` + `cito-collector.mjs`.
3. **High-Density At-a-Glance Web & TV UI/UX (`web/*`, ES2020 & M85 Safe)**:
   - **Top Global Fleet Bar**: Persistent tabular-nums fleet counters (`Blocked`, `Working`, `Sub-Wait`, `Done`, `Idle`, `Subagents`, `Reminders`, `Cito Unread`), grouping selector (`Urgency | Session | Host | Persona`), status filter, and clickable host quick-filter chips.
   - **At-a-Glance Agent Roster Cards**:
     - Left `3px` state-accent border + subtle urgent surface tint; embedded integer-scaled `<canvas>` pixel-art sprite (`40x40` 2x on `/`, `60x60` 3x on `?mode=tv`) animating `working` / `sub_wait` / `blocked` / `done` / `idle` poses right inside each active card.
     - Row 1: `[#idx] repo(:branch)` + `personaIcon shortRole · Callsign` + `host · session` pill.
     - Row 2: State pill with elapsed age (`Work 2m`, `Sub 45s`, `Done 1m`) + graphical segmented progress bar (`[done | claimed | remaining] done/total` for plans, or color-graded `CTX [fill] pct%` meter otherwise) + inline micro-badges (`sub`, `rem`, Cito `unread`, `$cost`, low-cache `<25%` warning).
     - Row 3: Curated live activity headline (`curateHeadline`: active tool summary, subagent wait status, blocker reason, or latest assistant headline).
     - **TV roster**: Height-based paging uses a single column; active rows render first and compact idle rows fill the remaining space.
   - **Structured Spotlight & Workbench (`Inspect` & `Plan`)**:
     - Hero header (`repo:branch`, `personaIcon Callsign · persona`, `model • think`, `host · session#win`, companion badges) + compact 4-cell vitals strip (`CTX tok/win %`, `Turns & In/Cache%/Out`, `Cost`, `Git ±files +ins/-del · wt · cwd`).
     - Dedicated sections for Blocker callout, Task Intent, Live Subagents table (`persona · short_id · tool/thinking · age`), Cito bindings, and Recent Tool Trail with elapsed/completed durations (`12.4s`, `85ms`) and semantic summaries.
     - `Plan` view renders project header, segmented phase bars, active phase **step-by-step DAG rows** (status icon, compact step ID, specialist badge, step name, `depends_on`, and interactive `[Show/Hide locked]` toggle), Nunc memory slots, and the **`Fleet Pulse` live transition timeline**.
   - **Numeric + Sparkline Host Dock (`Hosts · 15m`)**: Each host card displays load-level badge (`OVER` / `BUSY` / `OK` / `eco` / `STALE` / `OFFLINE`), per-host agent counts (`Blocked / Working / Idle`), and live numeric readout (`CPU% · RAM% (used/total GB) · Load1 · Swap · Pressure`) directly above the 15m dual-line CPU/RAM sparkline.
   - **Weighted-Barycenter Cito Graph & Signal Feed (`Cito`)**: SVG dual-rail graph orders nodes by weighted barycenter to minimize crossings, styles edges by `unread` (violet + count badge) / `recent` (cyan + animated packets) / `quiet` (slate), highlights routes bound to the focused/selected panel, and renders a scrollable recent signal envelope list (`<= 30` in `/` `Cito` tab; pinned top `2` in `?mode=tv`).

