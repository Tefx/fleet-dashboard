---
version: alpha
name: "Fleet Dashboard — Precision Instrument Wallboard"
description: "Borderless dark-slate telemetry design system for zero-build ES2020 web, tablet, mobile, and 4K/1080p TV wallboard surfaces."
colors:
  ground: "#0B0E14"
  surface: "#111620"
  row-selected: "#161E2C"
  urgent-surface: "#241920"
  line: "#1E293B"
  meter-track: "#293548"
  chart-grid: "#334155"
  primary: "#7DD3FC"
  secondary: "#9FB0C7"
  tertiary: "#C4B5FD"
  on-surface: "#EDF2FA"
  text: "#EDF2FA"
  muted: "#9FB0C7"
  subtle: "#7F92AC"
  accent: "#7DD3FC"
  good: "#6EE7B7"
  warning: "#FCD34D"
  danger: "#FDA4AF"
  error: "#FDA4AF"
  violet: "#C4B5FD"
  focus: "#93C5FD"
  cpu: "#67E8F9"
  ram: "#C4B5FD"
  gallery-dim-ground: "#080B10"
  gallery-dim-surface: "#0E131B"
  gallery-dim-row-selected: "#131A26"
  gallery-dim-urgent-surface: "#1E161C"
  gallery-dim-line: "#1C2533"
  gallery-dim-meter-track: "#243042"
  gallery-dim-chart-grid: "#222C3B"
  gallery-dim-text: "#A8B6CA"
  gallery-dim-muted: "#8B9BB2"
  gallery-dim-subtle: "#7D8EA6"
  gallery-dim-accent: "#7DB4D8"
  gallery-dim-good: "#7EB89A"
  gallery-dim-warning: "#C9A679"
  gallery-dim-danger: "#CA989E"
  gallery-dim-violet: "#A99ACA"
  gallery-dim-focus: "#8EC2E6"
  gallery-dim-cpu: "#7EB8CE"
  gallery-dim-ram: "#A99ACA"
typography:
  tv-4k-masthead:
    fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: 40px
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: -0.01em
  tv-4k-row-title:
    fontFamily: "ui-monospace, 'SFMono-Regular', Menlo, Consolas, monospace"
    fontSize: 34px
    fontWeight: 650
    lineHeight: 1.2
    fontFeature: "'tnum' 1"
  tv-4k-body:
    fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: 28px
    fontWeight: 400
    lineHeight: 1.25
  tv-4k-telemetry:
    fontFamily: "ui-monospace, 'SFMono-Regular', Menlo, Consolas, monospace"
    fontSize: 24px
    fontWeight: 500
    lineHeight: 1.2
    fontFeature: "'tnum' 1"
  tv-masthead:
    fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: 22px
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: -0.01em
  tv-workbench-title:
    fontFamily: "ui-monospace, 'SFMono-Regular', Menlo, Consolas, monospace"
    fontSize: 22px
    fontWeight: 650
    lineHeight: 1.2
    fontFeature: "'tnum' 1"
  tv-row-title:
    fontFamily: "ui-monospace, 'SFMono-Regular', Menlo, Consolas, monospace"
    fontSize: 19px
    fontWeight: 650
    lineHeight: 1.2
    fontFeature: "'tnum' 1"
  tv-body:
    fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: 17px
    fontWeight: 400
    lineHeight: 1.25
  tv-telemetry:
    fontFamily: "ui-monospace, 'SFMono-Regular', Menlo, Consolas, monospace"
    fontSize: 16px
    fontWeight: 500
    lineHeight: 1.2
    fontFeature: "'tnum' 1"
  web-masthead:
    fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: 18px
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: -0.01em
  web-workbench-title:
    fontFamily: "ui-monospace, 'SFMono-Regular', Menlo, Consolas, monospace"
    fontSize: 17px
    fontWeight: 650
    lineHeight: 1.25
    fontFeature: "'tnum' 1"
  web-row-title:
    fontFamily: "ui-monospace, 'SFMono-Regular', Menlo, Consolas, monospace"
    fontSize: 15px
    fontWeight: 650
    lineHeight: 1.25
    fontFeature: "'tnum' 1"
  web-body:
    fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.35
  web-telemetry:
    fontFamily: "ui-monospace, 'SFMono-Regular', Menlo, Consolas, monospace"
    fontSize: 13px
    fontWeight: 500
    lineHeight: 1.25
    fontFeature: "'tnum' 1"
  section-hairline-label:
    fontFamily: "ui-monospace, 'SFMono-Regular', Menlo, Consolas, monospace"
    fontSize: 12px
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: 0.04em
    fontFeature: "'tnum' 1"
spacing:
  none: 0px
  xxs: 2px
  xs: 4px
  sm: 8px
  md: 12px
  lg: 16px
  xl: 24px
  touch-min: 44px
  masthead-web: 42px
  masthead-tv: 44px
  masthead-tv-4k: 84px
  row-active-compact: 62px
  row-active-web: 68px
  row-active-tv: 72px
  row-active-tv-4k: 140px
  row-idle-web: 28px
  row-idle-tv: 30px
  row-idle-tv-4k: 56px
  host-row-web: 30px
  host-row-tv: 32px
  host-row-tv-4k: 60px
  cito-min-compact: 156px
  cito-min-850: 170px
  cito-min-1080: 200px
  cito-min-4k: 440px
rounded:
  none: 0px
  xs: 2px
  sm: 4px
  md: 6px
  full: 9999px
components:
  masthead:
    backgroundColor: "{colors.ground}"
    textColor: "{colors.text}"
    typography: "{typography.web-masthead}"
    height: "{spacing.masthead-web}"
    padding: 0px
    rounded: "{rounded.none}"
  masthead-dim:
    backgroundColor: "{colors.gallery-dim-ground}"
    textColor: "{colors.gallery-dim-text}"
    typography: "{typography.tv-masthead}"
    height: "{spacing.masthead-tv}"
    padding: 0px
    rounded: "{rounded.none}"
  hairline-divider:
    backgroundColor: "{colors.line}"
    textColor: "{colors.subtle}"
    typography: "{typography.section-hairline-label}"
    height: 22px
    rounded: "{rounded.none}"
  hairline-divider-dim:
    backgroundColor: "{colors.gallery-dim-line}"
    textColor: "{colors.gallery-dim-subtle}"
    typography: "{typography.section-hairline-label}"
    height: 22px
    rounded: "{rounded.none}"
  control-chip:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    typography: "{typography.web-telemetry}"
    height: 32px
    padding: 6px
    rounded: "{rounded.sm}"
  control-chip-dim:
    backgroundColor: "{colors.gallery-dim-surface}"
    textColor: "{colors.gallery-dim-text}"
    typography: "{typography.tv-telemetry}"
    height: "{spacing.touch-min}"
    padding: 10px
    rounded: "{rounded.sm}"
  control-chip-focused:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.focus}"
    height: "{spacing.touch-min}"
    padding: 10px
    rounded: "{rounded.sm}"
  control-chip-focused-dim:
    backgroundColor: "{colors.gallery-dim-surface}"
    textColor: "{colors.gallery-dim-focus}"
    height: "{spacing.touch-min}"
    padding: 10px
    rounded: "{rounded.sm}"
  agent-row-active:
    backgroundColor: "{colors.ground}"
    textColor: "{colors.text}"
    typography: "{typography.web-row-title}"
    height: "{spacing.row-active-web}"
    padding: 6px
    rounded: "{rounded.xs}"
  agent-row-selected:
    backgroundColor: "{colors.row-selected}"
    textColor: "{colors.accent}"
    typography: "{typography.web-row-title}"
    height: "{spacing.row-active-web}"
    padding: 6px
    rounded: "{rounded.xs}"
  agent-row-selected-dim:
    backgroundColor: "{colors.gallery-dim-row-selected}"
    textColor: "{colors.gallery-dim-accent}"
    typography: "{typography.tv-row-title}"
    height: "{spacing.row-active-tv}"
    padding: 6px
    rounded: "{rounded.xs}"
  agent-row-urgent:
    backgroundColor: "{colors.urgent-surface}"
    textColor: "{colors.warning}"
    typography: "{typography.web-row-title}"
    height: "{spacing.row-active-web}"
    padding: 6px
    rounded: "{rounded.xs}"
  agent-row-urgent-dim:
    backgroundColor: "{colors.gallery-dim-urgent-surface}"
    textColor: "{colors.gallery-dim-warning}"
    typography: "{typography.tv-row-title}"
    height: "{spacing.row-active-tv}"
    padding: 6px
    rounded: "{rounded.xs}"
  agent-row-error:
    backgroundColor: "{colors.urgent-surface}"
    textColor: "{colors.danger}"
    typography: "{typography.web-row-title}"
    height: "{spacing.row-active-web}"
    padding: 6px
    rounded: "{rounded.xs}"
  agent-row-error-dim:
    backgroundColor: "{colors.gallery-dim-urgent-surface}"
    textColor: "{colors.gallery-dim-danger}"
    typography: "{typography.tv-row-title}"
    height: "{spacing.row-active-tv}"
    padding: 6px
    rounded: "{rounded.xs}"
  agent-row-sub-wait:
    backgroundColor: "{colors.ground}"
    textColor: "{colors.violet}"
    typography: "{typography.web-telemetry}"
    height: "{spacing.row-active-web}"
    padding: 6px
    rounded: "{rounded.xs}"
  agent-row-sub-wait-dim:
    backgroundColor: "{colors.gallery-dim-ground}"
    textColor: "{colors.gallery-dim-violet}"
    typography: "{typography.tv-telemetry}"
    height: "{spacing.row-active-tv}"
    padding: 6px
    rounded: "{rounded.xs}"
  agent-row-idle:
    backgroundColor: "{colors.ground}"
    textColor: "{colors.muted}"
    typography: "{typography.web-telemetry}"
    height: "{spacing.row-idle-web}"
    padding: 4px
    rounded: "{rounded.none}"
  agent-row-idle-dim:
    backgroundColor: "{colors.gallery-dim-ground}"
    textColor: "{colors.gallery-dim-muted}"
    typography: "{typography.tv-telemetry}"
    height: "{spacing.row-idle-tv}"
    padding: 4px
    rounded: "{rounded.none}"
  progress-meter:
    backgroundColor: "{colors.meter-track}"
    textColor: "{colors.good}"
    width: 48px
    height: 6px
    rounded: "{rounded.xs}"
  progress-meter-dim:
    backgroundColor: "{colors.gallery-dim-meter-track}"
    textColor: "{colors.gallery-dim-good}"
    width: 48px
    height: 6px
    rounded: "{rounded.xs}"
  host-strip-row:
    backgroundColor: "{colors.ground}"
    textColor: "{colors.text}"
    typography: "{typography.web-telemetry}"
    height: "{spacing.host-row-web}"
    padding: 4px
    rounded: "{rounded.none}"
  sparkline-grid:
    backgroundColor: "{colors.chart-grid}"
    textColor: "{colors.text}"
    width: 110px
    height: 1px
    rounded: "{rounded.none}"
  sparkline-grid-dim:
    backgroundColor: "{colors.gallery-dim-chart-grid}"
    textColor: "{colors.gallery-dim-text}"
    width: 110px
    height: 1px
    rounded: "{rounded.none}"
  sparkline-cpu:
    backgroundColor: "{colors.ground}"
    textColor: "{colors.cpu}"
    width: 110px
    height: 22px
    rounded: "{rounded.none}"
  sparkline-cpu-dim:
    backgroundColor: "{colors.gallery-dim-ground}"
    textColor: "{colors.gallery-dim-cpu}"
    width: 110px
    height: 22px
    rounded: "{rounded.none}"
  sparkline-ram:
    backgroundColor: "{colors.ground}"
    textColor: "{colors.ram}"
    width: 110px
    height: 22px
    rounded: "{rounded.none}"
  sparkline-ram-dim:
    backgroundColor: "{colors.gallery-dim-ground}"
    textColor: "{colors.gallery-dim-ram}"
    width: 110px
    height: 22px
    rounded: "{rounded.none}"
  cito-unread-badge:
    backgroundColor: "{colors.ground}"
    textColor: "{colors.violet}"
    height: 20px
    padding: 4px
    rounded: "{rounded.full}"
  sprite-web:
    size: 40px
    rounded: "{rounded.none}"
  sprite-tv:
    size: 60px
    rounded: "{rounded.none}"
  sprite-tv-4k:
    size: 120px
    rounded: "{rounded.none}"
