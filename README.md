# Fleet Dashboard

Fleet Dashboard monitors Pi coding agents in [Rex](https://www.superlogical.com/rex/) terminal sessions across explicitly configured hosts. The read-only `fleet-hub` serves a responsive web app with a panel roster, pixel-art status sprites, 15-minute host charts, and optional Cito topology. Use the same app on a phone, a desktop, or a TV wallboard; no frontend build is required.

## Core requirements

- **Node.js 20.11 or newer** for the native hub. The Docker image supplies Node.js.
- **Rex** on the machine running the hub, with an already-running Rex server for each host you want to monitor. The hub does not start missing Rex servers.
- **Pi** on agent hosts. Install this repository as a Pi package on those hosts to load the bundled `extensions/rex-status-bridge.ts`. It emits OSC 7501 status records into Rex. Pi is not required on a machine that only runs the hub or opens the dashboard.

From a local checkout, run `pi install ./` on an agent host. Open a Pi session inside Rex to start emitting status. The hub and browser app have no external npm runtime dependencies.

## Optional integrations

These integrations are not imported or required by the hub. Features appear automatically when the relevant OSC records or Cito SQLite state are observed; there is nothing to enable in the web app.

| Integration | What appears when available | When absent |
| --- | --- | --- |
| `pi-larva` | Persona sprites and subagent metadata | Default engineer persona and no subagents |
| `vectl` | Plan progress for the selected panel | No plan details |
| `pi-nunc` | Working-memory slot summaries | No memory section |
| `cito` | Peer topology and signal previews from OSC and, when available, local SQLite state | OSC-only if those records are present; otherwise no topology |

The main dashboard and TV view do not prompt you to install anything. The empty Plan and Cito tabs show muted status text when opened. `GET /health` reports quiet capability flags under `integrations: { larva, vectl, nunc, cito }`. They describe what the hub has observed, not which packages are installed. For optional local Cito database reads on a native hub, install the `sqlite3` CLI; the image includes it.

## Run natively

```sh
# From the repository checkout:
node bin/fleet-hub.mjs --hosts 'local=local,buildbox=https://rex.example.com'

# If the package's CLI is on PATH:
fleet-hub --config ./fleet.json
```

Open <http://localhost:4790/>. `--hosts` is a comma-separated `id=endpoint` string. IDs must be unique and use letters, digits, `_`, `.`, or `-`, starting with a letter, digit, or `_`. Endpoints may be `local`, an absolute `unix:///…` socket URL, an `https://` Rex endpoint without credentials, query, or fragment, or a Rex host label already reachable through Rex. Raw `ssh://`, `http://`, and bare `host:port` endpoints are not accepted. Phase 1 does not discover hosts automatically.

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
  "allowedHosts": ["workstation.example.com"]
}
```

| CLI flag | JSON key | Meaning and default |
| --- | --- | --- |
| `--bind <address>` | `bind` | Listener address; defaults to `127.0.0.1`. |
| `--port <port>` | `port` | Hub HTTP port; defaults to `4790`. To use `3720`, set `--port 3720` explicitly. |
| `--hosts <id=endpoint,...>` | `hosts` | Explicit Rex host list; defaults to `local=local`. |
| `--config <path>` | — | Read a JSON configuration file. |
| `--cito-db <auto\|off\|path>` | `citoDb` | Defaults to `auto` (`~/.cito/state.sqlite`). Use `off` to disable SQLite reads, or point to a local Cito state DB. |
| `--cito-port <port>` | `citoPort` | Local Cito daemon health port; falls back to `CITO_DAEMON_PORT`, `daemonPort` in `~/.cito/config.json`, then `4290`. |
| `--cito-host <id>` | `citoHost` | Rex host ID for local Cito PID matching; defaults to `local`. Set it if you renamed the local host ID. |
| `--rex-bin <path>` | `rexBin` | Rex executable; defaults to `rex` on `PATH`. |
| `--max-clients <1..64>` | `maxClients` | Maximum concurrent SSE streams; defaults to `16`. |
| `--allowed-hosts <name,...>` | `allowedHosts` | Additional HTTP `Host` values, such as the name of a reverse proxy or Tailnet URL. |
| `--auth-token <secret>` | `authToken` | Optional bearer token for HTTP reads, including `/health`, assets, and streams. No token is set by default. |
| `--version`, `-v` | — | Print the package version and exit. |

## TV, kiosk, and Tailnet access

- **Samsung The Frame:** In Samsung Internet, open `http://workstation.local:4790/?mode=tv` (replace the hostname with the hub's LAN address or name). The D-pad moves focus; Enter selects; Back releases a pinned spotlight. Use **Pause** to hold the current spotlight. This is the browser wallboard, not a Tizen app package.
- **Raspberry Pi kiosk:** With the hub on the Pi, launch `chromium --kiosk 'http://localhost:4790/?mode=tv'` in a desktop session. For a dedicated Wayland kiosk session, run `cage -- chromium --kiosk 'http://localhost:4790/?mode=tv'`. If the hub is elsewhere, substitute its LAN address or name.
- **Tailscale mobile and desktop:** On a hub host joined to your Tailnet, bind to the host's Tailscale IP and add the hostname you will browse (for example, `workstation.example.com`) with `--allowed-hosts`. From a phone, tablet, or desktop on the same Tailnet, open `http://workstation.example.com:4790/` using the host's actual MagicDNS name or Tailnet IP. Leave off `?mode=tv` for the interactive layout. Limit access with Tailnet grants or ACLs; this does not require a public ingress or Funnel.

