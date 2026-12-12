# Fleet Dashboard — Architecture Contract

This document covers the live dashboard, wallboard, terminal and classic interface. The [classic design specification](DESIGN.md) applies to `/classic.html`.

---

## 1. Boundary Anchor & Scope Classification

### 1.1 Ownership Split
- **This repository (`fleet-dashboard`)**: Self-contained Node `>=20.11.0` package (`dependencies: {}`, exposing `"pi": { "extensions": ["./extensions/rex-status-bridge.ts"] }`) that owns the full producer-to-display observability stack:
  - **Producer (`extensions/rex-status-bridge.ts`)**: Bundled Pi extension emitting OSC 7501 `program_status` records (`pi/meta`, `pi/detail`, `pi/nunc`, `vectl/plan`, `<= 1800B` UTF-8 per record, with C7 credential/shell-arg redaction), directly sharing `src/core/{host-sys,persona}.mjs` so producer and consumer schemas evolve together with zero drift.
  - **Shared Core (`src/core/*`)**: Pure, ANSI-free and DOM-free domain substrate consumed by both the graphical web hub (`bin/fleet-hub.mjs`) and the terminal cockpit (`bin/fleet-tui.mjs`).
  - **Read-Only Hub & Web UI (`src/collectors/*`, `src/server/*`, `web/`, `Dockerfile`)**: Standalone HTTP/SSE server, zero-build ES2020 graphical web frontend, single `Dockerfile`, and deterministic `node --test` suite.
  - **Terminal cockpit (`bin/fleet-tui.mjs`, `src/tui/*`)**: Single-process direct collector client, pure VT input and ANSI rendering, and an opt-in Rex actuation adapter called only by terminal input. Neither the hub nor the web app imports it.
- **npm distribution**: The manifest and README ship with `bin/`, `extensions/`, `src/`, and `web/`. The optional `deploy/tizen/` wrapper, tests, architecture and design documents, the work plan, and the Dockerfile remain in the source checkout.
- **Existing local Rex HUDs** run independently and do not share the dashboard's cache or lock files.
- **Optional ecosystem integrations (zero hard dependencies)**:
  - `pi-larva`, `vectl`, `pi-nunc`, and `cito` MUST NEVER be hard runtime dependencies or imported directly. Each is probed optionally and degrades cleanly when absent (`persona` -> default engineer, `subagents` -> `[]`, `vectl/plan` -> omitted, `pi/nunc` -> omitted, `cito.lifecycle` -> `"unloaded"`).
  - Never render intrusive install nag banners on main/TV views; surface quiet availability flags in `GET /health` (`integrations: { larva, vectl, nunc, cito }`) and understated muted copy only when a user explicitly opens an empty optional tab (`Plan` / `Cito`).

### 1.2 Hard Non-Goals (Permanent)
1. **Read-only API boundary**: No focus-jump, keystroke, window-control, restart, or terminal-capture (`rex capture`) endpoints. Only `GET` and `HEAD` are accepted.
2. **No secondary `--privacy` mode**: Rely on upstream secret redaction; do not add a duplicate redaction flag or projection state machine. Fixed minimal schema projection applies uniformly.
3. **No shared HUD state**: The cockpit does not share files or lock state with other HUDs. Explicit terminal actions can minimize the viewer's floating HUD via Rex; observation alone does not change it.