---

# Fleet Dashboard — Design System Specification

## Overview

### Aesthetic Direction: Precision Instrument Wallboard

`fleet-dashboard` is a read-only multi-host agent observability wallboard and interactive inspector spanning living-room 4K TVs (`?mode=tv`), desktop monitors, laptops, iPad Pro 11", iPad mini 8.3", and mobile phones (`/`). Its visual language is **Precision Instrument Wallboard**—modeled directly on the information density, typographic alignment, and effortless scannability of a high-craft terminal HUD rather than consumer SaaS card grids.

- **`[SHARP]` Typography, Color, and Alignment Over Box Clutter**: Visual hierarchy is carried by crisp tabular monospace columns (`font-variant-numeric: tabular-nums`), semantic foreground color, `2px`–`3px` left state accents, and `1px` slate hairlines (`#1E293B`). Rounded pill borders around inline telemetry counters, status words, cost figures, and role labels ("pill-soup") are strictly prohibited (`avoidFor`: wrapping `Blocked`, `Work`, `$cost`, `sub`, `rem`, `Nunc`, `Cito`, or `host` strings in `border-radius: 999px` bordered pills).
- **`[SHARP]` Single-Column Full-Width Fleet Stage**: The agent roster is always a **1-column full-width list** inside the Left Stage (and on portrait tablets/phones), never a 2-column card grid. Active agents render 3 aligned horizontal lines beside a crisp integer-scaled `20×20` pixel-art sprite; idle agents collapse to a single `28–30px` (`56px` on native 4K `DPR=1`) aligned tabular line so 12–16 agents remain legible simultaneously with zero headline truncation or vertical card collision.
- **`[SHARP]` Zero-Cannibalization Spatial Partitioning**: Host telemetry lives as a compact **Left-Bottom Host Telemetry Strip** (`1` aligned tabular line + `110×22px` inline `<canvas>` 15-minute dual-line sparkline per host, up to 3 hosts in `?mode=tv`), freeing the entire Right-Bottom pane (`36%` height) exclusively for **Cito Mesh** so neither host sparklines nor peer topology can ever crush the other.
- **`[SHARP]` Single Sprite Authority**: Pixel-art sprites animate directly inside Left Stage active rows (`40×40px` `2×`, `60×60px` `3×`, or `120×120px` `6×` integer multiples of `20×20`). The Right Workbench (`Inspect` / TV Workbench) omits the redundant `120×120` duplicate hero sprite (`avoidFor`: stealing horizontal width from `$cost`, `CTX`, `Turns`, and `Git` vitals in the Right Workbench).

### Binding Architectural & Runtime Guardrails

1. **`[SHARP]` Read-Only Surface**: Only `GET` and `HEAD` endpoints exist (`/health`, `/api/sprites`, `/api/snapshot`, `/api/stream`). Never render action buttons that imply focus-jumping, terminal capture, keystroke injection, agent restart, or plan mutation (`[Open Pane]` from local terminal HUDs is intentionally omitted on web/TV).
2. **`[SHARP]` Zero-Build ES2020 & Chromium M85 / Samsung Internet 2021+ / Tizen 6.5+ Safety**:
   - **JavaScript**: Strict ES2020 modules with zero external runtime dependencies. Forbid `.at()`, `Object.hasOwn()`, `structuredClone()`, `Array.prototype.toSorted()`, `Array.prototype.findLast()`, `String.prototype.replaceAll()` only if unverified (M85 supports `replaceAll`, keep ES2020 clean), `Intl.Segmenter`, and RegExp `/v` flag. Render dynamic strings exclusively via `node.textContent`, Canvas `fillText()`, or `document.createElementNS('http://www.w3.org/2000/svg', ...)`—never `innerHTML`, `outerHTML`, or `insertAdjacentHTML`.
   - **CSS & SVG**: Use progressive viewport sizing (`height: 100vh; height: 100dvh;`). Forbid `:has()`, `color-mix()`, native CSS nesting, logical `inset` shorthand (use explicit `top` / `right` / `bottom` / `left`), `backdrop-filter: blur()`, `box-shadow` glow blurs on animated elements, and SVG `<feGaussianBlur>`.
3. **`[SHARP]` Optional Ecosystem Silent Degradation**: `pi-larva`, `vectl`, `pi-nunc`, and `cito` degrade silently when absent (`persona` falls back to default engineer badge, `subagents` to `[]`, `plan` section omitted when `panel.plan == null`, `nunc` section omitted when `panel.nunc == null`, right-bottom `#cito` hidden in `?mode=tv` when `hasCito(snapshot.cito) === false` so Right Workbench expands cleanly to `100%` height). Never display installation banners or setup prompts; show a single muted sentence only when a user explicitly opens an empty `Plan` or `Cito` tab in `/`.
4. **`[SHARP]` Public Repository Hygiene**: All UI copy, fallback labels, examples, and documentation must remain strictly in English using generic identifiers (`alice`, `workstation`, `buildbox`, `gpu-node`, `project-alpha`, `https://rex.example.com`).

---

## Colors

### Matte Dark-Slate Palette & Semantic Roles

`fleet-dashboard` uses an OLED/QLED-friendly matte slate canvas (`#0B0E14`) paired with high-luminance semantic ink tokens so state transitions pop immediately from 10 feet without border boxes.

