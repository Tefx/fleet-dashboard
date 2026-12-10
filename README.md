# Fleet Dashboard

Fleet Dashboard monitors Pi coding agents in Rex terminal sessions across explicitly configured hosts. The read-only `fleet-hub` serves the same zero-build app on phones, tablets, desktops, and TV wallboards.

## v0.10.0: Terminal cockpit

Run `fleet-tui` inside a terminal, or `node bin/fleet-tui.mjs` from this checkout. The cockpit opens Stage and Workbench side by side at 112×24 cells or larger, and uses tabs at smaller sizes. Use `j`/`k` to move, `Tab` to cycle Workbench views, `z` for Zen, and `Esc` to go back. Point at either column to scroll it without changing keyboard focus.

```sh
fleet-tui --hosts 'workstation=local,buildbox=https://rex.example.com' --cito-host workstation
fleet-tui --hosts workstation=local --cito-db off --once --json
fleet-tui --help
```

The cockpit collects directly from Rex and Cito; it does not need `fleet-hub`. `--hosts auto` (the default) includes the local server and validated registered Rex hosts. `--names <path>` can override callsigns by block ID, window label, or project name; by default the cockpit quietly checks `$XDG_CONFIG_HOME/rex/fleet-names.json` (or `~/.config/rex/fleet-names.json`). Use `--cito-db`, `--cito-port`, and `--cito-host` to select Cito sources, and `--rex-bin` for a custom Rex executable.

`Enter` opens the selected pane in the matching connected Rex app. `v` focuses an existing Vectl monitor or starts `uvx vectl top` in a background split on the target host. That host must have `uvx` for a new monitor. `q` and `w` use the optional Rex `fleet_control` action for Back and Window; `Ctrl+C` always exits and restores the terminal. Rex app actions require Remote Control to be enabled in that app. The hub API remains read-only.

## v0.9.0: Canonical Cito, deterministic layouts, and simpler native upgrades

Daylight Cotton Paper (`#F4F1EA`) is the default. Add `?theme=dark` to opt into Gallery Obsidian, or combine it with the wallboard layout using `?mode=tv&theme=dark`. The two-voice typography uses system sans-serif for controls, headings, and prose, and tabular monospace for telemetry and technical identifiers. No webfonts are downloaded.

The zero-build ES2020 browser app renders monochrome SVG instrument icons and uses a single-pass `O(n)` inline Markdown scanner to project prose into DOM nodes, not HTML strings. Full-width CJK punctuation can border emphasis; filenames, globs, prices, and dollar-delimited math stay literal. See `docs/DESIGN.md` in the source checkout for the full layout and interaction specification. Dimensions below are CSS viewports; DPR is the device pixel ratio.

| Device | Reference viewport | Layout |
| --- | --- | --- |
| 4K TV | `3840×2160` (native, DPR=1) or `1920×1080` (DPR=2) | Dual-pane `?mode=tv` wallboard, with larger type and sprites at native 4K. |
| Compact wallboard | `1440×850` | Denser dual-pane `?mode=tv` layout. |
| Desktop | `1280×800` | Dual-pane interactive layout with independently scrollable roster and workbench. |
| iPad Pro 11-inch landscape | `1210×834` | Dual-pane layout with touch-sized controls. |
| iPad mini 8.3-inch landscape | `1133×744` | Compact dual-pane layout with a shorter host strip and mesh. |
| Tablet portrait | `820×1180` or `744×1133` | Full-width views with bottom navigation. |
| Mobile portrait | `390×844` | Full-width views with bottom navigation and no horizontal scrolling. |

