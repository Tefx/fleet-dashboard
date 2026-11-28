# Fleet Dashboard

Standalone graphical web dashboard and read-only aggregation hub (`fleet-hub`) for monitoring AI coding agents running inside [Rex](https://www.superlogical.com/rex/) terminal sessions across multiple hosts, with optional passive [Cito](https://github.com/Tefx/cito) communication topology visualization.

Designed for 10-foot living-room displays (such as Samsung The Frame TVs and Raspberry Pi Chromium kiosks) as well as responsive desktop, tablet, and phone browsers.

## Architecture Overview

- **Full-stack single repository**: bundles the Pi OSC 7501 status extension (`extensions/rex-status-bridge.ts`), shared platform-independent core (`src/core/*`), read-only aggregation hub (`bin/fleet-hub.mjs`), zero-build ES2020 graphical web UI (`web/`), and planned terminal HUD client (`bin/fleet-tui.mjs`) so producers and consumers evolve under one contract.
- **Zero external npm runtime dependencies** (`Node.js >= 20.11`, built-in `node:http` / SSE).
- **Read-only observability surface** (`GET /health`, `GET /api/sprites`, `GET /api/snapshot`, `GET /api/stream`).
- **Zero-build ES2020 graphical frontend** (`<canvas>` integer-scaled `20x20` pixel-art sprites and 15-minute host telemetry sparklines + `<svg>` 60fps Cito communication topology).
- **Single-container or native deployment**: run natively via `node bin/fleet-hub.mjs` on macOS/Linux or via a single `Dockerfile` (`docker run --network host ...`) on Linux/Raspberry Pi.

## Requirements & Optional Integrations

- **Core (Required)**: `Node.js >= 20.11`, [Rex](https://www.superlogical.com/rex/), and Pi (`@earendil-works/pi-coding-agent` for the bundled `extensions/rex-status-bridge.ts` Pi extension).
- **Optional Integrations (Zero hard dependency — automatically unlocked when present, silently degrade when absent)**:
  - **Larva (`pi-larva`)**: unlocks persona archetypes, custom pixel-art characters, and live subagent tracking; falls back to a default engineer sprite and empty subagent list when absent.
  - **Vectl (`vectl`)**: unlocks phase progress bars and the Plan DAG view; skipped cleanly when no `plan.yaml` exists.
  - **Nunc (`pi-nunc`)**: unlocks session working-memory slot summaries; hidden cleanly when absent.
  - **Cito (`cito`)**: unlocks live inter-agent/cross-host communication topology; hidden cleanly when not loaded.

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the pre-reviewed architecture contract and phased delivery plan.