- **`ground` (`#0B0E14`) `[SHARP]`**: Primary viewport background, inactive row background, sparkline background, and SVG edge-crossing underlay stroke.
- **`surface` (`#111620`) `[SHARP]`**: Subtle container tone for interactive `<select>` / `<button>` controls and recessed meter tracks; never used to wrap individual telemetry words.
- **`row-selected` (`#161E2C`) `[SHARP]`**: Full-width highlight fill for the currently focused/selected row in Left Stage (paired with a `3px` left accent bar).
- **`urgent-surface` (`#241920`) `[SHARP]`**: Subtle warm plum-amber tint exclusively for rows in `blocked`, `error`, or `unattended` states (`avoidFor`: `working`, `sub_wait`, or `done` rows).
- **`line` (`#1E293B`) `[SHARP]`**: `1px` structural hairlines between major panes, group dividers (`── 👑 Orchestrators ──`), and row separators.
- **`text` (`#EDF2FA`) / `muted` (`#9FB0C7`) / `subtle` (`#7F92AC`) `[SHARP]`**: Three-tier neutral hierarchy—`text` for `[#idx] repo:branch`, callsigns, and numeric readings; `muted` for activity headlines, secondary metadata, and idle rows; `subtle` for hairline group labels, timestamps, and quiet Cito edges.
- **Semantic State & Signal Tokens `[SHARP]`**:
  - `accent` (`#7DD3FC`): Active `working` state (`⚡ Work`), normal context fill (`< 65%`), selected tab indicator, and active Fleet Pulse highlight.
  - `violet` / `ram` (`#C4B5FD`): `sub_wait` (`📡 Sub`) and `rem_wait` (`⏰ Wait`) states, RAM sparkline series, and unread Cito signal badges/edges (`●U`).
  - `good` (`#6EE7B7`): `done` state (`🎉 Done`), completed Vectl plan segments, and `nominal` (`●`) host health.
  - `warning` (`#FCD34D`): `blocked` (`🛑 Blocked`) and `unattended` (`⚠️ Unattended`) states, claimed Vectl plan segments, elevated (`▲`) host health, swap/memory pressure warnings, low prompt-cache (`< 25%`), and `STALE` badges.
  - `danger` (`#FDA4AF`): `error` (`❌ Error`) state, high context utilization (`>= 85%`), and overloaded (`🔥`) / critical host pressure.
  - `cpu` (`#67E8F9`): CPU sparkline series and recent live Cito edges/packets.
  - `focus` (`#93C5FD`): `3px` solid keyboard and TV D-pad focus outline (`outline-offset: 2px`).

### Verified WCAG AA Contrast Matrix (`>= 4.5:1` Mandatory Floor)

In `--gallery-dim` mode (activated in `?mode=tv` after `10m` continuous verified full-idle), root `opacity` is **never** reduced (`[SHARP]`, `avoidFor`: `opacity: 0.55` on `html` or `body`, which destroys focus-ring visibility and sub-4.5 contrast). Instead, `:root.gallery-dim` swaps semantic palette tokens while preserving `>= 5.23:1` contrast across all foreground/background pairs:

| Token Role | Standard Hex | Contrast on `ground` (`#0B0E14`) | Contrast on `row-selected` (`#161E2C`) | `--gallery-dim` Hex | Contrast on `dim-ground` (`#080B10`) | Contrast on `dim-selected` (`#131A26`) |
|---|---|---|---|---|---|---|
| `text` | `#EDF2FA` | `17.18:1` | `14.87:1` | `#A8B6CA` | `9.58:1` | `8.48:1` |
| `muted` | `#9FB0C7` | `8.75:1` | `7.57:1` | `#8B9BB2` | `6.97:1` | `6.17:1` |
| `subtle` | `#7F92AC` | `6.08:1` | `5.26:1` | `#7D8EA6` | `5.90:1` | `5.23:1` |
| `accent` | `#7DD3FC` | `11.59:1` | `10.03:1` | `#7DB4D8` | `8.81:1` | `7.80:1` |
| `good` | `#6EE7B7` | `12.67:1` | `10.97:1` | `#7EB89A` | `8.64:1` | `7.65:1` |
| `warning` | `#FCD34D` | `13.40:1` | `11.59:1` | `#C9A679` | `8.65:1` | `7.66:1` |
| `danger` | `#FDA4AF` | `10.22:1` | `8.84:1` | `#CA989E` | `7.97:1` | `7.06:1` |
| `violet` / `ram` | `#C4B5FD` | `10.46:1` | `9.06:1` | `#A99ACA` | `7.66:1` | `6.78:1` |
| `cpu` | `#67E8F9` | `13.33:1` | `11.53:1` | `#7EB8CE` | `9.04:1` | `8.01:1` |
| `focus` | `#93C5FD` | `10.71:1` | `9.27:1` | `#8EC2E6` | `10.33:1` | `9.15:1` |

Every foreground token also exceeds `5.30:1` against `urgent-surface` (`#241920` standard / `#1E161C` `--gallery-dim`).

---

## Typography

### Dual-Font Instrument Pairing

1. **`[SHARP]` Monospace Tabular Grid (`--font-mono`: `ui-monospace, 'SFMono-Regular', Menlo, Consolas, monospace`)**:
   - Mandatory (`font-variant-numeric: tabular-nums`) for all `[#idx] repo:branch` row titles, `role · Callsign` columns, `host_id` columns, masthead counters, elapsed ages (`37s`, `7h`), vitals readings (`CTX`, `Turns`, `$cost`, `Git ±diff`), step IDs, Fleet Pulse timestamps (`HH:MM:SS`), and Host Telemetry numbers (`CPU 17%`, `RAM 55%`, `Ld 9.8`, `sw4.4G`) so columns align vertically like hardware gauges without jitter when digits tick every second.
2. **`[FLEXIBLE]` Crisp System Sans (`--font-sans`: `system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif`)**:
   - Used for the application title, natural-language activity headlines (`▎ Waiting on subagents`), task intent prose, Nunc memory summaries, Cito signal message previews, and empty-state guidance where proportional kerning maximizes character capacity per line.

### Multi-Tier Responsive Type Scale

| Element | `/` Web & Tablet (`< 2560px`) | `?mode=tv` `1440×850` Wallboard | `?mode=tv` `1920×1080` (or 4K `DPR=2`) | `?mode=tv` Native 4K `3840×2160` (`DPR=1`) |
|---|---|---|---|---|
| Masthead Title | `18px` / `700` | `19px` / `700` | `22px` / `700` | `40px` / `700` |
| Masthead Inline Counters | `13px` / `600` mono | `14px` / `600` mono | `16px` / `600` mono | `28px` / `600` mono |
| Group / Section Hairline Header | `12px` / `600` mono | `13px` / `600` mono | `16px` / `600` mono | `24px` / `600` mono |
| Active Row Line 1 (`repo:branch`) | `15px` / `650` mono | `16px` / `650` mono | `19px` / `650` mono | `34px` / `650` mono |
| Active Row Line 2 (State / Vitals) | `13px` / `500` mono | `14px` / `500` mono | `16px` / `500` mono | `26px` / `500` mono |
| Active Row Line 3 (`▎ Headline`) | `14px` / `400` sans | `14px` / `400` sans | `17px` / `400` sans | `28px` / `400` sans |
| Idle Single-Line Row | `13px` / `450` mono | `14px` / `450` mono | `16px` / `450` mono | `26px` / `450` mono |
| Workbench Focused Title | `17px` / `650` mono | `18px` / `650` mono | `22px` / `650` mono | `36px` / `650` mono |
| Workbench Vitals / DAG / Pulse | `13px` mono / `14px` sans | `14px` mono / `14px` sans | `16px` mono / `17px` sans | `24px` mono / `28px` sans |
| Host Strip & Cito Peer Labels | `13px` / `500` mono | `14px` / `500` mono | `16px` / `500` mono | `24px` / `500` mono |

- **`[SHARP]` 10-Foot Minimum Font Floor**: At `1920×1080` (`?mode=tv`), no visible text node or SVG `<text>` label may render below **`16px`**. On native 4K `3840×2160` (`DPR=1`, `@media (min-width: 2560px) and (min-height: 1400px)`), no visible text node or SVG `<text>` label may render below **`24px`** (matching the exact physical angular size of `12–16px` at `2×` scale so 4K Raspberry Pi Chromium `--kiosk` displays never render microscopic text).

---

## Layout

### Canonical 5-Region Macro Topology (`>= 1024px` Desktop, Tablet Landscape & TV)

```text
┌──────────────────────────────────────────────────────────────────────────────────────────┐
│ MASTHEAD (1 row): Fleet Dashboard   🛑0 ⚡4 📡2 🎉1 💤8 · 🤖3 ⏰1 ⇄5   [Group][Host][Live] │
├─────────────────────────────────────────────┬────────────────────────────────────────────┤
│ LEFT STAGE (52% width, flex: 1 1 0)         │ RIGHT WORKBENCH (48% width, 64% height)    │
│ ── 👑 Orchestrators · 3 ─────────────────── │ [Inspect] [Plan] [Cito] [Hosts]  (or TV)   │
│ [Sprite] [#1] acme-api:main  👑orch·Cyrus w │ [#1] acme-api:main · 👑Cyrus · workstation │
│   60x60  📡 Sub 7h [████░░] 3/6 sub 1 $4.20 │ CTX 68k/200k 34% | Turns 42·91% | $4.20 | ±│
│          ▎ Waiting on subagents             │ ▸ Plan v4 (3/6) + Step DAG + Nunc (3)      │
│ [#4] core-sdk:main   👑orch·Augustus 💤7h w │ ▸ Live Subagents (1) / Tool Trail (2)      │
│ [#5] auth-svc:main   👑orch·Minerva  💤1d w │ ── 📡 FLEET PULSE ──────────────────────── │
│ ── 📐 Architects · 2 ────────────────────── │ 02:18:26 ⚡ fleet-dashboard · Imhotep work │
│ [Sprite] [#9] web-ui:main    📐arch·Brunel b├────────────────────────────────────────────┤
│   60x60  ⚡ Work 37s CTX [███░░░] 45% $1.05 │ RIGHT-BOTTOM CITO MESH (48% w, 36% height) │
│          ▎ 📖 Reading styles.css            │ ── ◈ CITO MESH · 4 active · ●2 unread ──── │
│─────────────────────────────────────────────│ Local                 Remote / Human       │
│ LEFT-BOTTOM HOST TELEMETRY STRIP (flex:0 0) │ loc·π-acme-orch ──●2▶ rem·@alice           │
│ ── Host Telemetry · 15m ───────── CPU / RAM │ loc·π-web-arch  ────▶ rem·π-buildbox-eng   │
│ ▲ workstation 🛑0 ⚡2 💤6 CPU17% RAM55% [📈] │ acme-orch ╌●▶ @alice · Unread · 2m · Gate… │
│ ● buildbox    🛑0 ⚡2 💤2 CPU23% RAM48% [📈] │ web-arch  ──▶ buildbox · Ack · 9m · Ready  │
└─────────────────────────────────────────────┴────────────────────────────────────────────┘
```