### 1.3 Deferred Scope
- Hub-side Rex host auto-discovery (use explicit `--hosts` / `--config`). The Tizen shell's LAN scan finds dashboard hubs, not Rex hosts, and does not change collector configuration. The terminal cockpit can enumerate registered Rex labels with `--hosts auto`; it does not scan the network.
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
│   ├── rex-status-bridge.mjs    # Runtime Pi OSC 7501 producer (shares src/core/{c7-redact,host-sys,persona}.mjs; zero hard deps)
│   └── rex-status-bridge.ts     # TypeScript entrypoint re-exporting rex-status-bridge.mjs
├── bin/
│   ├── fleet-hub.mjs            # CLI entry, config load, same-UID native version handover, graceful shutdown
│   └── fleet-tui.mjs            # Direct collector client, TTY lifecycle, one-shot snapshot
├── src/
│   ├── core/
│   │   ├── c7-redact.mjs        # C7 credential, header, option, and URL-userinfo redaction shared with the bridge
│   │   ├── normalize.mjs        # Composite panel_key = JSON.stringify([host_id, block_id]), effectivePanelState, display_summary, deltaEvents
│   │   ├── plan-history.mjs     # Observed phase transitions, project-scoped progress and open phase order
│   │   ├── persona.mjs          # Shared role classification, archetypes, and deterministic callsigns
│   │   ├── sprites.mjs          # Agent, human, and companion frames + palette + ETag
│   │   ├── ring-buffer.mjs      # 60 slots x 15s = 15m monotonic HostHistoryRing with null gap semantics
│   │   └── cito-model.mjs       # Bare v1 mesh decoder, SID-first binding, canonical { actors, routes, signals, topology_counts }, nullable unread_count
│   ├── collectors/
│   │   ├── rex-collector.mjs    # --autostart=false single-flight collector, debounced events, 0-client idle sleep
│   │   ├── host-sys.mjs         # Pure in-memory monotonic host CPU/RAM/Load sampler (macOS + Linux /proc)
│   │   └── cito-collector.mjs   # Passive health, read-only SQLite, optional identity directory, OSC fallback
│   ├── tui/                    # Client-only layout/input, TrueColor half-block renderer, and Rex actuation
│   └── server/http-server.mjs   # GET/HEAD router, Host DNS-rebinding allowlist, static ETag table, SSE backpressure
├── web/
│   ├── index.html               # Dashboard, ?mode=tv wallboard and ?view=crew guide
│   ├── fleet.mjs                # Presentation selection, shared observation clock and authenticated imports
│   ├── feed.mjs                 # SSE, fallback snapshot, revision-aware recovery and pause
│   ├── model.mjs                # Sparse snapshot projection, session identity and preferred project
│   ├── dashboard.mjs            # Responsive navigation, grouping, selection and inspector
│   ├── overview.mjs             # Unified roster, activity, Cito and host previews, styled by overview.css
│   ├── board.mjs                # Vectl ownership, observer matching and phase summaries for browser and TV
│   ├── ui.mjs                   # DOM primitives, controls and icons
│   ├── plan-view.mjs            # Vectl project selector, phase progress and dependency details
│   ├── insights.mjs             # Cito filters and signal previews, Hosts and Pulse
│   ├── network.mjs              # Cito actors and directional routes, styled by network.css
│   ├── wall.mjs                 # Wallboard and Tizen remote controls
│   ├── personas.mjs             # Role portraits and session variants
│   ├── guide.mjs                # Persona guide and recognition test
│   ├── fleet.css                # Responsive dashboard styles with wall, personas and guide styles alongside
│   ├── classic.html             # Classic interface with styles.css, app.mjs and roster.mjs
│   ├── workbench.mjs            # Inspect, Plan DAG, Nunc memory, and Fleet Pulse Workbench renderer
│   ├── icons.mjs                # Monochrome SVG instrument icons built with createElementNS
│   ├── markdown-inline.mjs      # Single-pass inline Markdown projection to safe DOM nodes
│   ├── focus-controller.mjs     # Single FocusState machine, urgent preemption, 3m quiet / 10m dim
│   ├── canvas-widgets.mjs       # Integer-scaled sprites, host racks, sparklines, and Fleet Pulse seismograph
│   ├── cito-graph.mjs           # Deterministic actor slots, parametric Bézier routes, route list & signal ledger
│   ├── apple-touch-icon.png     # Touch home-screen icon
│   ├── app-icon-*.png           # Web launcher icons
│   └── favicon.png, favicon.ico # Browser icons
├── deploy/tizen/                # Source-only standalone Samsung TV .wgt wrapper
└── test/                        # Zero-dependency node --test deterministic suite (optional sqlite3, xmllint, zip, unzip gating)
```

### 2.2 CLI, Configuration & Native Handover
- Precedence: `CLI flags > --config JSON > defaults`.
- Flags:
  - `--bind <addr>` (default `127.0.0.1`; pass `0.0.0.0` or LAN IP for TV/container access)
  - `--port <port>` (default `4790`)
  - `--hosts <id>=<endpoint>,...` (default `local=local`; allows `local`, `unix:///...`, `https://<rex-host>`, or registered `rex hosts` labels; rejects bare `ssh://` URIs that could implicitly spawn a remote Rex server)
  - `--config <path>`
  - `--cito-db <auto|off|path>` (default `auto`), `--cito-port <port>`, `--cito-host <host_id>`, `--cito-hub <name>`
  - `--rex-bin <path>`
  - `--max-clients <1..64>` (default `16`)
  - `--allowed-hosts <csv>`, optional `--auth-token <secret>` (LAN/Tailnet defaults to no auth)
  - `--version` / `-v`
- `GET /health` exposes `{ ok: true, app: "fleet-hub", pid, version, collector_mode, bootstrapping, connected_clients, max_clients, hosts_reachable, hosts_total, rex_available, cito_lifecycle, cito_db_status }`.
- Native `EADDRINUSE` handover is Ruby-free. On macOS it uses `ps` for same-UID Node process identity and its command, and `lsof` for socket ownership and, for a relative entrypoint, the process working directory. Linux uses `ps` for UID and `/proc` for process and socket evidence. The resolved `bin/fleet-hub.mjs` must match the real CLI entry in that installation's `package.json`. On the contested address family, `/health` must report `ok: true`, `app: "fleet-hub"`, the verified PID, and a nonempty version different from the current one. For an authenticated probe, verify the owner of the actual connection before sending the token. Send `SIGTERM` only after verification and retry the bind within the same 3-second budget. Containers (`/.dockerenv`), same-version listeners, and unverified listeners are not handed over.