- **Role-Scoped Plan Runway:** Orchestrators with a plan show active phase progress and what's left; advisors and engineers keep their context meter (`CTX %`). A completed plan can show its final phase during the done window. The web Plan tab is still available for any selected panel with plan telemetry.
- **Companion Entourage:** Active agents keep their main pixel sprite in the Stage, with smaller sprites for observed subagents and pips or a count for the rest. The entourage fits inside the existing row.
- **Mission Grouping and Standby Hangar:** Choose Mission to group related agents within a host and see a shared phase ribbon where an orchestrator reports progress. Eligible long-idle agents move to a sleep-sprite shelf; idle rows outside it show at most one exception cue (unread Cito, then reminders, then stale status). On phones, use the disclosure button to open the Hangar.
- **Host Telemetry:** Frameless four-rung LED meters sit beside host readings and 15-minute sparklines. The RAM trace is dashed so CPU stays visible when the two traces coincide. Missing samples stay gaps. Remote samples must pass clock bounds before they can compete for the host reading.
- **Workbench and Fleet Pulse:** Inspect stacks full-width sections in one column. Graphical Vitals add context and cache gauges; Git shows a green `✓ clean` for a known-clean tree and an additions/deletions balance bar for nonzero line changes. Recognized skill or persona prompts show a short tag and distilled goal; other prompts are labeled **Prompt preview**. The TV Workbench adds Plan details for orchestrators. Fleet Pulse uses snapshot time, fences subagent and plan deltas by Rex session, and counts shared plan progress once across sibling panels.
- **Kinetic Constellation Cito:** Deterministic slots place each actor in `O(1)` after admission, and cubic Bézier curves connect them. Label halos and fixed-parameter unread pills use the theme's opaque `--ground` for backing. When the SVG does not fit, `.cito-route-list` shows the same canonical routes in one column. Open the Cito tab for the full Telegraph Ledger.
- **Quiet Gallery:** TV mode frames the dashboard with an inset Passe-Partout mat and crop marks. After three minutes of verified idle, an unpinned wallboard shows the resting cast; after ten minutes, the palette dims without reducing the opacity of the page.

## Core requirements

- **Node.js 20.11.0 or newer** for the native hub and the terminal cockpit. The Docker image supplies Node.js.
- **Rex** on the machine running the hub, with an already-running Rex server for each host you want to monitor. The hub does not start missing Rex servers.
- **Pi** on agent hosts. Install this repository as a Pi package on those hosts to load the bundled `extensions/rex-status-bridge.ts`. It emits `v: 1` OSC 7501 status records into Rex (`pi/meta`, `pi/detail`, and optional `vectl/plan` and `pi/nunc`), with C7 redaction before the 1,800-byte UTF-8 cap. Pi is not required on a machine that only runs the hub or opens the dashboard.

From a local checkout, run `pi install ./` on an agent host. Open a Pi session inside Rex to start emitting status. The hub and browser app have no external npm runtime dependencies.

## Optional integrations

These integrations are not imported or required by the hub. Features appear as the hub observes the relevant OSC records or Cito SQLite state; there is nothing to enable in the web app.

| Integration | What appears when available | When absent |
| --- | --- | --- |
| `pi-larva` | Persona sprites and subagent metadata | Default engineer persona and no subagents |
| `vectl` | Role-scoped Stage progress and Plan details for the selected panel | No plan details |
| `pi-nunc` | Working-memory slot summaries | No memory section |
| `cito` | Peer topology and signal previews from OSC and, when available, local SQLite state | OSC-only if those records are present; otherwise no topology |

Set `FLEET_CITO_HUB` to a configured Cito hub name to opt into a passive identity lookup after the local daemon reports healthy. The hub runs `cito find --json` for that hub without a shell, at most once every 20 seconds, with one lookup in flight, a 2-second timeout, and a 256 KiB output cap. It uses only the hub-scoped link between `session_id` and `listener_id`/`public_id` to connect Rex panels to Cito actors. The lookup does not provide unread counts or previews, and missing results do not imply peers have left. Local SQLite is authoritative for local unread counts and previews; OSC can supply fallback observations. The CLI is not required.

The stateless Cito model is `{ lifecycle, db_status, source, unread_count, now_ms?, panel_bindings, actors, routes, signals, topology_counts }`. A qualified OSC receipt such as `work:sig_0abc` and its matching SQLite delivery share one signal ID. SQLite takes precedence when both are present, and a source change does not replay the same signal in the dashboard. A different ID can still pulse on the same route.

In snapshots, `cito.db_status` describes SQLite availability: `disabled` (not used or unavailable), `ok` (read succeeded), `stale` (an inconsistent read, or a failed read that reused the last good SQLite result), or `degraded` (read failed without a retained result). `cito.source` describes provenance separately: `sqlite`, `osc_only`, or `disabled`. `/health` reports SQLite status as `cito_db_status`. `cito.now_ms` exposes the observation timestamp when available and survives SSE topology shedding. A retained SQLite result keeps its original read timestamp.

