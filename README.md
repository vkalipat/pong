<p align="center">
  <img src="frontend/public/pong-logo.svg" alt="Pong logo" width="64" height="64" />
</p>

<h1 align="center">Pong</h1>

<p align="center">
  A local multi-agent desktop workspace for Claude Code, Codex, and Antigravity. Run agents across local repositories with interactive approvals, git worktrees, a built-in macOS terminal, and local voice dictation.
</p>

## Quick Start

Run locally in a browser on `http://127.0.0.1:5173`. Vite starts the local `pongd` daemon automatically. On macOS, run `npm run app:native` once to enable the native `forkpty` terminal instead of the pipe fallback:

```bash
cd frontend
npm install
npm run app:native
npm run dev
```

Or build and install the native Apple Silicon macOS app (`.dmg`):

```bash
cd frontend
npm ci
# Optional: bundle Cohere Transcribe 2.0 Nano weights (~460 MB) for offline first-use dictation
npm run install:voice-model
npm run app:dmg
open ../release/Pong-0.2.2-arm64.dmg
```

Local DMG builds use ad-hoc signing (`identity: "-"`). If moved between Macs, macOS Gatekeeper may quarantine the app until opened from Finder via right-click and **Open**. To run the Electron shell against a live Vite server with one shared daemon, run `npm run dev:electron` in one terminal and `npm run app:dev` in another.

First launch opens a five-step setup wizard starting with **Live Scan**: Pong detects running `claude`, `codex`, and `agy` CLI processes, recent local CLI threads, active git repositories, and local dev servers on your Mac so you can fold them into the app in one click. You can re-run device sync anytime from the **Sync device** button in Overview, or reopen setup from Settings.

## Capabilities

1. Multi-CLI auto-detection: finds local `claude`, `codex`, and `agy` binaries from your login shell `PATH`. Codex models come from `~/.codex/models_cache.json`, Antigravity models come from `agy models`, and Claude uses Pong's built-in catalog.
2. Interactive mid-turn approvals: hooks Claude Code `stream-json` stdio permissions and Codex `app-server` JSON-RPC approvals. You can approve, allow safe calls for the session, or deny commands and edits directly in Pong with local risk checks.
3. Project-grouped rail and git worktrees: groups sessions by repository and supports isolated git worktrees under `~/.pong/worktrees/` with dirty-worktree delete protection. Resuming `~/.claude/projects` and `~/.codex/sessions` threads stays opt-in.
4. Dither Command Overview: four-tab command board (`Overview`, `Repositories`, `Approvals`, `Audit`) with rolling-digit KPIs, halftone dot-matrix sparklines, stacked local git commit velocity, ranked top repositories, 14-day repository pulse cards, and a docked right-hand Details and Quick-Ask drawer.
5. Built-in PTY, Git Diff, and Preview tabs: press `⌘T` in any workspace to open a zsh terminal (`forkpty` + xterm.js on macOS, pipe fallback otherwise), view uncommitted git diffs, or preview a loopback dev server.
6. Local voice dictation and Force Touch haptics: runs Cohere Transcribe 2.0 Nano (`CohereLabs/cohere-transcribe-2.0-nano` via the 4-bit Apache-2.0 ONNX bundle `melser/cohere-transcribe-2.0-nano-onnx`, 14 languages with auto-detect) in a Web Worker, with Moonshine v2 Small and Whisper available in Settings. Weights stay offline after `npm run install:voice-model`, or download into browser cache on first dictation. The reasoning effort slider triggers native macOS Force Touch alignment haptics.

## Architecture

| Area | Path | Responsibility |
| --- | --- | --- |
| Local daemon | `frontend/daemon/` | Pure-Node loopback HTTP and SSE server (`pongd`), CLI discovery, Claude/Codex/Antigravity adapters, risk classifier, git worktrees, PTY manager, atomic `~/.pong/state.json` store |
| Native macOS addons | `frontend/electron/native/` | `pong_haptics.node` (`NSHapticFeedbackManager`) and `pong_pty.node` (POSIX `forkpty`) compiled via `clang++` |
| Desktop shell | `frontend/electron/` | Electron main process, authenticated `pongd` bootstrap, native folder picker, preload bridge |
| Workspace views | `frontend/src/components/views/` | Project-grouped agent rail, chat stream with collapsible tool traces, Command-T PTY/Diff/Preview panes, Overview board, hash-chained audit view |
| Modals and widgets | `frontend/src/components/modals/`, `widgets/` | First-run onboarding, Settings (General, Engines, Workspaces, MCP inventory), Launch/Resume modal, voice composer, reasoning effort slider, tool activity and context meters |
| Client controller | `frontend/src/lib/daemonClient.ts`, `pongController.ts` | Authenticated HTTP + SSE client and reactive store |

## Security and Local Data

- `pongd` binds only to `127.0.0.1` on an ephemeral port and enforces a per-launch token. REST endpoints require the `X-Pong-Token` header; only the SSE stream (`/api/events`) accepts `?token=`. Requests also check `Origin` against Pong's UI origin.
- Automatic discovery skips iCloud-synced `~/Documents` and `~/Desktop` folders, including symlinks and case aliases. Discovered and imported MCP entries redact environment variables, auth headers, URL credentials, query strings, fragments, and secret-bearing stdio arguments.
- State and hash-chained audit logs live in `~/.pong/state.json` with `0600` file permissions. Set `PONG_DATA_DIR` to isolate state and worktrees, and override `HOME` as well for hermetic discovery tests.

## Verification

```bash
cd frontend
npm run typecheck
npm test
npm run build
```
