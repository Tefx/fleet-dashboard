# Fleet TV workshop · Visual QA

## Desktop Web visual QA for 0.15.0

The saved Web review pairs the approved 1586 × 992 renders with 1440 × 900 Chromium captures at device scale 1. The side-by-side comparisons normalize both to 900 pixels wide. A focused register comparison uses 1440 CSS pixels. The captures use synthetic telemetry and the shipped Fleet illustrations.

| State | Full-view comparison | Result |
| --- | --- | --- |
| Four agents, Day | `Compare-04-Day.jpg` | Continuous mountain and desk painting with four aligned stations and two parallel plans. All four agents, their companions, the idle tray, and both hosts fit on the first screen. |
| Ten agents, Night | `Compare-10-Night.jpg` | The three illustrated plan owners sit above seven rows. All ten remain visible with the selected agent's progress, directed Cito routes, and recent messages. |
| Twenty agents, Day | `Compare-20-Day.jpg` | All twenty active rows, four distinct owner plans, selected portrait, directed Cito network, idle portraits, and host readings fit on the first screen. |

The display text uses Iowan Old Style or Georgia. Task text uses the system sans-serif at a smaller size so the table can include the actual host and resource columns. The inspection compared warm paper, midnight blue, state contrast, outline icons, and the original portrait cutouts at reading size. The compact view keeps full plan titles, tooltips, and the phase preview available when the displayed lines elide. The side rail uses real route counts and the selected session's activity.

| Priority | Initial finding | Verified fix |
| --- | --- | --- |
| P1 | Regular portraits were blank because the atlas position resolved outside the portrait. | Day and Night captures show the atlas on active agents, idle agents, companions and Cito peers. The selected large illustration loads from the matching character sheet. |
| P2 | Compact telemetry overlapped, and the last active agent fell below the first screen at 1440 × 900. | Fixed metric columns and shorter owner rows keep names, tasks and counters separate. `Compare-20-Work-Rows.jpg` shows the same region at reading size, and the viewport check sees all twenty rows. |
| P2 | The inspector could push Activity past the first screen in a shallow viewport. | The shorter compact view condenses the portrait and keeps full plan progress in the row and the project preview. The 1024 × 768 capture shows the first activity item and both host readings. The remaining five of twenty active agents are accessible in the roster scrollport. |

Chromium exercised layout and theme persistence, filter changes, Cito selection, opening a plan and the inspector, returning to Overview, and the phone layout. Replay verified three brief 4 → 20 → 4 bursts, one sustained expansion and contraction, and eight Larva launches with intervening waits. It preserved the selected session and its portrait node throughout and reported zero page errors.

**Final result** · passed

## TV visual QA for 0.12.0

Release 0.12.0 · final result: passed

## Visual references and captures

Paths below are relative to the supplied review archive. The six approved design views in `Preview/` are the visual reference. The `Live-` files are browser captures of the working TV view with synthetic rosters. The reference images are 1920 × 1080. The browser viewport was 1920 × 1080 CSS pixels at device scale 1. The captured page spans 1912 × 1080 pixels after the browser gutter. Comparisons use the whole scene plus the portrait line, workbench, first plan row and right rail at reading size. Time, route topology, selected agent and incoming data vary.

| State | Source | Implementation | Assessment |
| --- | --- | --- | --- |
| Three, daylight | `Preview/Fleet-03-Day.jpg` | `Live-3-Day.jpg` | The orange sun, skyline and continuous bench meet the identity row. The owner keeps a live progress meter, last completion and next phase. |
| Three, night | `Preview/Fleet-03-Night.jpg` | `Live-3-Night.jpg` | The moon and deep sky carry across all stations. Labels and mail sit clear of faces. |
| Ten, daylight | `Preview/Fleet-10-Day.jpg` | `Live-10-Day.jpg` | Four plan owners share the top row. The two lower rows retain role, state, assignment and telemetry. |
| Ten, night | `Preview/Fleet-10-Night.jpg` | `Live-10-Night.jpg` | Warm text and green instruments remain distinct from red alerts. The human recipient has a dedicated lane. |
| Twenty, daylight | `Preview/Fleet-20-Day.jpg` | `Live-20-Day.jpg` | Five rows preserve space for four parallel plans and the two-host strip. |
| Twenty, night | `Preview/Fleet-20-Night.jpg` | `Live-20-Night.jpg` | Compact portraits retain adjacent state text. The selected agent, routes and activity remain visible. |

## Findings and verification

| Priority | Observation and change | Follow-up evidence |
| --- | --- | --- |
| P1 | A dock style shifted the stage. Scoped layout styles restored roughly 51 px side margins. Tall phase titles also competed with names. Separate identity tracks and measured secondary text keep the role above the task. | `Live-3-Day.jpg`, `Live-4-Day.jpg`, `Live-10-Day.jpg` |
| P1 | Long names in dense rows lost width to other metadata. Independent identity and work rows now share height according to plan ownership. Checked station and work area bounds at 10, 20, 21 and 24 seats. | `Live-20-Day.jpg`, `Live-21-Day.jpg`, `Live-24-Night.jpg` |
| P2 | Separate portrait edges broke up the landscape. The reference trio uses a pair of continuous illustrations. Other parties share a panorama and a foreground bench across individually placed characters. | `Live-3-Night.jpg`, `Live-4-Day.jpg`, `Live-5-Night.jpg` |
| P2 | A rectangular selection outline competed with the illustration. A day or night bookmark, accented name and matching detail mark now identify manual focus. Cross-row routes use lighter dashed strokes. The first click on a collapsed control also works without shifting its target. | `Live-3-Selected.jpg`, `Live-5-Focus.jpg`, `Live-20-Selected.jpg` and the browser interaction tests |
| P2 | A previous thinking signal could tint a newer alert. The thinking seal now requires a fresh working state. State text and symbols remain available with motion disabled. | The status transition test in `test/wall.test.mjs` covers working, thinking, blocked and stale in order. |

## Scope and limits

Checked the six grouping modes, automatic and manual focus, owner selection, idle access, remote navigation, theme changes and changing headcounts. Browser coverage includes 720p, 1080p and 4K layouts, plus the Tizen shell bridge in Chromium. The final dense preview reported no browser errors. Hardware testing on a physical television remains open.

Layered combinations can have softer edges than the dedicated trio, particularly at night. Some long phase labels and summaries use ellipses for dense groups. **OK** opens Inspect or Vectl for details. The review archive excludes private fleet data.
