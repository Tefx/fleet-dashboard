# Fleet Dashboard — Repository Instructions

## Scope & Ownership
- This repository owns the full observability stack: the bundled Pi OSC 7501 status extension (`extensions/rex-status-bridge.ts`, exposed via `package.json` `"pi": { "extensions": [...] }`), the shared pure core (`src/core/*`), the standalone `fleet-hub` HTTP/SSE read-only server, the zero-build ES2020 graphical web frontend, the planned Phase 2/3 terminal HUD CLI (`bin/fleet-tui.mjs`), the single `Dockerfile`, and optional display wrappers (`deploy/tizen/`, `deploy/systemd/`).
- It is strictly independent of any local agent-harness dotfiles. Personal dotfiles only install this package and keep thin local keybindings (`init.lua`). Never import files outside this repository root or share `/tmp` lock files with external scripts.

## Optional Ecosystem Integrations (Zero Hard Dependencies)
- `pi-larva`, `vectl`, `pi-nunc`, and `cito` MUST NEVER be imported or required at runtime. All four are probed optionally and degrade cleanly when absent.
- Never show intrusive installation banners or nag prompts on TV/main dashboard surfaces; expose quiet capability status in `GET /health` and understated muted copy only when a user explicitly opens an empty optional tab (`Plan` / `Cito`).

## Hard Non-Goals
- No write, focus-jump, keystroke-injection, or terminal-capture endpoints (`GET`/`HEAD` read-only API only).
- No secondary `--privacy` redaction flag or shadow redaction state machine (rely on upstream OSC 7501 secret redaction).

## Deferred Scope (Not Phase 1, Keep Clean Extension Points)
- Hub/host auto-discovery (use explicit `--hosts` / `--config` in Phase 1).
- `docker-compose`, NAS-specific orchestration, frontend bundler toolchains, or `libghostty` wrappers.

## Engineering Rules
- Keep zero external npm runtime dependencies (`package.json` `dependencies: {}`).
- Keep `web/` strictly ES2020-compatible and Tizen/TV GPU friendly (no `.at()`, `Object.hasOwn`, `structuredClone`, `Intl.Segmenter`, `/v` regex, `:has()`, `color-mix()`, `backdrop-filter: blur()`, or SVG `<feGaussianBlur>`; DOM text updates via `textContent` only).
- Keep all repository docs, UI copy, comments, and examples in English using generic placeholders (`alice`, `workstation`, `https://rex.example.com`).