### Complete Target Device & Breakpoint Matrix (`[SHARP]`)

Every device class has deterministic non-overlapping CSS media rules with zero fractional-pixel holes (`@media (min-width: 1024px)` vs `@media not all and (min-width: 1024px)`, and `@media (min-width: 744px)` vs `@media not all and (min-width: 744px)`):

| Tier | Target Hardware & Mode | CSS Viewport (`W×H`) & DPR | Macro Layout Rule |
|---|---|---|---|
| **T1a · 4K TV (`DPR=2`)** | Samsung The Frame / Tizen 6.5+ / Apple TV / 4K Browser `?mode=tv` | `1920×1080` (`DPR=2`) | Locked `100vh`/`100dvh`, `52% / 48%` columns, `60×60px` (`3×`) sprites, `16px` font floor, `64fr / 36fr` right split (`Cito >= 200px`). |
| **T1b · Native 4K TV (`DPR=1`)** | RPi Chromium `--kiosk` on 4K HDMI / 4K Monitor `?mode=tv` (`@media (min-width: 2560px) and (min-height: 1400px)`) | `3840×2160` (`DPR=1`) | Locked `100vh`/`100dvh`, explicit `2×` geometry & typography scale: `84px` Masthead, `120×120px` (`6×`) sprites, `24px` font floor, `220×40px` host sparklines, `Cito >= 440px`. |
| **T1c · Compact Wallboard** | 14"–16" Laptop / Preview Window `?mode=tv` (`@media (max-height: 920px)`) | `1440×850`, `1470×849` | Locked `100vh`/`100dvh`, `40px` Masthead, `40×40px` (`2×`) sprites, `68px` active / `28px` idle rows, `28px` host rows, `62fr / 38fr` right split (`Cito >= 170px`). |
| **T2 · Desktop & Laptop (`/`)** | macOS / Linux / Windows Browsers (`min-width: 1024px` and `min-height: 781px`) | `1440×900`, `1470×849`, `1280×800` | Locked `100vh`/`100dvh` dual-pane (`52% / 48%`), independent vertical scroll in Left Stage and Right Workbench (`[Inspect] [Plan] [Cito] [Hosts]`), sticky bottom Host Strip, docked `Cito >= 200px`. |
| **T3 · iPad Pro 11" Landscape (`/`)** | iPadOS Safari / PWA (`min-width: 1024px`, coarse/hybrid pointer) | `1210×834`, `1194×834` (`754–834px` `100dvh`, `DPR=2`) | Dual-pane (`52% / 48%`) with `>= 44×44px` touch hit targets, scrollable Left Stage + sticky Host Strip, scrollable Workbench + docked `Cito >= 180px`. |
| **T4 · iPad mini 8.3" Landscape (`/`)** | Compact-Height Dual-Pane (`@media (min-width: 1024px) and (max-height: 780px)`) | `1133×744` (`668–744px` `100dvh`, `DPR=2`) | Tight-height dual-pane: `44px` touch Masthead, `62px` compact active rows (`40×40px` sprite), max 2 inline host rows (`+K` link to `Hosts` tab), `Cito` floor `156px` (collapsing cleanly to a `28px` summary bar only if `100dvh < 620px`). |
| **T5 · Tablet Portrait (`/`)** | iPad Pro 11" Portrait, iPad Air, iPad mini Portrait (`744px <= width < 1024px`) | `834×1210`, `834×1194`, `820×1180`, `744×1133` (`DPR=2`) | Single-column full-width views + fixed bottom `52px + safe-area-inset-bottom` segmented bar (`Stage | Inspect | Plan | Cito | Hosts`, all `>= 44×44px`). `Stage` includes full-width Fleet List + docked Host Strip (`110×22px` sparklines). |
| **T6 · Phone Portrait (`/`)** | iPhone / Android Portrait (`< 744px`) | `390×844`, `402×874` (`DPR=2..3`) | Single-column full-width views (`12px` side padding, zero horizontal scroll) + fixed bottom `52px + safe-area-inset-bottom` 5-tab bar (`>= 64×44px` per tab). |

### Mathematical Pixel Budgets (Proof of Zero Overlap & Zero Crushed Panes)

#### 1. Horizontal Pixel Budgets Across Reference Widths