### 2.3 Read-Only HTTP/SSE Wire Contract & `FleetSnapshot`
- Accept only `GET` and `HEAD` (`405` otherwise). Same-origin serving; no wildcard CORS on `/api/snapshot` or `/api/stream`.
- `hostAllowlist` preserves loopback names and addresses, `os.hostname()`, `<hostname>.local`, configured HTTPS Rex hostnames, and explicit `--allowed-hosts` entries. For wildcard binds (`0.0.0.0` or `::`), it caches active IPs from `os.networkInterfaces()` for 5 seconds. The first check after expiry rebuilds the dynamic set: new interface IPs become valid, and departed IPs are evicted unless independently allowed. Non-wildcard binds keep static admission. Unknown `Host` values still receive `421` to defend against DNS rebinding.
- When bearer authentication is enabled, every `401` carries the RFC 7235 challenge `WWW-Authenticate: Bearer realm="fleet-hub"`, including on health, HTML, assets, and SSE.
- Static files served from a closed constant allowlist with content-hash `ETag`.
- Endpoints:
  1. `GET /health`: O(1) in-memory status (never wakes `idle_sleep`).
  2. `GET /api/sprites`: Retains `{ v: 1, etag, width: 20, height: 20, palette, sprites }` and adds `human` (two `20×20` frames) and `companions: { width: 8, height: 8, sprites }` (two `8×8` frames for each of six archetypes). The SHA-256 `etag` hashes the serialized content, including both additions. The quoted HTTP `ETag` supports `If-None-Match` (`304`); caching remains `public, max-age=86400, must-revalidate`.
  3. `GET /api/snapshot`: Latest `FleetSnapshot` (`Cache-Control: no-store`); wakes `idle_sleep` single-flight up to `2500ms`, distinguishing cold start (`bootstrapping: true`) from expired cache (`stale: true`).
  4. `GET /api/stream`: SSE stream (`HEAD` checks admission without occupying a slot; `GET` reserves a slot before wake wait, `503` + `Retry-After: 5` when full). Sends an initial `event: snapshot`, then idempotent snapshot events throttled to at most `1 Hz`. The serialized snapshot payload is capped at `256 KiB`. `: heartbeat <mono_ms>` is sent every `15s`. Backpressure (`write() === false`) coalesces intermediate frames until `drain`; destroy stalled clients after `15s`.
  5. `GET /api/persona.mjs`: Serves the shared `src/core/persona.mjs` as a same-origin static module. `personaRoleClass` is the sole role-class authority (`orchestrator`, `advisor`, `engineer`), shared by normalization and the browser rather than a separate `isOrchestrator` predicate. For example, `commander` is an orchestrator, while `vectl-planner` is an advisor.
  6. `GET /api/plan-history.mjs` serves the same pure module used by the hub and terminal for project identity, phase history, pipeline order and progress events.
- **Observed Vectl history.** The hub applies `createPlanHistory().project(frame)` on Rex updates before SSE throttling. It adds optional `plan.recent_phases` records (`id`, `name`, `done`, `total`, `ts`) to snapshots. Each project keeps up to 64 phase entries for 15 minutes in memory. The project key combines host, working directory and plan project, falling back to panel key and project when necessary. A reconnecting client can inherit prior observations from the hub. The direct terminal has its own history.
  - Completion requires a transition from a reported open status to `done` on a continuing panel and session with advancing snapshot time. The recorded `ts` is the observation time in milliseconds. A completed phase on the first frame, a missing row or a stale panel cannot establish a transition. Multiple reporters of the same phase share one entry. A reported reopening clears it. Collector sleep, bootstrapping and omitted inventory break the comparison baseline.
  - `phaseHorizon` preserves pipeline order. Only an entry following the active phase in that pipeline qualifies as upcoming. Other open entries stay separate. `more_phases` counts missing open phases, `active.omitted_steps` counts missing unfinished steps and `omitted` covers missing phase history. The `+N` indicator sums observed `vectl_progress` events within the selected window. The event ring is bounded and does not identify completed step IDs.
- Snapshot revision and omissions: `snapshot_rev` identifies the hub snapshot revision, including changes originating in Cito rather than Rex. A size-limited frame sets `frame_truncated: true` and names the sections it dropped in `omitted_sections`. Consumers must distinguish omitted data from known-empty data; omitted inventory is not complete inventory. If a Cito observation supplies a finite `cito.now_ms`, SSE frame shedding preserves it along with lifecycle, provenance, and unread count. The field can be absent before the first observation or on the hub's degraded fallback after an observation rejects.
- Core invariants:
  - Injective cross-host key: `panel_key = JSON.stringify([host_id, block_id])`.
  - Stateless server-side `done` window (`age_sec < 300`; no shared mutable `unreadDoneIds` across viewers).
  - `display_summary` partitions panels across 8 disjoint `display_state` buckets (`blocked`, `error`, `unattended`, `working`, `sub_wait`, `rem_wait`, `done`, `idle`) summing to `total_panels`, while `summary` retains legacy compatibility counters.
  - `deltaEvents` emits structured `{ kind, panel_key, ts, from, to, actor, action, reason, text }` records, comparing visible state by `panel_key` and computing plan and subagent deltas only across matching Rex `session_id` values on that panel. `planProgress` deduplicates sibling views by host, unchanged working directory, and project, comparing the maximum counter at each endpoint. It prefers the lifetime completed-step counter; legacy remaining-step counters are used only within a comparable phase/total scope and are not added to lifetime progress.
  - `HostHistoryRing`: `60 x 15s = 15m` monotonic slots accepting samples where `-5000ms <= (nowMs - sys.ts) <= 45000ms` and `sys.ts` advances. Sleep, offline, and `eco` periods MUST encode `null` gaps (never zero-fill or forward-fill).

### 2.4 Collectors & Cito Passive Degradation
- **Rex Collector**: Spawns `rex --autostart=false [-S <endpoint>] --timeout 4s do --json -e <COLLECT_LUA>` with `5000ms` hard kill and stripped `REX_SESSION`/`REX_WINDOW`/`REX_BLOCK`/`REX_SERVER`/`REX_CLIENT` env vars. Reuses `session.attach`'s returned `view` (no redundant `session.view` RPC) and surfaces explicit `program_status_ok`/`process_ok` flags so partial RPC timeouts preserve the prior snapshot + `stale: true` without false transitions. Enters `idle_sleep` after `30s` with `0` connected clients (terminating `rex events`, pausing polls, resetting local CPU delta baseline).
  - **Remote telemetry**: Only non-stale producers can contribute. Rank valid samples by smallest admitted age, using the closer eligible clock for each sample: age must be in `[-5s, 45s]` against the hub's epoch-shaped monotonic clock or `[-15s, 45s]` against its wall clock. Wall-clock samples are projected onto the monotonic timeline. Re-observing the same producer and raw timestamp retains its prior projection rather than manufacturing a new sample.
