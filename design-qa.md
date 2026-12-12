# Fleet TV workshop · Visual QA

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
