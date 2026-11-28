# Fleet Dashboard

Standalone graphical web dashboard and read-only aggregation hub (`fleet-hub`) for monitoring AI coding agents running inside [Rex](https://www.superlogical.com/rex/) terminal sessions across multiple hosts, with optional passive [Cito](https://github.com/Tefx/cito) communication topology visualization.

Designed for 10-foot living-room displays (such as Samsung The Frame TVs and Raspberry Pi Chromium kiosks) as well as responsive desktop, tablet, and phone browsers.

## Architecture Overview

- **Zero external npm runtime dependencies** (`Node.js >= 20.11`, built-in `node:http` / SSE).
- **Read-only observability surface** (`GET /health`, `GET /api/sprites`, `GET /api/snapshot`, `GET /api/stream`).
- **Zero-build ES2020 graphical frontend** (`<canvas>` integer-scaled `20x20` pixel-art sprites and 15-minute host telemetry sparklines + `<svg>` 60fps Cito communication topology).
- **Single-container or native deployment**: run natively via `node bin/fleet-hub.mjs` on macOS/Linux or via a single `Dockerfile` (`docker run --network host ...`) on Linux/Raspberry Pi.

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the pre-reviewed architecture contract and phased delivery plan.