- **Plan validation**: Rex's `validPlan` accepts optional `last_phase` metadata such as `{ id, name }`. When present and non-null it must pass the phase-object validator (optional string `id`/`name`/`status` and finite numeric counters). Older v1 records can omit it.
- **Cito Collector**: Decodes bare v1 `pi/meta.mesh` (the bridge strips the `"Cito · "` prefix). Binds panels by exact non-truncated `sid === listener.session_id`; PID fallback requires no SID, a non-stale panel, and `panel.host_id === citoHostId`. Reads SQLite with `?immutable=1` when no `-wal` exists; otherwise clones `db + db-wal` (never `-shm`) into `os.tmpdir()`. Both paths use `(dev, ino, size, mtimeNs, ctimeNs)` consistency checks and bounded result sets (`LIMIT 200`).
  - **Legacy SQLite schemas**: The collector supports the 2×2 matrix of sent-idempotency table present/absent × harness columns present/absent. It probes `local_sent_idempotency`, `local_listeners.harness`, and `local_signals.from_harness` separately, so partially upgraded schemas also work. An absent table yields no sent receipts; absent columns project `NULL` without blocking the base query.
  - **Optional identity directory**: `--cito-hub`, `citoHub` in JSON or `FLEET_CITO_HUB` opts into one named hub. The collector accepts both `listeners` and legacy `peers`, strips matching hub qualifiers on OSC destinations and keeps conflicting listener identities separate. Only after a successful local daemon health check, the single-flight collector can call `cito find --json --hub <name> --limit 50` without a shell, with a 20-second monotonic cadence limit, a 2-second timeout, and a 256 KiB output cap. Only matching-hub `session_id` ↔ `listener_id`/`public_id` identity evidence is used. It can fill missing local identity fields or resolve remote Rex panels with signal or OSC evidence; it never supplies unread counts, previews, or departure evidence. Missing CLI, failed lookups, and an unconfigured hub do not prevent SQLite or OSC collection.
  - **Stateless canonical model**: `cito-model` emits `{ lifecycle, db_status, source, unread_count, now_ms?, panel_bindings, actors, routes, signals, topology_counts }`. `unread_count` is `null` when unknown, not `0`. The collector also reports `citoAvailable` as a separate availability indicator on the wire. Actors carry `kind: 'human' | 'agent' | 'peer'`, `panel_key` (null when unbound), and hub scope when known. Routes reference canonical actor IDs, as do the `fromActor` and `toActor` signal fields. `topology_counts` distinguishes standby actors (zero degree before admission, excluding `@Human`) and omitted active routes. The projection includes routes for visible signal envelopes even when the ranked topology has reached its admission budget. The browser does not rebuild topology from the ledger.
  - **Receipt identity**: The producer and collector share qualified receipt normalization. `work:sig_0abc` becomes `sig_0abc` in hub `work`; the matching SQLite delivery and OSC report use the same opaque snapshot ID, `JSON.stringify(['work', 'sig_0abc'])`. An observed SQLite delivery takes precedence over its OSC hint. Distinct IDs or hub scopes remain distinct; an unqualified receipt without evidence of hub scope keeps a panel-scoped ID. The projection recomputes from current evidence, without persisted correlation history.
  - **Status and provenance**: The collector is the sole owner of the last good SQLite result and its original acquisition time. SQLite remains authoritative for local unread counts and previews; the hub reprojects the observation against current Rex panels without a second last-good cache. An inconsistent read reports `stale`; a read error reports `degraded` unless a retained result is reused, in which case it reports `stale`. A successful read replaces the result (`ok`); disabled or unavailable reads clear it (`disabled`). `source` is separate: `sqlite` for SQLite-backed data, `osc_only` for OSC fallback with topology, or `disabled` with neither. Missing optional SQLite support does not generate a degradation alert. The dashboard marks stale or degraded Cito data as uncertain. The classic view also freezes packet animation and displays `STALE`.

### 2.5 Dashboard, wallboard and terminal
- **Browser & ES2020 Baseline**: The browser targets Samsung The Frame (2021+ Samsung Internet M85+), Raspberry Pi Chromium kiosk (`cage -- chromium --kiosk`), Safari, and desktop browsers. The optional `.wgt` targets `tv-samsung` 6.5+. Strict ES2020 + progressive CSS (`height: 100vh; height: 100dvh;`); forbid `.at()`, `Object.hasOwn`, `structuredClone`, `toSorted`, `Intl.Segmenter`, `/v` regex, `:has()`, `color-mix()`, CSS nesting, `backdrop-filter: blur()`, and SVG `<feGaussianBlur>`. Write text with `textContent`, text nodes, or Canvas `fillText` (never `innerHTML`). Build SVG icons with `web/ui.mjs` or the classic `web/icons.mjs`. The single-pass `O(n)` inline Markdown scanner in `web/markdown-inline.mjs` supplies both plain-text and DOM projections. It supports emphasis at CJK punctuation boundaries, sheds link destinations, and leaves unmatched delimiters, identifiers, paths, globs, prices, and dollar-delimited math literal.

#### Dashboard and wallboard

