# Fleet workshop

The first screen should answer four questions at a glance. Who needs a response? What is moving? Who is working together? Which machine is under pressure?

## Attention and layout

A station represents one session. A character indicates its role. The name, project and host distinguish multiple people in the same role. The active selection drives the context pane, activity and highlighted routes. The project pin is independent. CPU, RAM and load stay in the host strip.

| Situation | Expected behavior |
| --- | --- |
| Two or three active sessions | Expand the portraits and add useful task, team or memory context when space allows. |
| Growing team | Balance the number of stations in each row. Narrow the gaps and reduce secondary text before shrinking names. TV distributes more than 24 stations across pages. |
| Blocked, failed or unattended | Keep the station on the floor. The attention control reaches the question and Rex location. |
| Working or waiting | Keep the station on the floor, including subagent and reminder waits. |
| Just finished | Show Done during the hub's five-minute window. Recent phase completions have their own observation window. |
| Idle in a busy fleet | Put the character and name in the idle strip. A new task, reminder or unread receipt brings the session back. The phone puts these rows in a foldable At rest section. |
| Idle with responsibilities | Keep incomplete plan owners, recent owner completions, active tools, in-flight work, child agents, reminders, stale sessions and unread inboxes visible. |
| Everyone is idle | Keep the roster available. TV quiet mode requires the complete fleet to qualify. |
| Searching or requesting a state | Include matching resting agents in the results. A compact desktop list shows the complete filtered roster. |
| Missing or unreliable mail data | Do not infer a clear inbox from a dropped or stale feed. The optional integration may be disabled. |

## Reading a station

Portraits, names and the tops of work areas line up across each row, even if only one station has a long phase title. Fleet keeps the status text visible while the artwork moves.

| Signal | Portrait |
| --- | --- |
| Working | Look down at a role-specific tool. The orchestrator traces a map, the engineer types and the forgemaster strikes a core. |
| Thinking | Look up toward a thought bubble. This requires a live thinking signal. A configured reasoning level never triggers it. |
| Waiting | Tilt toward companions. An hourglass marks a subagent wait and a clock marks a reminder. |
| Needs input | Raise a hand under a question mark. |
| Error or unattended | Show a red warning or an orange flag for claimed work without supervision. |
| Done | Smile with a check. A single hop marks an observed transition from work or waiting. |
| Idle or stale | Close the eyes under a moon when idle. A faded portrait with a crossed-out connection marks stale data. |

An incoming Cito signal briefly moves the recipient and envelope. A fresh, timestamped inbound receipt must identify the same visible session across observations. Initial loads, replay and recovery only establish a baseline. Companion portraits represent specialties and counts without implying a run state.

The workshop reduces secondary motion above four stations. Above twelve, working stations keep the moving base and only the selected character performs the full action. Pause, stale data and reduced motion leave the static cues intact. The Persona guide accepts links such as `/?view=crew&portrait=vectl-orchestrator&pose=working`.

## Group and selection

Grouping arranges the visible agents. It leaves project ownership, host telemetry and Cito identities intact. Group names appear on stations. A number beside a name counts the members of that group on the main floor, including other TV pages. The small color mark provides a second cue. Several groups can share a color.

| Mode | Identity and order |
| --- | --- |
| Persona | Default. Canonical aliases share a group. Unknown roles keep their original identities. Orchestrators lead, followed by role name. Equivalent seats can move closer to collaborators. |
| Urgency | Needs attention, working, waiting, done and idle. Specific failure or wait reasons remain visible. |
| Session | Host and session ID, with a label fallback. Disambiguate equal labels to avoid merging distinct sessions. |
| Host | Explicit machine ID, including a machine named `all`. |
| Mission / Repo | Host, repository and checkout path. Fall back to the reported project, then the panel identity. Distinguish parallel checkouts with short suffixes. |
| Ungrouped / Flat list | One priority-ordered roster with no group labels. |

Use **G** to open the menu. Arrows and Home or End move through it. Enter applies and Escape cancels. The group count beside Vectl on desktop jumps to the first member of a group. List headings fold and unfold. Search temporarily expands matching groups. The URL carries the grouping choice across reloads and desktop or TV navigation. A fresh URL defaults to Persona.

TV reserves separate space for the name, role and status above each task. The portrait fits the remaining height. Remote shortcuts appear after a key press and disappear after five seconds without input. Alerts and connection notices stay visible. Showing or hiding shortcuts keeps the stations and host strip in place.

On TV, use Up to reach Group, then OK to choose. From the bottom row, Down and OK open the idle strip. Back returns to the previous seat. When the temporary pin expires, the active roster returns. **Show → Idle** is a persistent filter and includes all idle sessions. A paused selection keeps its session identity even if another agent takes over the same terminal panel.

## Signals and project ownership

- A numbered envelope opens incoming unread previews for that agent. A network actor selects both sides of its conversations. Selecting a route filters by the pair. Select it again to clear.
- The shared Human recipient has a dedicated row and outer branches. The center is reserved for peer traffic. Each branch has a direction control. Received and sender counts describe incoming previews in the current feed of up to 30 signals. When there are no incoming previews, the header shows the Human route count and explains the empty inbox. Total unread is independent.
- Only a proven panel binding can link a character to a listener. A pair with unknown unread direction stays ambiguous. The complete network retains peers that have no visible station.
- Vectl progress appears once at the owning orchestrator. Observers link to the owner. Open Vectl for an unowned plan, older totals, dependencies and locked steps. The recent window defaults to 15 minutes. Previously completed phases never acquire a fabricated completion time.
- Larva companions show roles and multiplicities. Nunc shows the available memory count and a short preview where space permits. Open Inspect for the full reported information.
- Hosts and Pulse retain their full histories and filters. A host shortcut opens the corresponding host. The guide has independent role filters and a recognition exercise.

## Regression checks

Use `npm test` for the model, geometry, state machines, compatibility checks and fake-DOM remote scenarios. The optional browser suite in `test/live-smoke.test.mjs` covers the following transitions.

| Surface | Checks |
| --- | --- |
| Workshop | Resize across two, three, twelve and twenty-four agents, then shrink. Retain the selected owner, all active plans and visible host readings. Check row alignment to one CSS pixel on desktop, tablet and TV. |
| Group and search | Switch all six modes, jump to a group, search an empty result and a matching project, filter idle, then inject a reminder. |
| Phone | Fold and reopen resting agents. Open the owner from an observer. Refresh with a simultaneous alert and verify the same plan stays selected. |
| Vectl and Inspect | Follow dependencies, lock a plan, receive new progress, reconnect, inspect the team and return to the initiating session. |
| Cito | Mix read, unread, incoming, outbound and reciprocal traffic. Compare actor, route and ledger counts before and after filters. Check the workshop and full TV workbench. |
| TV | Exercise directional focus, paging, pause, idle return, pin expiry, vanished sessions, quiet mode, setup and the Tizen iframe bridge. |
| Transport | Recover truncated frames and SSE interruptions. Preserve a newer snapshot over an older response. Keep authentication on protected assets. |

Browser emulation covers layout and remote events. Physical TV checks still matter for viewing distance, key repeat, display scaling and power management.