| Viewport (`W×H`) | Outer Padding (`L+R`) | Column Gutter | Left Pane (`52%` or `100%`) | Active Row Sprite + Gap | Active Row Text Columns (`repo` + `role·Callsign` + `host`) | Right Pane (`48%`) | Host Sparkline Width |
|---|---|---|---|---|---|---|---|
| `3840×2160` (`?mode=tv` `DPR=1`) | `64px` (`32px×2`) | `32px` | `1947px` | `120px + 20px` | `1795px` (`820px + 615px + 360px`) | `1797px` | `220×40px` |
| `1920×1080` (`?mode=tv` `DPR=2`) | `32px` (`16px×2`) | `16px` | `973px` | `60px + 12px` | `889px` (`410px + 305px + 174px`) | `899px` | `110×22px` |
| `1440×850` (`?mode=tv`) | `28px` (`14px×2`) | `14px` | `727px` | `40px + 10px` | `665px` (`305px + 230px + 130px`) | `671px` | `110×22px` |
| `1280×800` (`/`) | `28px` (`14px×2`) | `14px` | `644px` | `40px + 10px` | `582px` (`265px + 205px + 112px`) | `594px` | `110×22px` |
| `1210×834` (`/` iPad Pro 11" L) | `24px` (`12px×2`) | `12px` | `610px` | `40px + 10px` | `548px` (`250px + 192px + 106px`) | `564px` | `110×22px` |
| `1133×744` (`/` iPad mini L) | `24px` (`12px×2`) | `12px` | `570px` | `40px + 8px` | `510px` (`232px + 180px + 98px`) | `527px` | `100×20px` |
| `820×1180` / `744×1133` (`/`) | `24px` (`12px×2`) | `0px` | `796px` / `720px` | `40px + 10px` | `734px` / `658px` (full width) | Full width (tab) | `110×22px` |
| `390×844` (`/` Mobile) | `24px` (`12px×2`) | `0px` | `366px` | `40px + 8px` | `306px` (`repo:branch` + `host` on L1) | Full width (tab) | `96×20px` |

#### 2. Vertical Pixel Budgets Across Reference Heights

Every flex/grid parent along the vertical chain MUST declare `min-height: 0` and `overflow: hidden` (or `overflow-y: auto` on designated scroll containers in `/`) so inner content cannot push siblings below the fold:

1. **`1920×1080` (`?mode=tv` Living-Room TV, `DPR=2`)**:
   - Total height `1080px` − `24px` (`12px` top/bottom safe padding for `±2px` burn-in shift) = **`1056px`**.
   - Single-Row Masthead: **`44px`** + `8px` margin = **`52px`** (if `backgroundUrgent > 0` while `user_pinned`, a `28px` single-line urgent banner appears, leaving `976px`; normal workspace = **`1004px`**).
   - **Left Column (`1004px`)**:
     - Host Telemetry Strip (up to 3 hosts): `22px` hairline header + `3 × 32px` rows = **`118px`** (`86px` for 2 hosts) + `8px` top gap.
     - Left Stage List: `1004 − 126 =` **`878px`** (`910px` for 2 hosts). Fits e.g. `2` group headers (`48px`) + `6` Active Rows (`6 × 72px = 432px`) + `12` Idle Rows (`12 × 30px = 360px`) + `24px` page indicator = **`864px <= 878px`**—18 agents visible on Page 1 with zero overflow!
   - **Right Column (`1004px`, `grid-template-rows: minmax(0, 64fr) minmax(200px, 36fr)`, `gap: 10px`)**:
     - Right-Top TV Workbench: **`636px`** (`36px` focused anchor header + `46px` 4-cell vitals strip + `168px` Plan & Step DAG [header + meter + up to 4 steps] + `196px` 2-column Task Intent / Nunc Memory / Live Subagents [up to 3 rows] / Tool Trail [up to 3 rows] + `156px` `FLEET PULSE` [header + 5 live events] + `34px` internal gaps = **`636px`**; scrolls cleanly when `user_pinned`).
     - Right-Bottom `CITO MESH`: **`358px`** (`>= 200px` invariant satisfied with `158px` margin: `24px` hairline header + `282px` SVG dual-rail column topology [up to 6 peers/rail × `40px` row pitch] + `2 × 24px = 48px` pinned signal envelopes = **`354px <= 358px`**).

2. **`3840×2160` (`?mode=tv` Native 4K `DPR=1`)**:
   - Exact `2×` vertical budget of `1920×1080`: `2160px` − `48px` padding = `2112px`; `84px` Masthead + `16px` gap = `100px`; Workspace = **`2012px`**.
   - Left Column: Host Strip (`44px` header + `3 × 60px = 224px` + `16px` gap) + Left Stage **`1772px`** (`140px` Active Rows with `120×120px` `6×` sprites, `56px` Idle Rows).
   - Right Column (`20px` gap): Top Workbench **`1275px`** + Bottom `CITO MESH` **`717px`** (`>= 440px` floor).

3. **`1440×850` / `1470×849` (`?mode=tv` Laptop / Wallboard Preview)**:
   - Total height `850px` (`849px`) − `20px` (`10px×2`) padding = **`830px`** (`829px`).
   - Single-Row Masthead: **`40px`** + `6px` gap = **`46px`** -> Workspace = **`784px`** (`783px`).
   - **Left Column (`784px`)**:
     - Host Telemetry Strip (max 3 hosts): `20px` header + `3 × 28px` rows = **`104px`** (`76px` for 2 hosts) + `6px` gap.
     - Left Stage List: **`674px`** (`702px` for 2 hosts). Fits `2` group headers (`44px`) + `5` Active Rows (`5 × 68px = 340px`) + `9` Idle Rows (`9 × 28px = 252px`) + `22px` page indicator = **`658px <= 674px`** (14 agents on Page 1, or up to 9 Active Rows per page, zero overlap).
   - **Right Column (`784px`, `grid-template-rows: minmax(0, 62fr) minmax(170px, 38fr)`, `gap: 8px`)**:
     - Right-Top TV Workbench: **`481px`** (`30px` anchor header + `38px` single-row 4-cell vitals strip + `128px` compact Plan + top 3 DAG steps + `152px` 2-col Subagents [up to 2 rows] / Tool Trail [up to 2 rows] & Intent / Nunc [up to 2 slots] + `112px` `FLEET PULSE` [header + 4 events] + `21px` gaps = **`481px`**).
     - Right-Bottom `CITO MESH`: **`295px`** (`>= 170px` invariant satisfied with `125px` margin: `22px` header + `225px` SVG [up to 6 peers/rail × `32px` pitch] + `2 × 22px = 44px` signal lines = **`291px <= 295px`**).

4. **`1280×800` (`/` Desktop Interactive) & `1210×834` (`/` iPad Pro 11" Landscape)**:
   - At `1280×800`: `800px` − `20px` padding − `48px` (`42px` Masthead + `6px` gap; `44px` on touch iPad Pro) = **`732px`** Workspace (`762px` on `1210×834` fullscreen, `~684px` with Safari URL bar).
   - Left Column: Scrollable Stage (`overflow-y: auto`, `~616px` at `800p`) + Sticky Bottom Host Strip (`20px` + up to `3 × 30px = 110px`).
   - Right Column (`Inspect` / `Plan` active): Top Workbench (`64%` = **`463px`**, `36px` tab strip `[Inspect] [Plan] [Cito] [Hosts]` or `44px` touch tab strip + scrollable body) + Bottom `CITO MESH` (`36%` = **`261px`**, `min-height: 200px` on desktop / `180px` on iPad Pro Landscape). Selecting `[Cito]` or `[Hosts]` expands the Right Workbench body to the full **`732px`** column height.

5. **`1133×744` (`/` iPad mini 8.3" Landscape — `@media (min-width: 1024px) and (max-height: 780px)`)**:
   - Fullscreen `744px` (`668px` with Safari bar) − `16px` (`8px×2`) padding − `48px` (`44px` touch Masthead + `4px` gap) = **`680px`** (`604px` with Safari bar).
   - Left Column: Scrollable Stage (`600px` fullscreen / `524px` Safari, `62px` compact active rows + `28px` idle rows) + Compact Sticky Host Strip (`18px` header + max `2 × 28px = 74px` + `[+K →]`).
   - Right Column (`gap: 6px`): Scrollable Workbench (`flex: 1 1 0; min-height: 280px` -> **`494px`** fullscreen / **`442px`** Safari) + Compact `CITO MESH` (`height: 180px` fullscreen / **`156px`** Safari, capping SVG at `<= 4` peers/rail + `1` pinned signal line + `[Expand]`; if `100dvh < 620px` in split-screen/keyboard mode, Cito collapses to a `28px` interactive status strip `[◈ Cito · N active · ●U unread — Open]`).

6. **`820×1180` / `834×1194` / `744×1133` (`/` Tablet Portrait) & `390×844` (`/` Mobile Portrait)**:
   - Document scrolls naturally (`min-height: 100vh; min-height: 100dvh; padding-bottom: calc(64px + env(safe-area-inset-bottom, 0px))`).
   - Fixed Bottom Navigation Bar (`height: calc(52px + env(safe-area-inset-bottom, 0px))`, `border-top: 1px solid var(--line)`, background `var(--ground)`) hosts 5 equal-flex buttons: **`Stage` | `Inspect` | `Plan` | `Cito` | `Hosts`**, each `>= 44px` tall (`>= 68px` wide at `390px`, `>= 136px` wide at `744px`).
   - Only the active mobile/portrait surface is shown (`[hidden]` on inactive views), preserving scroll offset, selected `panel_key`, grouping, and host filter across viewport resizes.

---

## Elevation & Depth

- **`[SHARP]` Tonal Plane Architecture (Zero Blur / Zero Drop-Shadow)**:
  - Depth is expressed strictly through flat matte luminance steps (`ground #0B0E14` → `surface #111620` → `row-selected #161E2C`) and `1px` crisp structural hairlines (`#1E293B`).
  - `box-shadow`, `text-shadow`, `backdrop-filter: blur()`, and SVG `<feGaussianBlur>` are forbidden across all viewports to guarantee 60fps software/GPU compositing on Samsung Tizen WebEngine and Raspberry Pi Chromium kiosks.
- **`[SHARP]` Edge-Crossing Underlay Stroke**:
  - In `CITO MESH` SVG topology, every cubic-Bezier connector renders a `5px` (`9px` on native 4K `DPR=1`) `var(--ground)` underlay `<path>` directly beneath the `2px` (`4px` focused) semantic stroke so crossing routes display clean architectural bridge gaps without alpha blending.

---

## Shapes

- **`[SHARP]` Precision Rectangular Geometry (`0px`–`4px`)**:
  - Structural panes (Masthead, Left Stage, Host Telemetry Strip, Right Workbench, Cito Mesh) use **`0px` corner radius** separated by `1px` edge-to-edge hairlines (`border-right`, `border-top`, `border-bottom`), eliminating the `12px × 2` nested card padding and double-border gutters that previously consumed `40%+` of screen area.
  - Selected/urgent agent rows use `2px` (`rounded.xs`) subtle fill corners and a sharp `3px` solid left state bar (`border-left: 3px solid var(--state)`).
  - Interactive `<button>` and `<select>` controls in the Masthead and Tab Bar use `4px` (`rounded.sm`) corners.
  - `9999px` (`rounded.full`) is restricted exclusively to Cito SVG unread count badges (`●2`) inside `<svg>` connectors (`avoidFor`: HTML text badges, state labels, role names, host names, or counters).

---

## Components

### 1. Single-Row Sleek Masthead (`40–44px` / `84px` Native 4K)

Replaces the legacy 3-row chrome stack (`masthead` + `fleet-counts` + `fleet-controls` ≈ `240px`) with a single aligned bar:

- **Left Zone**: Application title (`Fleet Dashboard`) + `1px × 18px` vertical hairline + borderless inline tabular counters mapped directly to `snapshot.summary` and `snapshot.cito.unread_count`:
  - Primary state counters: `🛑 <blocked+error+unattended>` (`warning`/`danger` when `> 0`, `subtle` when `0`), `⚡ <working>` (`accent`), `📡 <sub_wait>` (`violet`), `🎉 <done>` (`good`), `💤 <idle>` (`muted`).
  - Ecosystem activity counters (rendered inline after `·`, omitting zero-value optional counters only on `< 744px` mobile): `🤖 <subagents>`, `⏰ <reminders>`, `⇄ <cito.unread_count>` (`violet` when `> 0`).
- **Right Zone**:
  - Compact `<select id="group">` (`Group: Persona | Urgency | Session | Host` — default `Persona` or `Urgency`, user-selectable) and `<select id="filter">` (`All | Active | Urgent | Blocked | Working | Sub-wait | Done | Idle`), plus a compact `<select id="host-filter">` (`All hosts` + sorted `host_id` options—replacing horizontal wrapping chip rows that forced a 3rd toolbar line!).
  - Connection & Focus status readout (`● Live`, `Warming up…`, `Stale`, or `Offline · reconnecting…` in tabular text) + `[Pause]` / `[Resume]` button in `?mode=tv` (alongside compact `Auto` / `Needs attention` / `Pinned` mode indicator).
- **Non-Stealing Urgent Banner (`#urgent`, `?mode=tv` only)**: Hidden (`display: none`) unless `focus.mode === 'user_pinned'` and `backgroundUrgent > 0`; renders as a single `28px` border-left amber bar (`"K other panels need attention"`).

### 2. Left Stage (`52%` Width) — Single-Column High-Density Fleet List

#### Hairline Group Dividers (`22–24px` Height)
- Rendered across all modes (including `?mode=tv` and `/`) as a full-width flex row (`display: flex; align-items: center; gap: 8px; height: 24px`), never stuffed inside an agent card's internal CSS Grid (`avoidFor`: `.tv .card .group-title` inside a card button, which shifted internal rows and caused vertical text collisions).
- Anatomy: `12px` left rule + `icon Group Title · count` (e.g., `👑 Orchestrators · 3`, `📐 Architects & Planners · 4`, `Needs attention · 1`, or `workstation · main · 5`) + trailing `1px` `var(--line)` rule (`flex: 1`).

#### Active Agent Row (`68px` `/` · `72px` `1080p` TV · `62px` iPad mini L · `140px` Native 4K)
Applies when `displayState(panel) !== 'idle'` (`blocked`, `error`, `unattended`, `working`, `sub_wait`, `rem_wait`, `done`).
- **Container (`button.agent-row`)**: Full-width (`width: 100%`), `overflow: hidden`, `border: none`, `border-bottom: 1px solid var(--line)`, `border-left: 3px solid var(--state)`, horizontal flex/grid: `[Sprite Column] [3-Line Telemetry Column (minmax(0, 1fr))]`.
- **Sprite Column**: Integer-scaled `<canvas>` (`imageSmoothingEnabled = false`) from `20×20` offscreen cache: `40×40px` (`2×`) on `/` and `1440×850` TV, `60×60px` (`3×`) on `1920×1080` TV, `120×120px` (`6×`) on `3840×2160` native 4K TV. Animates 2-frame pose (`working`, `sub_wait`, `blocked`, `done`, or `sleep` when `panel.stale === true`) at `1 Hz` (frozen on frame `0` under `prefers-reduced-motion: reduce`, `--gallery-dim`, or offline stream).
- **Line 1 — Identity, Persona Callsign, and Host (`display: grid; grid-template-columns: minmax(0, 1.45fr) minmax(0, 1fr) auto; gap: 8px; align-items: baseline`)**:
  1. **Left (`repo-col`)**: Focus marker `▶ ` (when selected/focused) + `[#${panel.window_index}] ` (when present) + `${repo_name}${meta.branch ? ':' + meta.branch : ''}` in bold `var(--text)` (`text-overflow: ellipsis; white-space: nowrap; overflow: hidden`).
  2. **Middle (`role-col`)**: `${badge.short} · ${panel.callsign}` (e.g., `👑orch · Cyrus`, `📐arch · Brunel`) in `var(--muted)` monospace, left-aligned so all callsigns form a clean vertical column down the stage!
  3. **Right (`host-col`)**: Host glyph (`💻` when `host_id === 'local'`, `🌐` otherwise) + `panel.host_id` (e.g., `🌐workstation`, `💻local`) in `var(--subtle)` right-aligned monospace (zero pill border).
- **Line 2 — State, Progress Meter, and Borderless Inline Vitals (`display: flex; align-items: center; gap: 10px; white-space: nowrap; overflow: hidden`)**:
  1. **State + Elapsed Age**: Semantic icon + state label + `age(panel.age_sec)` in `var(--state)` (`🛑 Blocked 2m`, `❌ Error 14s`, `⚠️ Unattended 6m`, `⚡ Work 37s`, `📡 Sub 7h`, `⏰ Wait 3m`, `🎉 Done 5m`).
  2. **Graphical Progress Meter (`panelProgress`)**:
     - If `panel.plan` exists: `48px × 6px` (`96px × 12px` on 4K) segmented bar (`complete` `#6EE7B7` + `claimed` `#FCD34D` on `meter-track` `#293548`) + tabular `done/total` (or `✓Np` when `plan.complete` with `total_phases = N`).
     - Otherwise: `CTX` + `44px × 6px` bar (`accent` `< 65%`, `warning` `65–84%`, `danger` `>= 85%`) + `${Math.round(meta.ctx)}%`.
  3. **Borderless Color-Coded Inline Vitals** (separated by `8px` gaps, zero borders):
     - `sub ${subCount}` in `var(--accent)` (when `> 0`)
     - `rem ${meta.rem}` in `var(--violet)` (when `> 0`)
     - `●${unread}` in `var(--violet)` (when bound Cito `unread_count > 0`)
     - `cache ${Math.round(meta.cache)}%` in `var(--warning)` (only when `meta.cache < 25`)
     - `$${meta.cost.toFixed(2)}` in `var(--muted)` (when `Number.isFinite(meta.cost)` and `> 0`)
     - `STALE` in `var(--warning)` (when `panel.stale === true`)
- **Line 3 — Full-Width Curated Activity Headline**:
  - `2px` left vertical bar (`▎` in `var(--state)`) + `curateHeadline(panel)` (`in_flight[0].summary`, subagent `persona · active_tool`, blocker reason, or `meta.last`) spanning the entire `600–900px` text column (`white-space: nowrap; overflow: hidden; text-overflow: ellipsis`) in `var(--muted)` (`var(--good)` when `done`, `var(--warning)` when `blocked`/`unattended`, `var(--danger)` when `error`).

#### Ultra-Compact Single-Line Idle Row (`28px` `/` · `30px` `1080p` TV · `56px` Native 4K)
Applies when `displayState(panel) === 'idle'` (unless filtered out):
- **Single Aligned Grid Line** matching Active Row Line 1's horizontal column tracks (`padding-left: 50px` on `/` or `72px` on `1080p` TV—or compact index column `[#idx]` flush-left matching the Terminal HUD):
  - `grid-template-columns: minmax(0, 1.45fr) minmax(0, 0.95fr) auto auto auto; gap: 10px; align-items: center; height: 28px` (`30px` TV):
  - Col 1: `[#${window_index}] ${repo}:${branch}` (`var(--muted)`, brightening to `var(--text)` on hover/focus/selected)
  - Col 2: `${badge.short} · ${panel.callsign}` (`var(--subtle)`)
  - Col 3: `💤 ${age(panel.age_sec)}` (`var(--subtle)`)
  - Col 4: `✓${plan.total_phases}p` (`var(--good)`) or `${plan.done_steps}/${plan.total_steps}` or `CTX ${Math.round(meta.ctx)}%` (`var(--subtle)`)
  - Col 5: `🌐${host_id}` right-aligned (`var(--subtle)`)
- **Dynamic TV Page Budgeting (`[SHARP]`)**: Instead of fixed `PAGE_SIZE = 10` cards in a `2×5` grid, `?mode=tv` measures deterministic row heights against available stage height `H_stage` (`72px` per active row, `30px` per idle row, `24px` per group header, `24px` footer), packing all active rows first and filling remaining vertical budget on Page 1 with single-line idle rows so 12–18 agents appear on Page 1 without clipping or overflow, while supporting D-pad `↑`/`↓` and `[‹ Page k/N · +M more ›]` when total fleet height exceeds `H_stage`.

### 3. Left-Bottom Host Telemetry Strip (`28–32px` per Host, Up to 3 Visible Inline)

Docked to the bottom of the Left Column (`border-top: 1px solid var(--line)`):
- **Hairline Header (`20–22px`)**: `── Host Telemetry · 15m ─────────────── ` + right-aligned color key `CPU` (`var(--cpu)`) `/` `RAM` (`var(--ram)`) (plus `[+K hosts →]` button in `/` when `hosts.length > 3`, switching to the `Hosts` tab).
- **Single-Line Tabular Host Row (`height: 30px` `/`, `32px` `1080p` TV, `28px` `850p` TV, `60px` 4K)**:
  - `display: grid; grid-template-columns: minmax(90px, 1.1fr) auto minmax(0, 2.2fr) 110px; gap: 8px; align-items: center; font-variant-numeric: tabular-nums` (`220px` canvas col on native 4K):
  1. **Load Icon + Host ID**:
     - `overloaded` → `🔥` (`var(--danger)`), `elevated` → `▲` (`var(--warning)`), `nominal` → `●` (`var(--good)`), `eco` → `◌` (`var(--muted)`), `stale` → `◌` (`var(--warning)`), `offline`/`unavailable` → `○` (`var(--danger)`/`var(--subtle)`), followed by `host.host_id` (`workstation`, `buildbox`).
  2. **Per-Host Agent Counts**: `🛑${blocked} ⚡${working} 💤${idle}` (`—` when `!reachable || !complete_inventory`).
  3. **Compact Numeric Readout** (from `host.sys` in `src/core/host-sys.mjs`):
     - `CPU ${cpu_pct}%` (`var(--cpu)`) · `RAM ${mem_pct}% (${usedG}/${totalG}G)` (`var(--ram)`) · `Ld ${load1.toFixed(1)}` · `sw${swap_gb.toFixed(1)}G` (when `swap_gb > 0`) · `${pressure}` (shown in `var(--warning)` when `'warn'` and `var(--danger)` when `'critical'`; omitted when `'normal'` to reduce noise; shows `eco` / `STALE` / `OFFLINE` / `Warming up` when live samples are absent).
  4. **Inline Right-Aligned `110×22px` `<canvas>` Sparkline** (`220×40px` on 4K, `96×20px` on `< 744px` mobile):
     - Plots the 60-slot (`15m`) `HostHistoryRing` (`cpu_pct` in `var(--cpu)`, `mem_pct` in `var(--ram)`) over subtle `0%` / `100%` `1px` `var(--chart-grid)` hairlines (no `44px` internal text axis stealing width—numeric percentages sit right beside it!). Preserves `null` gaps across sleep/offline/`eco` intervals without zero-filling or forward-filling.

### 4. Right Workbench (`48%` Width, Top `64%` Height)

#### Mode-Specific Header (`36px` `/` · `44px` Touch · `36px` TV)
- **Interactive Mode (`/`, `>= 1024px`)**: Hairline tab bar `[Inspect]` `[Plan]` `[Cito]` `[Hosts]` (`border-bottom: 1px solid var(--line)`; active tab has `2px` bottom `var(--accent)` bar, zero pill boxes). When `Inspect` or `Plan` is active, Right-Bottom `CITO MESH` stays docked below (`36%`); when `Cito` or `Hosts` is active, that view fills `100%` of the Right Column height for deep inspection.
- **TV Mode (`?mode=tv`)**: Unified **Focused Agent Workbench** combining the high-signal anchors of `Inspect` and `Plan` in a single zero-tab composition so `Nunc`, `Plan Step DAG`, `Live Subagents`, and `FLEET PULSE` are NEVER hidden on TV!

#### Focused Agent Anchor & Unclipped Vitals Strip (`[SHARP]`)
1. **1-Line Focused Anchor Header**:
   - `[#${window_index}] ${repo}:${branch}` (`var(--text)` bold) + `·` + `${badge.icon} ${callsign} (${persona})` + `·` + `🌐${host_id} · ${session_label}` + right-aligned `${model}${think ? ' • ' + think : ''}` (`var(--muted)`). Companion panes (`vectl-top`, `shell`) appear as understated inline `[vectl-top]` tags. Zero `120×120` duplicate sprite!
2. **Unclipped 4-Cell Tabular Vitals Strip (`border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); padding: 4px 0`)**:
   - `display: grid; grid-template-columns: minmax(120px, 1.15fr) minmax(135px, 1.3fr) minmax(76px, auto) minmax(130px, 1.35fr); gap: 10px` (collapsing to `2×2` below `540px` pane width):
   - **Cell 1 (`CTX`)**: `68.4k / 200k · 34%` (`usage.ctx_tok`, `usage.win_tok || meta.win`, `meta.ctx`).
   - **Cell 2 (`Turns · I/C/O`)**: `42t · 1.8M / 91% / 48k` (`usage.turns`, `usage.in_tok`, `meta.cache`, `usage.out_tok`).
   - **Cell 3 (`Cost`, `min-width: 76px`, `white-space: nowrap`, NEVER truncated)**: `$122.71` (`$${meta.cost.toFixed(2)}` in `var(--text)` tabular-nums—sized to fit up to `$9,999.99` with zero ellipsis!).
   - **Cell 4 (`Git · cwd`)**: `±3 +48/−12 · wt · ~/…/repo` (`detail.git.{dirty,ins,del,wt}` + tail-preserved `cwd`).
3. **Blocker Callout (conditional)**: Rendered only when `isUrgentState(displayState(panel))` (`border-left: 3px solid var(--warning)` or `var(--danger)`, full width).

#### Workbench Body Sections (Mapped Strictly to Shipped `FleetSnapshot`)
- **Active Plan & Step DAG (`panel.plan`)**:
  - Header: `▸ ${plan.project} · ${done_phases}/${total_phases} phases · [${meter}] ${active.done}/${active.total} (${active.id})` + `[Show locked (L)]` button in `/`.
  - Step rows (`plan.active.steps`): Compact tabular lines `icon step.id  badge.short  step.name  (← dep1, dep2)` (`✓` `good`, `▶` `accent`, `○` `muted`, `🔒` `subtle`). In `?mode=tv` auto-mode, shows up to `4` active/pending steps (`3` on `850p`) with `+K omitted` right-aligned when `omitted_steps > 0` or truncated; shows all reported steps when `user_pinned` or in `/` `Plan` tab.
- **Live Subagents (`detail.subagents` / `meta.sub`) — Zero-Row Bug Eliminated `[SHARP]`**:
  - When `childCount > 0`: In `?mode=tv` auto-mode, ALWAYS renders **`1` to `3` visible rows** when `detail.subagents.length > 0` (`personaBadge.short · shortId(id) · active_tool || 'Thinking' || status · age_s`), and when `meta.sub > detail.subagents.length` (e.g., tool-receipt count before supervisor detail arrives), renders an explicit synthetic summary row (`"${meta.sub - detail.subagents.length} active subagent run(s) in flight"`) rather than a header saying `Live subagents · 1  +1 omitted` with zero rows!
- **Task Intent (`detail.intent`), Recent Tool Trail (`detail.in_flight` + `detail.tools`), & Nunc Memory (`panel.nunc`)**:
  - **Task Intent**: Single crisp clamped/ellipsized line in `?mode=tv` auto-mode; full multi-line wrap in `/` `Inspect` and `user_pinned` TV mode.
  - **Recent Tool Trail**: Up to `3` rows (`2` on `850p` TV, all `<= 8` in `/`) showing `name` + live ticking or completed `ms`/`s` duration + semantic `summary` (`🧪 Running tests`, `📖 Reading app.mjs`).
  - **Nunc Memory (`panel.nunc.slots`)**: Rendered in BOTH `?mode=tv` (up to `2–3` compact `id · head` lines when present!) and `/` (`Inspect` & `Plan` tabs, all shipped `<= 8` slots + `+N omitted` when `nunc.omitted > 0`).
- **Live `FLEET PULSE` Event Timeline (`snapshot.events`)**:
  - Rendered at the bottom of the TV Workbench (`4–5` newest transitions) and in `/` `Plan` view (scrollable ring up to `120` events):
  - Hairline header `── 📡 FLEET PULSE ──────────────────` + tabular rows `HH:MM:SS  icon  event.text` (`⚡` `started_working`, `🤖` `subagents_spawned`, `✅` `vectl_progress`, `🎉` `finished`, `🛑` `blocked`, `❌` `error`), highlighting events matching the focused `panel_key` in `var(--accent)`.

### 5. Right-Bottom `CITO MESH` (`48%` Width, `36%` Height — Guaranteed `>= 200px` at `1080p`, `>= 170px` at `850p`, `>= 156px` at `744p`)

- **Hairline Header (`22–24px`)**:
  - `── ◈ CITO MESH · ${activePeers} active · ●${cito.unread_count} unread ──` + conditional `STALE` warning label (when `stale || degraded`) + `[Expand]` button on `/` (`>= 1024px`) to switch Workbench to full-height `Cito` tab.
- **Dual-Column Vertical Rail SVG (`[SHARP]` Redesign)**:
  - Replaces the cramped top/bottom horizontal rail layout (which squeezed 6 peer names horizontally into `9`-char `spacingAndGlyphs` distortions) with **Left & Right Vertical Columns**:
    - **Left Column (`Local`, `x = 16..270` in `viewBox="0 0 760 H"`)**: Up to `6` local listener peers (`<= 4` on `max-height: 780px` iPad mini Landscape) stacked vertically (`rowPitch = 32..38px`), right-aligned or dot-anchored at `x_rail_left = 276` so each label has **`256px` (`~34%` of SVG width)** for clean horizontal text (`loc · π - workstation-orch`) with zero glyph squishing!
    - **Right Column (`Remote / Human`, `x = 484..744`, anchored at `x_rail_right = 484`)**: Up to `6` remote/human peers (`rem · @alice`, `rem · π - buildbox-eng`) ordered by weighted barycenter (`src/core/cito-model.mjs`) to minimize edge crossings across the central `208px`-wide connector channel (`x = 276..484`).
    - **Central Connector Channel (`x = 276..484`)**: Horizontal S-curve cubic-Bezier paths (`M 276 y1 C 360 y1, 400 y2, 484 y2`; same-rail edges arc `±34px` into the channel) with `5px` `var(--ground)` underlay, `2px` semantic stroke (`4px` when bound to focused `panel_key`), directional arrowheads, centered `rx="9999"` unread count badge (`●2` in `var(--violet)`), and `<= 6` animated `<animateMotion>` packets on live `recent` edges (paused with `stroke-dasharray: 6 5` when `stale`, `prefers-reduced-motion: reduce`, or `--gallery-dim`). If total quiet listeners exceed rail cap, shows muted `[+K quiet]` footer label.
- **Pinned Signal Envelope Lines (`1–2` Lines Docked, `<= 30` Scrollable in `/` `Cito` Tab)**:
  - Format: `${from_label} ╌●▶ ${to_label} · ${Unread|Ack|Sent} · ${age} · ${text}` (`white-space: nowrap; overflow: hidden; text-overflow: ellipsis` in docked mode; full wrapped prose in `/` `Cito` tab).

### 6. TV Interaction, Burn-In Protection, & `FocusState` Machine (`[SHARP]`)

Preserves `web/focus-controller.mjs` invariants verbatim:
1. **`FocusState` Transitions**:
   - `auto_carousel` (`12,000ms` dwell across non-idle panels, auto-advancing pages) → `auto_preempt` (`10,000ms` dwell whenever any panel enters `blocked | error | unattended`) → `user_pinned` (`90,000ms` inactivity lease, or `Infinity` while `[Pause]` is toggled on; triggered by D-pad arrows, `Enter`, pointer click, or `[Pause]`, locking the pre-input rendered `S_pre` `panelKey`).
   - `Escape`, `Backspace`, or Samsung Tizen remote Back (`keyCode === 10009`) exits `user_pinned` back to `auto_*` (`preventDefault()` only when `handled === true`, yielding cleanly to browser/app exit when already in `auto_*`).
2. **Spatial D-Pad Navigation**: `ArrowUp` / `ArrowDown` step cleanly through the single-column Left Stage rows, Masthead controls, and (when focused inside `user_pinned` Workbench) scroll the Workbench body by `72px` (`144px` on 4K) before moving focus out.
3. **Panel Protection & Resilience**:
   - `180,000ms` (`3m`) periodic `±2px` integer `translate3d(x, y, 0px)` pixel-orbiter shift inside outer safe padding (`>= 10px`), producing zero viewport scrollbars.
   - `600,000ms` (`10m`) verified full-idle `--gallery-dim` (`sseConnected && !bootstrapping && !stale && all hosts reachable && complete_inventory && working === 0 && urgent === 0 && cito.unread_count === 0`), waking in `< 150ms` on any input or state activity.
   - `35,000ms` monotonic SSE watchdog + `visibilitychange` immediate reconnect and full-snapshot resync.

---

## Do's and Don'ts

### Do's
- **Do** use single-column full-width rows in the Left Stage with aligned monospace columns (`repo:branch` | `role · Callsign` | `host_id`) and collapse idle agents into single `28–30px` (`56px` on 4K) lines.
- **Do** render Host Telemetry as a compact 1-line-per-host bottom strip on the Left Column with an inline right-aligned `110×22px` (`220×40px` on 4K) `<canvas>` sparkline so `CITO MESH` owns the entire Right-Bottom pane (`>= 200px` at `1080p`, `>= 170px` at `850p`, `>= 156px` at `744p`).
- **Do** scale `20×20` pixel-art sprites strictly by exact integers (`40×40` `2×`, `60×60` `3×`, `80×80` `4×`, `120×120` `6×`) with `imageSmoothingEnabled = false`.
- **Do** orient `CITO MESH` rails as Left (`Local`) and Right (`Remote / Human`) vertical columns so horizontal peer names read naturally without `lengthAdjust="spacingAndGlyphs"` distortion.
- **Do** enforce explicit `@media (min-width: 2560px) and (min-height: 1400px)` 2× typography/geometry tokens for native `3840×2160` (`DPR=1`) 4K displays and `@media (min-width: 1024px) and (max-height: 780px)` compact rules for iPad mini Landscape (`1133×744`).

### Don'ts
- **Don't** wrap telemetry words, counters, roles, or host IDs in rounded bordered pills ("pill-soup") or nest boxed cards inside boxed panels.
- **Don't** render a 2-column agent roster grid or place group headings inside individual card grids where they collide with adjacent text rows.
- **Don't** render a duplicate `120×120px` hero sprite inside the Right Workbench or allow `$cost` (`$122.71`) to clip to `$12...`.
- **Don't** render `Live subagents · N` with `0` visible rows when `N > 0`, or hide `Nunc Memory` and `FLEET PULSE` in `?mode=tv`.
- **Don't** use `.at()`, `Object.hasOwn`, `structuredClone`, `toSorted`, `Intl.Segmenter`, `/v` regex, `:has()`, `color-mix()`, CSS nesting, `inset`, `backdrop-filter: blur()`, SVG `<feGaussianBlur>`, `innerHTML`, or root `opacity` dimming.

---

## Verification & Anti-Collapse Gates

No `web/` layout or style change may pass verification unless all automated Playwright geometry assertions and visual screenshot inspections below pass against a multi-host, multi-agent fixture (`>= 2` hosts with 60-slot histories, `>= 6` active agents including `$122.71` cost / Vectl plan / Nunc slots / live subagents / tool trail, `>= 10` idle agents, `>= 8` Cito peers with unread edges, and `>= 10` Fleet Pulse events):

### 1. Mandatory Automated Playwright Geometry Assertions (`[SHARP]`)

Execute across **all 8 target viewports**:
- `3840×2160` (`?mode=tv`, `deviceScaleFactor: 1`)
- `1920×1080` (`?mode=tv`, `deviceScaleFactor: 2`)
- `1440×850` (`?mode=tv`, `deviceScaleFactor: 2`)
- `1280×800` (`/`, `deviceScaleFactor: 2`)
- `1210×834` (`/`, iPad Pro 11" Landscape, `hasTouch: true`)
- `1133×744` (`/`, iPad mini Landscape, `hasTouch: true`)
- `820×1180` & `744×1133` (`/`, Tablet Portrait, `hasTouch: true`)
- `390×844` (`/`, Mobile Portrait, `hasTouch: true`)

Required hard assertions on every viewport:
1. **Zero Page Overflow**:
   - `document.documentElement.scrollWidth <= document.documentElement.clientWidth` on all 8 viewports.
   - In `?mode=tv` (`3840×2160`, `1920×1080`, `1440×850`) and desktop `/` (`>= 1024px`), `document.documentElement.scrollHeight <= document.documentElement.clientHeight`.
2. **Single-Row Masthead Ceiling**:
   - Masthead bounding height `<= 48px` on `1280×800`, `1210×834`, `1133×744`, `1440×850`, and `1920×1080` (`<= 92px` on `3840×2160`).
3. **Zero Sibling / Row Bounding-Box Collision**:
   - Pairwise intersection area of `getBoundingClientRect()` across all visible group headers, `.agent-row` buttons, `#hosts`, `#inspect`/`#plan`, and `#cito` equals `0` (`a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5 || a.right <= b.left + 0.5 || b.right <= a.left + 0.5`), and every visible child inside `.agent-row` stays within its row rect (`child.bottom <= row.bottom + 1`).
4. **Cito Mesh & Host Sparkline Anti-Crush Floors**:
   - When `hasCito(snapshot.cito) === true` on dual-pane viewports:
     - `#cito` height `>= 440px` at `3840×2160 ?mode=tv`
     - `#cito` height `>= 200px` at `1920×1080 ?mode=tv` and `1280×800 /`
     - `#cito` height `>= 180px` at `1210×834 /`
     - `#cito` height `>= 170px` at `1440×850 ?mode=tv`
     - `#cito` height `>= 156px` at `1133×744 /`
     - `#cito svg.topology` height `>= 100px` (`>= 220px` on 4K) and lies completely inside `window.innerHeight`.
   - Every visible host row `<canvas>` sparkline has `width >= 96` (`>= 200` on 4K), `height >= 18` (`>= 36` on 4K), and `rect.bottom <= window.innerHeight`.
5. **Unclipped Vitals & Non-Zero Subagent Rows**:
   - Cost vital element displays the complete string `"$122.71"` with `element.scrollWidth <= element.clientWidth` (zero ellipsis).
   - When `panel.meta.sub > 0` or `panel.detail.subagents.length > 0`, the Live Subagents container renders `>= 1` visible row with `height >= 18px`.
   - In `?mode=tv`, Nunc Memory (when `panel.nunc.slots.length > 0`) and `FLEET PULSE` (when `snapshot.events.length > 0`) are both visible (`getClientRects().length > 0`).
6. **Touch Target & 10-Foot Font Floor**:
   - Below `1024px` and on touch landscape viewports (`1210×834`, `1133×744`), every visible navigation/filter `<button>` and `<select>` satisfies `width >= 44 && height >= 44`.
   - In `?mode=tv`, computed `fontSize >= 16px` at `1920×1080` and `>= 24px` at `3840×2160` across all visible text and SVG `<text>` nodes; sprite `<canvas>` dimensions are exact `20px` integer multiples (`40`, `60`, `80`, `100`, or `120`).

### 2. Mandatory Visual Screenshot Inspection Checklist

Before closing any frontend milestone, capture and visually inspect PNG screenshots across `3840×2160 ?mode=tv`, `1920×1080 ?mode=tv`, `1440×850 ?mode=tv`, `1210×834 /`, `1133×744 /`, `820×1180 /`, and `390×844 /`:
- Confirm `repo:branch`, `role · Callsign`, and `host_id` form clean, borderless vertical columns down the Left Stage with zero pill boxes.
- Confirm `CITO MESH` renders `Local` on the left vertical rail and `Remote / Human` on the right vertical rail with readable horizontal peer labels, clean bridge-underlay connectors, and 1–2 crisp signal lines below.
- Confirm `--gallery-dim` preserves crisp legibility and a high-contrast `3px` focus ring without washing out sprites or charts via root opacity.
