# Fleet Dashboard — Repository Instructions

## Scope & Ownership
- This repository owns the standalone `fleet-hub` HTTP/SSE read-only server, cross-platform collectors, zero-build ES2020 graphical web frontend, single `Dockerfile`, and optional Phase 2 display wrappers (`deploy/tizen/`, `deploy/systemd/`).
- It is strictly independent of any local agent-harness dotfiles or local terminal HUDs. Never import files outside this repository root or share `/tmp` lock files with external terminal HUDs.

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