`/` and `/index.html` load `web/fleet.mjs`. Its default surface is `dashboard.mjs`. `?mode=tv` selects `wall.mjs` and takes precedence over `?view=crew`, which selects `guide.mjs`. Each surface imports only its own presentation code. When the entry URL carries a token, same-origin module imports, CSS requests and data requests propagate the token. The dashboard defaults to light, standalone TV to dark. `?theme=light` and `?theme=dark` override stored preferences on load.

- `feed.mjs` uses EventSource with a full snapshot for startup and recovery. A valid snapshot event verifies liveness. After 35 seconds without one, the client retires the current attempt and retries. The last observation remains visible. Recovery accepts a complete revision at least as new as the current one. Hidden pages and paused dashboards disconnect.
- `model.mjs` normalizes sparse snapshots without mutating history input. The selected session follows `panel_key`, Rex `session_id` and Pi `sid`. The Vectl project has its own key and can stay pinned while the operator inspects another session. A missing pin reports unavailability. The inspector owns questions, Rex locations, Larva runs and Nunc slots. A question belongs to a session, even when a step names the same persona.
- `overview.mjs` arranges active agents and an idle strip on a responsive workshop floor by default (`/` or `/?view=overview`). Persona is the default grouping. Urgency, Session, Host, Mission and flat priority order are alternatives. `personas.mjs` assigns portraits and duplicate variants independently of filtering. Desktop, mobile and TV keep a host preview on Overview even when Cito is available. Below 1024 CSS pixels, the bottom tabs are Home (Overview), Vectl, Agents, Inspect, Cito and Hosts. Pulse remains available in the header.
- The [workshop guide](WORKSHOP.md) covers group identity, navigation and scenario checks. `board.mjs` supplies the same group IDs, ordering, disambiguated labels and resting criteria to desktop and TV. Filter and identify owners before laying out seats. Idle observers can rest while their owners stay visible. A temporary TV idle view follows the remote pin. A manual state filter has independent lifetime.
- `board.mjs` groups Vectl reports by the hub’s `planKey`. Overview shows progress once, at the owning orchestrator’s station. The owner supplies the plan, key and history lookup even if an observer reports more steps. When several orchestrators share a key, Fleet prefers fresh reports, then the greatest number of completed steps. The `observers` list includes the owner.
- A group without a local owner can follow a single orchestrator on another host when the project, working directory and phase count match. The reports must have a shared phase ID and compatible totals, final phase and pipeline. Rolling history and incomplete pipelines can differ as reports advance. An edit to the active phase can change the step total if the named active and final phases match and the phase edit accounts for the entire difference. Separate owners keep their native keys. Missing or ambiguous matches remain available through Vectl detail. This grouping affects presentation only. It leaves snapshot panels and hub history unchanged.
- In Vectl detail (`/?view=plan`), `plan-view.mjs` shows recent completions, the active phase with unfinished steps and other open phases. Expanding a step exposes reported prerequisites and direct dependents. Counts and omissions remain visible when locked steps are hidden. The information control reveals full project totals.
- `network.mjs` draws Cito actors and routes in two columns. A connected canonical Human recipient occupies a separate top row with branches on the outside of each column. Its incoming count and sender count derive from the available previews. Rendering a shared line never combines the canonical pair filters. Unread updates preserve positions. Arrows show direction, heavier lines mark unread traffic and dashed routes indicate last known data. Selecting an agent highlights actors bound by `panel_key` and their routes and scopes the desktop activity stream. Its envelope filters received unread signals by destination. The workshop draws a maximum of ten connections between visible agents through row and column gaps. With more than twelve agents only focused and unread pairs qualify. The network retains the complete published topology. Unbound sessions have no automatic highlight. Click an actor or route to filter signal previews. Arrow keys move focus and Enter or Space applies the filter. The TV map follows agent selection without taking remote focus.
- `wall.mjs` uses one to four balanced rows for up to 24 agents. Larger teams rotate between balanced pages every 20 seconds during automatic focus. The detail rail holds nine agents. Linked agents show the owner they follow. Alerts and recent activity sit below the network. The CPU, RAM and load strip stays visible in detail views. Group, Show and Host affect only the roster. Arrows select the nearest station, retaining horizontal position when row lengths differ. Up from the first row reaches the controls through any page buttons. Channel + / − select the first agent on the previous or next page without wrapping.
- OK opens Vectl for a session reporting a plan and Inspect for a session without one. Observers follow the owner’s progress when a match exists. Right cycles through Vectl, Inspect, Cito, Pulse and Hosts. Up and Down scroll details and Left restores Overview. OK cycles projects in Vectl when several are available, advances other detail views and selects menu choices. Play/Pause holds rotation while the feed continues. Back dismisses overlays, returns to Overview, releases manual selection, then returns to the desktop or asks the Tizen shell to confirm exit.
- `focus-controller.mjs` rotates active sessions every 12 seconds and prioritizes urgent sessions every 10 seconds. A manual selection lasts 90 seconds without input unless paused. Verified idle for three minutes opens the resting gallery, with dimming at ten minutes. The idle decision checks the entire fleet even when a filter hides activity.

#### Terminal cockpit

`bin/fleet-tui.mjs` observes the local collector directly. `src/tui/input.mjs` owns key and pointer routing. `render.mjs` lays out Stage and Workbench side by side at 112×24 cells or larger, with single-view navigation in narrower terminals and Zen. Persona grouping uses a labeled column and two-line rows. `kitty.mjs` renders animated 4×2-cell portraits with a TrueColor half-block fallback. The terminal chooses an urgent session first, then an active plan. `p` opens Plan for the selection, `l` toggles locked steps, `d` inspects, `c` toggles Cito and `?` opens help. Only explicit terminal input can open a Rex session, switch windows or launch a Vectl monitor.

