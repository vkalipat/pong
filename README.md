<p align="center">
  <img src="frontend/public/pong-logo.svg" alt="Pong logo" width="64" height="64" />
</p>

<h1 align="center">Pong</h1>

<p align="center">
  A local multi-agent desktop workspace for running Claude Code, Codex, and Antigravity across your projects with real interactive approvals, git worktrees, a built-in macOS terminal, and offline voice dictation.
</p>

## Quick Start

Run locally in a browser on `http://127.0.0.1:5173` (the local `pongd` daemon starts automatically inside Vite):

```bash
cd frontend
npm install
npm run dev
```

Or build and install the native Apple Silicon macOS desktop app (`.dmg`):

```bash
cd frontend
npm ci
# Optional: download the bundled Moonshine v2 Small offline voice model (~162 MB)
npm run install:voice-model
npm run app:dmg
open ../release/Pong-0.2.0-arm64.dmg
```

Local DMG builds use ad-hoc signing (`identity: "-"`). If moved between Macs, macOS Gatekeeper may quarantine an unsigned download until opened from Finder via right-click and **Open**. To run the Electron shell against a live Vite server, run `npm run dev` in one terminal and `npm run app:dev` in another.

First launch opens a four-step setup wizard that inspects your installed CLIs, discovers local repositories, lists configured MCP servers with credentials stripped, and lets you launch a new agent or resume an existing Claude Code or Codex thread. You can reopen setup from **Settings > General**.

## Capabilities

1. Multi-CLI auto-detection: discovers local `claude`, `codex`, and `agy` installations from your login shell `PATH` along with available models.
2. Live mid-turn tool approvals: hooks Claude Code `stream-json` stdio permissions and Codex `app-server` JSON-RPC approval requests so you can approve, allow for the session, or deny commands and file changes directly in Pong with local risk checks.
3. Project-grouped rail and git worktrees: organizes sessions by local repository, supports optional isolated git worktrees under `~/.pong/worktrees/`, and lets you resume existing `~/.claude/projects` and `~/.codex/sessions` threads on demand.
4. Built-in macOS PTY, Git Diff, and Preview tabs: press `⌘T` inside any workspace to open a real zsh terminal (`forkpty` + xterm.js), inspect live uncommitted git diffs, or preview a local dev server URL.
5. Offline voice dictation and Force Touch haptics: bundles Moonshine v2 Small (`Workmind/moonshine-streaming-small-ONNX`) running locally in a Web Worker and triggers native macOS Force Touch alignment haptics across the reasoning effort slider.

## Architecture

| Area | Path | Responsibility |
| --- | --- | --- |
| Local daemon | `frontend/daemon/` | Pure-Node loopback HTTP and SSE server (`pongd`), CLI discovery, Claude/Codex/Antigravity adapters, risk classifier, git worktrees, PTY manager, atomic `~/.pong/state.json` store |
| Native macOS addons | `frontend/electron/native/` | `pong_haptics.node` (`NSHapticFeedbackManager`) and `pong_pty.node` (POSIX `forkpty`) compiled via `clang++` |
| Desktop shell | `frontend/electron/` | Electron main process, authenticated `pongd` bootstrap, native folder picker, preload bridge |
| Workspace views | `frontend/src/components/views/` | Project-grouped agent rail, chat stream with collapsible tool traces, Command-T PTY/Diff/Preview panes, Overview board, hash-chained audit view |
| Modals and widgets | `frontend/src/components/modals/`, `widgets/` | First-run onboarding, Settings (General, Engines, Workspaces, MCP), Launch/Resume modal, voice composer, reasoning effort slider, tool activity and context meters |
| Client controller | `frontend/src/lib/daemonClient.ts`, `pongController.ts` | Authenticated HTTP + SSE client and reactive store |

## Security and Local Data

- `pongd` binds only to `127.0.0.1` on an ephemeral port, requires a per-launch `X-Pong-Token` header, and validates request `Origin`.
- Local CLI and MCP discovery never reads iCloud-synced `~/Documents` or `~/Desktop` folders, and strips environment variables, auth headers, usernames, passwords, and query strings from discovered or imported MCP configs.
- State and hash-chained audit logs live in `~/.pong/state.json` (override with `PONG_DATA_DIR` for isolated testing).

## Verification

```bash
cd frontend
npm run typecheck
npm test
npm run build
```
