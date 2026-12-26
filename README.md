# Fleet Dashboard

Fleet Dashboard monitors Pi coding agents in Rex terminal sessions across explicitly configured hosts. The read-only `fleet-hub` serves the same zero-build app on phones, tablets, desktops, and TV wallboards.

## Dashboard

Run the [native hub](#run-natively) or [Linux container](#single-container-deployment-on-linux), then open <http://localhost:4790/>. **Overview** starts grouped by Persona. On desktop, **Auto** chooses an illustrated **Workshop**, **Workshop & list**, or **Compact** based on the active roster and available space. The layout selector remembers a manual choice. The color theme control offers **Auto**, **Day**, and **Night**. Select an agent to focus its activity and highlight its Cito connections. Use **All agents** to restore the shared feed. Small companions show the distinct roles in a Larva team. The number beside Larva is the total headcount. Host status stays visible on Overview across desktop, mobile and TV. Below 1024 CSS pixels, use **Home** to return to Overview and the activity button at the top for Pulse.

Open `/?view=crew&pose=working` to see the 21 personas at work. Select a character to compare its poses side by side. Select a thumbnail to enlarge it or use the left and right arrows to change characters. The URL keeps the current character and pose. These previews are independent of the live fleet.

**Group** arranges the same agents by Persona, Urgency, Session, Host or Mission. Ungrouped uses priority order. Select the group count beside Vectl to jump to a group. The current URL retains your choice. The [workshop guide](docs/WORKSHOP.md) describes how Fleet handles identical labels, role aliases and separate checkouts.

When the team is busy, idle agents with clear inboxes and no pending responsibilities move to the **Idle** strip. Select a portrait to bring up its context. On a phone the **At rest** section folds. Search, state filters and the desktop list keep the full matching roster accessible. Unfinished Vectl owners, recent completions, waiting sessions and agents needing attention keep their stations.

**Vectl progress appears at the orchestrator’s station.** Check what just finished, what’s running and what’s next. Other agents reporting the same plan follow that orchestrator. If a plan has no identifiable orchestrator, open **Vectl** to inspect it.

| Path on the hub | What you can do |
| --- | --- |
| `/` or `/?view=overview` | Review agent activity, project progress, Cito connections and host health. Select a signal to expand its text in place. |
| `/?view=plan` | Choose a project, including plans without an orchestrator. Pin it while inspecting other sessions or open a step to see its prerequisites and reported direct dependents. The info button reveals totals and the source directory. |
| `/?view=stage` | Search agents, filter by host or state, and expand Standby. Persona is the default grouping. Other `group` values are `urgency`, `session`, `host`, `mission` and `priority` (flat list). |
| `/?view=inspect` | Open Inspect on narrow screens. The desktop inspector shows the selected session’s question, Rex location, subagents and Nunc memory. |
| `/?view=cito` | Select a peer or route to filter signal previews. Select it again to clear the filter. Use **Unread only** to focus on unread messages. |
| `/?view=hosts` and `/?view=pulse` | Check machine load, CPU and RAM history, and hardware sensors, or review recent fleet events. |
| `/?view=trends` or `/?mode=tv&view=trends` | Review recorded fleet workload and host sensors over a shared time window. |
| `/?view=crew` | Open the Persona guide, compare portraits at different sizes and try the recognition test. Preview controls affect only the guide. |
| `/?mode=tv` | Open the [remote-controlled wallboard](#tv-kiosk-and-tailnet-access). |
| `/classic.html` | Open the classic dashboard. Use `/classic.html?mode=tv` for its wallboard. |

Press `/` to search, `g` to group when the roster is visible, `j` or `k` to move through agents, `l` to show or hide locked steps in Vectl and `Esc` to clear a filter or back out of details. Use **Pause** to freeze browser updates. A blocked session shows its question and Rex location. Copy the location and respond in Rex.

Open **Hosts** on the web or select a host in the TV strip to see current CPU, GPU and battery temperatures in °C and the fastest measured fan in RPM. Only available readings appear. A stationary fan can report **0 RPM**. The terminal also shows these readings under **Host Telemetry**.

On macOS, Fleet reads supported Apple SMC sensors using the system Ruby. On Linux it reads kernel sensors and battery temperatures from sysfs. The hub samples its local machine directly. Remote machines can publish host readings through a Rex action independently of Pi. Hosts that have only the Pi extension continue to send live readings while a Pi session runs.

### Recorded host metrics

Open **Trends** to compare all hosts over the last 24 hours, including agent time, peak concurrency, CPU and memory use, temperature and activity coverage. The fleet timeline can narrow the comparison to one interval. Select a host or a value in the comparison to open aligned **Workload**, **System** and **Thermals** charts. Click a chart at any time, choose a metric’s window peak, or step the time cursor. The minute inspector shows all available readings together and timestamps the host and activity samples separately. Zoom an interval for a finer view and use **Previous window** to return. **Link to this window** shares the host, interval, selected metric and time. Missing samples appear as gaps. Existing **Hosts → History** links still open their saved host and interval. History views query the archive on demand on desktop and TV.

Run one `fleet-recorder` on the machine that owns the history database. Each minute it samples the configured hosts and writes one batch. It runs independently of the Hub, dashboard viewers and Pi sessions. The host action and the live dashboard share a short cache on each remote. Only the recording machine needs the chrnx CLI. The recorder keeps the full time series and seals older samples into compressed partitions. The default threshold for a storage warning is 5 GiB. Crossing the threshold leaves recording and retention enabled.

**Trends** shows agent activity for a single host or the whole fleet. The recorder samples the number of online Pi panels and how many are working. The database stores counts only. When two panels work for one sampled minute, that minute contributes one minute to **Time with anyone working** and two minutes to **Cumulative agent time**. A fully observed idle host contributes zero. Incomplete inventory, long gaps and time before collection began remain unknown. Fleet totals require a complete observation from every configured host. Activity sampling continues with the dashboard closed.

1. Install this repository on each host. Load the bundled action from the host's Rex `init.lua`. Pass an absolute Node path if the Rex service has a limited `PATH`.

   ```lua
   assert(loadfile(os.getenv("HOME") .. "/Projects/fleet-dashboard/deploy/rex/host-telemetry.lua"))("/usr/bin/node")
   ```

   Reload the Rex configuration and verify `rex --autostart=false api call client.action '{"action":"fleet_host_sample"}'` before creating `~/.config/fleet-dashboard/host-telemetry.enabled` to disable duplicate Pi sampling.

2. Install a verified chrnx CLI on the recording host (tested with `0.2.0-alpha.5`). Add a `history` object to the existing Hub configuration. Both services read the same file.

   ```json
   {
     "hosts": "workstation=local,laptop=https://rex.example.com",
     "history": {
       "db": "/home/alice/.local/share/fleet-dashboard/history/fleet.chrnxdb",
       "chrnxBin": "/home/alice/.local/bin/chrnx",
       "intervalMs": 60000,
       "warnBytes": 5368709120
     }
   }
   ```

3. Run `fleet-recorder --config ~/.config/fleet-hub/config.json` under a service manager. The included [systemd user unit](deploy/systemd/fleet-recorder.service) assumes a release installed at `~/.local/share/fleet-hub/current`. Set the unit's `PATH` to include Node and configure the Rex executable with `rexBin` as needed. Enable the unit and user linger for unattended collection after reboot. Restart the Hub with the same configuration and restart MCP with this release.

Before upgrading chrnx, create a recovery point with `chrnx backup /path/fleet.chrnxdb /path/backup.chrnxdb` and run `chrnx verify /path/backup.chrnxdb`. The backup command supports a matching incremental destination. A second filesystem provides protection against loss of the recording disk.

Select an envelope to see the agent’s messages. A numbered envelope opens incoming unread messages first. Workshop arrows connect visible, identified collaborators. Above twelve agents, the workshop emphasizes unread and selected routes. The full **Cito network** also shows peers outside the workshop. Arrows show direction. Heavier lines mark unread traffic and dashed lines indicate last known routes. Use the arrow keys to move between peers and routes, then press `Enter` or `Space` to filter messages.

In Cito, **@Human** receives a dedicated row. The outer branches carry human conversations, leaving the middle for agent collaboration. Received messages and distinct senders count incoming previews in the current feed of up to 30 signals. Select **@Human** to see both directions. The network can include routes older than those previews.

In Vectl detail, **Recently completed** lists phase transitions Fleet observed in the last 15 minutes. Switch to five minutes with the window control or open `/?view=plan&minutes=5`. The hub keeps these observations in memory and can share them with newly connected browsers. Times reflect when Fleet saw the change. A phase already complete on first observation has no inferred timestamp. The step increment links to matching Pulse events and counts a shared project once across reporting sessions. Vectl counts skipped steps as done. The current phase shows unfinished steps, including locked steps and their dependencies. Other open phases are identified separately if their order relative to the current phase is unclear.

The dashboard defaults to light and standalone TV to dark. A saved preference or an explicit `?theme=light` or `?theme=dark` overrides the default. Both use system fonts and local assets. The classic view retains the paper and obsidian themes, pixel sprites, companion rows, Stage and Workbench layout, Cito mesh and signal ledger described in [the classic design specification](docs/DESIGN.md).

## Terminal cockpit

Run `fleet-tui` inside a terminal, or `node bin/fleet-tui.mjs` from this checkout. Stage and Workbench appear side by side at 112×24 cells or larger. Smaller terminals show one view at a time. The cockpit starts on a session needing attention when available, then prefers a session with an active plan. Stage groups by Persona. A session with a plan opens on Plan at startup.

| Keys | Action |
| --- | --- |
| `j` / `k`, arrows, `PgUp` / `PgDn` | Move the selection on Stage or scroll Workbench. The mouse wheel scrolls the column under the pointer. |
| `s`, `h`, `a` | Cycle Persona, Mission, Attention and Host grouping, filter hosts or toggle shells. |
| `d` or Right, `p`, `c` | Inspect the session, view its plan, or toggle Cito. Use `l` in Plan to hide or show locked steps. |
| `Tab`, `1`–`3` | Cycle views or select a Workbench tab. On Stage, `1`–`9` open the numbered visible sessions in Rex. |
| `?`, `z`, `Esc` | Open shortcut help, toggle Zen on wide screens or go back. |

```sh
fleet-tui --hosts 'workstation=local,buildbox=https://rex.example.com' --cito-host workstation
fleet-tui --hosts workstation=local --cito-db off --once --json
fleet-tui --help
```

The cockpit collects directly from Rex and Cito. Its 15-minute history starts when you launch it. `--hosts auto` (the default) includes the local server and validated registered Rex hosts. `--names <path>` can override callsigns by block ID, window label, or project name; by default the cockpit quietly checks `$XDG_CONFIG_HOME/rex/fleet-names.json` (or `~/.config/rex/fleet-names.json`). Use `--cito-db`, `--cito-port`, and `--cito-host` to select Cito sources, and `--rex-bin` for a custom Rex executable.

`Enter` opens the selected pane in the matching connected Rex app. `v` focuses an existing Vectl monitor or starts `uvx vectl top` in a background split on the target host. That host must have `uvx` for a new monitor. `q` and `w` use the optional Rex `fleet_control` action for Back and Window. `Ctrl+C` always exits and restores the terminal. Rex app actions require Remote Control to be enabled in that app. The hub API remains read-only.

## Core requirements

- **Node.js 20.11.0 or newer** for the native hub and the terminal cockpit. The Docker image supplies Node.js.
- **Rex** on the machine running the hub, with an already-running Rex server for each host you want to monitor. The hub does not start missing Rex servers.
- **Pi** on agent hosts. Install this repository as a Pi package on those hosts to load the bundled status bridge. It emits `v: 1` OSC 7501 status records into Rex (`pi/meta`, `pi/detail`, and optional `vectl/plan` and `pi/nunc`), with C7 redaction before the 1,800-byte UTF-8 cap. Pi is not required on a machine that only runs the hub or opens the dashboard.

From a local checkout, run `pi install ./` on an agent host. Open a Pi session inside Rex to start emitting status. After updating the checkout, use Pi’s `/reload` to load the new code in an existing session. The hub and browser app have no external npm runtime dependencies.

## Optional integrations

These integrations are not imported or required by the hub. Features appear as the hub observes the relevant OSC records or Cito SQLite state; there is nothing to enable in the web app.

| Integration | What appears when available | When absent |
| --- | --- | --- |
| `pi-larva` | Role portraits and subagent details | Generic agent and no subagents |
| `vectl` | Project progress, phase history and step dependencies | No plan details |
| `pi-nunc` | Working-memory slot summaries | No memory section |
| `cito` | Peer topology and signal previews from OSC and, when available, local SQLite state | OSC-only if those records are present; otherwise no topology |

Pass `--cito-hub work`, set `citoHub` in the JSON configuration, or set `FLEET_CITO_HUB` to a configured Cito hub name to opt into a passive identity lookup after the local daemon reports healthy. The hub runs `cito find --json` for that hub without a shell, at most once every 20 seconds, with one lookup in flight, a 2-second timeout, and a 256 KiB output cap. It uses only the hub-scoped link between `session_id` and `listener_id`/`public_id` to connect Rex panels to Cito actors. The lookup does not provide unread counts or previews, and missing results do not imply peers have left. Local SQLite is authoritative for local unread counts and previews; OSC can supply fallback observations. The CLI is not required.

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
| `--cito-hub <name>` | `citoHub` | Optional named Cito directory for matching remote identities. The CLI overrides the file, then Fleet falls back to `FLEET_CITO_HUB`. |
| `--cito-host <id>` | `citoHost` | Rex host ID for local Cito PID matching; defaults to `local`. Set it if you renamed the local host ID. |
| `--rex-bin <path>` | `rexBin` | Rex executable; defaults to `rex` on `PATH`. |
| `--max-clients <1..64>` | `maxClients` | Maximum concurrent SSE streams; defaults to `16`. |
| `--allowed-hosts <name,...>` | `allowedHosts` | Additional HTTP `Host` values, such as the name of a reverse proxy or Tailnet URL. |
| `--auth-token <secret>` | `authToken` | Optional bearer token for HTTP reads, including `/health`, assets, and streams. No token is set by default. |
| `--version`, `-v` | — | Print the package version and exit. |

On macOS and Linux, a native hub can replace a verified older-version fleet hub on the requested address without Ruby. Handover checks `/health`, the same-user process and socket owner (`ps` and `lsof` on macOS; `ps` and `/proc` on Linux), and the installed entrypoint against `package.json` before sending `SIGTERM`. Containers and unverified listeners are not handed over.

## Read-only MCP for Pi and Codex

Run `fleet-mcp` alongside the hub. Live tools read `/api/snapshot` on demand. Historical queries read the same `GET /api/host-history` endpoint as the Hosts page and leave idle live collectors asleep.

| Tool | Example arguments | Result |
| --- | --- | --- |
| `fleet_hosts` | `{"host":"workstation"}` | Reachability, load, and available temperatures and fan speed |
| `fleet_host_history` | `{"view":"catalog"}` | Recorded machine or Pi activity trends, accessible time bounds and database disk usage |
| `fleet_sessions` | `{"state":"blocked","limit":5}` | Matching Pi sessions, with a short `status_summary` when Pi reports a blocked or error message |
| `fleet_plans` | `{"host":"workstation","limit":5}` | Reported plans, active phases and step counts |
| `fleet_cito` | `{"view":"signals","limit":5}` | Recent signals, or Cito health and unread counts with no arguments |
| `fleet_cito_messages` | `{"hub":"home","view":"list","to_kind":"human"}` | Retained messages on an explicitly configured Cito Hub; available when at least one Hub is configured |

Live lists accept `limit` (1–100, default 20) and a zero-based `offset`. Each response reports the filtered `total`. When more rows are available, pass `next_offset` as the next request's `offset` with the same filters. Pages describe live data. Compare `snapshot.snapshot_rev` across pages when you need results from a single revision.

For `fleet_host_history`, discover metrics with `catalog`, then pass an exact `host` and a list of `metrics`. With `summary`, `buckets`, and `samples`, supply `start_ms` (inclusive) and `end_ms` (exclusive) as Unix milliseconds. `summary` returns counts, min/mean/max and the timestamps of extrema. `buckets` takes `step_ms` for chart resolution. `samples` returns individual observations with cursor pagination. To get fan speed at the CPU peak, pass the reported `cpu_temp_c.max_at_ms` as `at_ms` to `view: "at"` with `metrics: ["fan_rpm"]` and `max_age_ms: 0`. A positive `max_age_ms` allows an earlier reading and reports its age. The HTTP API accepts the same arguments, with comma-separated `metrics`.

To query Pi workload, use the same tool with `domain: "activity"`. Omit `host` to read the whole fleet, or pass a host ID. The `agents_online` and `agents_working` series are counts of observed Pi panels. The working count follows the dashboard's working state and excludes waits. Summary and bucket results include `activity_time`, with estimated `active_wall_ms_est` (elapsed time with anyone working), `active_agent_ms_est` (summed working time across panels), `covered_ms`, and `unknown_ms`. Divide agent milliseconds by 3,600,000 for agent-hours. Estimates hold the earlier working count between consecutive complete observations up to 1.5 sampling intervals apart and clip each interval to the query bounds. Windows without covered time have null duration estimates.

Example MCP arguments for hourly workload trends over a UTC day:

```json
{"domain":"activity","view":"buckets","start_ms":1767225600000,"end_ms":1767312000000,"step_ms":3600000}
```

`fleet_plans` matches any host reporting the plan. The returned `host_id` and progress come from the reporter selected by the dashboard, so filtering by an observing host preserves the same progress. The Pi extension includes up to 120 Unicode code points of the active phase name as space permits after fitting the progress and step data.

Use `fleet_plans(view="detail", plan_key=…)` with the key returned by a list row to see the selected reporter's unfinished steps, dependencies, phase queue and recently observed completions. `omitted_steps` and `more_phases` indicate upstream limits. The Hub keeps observed phase completions for 15 minutes. Use `fleet_sessions(view="detail", session=…)` with a returned `panel_key` to see the panel's intent, in-flight and recent tool summaries, subagents, Git counts, branch and Nunc slot headings. Older reporters can omit fields. A Rex session ID can select multiple Pi panels.

For Cito, choose `actors`, `routes`, or `signals` to list the corresponding rows. The `from` and `to` fields in routes and signals refer to actor IDs. Use `unread_only: true` with routes or signals to filter for unread activity. In the signals view, pass an actor's exact `id` as `to` to select its incoming messages. For the human recipient, find the actor with `kind: "human"`. Pass `since_ts` to include signals timestamped at or after that Unix time in milliseconds. Both filters apply before pagination, within the latest 30 visible signals. Pollers can repeat the boundary timestamp and deduplicate known signal IDs.

Signal rows carry `text_truncated`. A value of `true` means Fleet shortened the normalized preview to 120 Unicode code points. A value of `false` means the locally stored message fit after whitespace and control-character normalization. OSC hints or older hubs may have unknown completeness (`null`), including an empty preview. The preview can contain sensitive text. When available, `cito_signal_id` is the opaque native ID for correlation in Cito, scoped by `hub`. Keep the existing Fleet `id` for deduplication. MCP includes preview text only for signals with a confirmed reference on a configured message Hub. Other signal rows carry `text_withheld: true`. Dashboard and TV previews keep their existing format.

In `view: "signals"`, `signal_window` reports `capacity`, the oldest and newest known visible timestamps (`oldest_ts`, `newest_ts`, inclusive Unix milliseconds), and `undated_count`. The window and `signal_count` describe the visible feed before filters and pagination. `total` describes matching rows. Time bounds may be null. A polling interval can contain signals which never appeared in the returned preview window.

For periodic summaries, compose the live tools and query host history over a fixed window. For high-priority changes, a monitoring assistant can subscribe to the Hub event stream or receive signed webhooks. Both transports share the same event ID. See [unattended events](#unattended-events).

To expose retained reports to all clients of this MCP server, set `--cito-messages-config <file>` or `FLEET_CITO_MESSAGES_CONFIG` to a JSON file on the Hub host. Name each trusted Cito Hub exactly as configured and give the absolute path to its running Hub database. The optional `sqliteBin` selects an executable when `sqlite3` is outside the service PATH.

```json
{"hubs":{"home":"/home/alice/.cito/home-hub/hub.sqlite"}}
```

The MCP process reads committed SQLite data on demand. The snapshot, TV stream and telemetry recorder keep their current payloads. The message list accepts `to_kind: "human"`, an exact native recipient `to`, and inclusive `since_ts`. Follow `next_cursor` with the same filters; save `high_water_seq` after reading the last page and use it as `after_seq` on the next poll. Fetch a report with `{"hub":"home","view":"get","cito_signal_id":"sig_123"}`. Concatenate the `message` from each page until `next_cursor` is null. Bodies retain line breaks and use the existing credential scrubber. Reading a report leaves its acknowledgment unchanged. Hub retention determines availability; extending retention applies to surviving and future messages.

For a shared Tailnet deployment, replace the example hostname with the workstation's Tailscale DNS name. Run the MCP process alongside the hub and publish it through Tailscale Serve.

```sh
fleet-mcp --hub http://127.0.0.1:4790 --bind 127.0.0.1 --port 4791 --allowed-hosts workstation.example.ts.net --allowed-origins https://workstation.example.ts.net:4791
# In another shell on the same host:
tailscale serve --bg --https=4791 http://127.0.0.1:4791
```

Register the Streamable HTTP endpoint in each client that needs it.

```sh
pi mcp add fleet --url https://workstation.example.ts.net:4791/mcp
codex mcp add fleet --url https://workstation.example.ts.net:4791/mcp
```

## Unattended events

Add an `events` object to the Hub JSON config to record transitions while the dashboard is closed. The Hub owns the journal and shares its existing Rex inventory and event subscriptions with viewers. Thermal alerts read the recorder archive at its normal sampling interval. Personal Human messages come from the explicitly configured Hub database with a read-only cursor (default poll every two seconds). The first observation establishes a baseline. Following a restart the Hub resumes from durable source checkpoints. Rex can report only states it actually observes.

```json
{
  "events": {
    "db": "/home/alice/.local/share/fleet-hub/events/events.sqlite",
    "retentionDays": 7,
    "cito": { "hub": "Personal", "db": "/home/alice/.cito/personal-hub/hub.sqlite" },
    "thermal": { "highC": 85, "recoverC": 80, "durationMs": 180000 },
    "unreachable": { "durationMs": 30000 },
    "webhooks": [{
      "id": "oncall",
      "url": "https://alerts.example.com/fleet",
      "types": ["agent.blocked", "agent.error", "cito.human_message"],
      "secretEnv": "FLEET_ONCALL_SECRET",
      "signatureHeader": "X-Fleet-Signature",
      "quietHours": { "timeZone": "Asia/Singapore", "start": "01:30", "end": "09:00" }
    }]
  }
}
```

Configure the existing top-level `history` reader for temperature events. `events.types` can select any subset of the following events. The default enables Rex events and all configured Cito and temperature sources. Each webhook can narrow the selection.

| Events | Trigger and payload |
| --- | --- |
| `cito.human_message` | New Personal signal addressed to a registered Human. Includes native sequence, signal ID, sender and short preview. |
| `agent.blocked`, `agent.error` | An observed session enters the state. Includes host, panel key, callsign, project and available status summary. |
| `plan.phase_completed`, `plan.completed` | A phase finishes, the completed-phase count increases, or the overall plan changes to complete. Includes the project and phase identity when available. |
| `host.unreachable`, `host.reachable` | Repeated failed Rex endpoint checks spanning 30 seconds, followed by a successful observation. |
| `host.high_temperature`, `host.temperature_recovered` | Valid CPU readings at or above 85 °C span three minutes, then a reading reaches 80 °C or lower. Gaps break pending alerts. |

**SSE.** Connect to the Hub port using `GET /api/events/stream`. A new connection starts at the current tail and receives an initial cursor. The stream sends an event only on a matching transition, plus a heartbeat comment every 15 seconds. Save the last processed SSE ID unchanged. Send it back in `Last-Event-ID` to resume strictly after that event, including across Hub restarts. Multiple types can be comma-separated in `?types=`. Event subscribers have their own connection budget and never count as dashboard viewers.

```sh
curl -N 'http://workstation:4790/api/events/stream?types=agent.blocked,agent.error'
curl -N -H "Last-Event-ID: $LAST_PROCESSED_ID" http://workstation:4790/api/events/stream
```

IDs contain a journal UUID and increasing sequence. Each JSON body has `event_id`, `event_seq`, `type`, `ts_ms` and `data`. A cursor outside the retained range, ahead of the tail, or belonging to another journal returns HTTP 410 with `oldest_cursor` and `latest_cursor`. Resume from the oldest cursor for all retained events, or reconcile current state and use the latest cursor.

**Webhook.** Each configured destination starts at the tail on first registration. A successful 2xx response advances its persistent cursor. Network errors, HTTP 408, 429 and 5xx receive up to eight total attempts with backoff. Delivery is at least once during retries: receivers should store the `Idempotency-Key` (the event ID) before acknowledging. With `secretEnv` configured, verify the signature header `t=<unix_seconds>,v1=<hex>` as HMAC-SHA256 over the UTF-8 bytes of the decimal timestamp, a period and the raw request body. The same event can acquire a new signature timestamp on retry. `/health` reports event source health, the latest sequence, subscriptions and delivery failures by destination ID.

The Hub can POST to private or public HTTPS receivers using its outbound connection. If the URL is a credential, use `"urlEnv": "FLEET_WEBHOOK_URL"` in place of `url`. Set that variable and the signing secret in the Hub process environment. A systemd user service can load an owner-only file with `EnvironmentFile=%h/.config/fleet-hub/webhook.env`.

Use `"waitForSecret": true` with `secretEnv` to register a destination before provisioning its signing secret. While waiting, `/health` lists its ID with `state: "awaiting_secret"` and Fleet sends zero requests to it. Set the variable in the Hub service environment and restart the Hub to activate delivery. A new destination starts at the journal tail when first activated.

Optional `quietHours` applies to one destination. Specify an IANA time zone and local 24-hour times. The start minute is quiet and the end minute allows delivery. Windows can cross midnight. The optional `mode` controls how queued events are handled.

| Mode | Delivery behavior |
| --- | --- |
| `hold` (default) | Pause new deliveries and retries during the window, then resume in journal order. |
| `skip` | Skip each event whose occurrence time (`ts_ms`) falls inside the window, including events discovered after a restart. A pending event from outside the window can resume delivery when the window ends. |

With `"quietHours": {"timeZone":"Asia/Singapore","start":"01:30","end":"09:00","mode":"skip"}`, an 08:59 event stays in the journal for a morning report and a 09:00 event is eligible for a webhook. Each destination has its own checkpoint. Event recording and SSE continue throughout the window.

Host debouncing happens when the Hub records an event and applies to all consumers. For three-minute host alerts set `events.unreachable.durationMs` and `events.thermal.durationMs` to `180000`. Use the webhook's `types` list to select overall plan completion, individual phase completions or recovery notifications independently.

## TV, kiosk, and Tailnet access

The wallboard is grouped by Persona by default. Small teams share a continuous workshop. Larger teams use the Standard roster, which fits up to 24 agents per screen. Scroll mode has an avatar index for inspecting any agent across the workshop. Manual focus and Pause hold the current view. Vectl progress appears at the owning orchestrator’s station. **Following** identifies other agents observing that project. The Cito map highlights the selected agent’s connections, with alerts and recent activity below. A host strip keeps CPU, RAM and load visible even in detail views. Group, Show and Host affect only the roster.

Selection rotates through active agents every 12 seconds and prioritizes urgent sessions every 10 seconds. Selecting an agent pins it for 90 seconds of inactivity. Pause holds the selection until you resume. After three minutes of verified inactivity, an unpinned wallboard shows resting characters. It dims after ten minutes. Missing inventory, stale telemetry, active or waiting sessions, and unread or uncertain Cito data prevent these idle transitions. A small periodic position shift reduces burn-in.

- **Samsung The Frame (browser):** In Samsung Internet, open `http://workstation.local:4790/?mode=tv` (replace the hostname with the hub's LAN address or name). No app sideload is required.
- **Samsung The Frame (Tizen app):** The standalone `deploy/tizen/` wrapper targets `tv-samsung` 6.5+. It uses classic scripts and loads the dashboard in an iframe. From a source checkout, use `deploy/tizen/build-wgt.sh` to stage the app or build a signed `.wgt` with a Tizen signing profile. The package includes the Fleet launcher icon and splash. See [the sideload guide](deploy/tizen/README.md); the wrapper is not part of the npm package.
- **Raspberry Pi kiosk:** With the hub on the Pi, launch `chromium --kiosk 'http://localhost:4790/?mode=tv'` in a desktop session. For a dedicated Wayland kiosk session, run `cage -- chromium --kiosk 'http://localhost:4790/?mode=tv'`. If the hub is elsewhere, substitute its LAN address or name.
- **Tailscale mobile and desktop:** On a hub host joined to your Tailnet, bind to the host's Tailscale IP and add the hostname you will browse with `--allowed-hosts`. From a phone, tablet, or desktop on the same Tailnet, open the hub’s MagicDNS name or Tailnet IP on port `4790`. Leave off `?mode=tv` for the interactive layout. Limit access with Tailnet grants or ACLs; this does not require a public ingress or Funnel.

For LAN access, bind to the hub's LAN IP with `--bind`; the default loopback listener is not reachable from another device. Use a firewall to restrict access to trusted clients. Only use a wildcard bind (`0.0.0.0` or `::`) if listening on all interfaces is intentional and appropriately restricted. `::` can also accept IPv4 connections on dual-stack systems.

### Tizen setup and remote controls

**Scan LAN** checks `/health` on the TV's local IPv4 `/24` without typing an address. Setup distinguishes **Verified Ready Hub** (a valid ready `fleet-hub` response), **Unverified / Auth Required** (`401`, not proof of hub identity), and **No Verified Hub**. The shell auto-connects only when the scan finishes with exactly one verified ready hub and no other candidates. Discovery never sends saved bearer tokens, follows no redirects, and never carries credentials to a new IP after DHCP changes. Authenticated hubs require explicit selection and re-authentication; manual entry remains available.

| Remote | Action |
| --- | --- |
| Arrows | Move to a neighboring station. On an overflowing scroll, Down reaches the avatar index. Up from the first row reaches the controls, passing through page buttons when present. In details, Up and Down scroll, Right advances views and Left returns to the workshop. |
| Idle strip | From the bottom row, press Down and OK. Back restores the previous seat. The temporary view also closes when its pin expires. Choose Show → Idle for a persistent filter. |
| OK | Open Vectl for a plan reporter or Inspect for other agents. In Vectl, cycle projects when available. Otherwise advance to the next view. |
| Channel + / − | Pan the scroll or change roster pages without wrapping. A keyboard can use Page Up / Page Down. |
| Play/Pause or `Space` | Toggle rotation. Live telemetry continues. |
| Top controls | Move between Group, Show, Host, Pause or Resume, and Display. Left from Group wraps to Display. Press OK to open a menu. Down from the top bar returns to the agents. |
| Back or `Esc` | Close an overlay, return to Overview, then release the pin or pause. At the root, Tizen offers Stay or Exit to TV. A standalone browser returns to the dashboard. |

Open **Display** with Up from the first row, then Left and OK. If there are pages, press Up twice. Use Up and Down to choose a setting, Left and Right to change it, then Back to close. The stage updates as you choose. Settings are local to this device and hub address when storage is available.

| Display setting | Choices |
| --- | --- |
| Theme | Day, Night or Auto. Auto uses the device clock, switching to Day at 07:00 and Night at 19:00. |
| Layout | Auto keeps a continuous scroll for smaller teams. Scroll shows up to five seats at once on wide screens or three on narrower screens, with an index for the full team. Standard uses a portrait roster with up to 24 seats per screen. |
| Paper light | Original, Soft or Low. Soft and Low reduce the apparent brightness of Fleet. The TV backlight and system picture settings stay unchanged. |
| Long scroll | Stay holds the view and can surface a sustained alert, Tour browses the workshop, and Manual gives the viewer camera control. |

On Tizen, **Display → TV setup** or Tools opens the native settings. The shell theme travels across hubs. Changing it replaces the dashboard's theme override. **Screen Awake** supports **Smart**, **Always On** and **System Default**. Smart lets the system screensaver run once the display dims. In standalone browser TV mode, `F2` opens Display and `T` switches between Day and Night.

## Security model

- The HTTP API accepts only `GET` and `HEAD`. It cannot control Rex, inject keystrokes, or capture terminal contents. `/health` reports status; `/api/sprites`, `/api/snapshot`, and `/api/stream` serve the read-only dashboard data. `snapshot_rev` identifies the hub snapshot revision. A size-limited stream frame sets `frame_truncated: true` and identifies the dropped sections in `omitted_sections`; an omitted section is not evidence that it was empty.
- The dashboard and TV request compact updates automatically. After the first snapshot, the hub sends changes against the viewer’s last revision whenever this saves bytes. Gzip is negotiated for streams and snapshot downloads. API clients can continue reading full snapshot events from `/api/stream` or opt in with `?format=delta-v1`. See the [wire contract](docs/ARCHITECTURE.md#23-read-only-httpsse-wire-contract--fleetsnapshot).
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

The native CLI, single container, and zero-build browser app remain available alongside the optional Tizen wrapper. A systemd kiosk service remains deferred. Hub-side Rex host auto-discovery, Docker Compose (`docker-compose`), NAS-specific orchestration, a frontend bundler, and a `libghostty` wrapper are out of scope.

The npm tarball includes the manifest, the Fleet CLIs, the Pi extension, hub source, web assets and this README. The Tizen wrapper, tests, design documents, and Dockerfile are available separately in the source checkout. Run `node --test` there to verify the project (SQLite-backed Cito tests skip when `sqlite3` is absent, and Tizen archive/manifest tests skip when `xmllint`, `zip`, or `unzip` is absent), and see `docs/ARCHITECTURE.md` for the wire contract and phased design.