#### Classic interface

The remaining layout and control details in this section describe `/classic.html` and `/classic.html?mode=tv`. They preserve the previous dashboard on the same hub.

- **Swiss Precision Lithography × Living Pixel Diorama**: Daylight Cotton Paper (`#F4F1EA`) is the default; Gallery Obsidian is opt-in with `?theme=dark` independently of layout. System sans-serif carries headings and prose; tabular monospace carries telemetry. The TV Passe-Partout mat and crop marks use CSS borders inside the reserved bezel-safe inset without consuming pane space.
- **Left Stage**: A single-column roster with a multi-column Standby Hangar at its foot. TV pages fit the measured Stage height and account for grid tracks in the Hangar. Phone layouts put the Hangar behind a disclosure control.
  - **Role-Scoped Plan Runway**: Orchestrator rows show active phase progress (`done/total`, `+Np` or `final`), with discrete step blocks for 1–12 steps and an aggregate meter otherwise. A completed plan in the `done` window shows a check and the last phase ID when available. Advisors, engineers, and idle rows show `CTX %` instead (or `CTX —`); a shared Mission ribbon also replaces duplicate row plan meters.
  - **Mission / Repo grouping**: Apply filters first, then group the full filtered inventory before TV paging by host and repo plus a working directory or explicit plan project. A bare basename alone does not merge panels. Multi-agent groups can show a shared orchestrator phase ribbon with active and standby counts.
  - **Companion Entourage**: Active rows place integer-scaled chibi sprites below the main sprite without adding a row. Up to four slots represent observed subagents or pips for unreported runs; above four, use three slots and `+N`. Live Subagents in the Workbench can also show companion sprites.
  - **Standby Hangar**: Show sleep poses for panels idle more than `900s` (after subtracting the `300s` done window when applicable), excluding pinned panels, stale panels, reminders, unread Cito, and updates that omit Cito. Hangar buttons participate in TV Stage navigation. Compact idle rows show at most one exception cue, in priority order: unread Cito, reminders, stale telemetry.
- **Host telemetry**: `paintHostRack` uses an integer-scaled `8×12` grid for frameless CPU/RAM columns with four LED rungs. Measured zero lights no rungs; missing readings draw no column. The 15-minute sparklines use solid CPU and dashed RAM strokes so both remain visible when they coincide; missing samples remain gaps.
- **Workbench**: Inspect stacks its prose and sections full-width in one column. `curateIntent` distills recognized skill or persona wrappers into a tag and goal; unrecognized prompts are labeled **Prompt preview**. The graphical Vitals strip adds context and cache gauges, directional token counts, and Git status: green `✓ clean` for verified zero dirty files, insertions, and deletions; numeric changes with a proportional balance bar for nonzero line changes; `—` for unknown. The TV Workbench adds the Plan DAG and Forward Horizon for orchestrators; the web Plan tab is not role-gated. `paintSeismograph` anchors Fleet Pulse to `snapshot.generated_at_ms`, not browser wall time. Omitted events and unverified coverage use an unknown track, not verified silence. The Workbench does not duplicate the main roster sprite. When pinned on landscape TV (`>= 1024px` wide), `#workbench` is the scrollport and carries its own `↑`/`↓` cues. On portrait TV (`< 1024px` wide), the document is the scrollport and shows `↑`/`↓` cues at the viewport edges.
- **Cito Mesh — Kinetic Constellation**: `resolveCitoActors` adds panel presentation data to canonical actors without changing their IDs or route membership. The per-container `WeakMap` retains the mounted scene. Once slots are sized and actors admitted, each position takes `O(1)` arithmetic: assign stable IDs in row-major order, reserving a central cell for `@Human`. Each route uses an `O(1)` parametric cubic Bézier curve (opposing lanes for bidirectional traffic). SVG paint order provides `.edge-underlay` bridge strokes, `paint-order: stroke` label halos, and fixed-parameter unread pills with opaque `--ground` fill. The pill uses the lane's fixed parameter, or a midpoint for an explicit pair total. Full names remain available in SVG titles and the ledger. The browser tracks a bounded set of observed signal IDs so a new delivery on a drawable route can pulse without replaying a duplicate.
  - Measure drawable space after reserving heading and ledger space. Each minimum requires both dimensions. Below the applicable minimum `.cito-route-list` displays the canonical routes in one column. In the full view the same list also exposes routes that did not fit alongside the SVG; in the dock, fitting preserves whole rows and reports active and quiet omissions separately.
    - Native 4K TV (viewport at least `2560px` wide and `1400px` high): `1040×300` minimum; below either bound, use the route list directly.
    - Portrait TV (`< 1024px` wide, e.g. `820×1180` or `600×844`): `700×200` minimum; below either bound, use the route list directly, without a compact SVG tier.
    - Non-4K landscape TV (`>= 1024px` wide, e.g. `1920×1080`, `1440×850`, or `1133×744`): standard SVG at `700×200` or larger (`40px` sprites, `16px` labels). If either standard bound fails (e.g. `699px` drawable width), use compact SVG down to `480×132` (`20px` sprites, `12px` labels); below either compact bound, use the route list.
    - Web (`!tv`): `480×132` minimum for the dock and `480×272` for the full Cito tab; below either applicable bound, use the route list.
  - The three-column Telegraph Ledger shows age, sender → recipient, and unread mark/preview (up to two docked, one in a compact dock, or 30 in the full tab). TV hides the dock when there is no Cito data, omission notice, or uncertain status to display.