The main dashboard and TV view do not prompt you to install anything. The empty Plan and Cito tabs show muted status text when opened. `GET /health` reports quiet capability flags under `integrations: { larva, vectl, nunc, cito }`. They describe what the hub has observed, not which packages are installed. For optional local Cito database reads on a native hub, install the `sqlite3` CLI; the image includes it.

## Run natively

```sh
# From the repository checkout:
node bin/fleet-hub.mjs --hosts 'workstation=local,buildbox=https://rex.example.com' --cito-host workstation

# If the package's CLI is on PATH:
fleet-hub --config ./fleet.json
```

Open <http://localhost:4790/>. `--hosts` is a comma-separated `id=endpoint` string. IDs must be unique and use letters, digits, `_`, `.`, or `-`, starting with a letter, digit, or `_`. Endpoints may be `local`, an absolute `unix:///…` socket URL, an `https://` Rex endpoint without credentials, query, or fragment, or a Rex host label already reachable through Rex. Raw `ssh://`, `http://`, and bare `host:port` endpoints are not accepted. The Rex host list is always explicit; the Tizen shell discovers the dashboard hub, not the Rex hosts it monitors.

`--config` reads a JSON object, with optional keys shown below. CLI flags override matching keys; unset keys keep their defaults. `hosts` is a string, not an array. Ports accept integers from 1 to 65535; the JSON `allowedHosts` value can be an array of hostnames or a comma-separated string.

```json
{
  "bind": "127.0.0.1",
  "port": 4790,
  "hosts": "workstation=local,buildbox=https://rex.example.com",
  "citoDb": "auto",
  "citoPort": 4290,
  "citoHost": "workstation",
  "rexBin": "/usr/local/bin/rex",
  "maxClients": 16,
  "allowedHosts": ["workstation"]
}
```