For LAN access, bind to the hub's LAN IP with `--bind`; the default loopback listener is not reachable from another device. Use a firewall to restrict access to trusted clients. Only use `--bind 0.0.0.0` if access on all IPv4 interfaces is intentional and appropriately restricted.

## Security model

- The HTTP API accepts only `GET` and `HEAD`. It cannot control Rex, inject keystrokes, or capture terminal contents. `/health` reports status; `/api/sprites`, `/api/snapshot`, and `/api/stream` serve the read-only dashboard data.
- The `Host` allowlist rejects unknown names with `421`. It includes loopback names and local interface addresses, the hub hostname and its `.local` form, configured HTTPS Rex hostnames, and `--allowed-hosts` entries. This is a DNS-rebinding defense, not an access-control substitute.
- If you set `authToken` in a protected config file or use `--auth-token`, API clients can send `Authorization: Bearer <token>`. The browser app accepts `?token=<token>` (or `?mode=tv&token=<token>`) and carries the token to same-origin requests. URLs can still be saved in browser history or logs, so keep token URLs private. Prefer an owner-readable config file over placing a real token on the command line, and use a trusted network or a private HTTPS reverse proxy rather than public exposure.
- Secret redaction for status data happens upstream in the Pi OSC 7501 bridge. There is no second `--privacy` flag. Even redacted fleet data and optional Cito previews can contain private information; only share the dashboard with intended viewers.

## Single-container deployment on Linux

The same `Dockerfile` builds on `linux/arm64` and `linux/amd64`, including 64-bit Raspberry Pi OS. The hub runs as a non-root user. Build on the target host and mount a **Linux** `rex` binary for the image architecture (not a macOS binary), plus the read-only directories Rex and Cito need.

The example uses an existing local Rex Unix socket and optional Cito SQLite state. Replace `/run/user/1000/rex` and `rex.sock` with your socket directory and filename. Run as the non-root account that can access the socket and read the mounted files; adjust the source paths for your setup.

```sh
docker build -t fleet-hub .
docker run --rm --network host -e HOME=/tmp \
  --user "$(id -u):$(id -g)" \
  --mount type=bind,src=/usr/local/bin/rex,dst=/usr/local/bin/rex,readonly \
  --mount "type=bind,src=$HOME/.config/rex,dst=/tmp/.config/rex,readonly" \
  --mount type=bind,src=/run/user/1000/rex,dst=/run/rex,readonly \
  --mount "type=bind,src=$HOME/.cito,dst=/tmp/.cito,readonly" \
  fleet-hub --rex-bin /usr/local/bin/rex \
    --hosts 'local=unix:///run/rex/rex.sock,buildbox=https://rex.example.com' \
    --cito-db /tmp/.cito/state.sqlite --bind 127.0.0.1 --port 4790
```

If you only use remote Rex endpoints, omit the socket mount and use an explicit remote host list. Without a local Cito DB, omit its mount and use `--cito-db off`; to read a live DB, mount the whole state directory so the adjacent `-wal` file is visible. The collector stages WAL-backed reads in a writable temporary directory without modifying the mounted files. For `--config`, mount the file read-only and use container-side paths in its JSON. Linux host networking shares the host port directly, so do not add `-p`; it does not automatically make Unix sockets or configuration files visible.

## Deferred scope

Phase 1 uses the native CLI or a single container and a zero-build browser app. It does not ship host auto-discovery, Docker Compose (`docker-compose`), NAS-specific orchestration, a frontend bundler, or a `libghostty` wrapper. The optional Tizen package (`deploy/tizen/`), systemd kiosk service (`deploy/systemd/`), and terminal HUD CLI (`bin/fleet-tui.mjs`) are Phase 2/3 work.

Run `node --test` from the checkout to verify the project. See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the wire contract and phased design.