- **Single Focus State Machine (`FocusState`)**:
  - `auto_carousel` (`12s` across active panels, auto-paging) -> `auto_preempt` (`blocked | error | unattended`, `10s` across urgent panels) -> `user_pinned` (locks the visible spotlight key; background blockers show a banner without stealing focus). Freeze the `90s` inactivity lease while paused or while Setup/Exit is open, and re-arm it when the overlay closes if playback is not paused.
- **10-foot TV remote navigation**: Waking or returning to Stage chooses the visible spotlight, then the first visible row, then the first Masthead recovery control. In **Stage**, Up/Down traverses rows and page edges; Right enters **Workbench**, and Up from the first row of the first page enters **Masthead**. Workbench Up/Down scrolls the active scrollport within its bounds; Left or Back returns to Stage. On portrait TV, remote navigation immediately reveals an offscreen Stage or Masthead target, including the target on return from Workbench. In Masthead, Left/Right moves among inline `[Group]`, `[Show]`, and `[Host]` cycle chips (`Host` at most `14ch`), and Enter cycles the focused chip. In `embed=tizen`, `[Setup]` opens Hub & Display Setup. Down returns to Stage. The interactive layout keeps its native selectors.
  - `MediaPlayPause` toggles Pause/Resume globally. `ChannelUp` goes to the previous page and `ChannelDown` goes to the next, without wrapping and with focus on the first row of the destination page.
  - `Back` (`Escape`, `Backspace`, or Tizen `10009`) unwinds in order: (1) close Setup/Exit and restore prior focus without changing Pause; (2) return from Workbench or Masthead to Stage; (3) release Stage pin/Pause and return to ambient; (4) at the embedded ambient root, show the shell's Stay / Exit to TV confirmation. The OS handles the separate physical Exit key.
- **Two-Stage Quiet Gallery (TV)**: One `fullyIdle` predicate gates both timers: live SSE, fresh non-bootstrapping data, at least one host and all hosts reachable, complete inventory, no working, urgent, or waiting agents, and no unread, uncertain, or omitted Cito data. At `3m`, `.quiet-gallery` shows resting sprites and a nominal-fleet dateline in unpinned ambient mode, outside Setup/Exit. At `10m`, `.gallery-dim` applies semantic dim palette tokens, keeping root `opacity: 1`, text contrast, and the `3px` focus ring. Input or loss of verified idle wakes the display. A separate `180s` pixel orbiter shifts the wallboard by at most `±2px` inside the safe inset.
- **Classic interactive mode (`/classic.html`)**: At `>= 1024px`, show Left Stage and Right Workbench side by side with `Inspect | Plan | Cito | Hosts` tabs. Below `1024px`, show full-width single-column views with fixed bottom navigation (`Stage | Inspect | Plan | Cito | Hosts`), `>= 44x44px` touch targets, and `safe-area-inset-bottom` clearance. Preserve selection, tab, and filters across resize.

### 2.6 Standalone Tizen Shell (`deploy/tizen/`)
- **Packaging and display:** The `tv-samsung` 6.5+ wrapper uses classic scripts and loads the hosted TV dashboard in an iframe. `build-wgt.sh` stages the app or builds a signed `.wgt` with a Tizen signing profile. `gen-assets.mjs` generates the browser icons, `512×512` TV launcher and `1920×1080` splash from the Fleet mark in `ui.mjs`. See [the sideload guide](../deploy/tizen/README.md). The shell owns `webapis.appcommon.setScreenSaver`: Smart responds to the dashboard's dim state, Always On keeps the screen awake while the shell has authority, and System Default leaves control to the OS. Release the override on hide, exit, loss of authority, or hub swap; fall back to the system default if the API is unavailable.
- **Zero-typing LAN discovery:** A bounded IPv4 `/24` scan uses `webapis.network.getIp()` and credential-free, non-redirecting `GET /health` probes. A `200` JSON response with `ok: true` and `app: "fleet-hub"` is **Verified Ready Hub**; `401` is **Unverified / Auth Required**, not proof of identity; all other outcomes are **No Verified Hub**. Auto-connect only after the sweep settles with one verified ready hub and no other candidates. Never send saved bearer tokens on discovery probes, to redirect targets, or to a new address after a DHCP move. Authenticated hubs require explicit selection and re-authentication. On a lost-hub signal, check the current `/health` before scanning: reachable hub/SSE saturation is not address loss. Only switch automatically to a unique unauthenticated ready hub.
- **Shell–iframe bridge:** Mount with `?mode=tv&embed=tizen&mount=<id>&theme=light|dark`. The shell retains focus until it accepts `fleet:ready` from the current iframe window, exact hub origin, and matching `mountId`; reclaim focus if readiness does not arrive within 6 seconds. The shell sends `fleet:tizen-key` and `fleet:set-theme` to the exact hub origin. The embedded dashboard checks the parent window and mount ID and uses the same dispatcher for native and forwarded keys. The dashboard sends mount-tagged, non-secret `fleet:ready`, `fleet:root-back`, `fleet:open-hub-setup`, `fleet:power-state` (including `dim`), and `fleet:hub-lost`; the shell checks source, origin, and mount ID before acting. No bridge message carries a bearer token.
- **Theme persistence:** The shell stores its theme in `fleet.tizen.theme`, independent of hub IP. In standalone TV mode, `T` toggles the theme and saves the preference in `fleet.tv.theme`. The desktop preference uses `fleet.theme`.

---

## 3. Implementation Notes & Delivery Waves (`ADVISORY`)