| CLI flag | JSON key | Meaning and default |
| --- | --- | --- |
| `--bind <address>` | `bind` | Listener address; defaults to `127.0.0.1`. |
| `--port <port>` | `port` | Hub HTTP port; defaults to `4790`. To use `3720`, set `--port 3720` explicitly. |
| `--hosts <id=endpoint,...>` | `hosts` | Explicit Rex host list; defaults to `local=local`. |
| `--config <path>` | — | Read a JSON configuration file. |
| `--cito-db <auto\|off\|path>` | `citoDb` | Defaults to `auto` (the local daemon's default `state.sqlite`). Use `off` to disable SQLite reads, or point to a local Cito state DB. |
| `--cito-port <port>` | `citoPort` | Local Cito daemon health port; falls back to `CITO_DAEMON_PORT`, `daemonPort` in the local Cito configuration, then `4290`. |
| `--cito-host <id>` | `citoHost` | Rex host ID for local Cito PID matching; defaults to `local`. Set it if you renamed the local host ID. |
| `--rex-bin <path>` | `rexBin` | Rex executable; defaults to `rex` on `PATH`. |
| `--max-clients <1..64>` | `maxClients` | Maximum concurrent SSE streams; defaults to `16`. |
| `--allowed-hosts <name,...>` | `allowedHosts` | Additional HTTP `Host` values, such as the name of a reverse proxy or Tailnet URL. |
| `--auth-token <secret>` | `authToken` | Optional bearer token for HTTP reads, including `/health`, assets, and streams. No token is set by default. |
| `--version`, `-v` | — | Print the package version and exit. |

On macOS and Linux, a native hub can replace a verified older-version fleet hub on the requested address without Ruby. Handover checks `/health`, the same-user process and socket owner (`ps` and `lsof` on macOS; `ps` and `/proc` on Linux), and the installed entrypoint against `package.json` before sending `SIGTERM`. Containers and unverified listeners are not handed over.

## TV, kiosk, and Tailnet access

`?mode=tv` pages the Stage to fit its available height, including the Standby Hangar. The spotlight rotates automatically and urgent agents can preempt it unless pinned. Both Quiet Gallery stages require a live stream, fresh and complete inventory across reachable hosts, no working, waiting, or urgent agents, and no unread, uncertain, or omitted Cito data. Input or loss of verified idle restores the normal view; at the dim stage the palette preserves text contrast and the focus ring. Separately, the wallboard shifts by up to two pixels every three minutes to reduce burn-in.

- **Samsung The Frame (browser):** In Samsung Internet, open `http://workstation.local:4790/?mode=tv` (replace the hostname with the hub's LAN address or name). No app sideload is required.
- **Samsung The Frame (Tizen app):** The standalone `deploy/tizen/` wrapper targets `tv-samsung` 6.5+. It uses classic scripts and loads the dashboard in an iframe. From a source checkout, use `deploy/tizen/build-wgt.sh` to stage the app or build a signed `.wgt` with a Tizen signing profile. The build generates the PNG launcher icon and splash. See [the sideload guide](deploy/tizen/README.md); the wrapper is not part of the npm package.
- **Raspberry Pi kiosk:** With the hub on the Pi, launch `chromium --kiosk 'http://localhost:4790/?mode=tv'` in a desktop session. For a dedicated Wayland kiosk session, run `cage -- chromium --kiosk 'http://localhost:4790/?mode=tv'`. If the hub is elsewhere, substitute its LAN address or name.
- **Tailscale mobile and desktop:** On a hub host joined to your Tailnet, bind to the host's Tailscale IP and add the hostname you will browse with `--allowed-hosts`. From a phone, tablet, or desktop on the same Tailnet, open the hub’s MagicDNS name or Tailnet IP on port `4790`. Leave off `?mode=tv` for the interactive layout. Limit access with Tailnet grants or ACLs; this does not require a public ingress or Funnel.

For LAN access, bind to the hub's LAN IP with `--bind`; the default loopback listener is not reachable from another device. Use a firewall to restrict access to trusted clients. Only use a wildcard bind (`0.0.0.0` or `::`) if listening on all interfaces is intentional and appropriately restricted. `::` can also accept IPv4 connections on dual-stack systems.

### Tizen setup and remote controls

**Scan LAN** checks `/health` on the TV's local IPv4 `/24` without typing an address. Setup distinguishes **Verified Ready Hub** (a valid ready `fleet-hub` response), **Unverified / Auth Required** (`401`, not proof of hub identity), and **No Verified Hub**. The shell auto-connects only when the scan finishes with exactly one verified ready hub and no other candidates. Discovery never sends saved bearer tokens, follows no redirects, and never carries credentials to a new IP after DHCP changes. Authenticated hubs require explicit selection and re-authentication; manual entry remains available.

- **Stage:** Up/Down selects rows and crosses page boundaries; Right opens the Workbench; Up from the first row of the first page opens the Masthead. Enter toggles Pause.
- **Workbench:** Up/Down scrolls; Left returns to the selected Stage row.
- **Masthead:** Left/Right moves between inline `[Group]`, `[Show]`, and `[Host]` cycle chips (`Host` at most `14ch`); Enter cycles the focused chip. In `embed=tizen`, `[Setup]` opens Hub & Display Setup. Down returns to Stage.
- **Shortcuts:** `MediaPlayPause` toggles Pause/Resume. `ChannelUp` goes to the previous page; `ChannelDown` goes to the next. Paging does not wrap and focuses the first row of the destination page.
- **Back ladder:** Close Setup/Exit without changing Pause or losing prior focus; return from Workbench or Masthead to Stage; release Stage pin/Pause to resume the ambient wallboard; at the Tizen root, open the Stay / Exit to TV confirmation.

The shell and dashboard exchange `postMessage` events: the shell forwards `fleet:tizen-key` and `fleet:set-theme`; the dashboard reports `fleet:ready`, `fleet:root-back`, `fleet:open-hub-setup`, `fleet:power-state`, and `fleet:hub-lost`. The shell saves its theme in `fleet.tizen.theme` across hub address changes; standalone TV mode uses `fleet.tv.theme`. Setup also offers **Smart**, **Always On**, and **System Default** screen-awake settings via `webapis.appcommon.setScreenSaver`, with a system-default fallback.

## Security model

- The HTTP API accepts only `GET` and `HEAD`. It cannot control Rex, inject keystrokes, or capture terminal contents. `/health` reports status; `/api/sprites`, `/api/snapshot`, and `/api/stream` serve the read-only dashboard data. `snapshot_rev` identifies the hub snapshot revision. A size-limited stream frame sets `frame_truncated: true` and identifies the dropped sections in `omitted_sections`; an omitted section is not evidence that it was empty.
- The `Host` allowlist rejects unknown names with `421`. It includes loopback names, the hub hostname and its `.local` form, configured HTTPS Rex hostnames, and `--allowed-hosts` entries. On wildcard binds (`0.0.0.0` or `::`), `hostAllowlist` refreshes local IPs from `os.networkInterfaces()` after a 5-second cache TTL and removes departed IPs from the dynamic set. Specific-address binds keep a static allowlist. This is a DNS-rebinding defense, not an access-control substitute.
- If you set `authToken` in a protected config file or use `--auth-token`, API clients can send `Authorization: Bearer <token>`. The browser app accepts `?token=<token>` (or `?mode=tv&token=<token>`) and carries the token to same-origin requests. Every `401` carries the RFC 7235 challenge `WWW-Authenticate: Bearer realm="fleet-hub"`; neither `/api/snapshot` nor `/api/stream` sends wildcard CORS headers. URLs can still be saved in browser history or logs, so keep token URLs private. Prefer an owner-readable config file over placing a real token on the command line, and use a trusted network or a private HTTPS reverse proxy rather than public exposure.
- Secret redaction for status data happens upstream in the Pi OSC 7501 bridge. There is no second `--privacy` flag. Even redacted fleet data and optional Cito previews can contain private information; only share the dashboard with intended viewers.

## Single-container deployment on Linux

The same `Dockerfile` builds on `linux/arm64` and `linux/amd64`, including 64-bit Raspberry Pi OS. The hub runs as a non-root user. Build on the target host and mount a **Linux** `rex` binary for the image architecture (not a macOS binary), plus the read-only directories Rex and Cito need.

The example uses an existing local Rex Unix socket and optional Cito SQLite state. Replace `/run/user/1000/rex` and `rex.sock` with your socket directory and filename, and set `CITO_STATE_DIR` to the directory containing `state.sqlite` on the host. Run as the non-root account that can access the socket and read the mounted files; supply any configuration your Rex endpoints require.

```sh
docker build -t fleet-hub .
docker run --rm --network host -e HOME=/tmp \
  --user "$(id -u):$(id -g)" \
  --mount type=bind,src=/usr/local/bin/rex,dst=/usr/local/bin/rex,readonly \
  --mount type=bind,src=/run/user/1000/rex,dst=/run/rex,readonly \
  --mount "type=bind,src=${CITO_STATE_DIR},dst=/var/lib/cito,readonly" \
  fleet-hub --rex-bin /usr/local/bin/rex \
    --hosts 'workstation=unix:///run/rex/rex.sock,buildbox=https://rex.example.com' \
    --cito-host workstation \
    --cito-db /var/lib/cito/state.sqlite --bind 127.0.0.1 --port 4790
```

If you only use remote Rex endpoints, omit the socket mount and use an explicit remote host list. Without a local Cito DB, omit its mount and use `--cito-db off`; to read a live DB, mount the whole state directory so the adjacent `-wal` file is visible. The collector stages WAL-backed reads in a writable temporary directory without modifying the mounted files. For `--config`, mount the file read-only and use container-side paths in its JSON. Linux host networking shares the host port directly, so do not add `-p`; it does not automatically make Unix sockets or configuration files visible.

## Deferred scope

The native CLI, single container, and zero-build browser app remain available alongside the optional Tizen wrapper. The systemd kiosk service (`deploy/systemd/`) and standalone terminal HUD CLI (`bin/fleet-tui.mjs`) remain deferred. Rex host auto-discovery, Docker Compose (`docker-compose`), NAS-specific orchestration, a frontend bundler, and a `libghostty` wrapper are out of scope.

The npm tarball contains 28 files: the manifest, CLI, Pi extension, hub source, web assets, and this README. The Tizen wrapper, tests, design documents, and Dockerfile are available separately in the source checkout. Run `node --test` there to verify the project (SQLite-backed Cito tests skip when `sqlite3` is absent, and Tizen archive/manifest tests skip when `xmllint`, `zip`, or `unzip` is absent), and see `docs/ARCHITECTURE.md` for the wire contract and phased design.
