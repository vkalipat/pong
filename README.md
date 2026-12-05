<p align="center">
  <img src="frontend/public/pong-logo.svg" alt="Pong logo" width="64" height="64" />
</p>

<h1 align="center">Pong</h1>

<p align="center">
  An agent cockpit for Ping teams with PingOne Gate step-up enforcement, hash-chained audit logs, and pluggable MCP connectors.
</p>

## Quick Start

Run locally in a browser on `http://127.0.0.1:5173`:

```bash
cd frontend
npm install
npm run dev
```

Or build and install the native macOS desktop app (`.dmg` for Apple Silicon):

```bash
cd frontend
npm ci
# Optional: download local Moonshine voice weights before bundling the DMG
npm run install:voice-model
npm run app:dmg
open ../release/Pong-0.1.0-arm64.dmg
```

Local DMG builds use ad-hoc signing (`identity: "-"`). If transferred across Macs, macOS Gatekeeper may quarantine an unsigned download until cleared or opened from Finder via right-click and **Open**. To run the macOS desktop shell against the live Vite dev server, start `npm run dev` in one terminal and run `npm run app:dev` in another.

First launch opens the four-step workspace setup modal (Identity, Model, Connectors, Launch). You can reopen setup from **Settings > Setup**.

## Architecture

| Area | Path | Responsibility |
| --- | --- | --- |
| Shell and views | `frontend/src/components/views/` | Floating agent rail, workspace chat, Overview board, Command-T panes, audit trail |
| Modals | `frontend/src/components/modals/` | First-run onboarding, Settings (PingOne, Route, Connectors, Slack), New Agent |
| Runtime widgets | `frontend/src/components/widgets/` | Voice composer, pixel-grid menus, reasoning effort bar, gate checks, context meter |
| Tool registry | `frontend/src/lib/toolRegistry.ts` | Single registry for built-in tools, MCP presets, custom servers, and live probes |
| Gate and audit | `frontend/src/lib/gateEngine.ts`, `trailChain.ts` | Plan SHA-256 hashing, CIBA binding checks, fail-closed policy, SHA-256 audit chain |
| Adaptive runtime | `frontend/src/lib/runtimeEngine.ts` | Per-session context budgets, model and effort profiles, dynamic policy diffs |
| Store and controller | `frontend/src/store/cockpitStore.ts`, `lib/cockpitController.ts` | Reactive state, persistence, step-up approval workflow, Slack mention routing |

## Adding Tools and Connectors

1. Open **Settings > Connectors** to enable built-in MCP presets (`GitHub`, `Linear`, `PagerDuty`, `Jira`), add a custom HTTP or stdio server, or paste `.mcp.json` / `~/.claude.json`.
2. Imported JSON keeps only server name, transport, and endpoint or command. Credentials inside `env` or `headers` are discarded, and imported servers start disabled.
3. Click **Test** on any connector to run a live HTTP probe or stdio command check. When running the frontend alone without a local Pong Gate daemon, loopback `/mcp/gate` reports `Local sim`.
4. To add a new built-in tool or curated preset in code, add one entry to `BUILTIN_TOOLS` or `MCP_CONNECTOR_PRESETS` in `frontend/src/lib/toolRegistry.ts`. Context budgets, Tools menus, onboarding, and built-in check tracks update automatically (the Checks panel shows up to two active custom MCP tracks at a time).

## Security Model

- Typed chat input cannot approve or answer decision cards. Approvals require explicit button actions on step-up or ask cards.
- Every tenant write is hashed (`SHA-256`) and bound to a single-use PingOne CIBA step-up card with a short expiry window.
- Workers running in `gate-enforced` or `worker` mode can only enable MCP connectors marked `Gate` (routed through PingOne Gate).
- The audit trail links every entry by `prevHash` and `entryHash` and flags tampering immediately.

## Verification

```bash
cd frontend
npm run typecheck
npm test
npm run build
```