- **Single-container RPi launch**: `Dockerfile` based on `node:22-bookworm-slim` (`sqlite3`, `ca-certificates`, non-root); mount host `rex` binary and read-only Rex config dirs with `--network host -e HOME=/tmp` so WAL staging writes to `os.tmpdir()`.
- **Canvas sharpness**: Bake 72 agent frames, two human frames, and 12 companion frames to offscreen canvases as assets arrive. Draw at integer scale without smoothing; retain text and monogram fallbacks before assets load. Cap sparkline DPR at `2`.
- **SSE watchdog**: `35s` monotonic heartbeat watchdog + `visibilitychange` reconnect triggers immediate EventSource rebuild and full-snapshot resync.
- **Wave Plan**:
  - **Phase 1 · Wave 1**: Core modules (`normalize`, `persona`, `sprites`, `ring-buffer`, `cito-model`), canonical `extensions/rex-status-bridge.ts` (sharing `src/core/{host-sys,persona}.mjs` with zero hard deps on `larva`/`vectl`/`nunc`/`cito`, compatible with existing OSC 7501 `v: 1`), collectors (`rex`, `host-sys`, `cito`), HTTP/SSE server, and unit/integration tests.
  - **Phase 1 · Wave 2**: ES2020 `web/` graphical UI, `focus-controller` tests, ES2020/CSS static lint gate, `Dockerfile`, `README.md`, and live TV/mobile smoke tests.
  - **Phase 2 · Parity Upgrade (`v3` + `v4`)**: Full telemetry, pixel-art sprites, Cito signal visibility, and high-density UI/UX parity with the established terminal Fleet HUD (see Section 4).
  - **v0.5.0 · Samsung TV**: Source-only Tizen `.wgt` wrapper, hub discovery and DHCP recovery, and three-zone TV remote controls (Sections 2.3, 2.5, and 2.6).
  - **v0.6.0 · Living Pixel Diorama (Phase `v8`)**: Additive sprite, Plan, and Cito contracts (Sections 2.3–2.4) and the Stage, Workbench, Cito, and Quiet Gallery updates (Section 2.5).
  - **v0.7.0 · Telemetry and presentation refinements (Phase `v9`)**: Passive Cito identity joins, collector-owned SQLite fallback, session-fenced events, clock-bounded remote telemetry, and refined Workbench, host meters, and Cito routes (Sections 2.3–2.5).
  - **v0.8.0 · Canonical topology, modular web views, and architecture hardening (Phase `v10`)**: Extracted `src/core/c7-redact.mjs`, `web/roster.mjs`, and `web/workbench.mjs`; added `display_summary`, structured `deltaEvents`, canonical `cito-model` projection (`actors`, `routes`, `signals`, `topology_counts`, nullable `unread_count`), `O(1)` parametric Bézier routing with `.edge-underlay` and `paint-order: stroke`, and `54:46` default TV right-pane split.
  - **v0.9.0 · Canonical Cito and simpler runtime paths (Phase `v11`)**: Publish one Cito model with stable qualified receipt IDs, deterministic actor slots, and fixed unread-pill geometry; scan inline Markdown in one pass; use native process and socket inspection for Ruby-free handover (Sections 2.2, 2.4, and 2.5).
  - **Optional test-tool gating**: `node --test` runs all core, server, and web tests with zero external dependencies, skipping SQLite-backed Cito tests when `sqlite3` is absent and skipping Tizen archive/manifest tests when `xmllint`, `zip`, or `unzip` is absent.
  - **v0.10.1 · Terminal cockpit**: `fleet-tui` registers one active Rex viewer and polls Cito independently. At 112×24 cells or larger, Stage and Workbench share one pane; smaller viewports and Zen show one view at a time. Mouse wheels route by column, independently of keyboard focus. Sprites animate via Kitty Graphics Protocol (`CSI 16 t` aspect-fitted RGBA/zlib) with TrueColor half-block fallback; the terminal screen is updated atomically inside synchronized output and restored on exit or signal. `fleet-tui --once --json` prints a direct snapshot without entering terminal mode. See `fleet-tui --help` for host, callsign, and Cito options.
  - **Deferred**: `deploy/systemd/fleet-kiosk.service`.

---

## 4. Terminal HUD Visual & Telemetry Parity Baseline (Phases `v3` & `v4`)

This section records the historical parity baseline, not the current layout. Sections 2.3–2.5 describe current behavior and identify the classic layout separately.

To eliminate blank-page regression against the established terminal Fleet HUD, Phases `v3` and `v4` enforce a **Dual-Ledger Parity Baseline (`Port-Then-Trim`)** while preserving every Phase 1 read-only, zero-dependency, and ES2020/M85 constraint:

### 4.1 Explicit Deletion Ledger (Retained Non-Goals Only)
- Interactive terminal-mutation actions (`focus-jump`, `keystroke`, `rex capture`, pane split/zoom orchestration) remain permanently excluded from HTTP/SSE (`GET`/`HEAD` only).
- ANSI/Kitty escape rendering remains excluded from `src/core/*` and `src/collectors/*` (owned by `src/tui/` and `bin/fleet-tui.mjs`).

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
     - Preserve per-panel Cito bindings, route direction and unread state, and up to `30` recent signal envelopes. See Section 2.4 for the current wire model.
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
   - **Cito Graph & Signal Feed (`Cito`)**: Distinguish unread, recent, and quiet routes; highlight routes bound to the focused or selected panel; and provide a scrollable signal ledger (`<= 30` in the interactive Cito tab; up to `2` in TV mode). See Section 2.5 for the current layout.

