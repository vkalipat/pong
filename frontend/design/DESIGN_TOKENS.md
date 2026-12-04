# Pong Dashboard — Design Tokens (from Juice)

Source of truth: [`juice.html`](./juice.html) (Juice generation `gen_i4s9Mv3-NqpOWe-5Uw-CmjS5`).
CSS port: [`../src/styles/juice-tokens.css`](../src/styles/juice-tokens.css) (verbatim `:root` + shell/glass/panel rules).
Port every value 1:1 — do not restyle. Component-level rules not in the tokens file live in `juice.html` lines 160–1235.

## Fonts

```html
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=JetBrains+Mono:wght@400;500;600&display=swap" rel="stylesheet" />
```

| Token | Stack | Weights used | Role |
|---|---|---|---|
| `--font-sans` | `'Inter', -apple-system, BlinkMacSystemFont, sans-serif` | 400, 500, 600 | All UI text |
| `--font-mono` | `'JetBrains Mono', ui-monospace, SFMono-Regular, monospace` | 400, 500, 600 | Slack handles, route meta, tool rows, approval code, timer, worker names, token count, `Gate-Enforced` chip |

Body: `14px / 1.5`, antialiased.

## Type scale

| Size | Weight | Line height | Used for |
|---|---|---|---|
| 20px mono | 500 | 1.2, `letter-spacing: 2px` | Approval code `7K4M9P2X` |
| 18px | 600 | 1, `letter-spacing: -0.36px` | `pong` wordmark |
| 16px | 500 | 23px | Decision question |
| 16px mono | 500 / 600 | 1.3 | Timer `04:12` (500, amber) · token count `148.2K` (600) |
| 15px | 400 | 22px | Composer input |
| 14px | 400 / 600 | 21px | Caption line, change list (labels 600 white) |
| 13px | 500 | 18px (agent name) / 1.3 (card title) | Nav tabs, agent names, card titles, buttons, org pill, danger callout, option buttons |
| 12px | 400–600 | 1.35 | Card meta, chips, field labels, panel titles, approve/deny (600), compact button, footer |
| 11px | 400–600 | — | Badges (600), Slack handles (mono), sidebar header (500, uppercase, `0.06em`), legend, panel sub-rows, worker names (mono) |
| 10px | 400 / 500 | — | Effort ticks |

## Palette

### Surfaces
| Token | Value | Role |
|---|---|---|
| `--bg-page` | `#030406` | Page background; text on white/green/red buttons |
| `--bg-deep-teal` | `#04151d` | Backdrop gradient top (→ `#051c24` 55% → `--bg-page`) |
| `--bg-composer` | `#0b0e12` | Voice composer fill (opaque, not blurred) |
| `--border-composer` | `#15191d` | Composer border |

### Frosted glass fills
| Token | Value | Role |
|---|---|---|
| `--glass-topbar` | `rgba(51, 55, 61, 0.53)` | Top bar |
| `--border-topbar` | `#454b52` | Top bar bottom border |
| `--glass-sidebar` | `rgba(27, 32, 39, 0.73)` | Left sidebar |
| `--glass-main` | `rgba(23, 28, 35, 0.78)` | Center conversation panel |
| `--glass-card` | `rgba(25, 30, 38, 0.80)` | Needs-you cards |
| `--glass-panel` | `rgba(26, 31, 39, 0.82)` | Right-rail panels |

### Ink
| Token | Value | Role |
|---|---|---|
| `--ink-primary` | `#f3f5f7` | Default text |
| `--ink-white` | `#ffffff` | Wordmark, emphasis, selected agent, approval code, New Agent button fill |
| `--ink-muted` | `#6c7780` | Secondary text, handles, meta, placeholders |
| `--ink-footer` | `#7a8590` | Footer text |
| `--ink-tool` | `#8b959e` | Tool-row mono text |
| `--ink-panel` | `#77808a` | Sidebar header, legend, token sub, effort ticks |

### Lines
| Token | Value | Role |
|---|---|---|
| `--line-card` | `#2a3038` | Borders on all glass panels/cards, card header rule, idle effort segment |
| `--line-option` | `#242b34` | Option button border |
| `--line-footer` | `#252c35` | Footer top border |
| `--line-tool` | `#20252c` | Tool row, sparkline & token-grid box borders |

### Controls
| Token | Value | Role |
|---|---|---|
| `--ctrl-pill` | `#333a42` | Active tab, chip borders, composer chips |
| `--ctrl-pill-ring` | `#3d454e` | Composer chip border |
| `--ctrl-dark` | `#2a3038` | Chips, org pill, option buttons, round buttons, selected agent row |
| `--ctrl-slack` | `#242b34` | Slack button |
| `--ctrl-thinking` | `#2d343d` | Compact button |
| `--ctrl-local` / `--ctrl-local-border` | `#1f2937` / `#374151` | Moonshine local pill |

Hover-only literals: option `#313842`, composer chip `#3c444e`, agent row `rgba(42, 48, 56, 0.55)`, voice button `#1c2128`.

### State
| Token | Value | Role |
|---|---|---|
| `--state-tab-active` | `#a9b2ba` | Active tab text |
| `--state-badge` | `#6e7883` | Badge (rendered as `rgba(110, 120, 131, 0.35)`) |
| `--state-selected` | `#9aa4ad` | Mono composer chip text |
| `--state-active-dot` | `#2d8caf` | Active session dot (glow `0 0 8px rgba(45, 140, 175, 0.65)`) |

### Signals
| Token | Value | Role |
|---|---|---|
| `--signal-green` | `#22c55e` | Gate dot, Approve, success chips, green segments, MCP Schemas |
| `--signal-red` / `-hover` | `#f43f5e` / `#fa4b66` | Danger callout, Deny, red segments |
| `--signal-amber` | `#f59e0b` | Amber segments, sparkline accent |
| `--signal-yellow` | `#eab308` | Sparkline accent |
| `--signal-amber-label` | `#fbbf24` | Timer, "Waiting on you" chip, effort sparks |
| `--signal-violet` | `#8b5cf6` | Mic button ring, Tool Outputs, waveform |
| `--signal-purple` | `#a855f7` | (declared, reserved) |
| `--signal-pink` | `#ec4899` | Conversation legend, waveform |
| `--signal-magenta` | `#d946ef` | Waveform |
| `--signal-teal` | `#14b8a6` | Cached legend, waveform |
| `--signal-cyan` | `#2dd4bf` | Effort slider active + label, sparks, waveform |
| `--signal-idle` | `#647481` | Idle session dot, sparkline base |

Extra literals: legend/token grid blue `#3b82f6`; waveform mid-band `#60a5fa`; seg-bar track `#1b2027`, empty cell `#262d36`.

Tinted fills (10–14% bg, 28–30% border): green `rgba(34,197,94,.14)/.28`, amber `rgba(245,158,11,.14)/.3`, red `rgba(244,63,94,.1)/.3`.

## Frosted-glass recipes

| Surface | Fill | Blur | Border | Radius | Shadow |
|---|---|---|---|---|---|
| Top bar | `--glass-topbar` | `blur(18px) saturate(140%)` | bottom `1px --border-topbar` | — | — |
| Sidebar | `--glass-sidebar` | `blur(20px) saturate(140%)` | `1px --line-card` | 16px | `--shadow-card` |
| Conversation | `--glass-main` | `blur(20px) saturate(140%)` | `1px --line-card` | 18px | `--shadow-card` |
| Needs card | `--glass-card` (no own blur; sits in conversation) | — | `1px --line-card` | 18px | `--shadow-card` |
| Right panel | `--glass-panel` | `blur(20px) saturate(140%)` | `1px --line-card` | 16px | `--shadow-card` |
| Composer (dark, solid) | `--bg-composer` | — | `1px --border-composer` | 24px | `--shadow-composer` |

Always pair `backdrop-filter` with `-webkit-backdrop-filter`.

Shadows: `--shadow-card: 0 12px 32px rgba(0,0,0,.45)`, `--shadow-composer: 0 16px 40px rgba(0,0,0,.55)`, `--shadow-violet: 0 0 24px rgba(124,58,237,.28)` (mic glow; hover `0 0 28px rgba(124,58,237,.5)`).

Backdrop: fixed full-bleed `<img>` with `object-fit: cover; object-position: top right; opacity: .92; filter: contrast(1.06) saturate(.95)`, over a teal gradient, under a vignette (`linear-gradient(180deg, rgba(4,21,29,.35) 0%, rgba(3,4,6,.15) 45%, rgba(3,4,6,.88) 92%, #030406 100%)` + `radial-gradient(circle at 88% 35%, transparent 25%, rgba(3,4,6,.45) 100%)`). Swap the image per session.

## Radii

`--radius-composer 24` · `--radius-card 18` · `--radius-panel 16` · agent row `10` · `--radius-pill 8` / danger callout `8` · `--radius-tab 7` · `--radius-btn 6` (buttons, chips, boxes) · tool chip `5` · badge/seg-bar `4` · effort seg `3` · legend swatch `2` · composer chips `20` (pill) · round buttons `50%`. (`--radius-wave 12` declared, unused.)

## Spacing rhythm

Base unit is ~2px with a dominant **14px** gutter: workspace padding & column gap 14, panel padding 14, top-bar side padding 14, composer padding `14 14 0`. Inner gaps: 6 / 8 / 10 / 12 / 16. Conversation padding `20 18 22`, card padding 16, card body top 14, card header bottom 12. Controls are **34px** tall (tabs, pills, option buttons, New Agent), 32 (approve/deny, mic), 30 (round buttons), 28 (composer chips), 26 (Compact).

## Layout grid

- Top bar: 61px, flex space-between (wordmark · tabs · org pill + Slack).
- Workspace: `max-width: 1440px`, centered, `grid-template-columns: 240px minmax(0, 1fr) 316px`, gap 14, `align-items: start`.
  - ≤1280px: `224px 1fr 280px`
  - ≤1024px: `220px 1fr`, center column spans full row first; tabs and route meta hidden
  - ≤720px: single column, padding/gap 12, top bar wraps
- Sidebar `min-height: 680px`. Center column stacks conversation + composer (gap 12). Right rail stacks 3 panels (gap 14).
- Footer: 32px, `rgba(3,4,6,.72)`, top border `--line-footer`.

## Component anatomy

- **Top bar** — 22px white circle logo + `pong` wordmark · nav tabs (`Needs you` + 18px badge, `Crews`, `Trail`; active = `--ctrl-pill` bg) · org pill (6px green glowing gate dot, label, mono route meta after a left divider) · Slack button with icon.
- **Sidebar** — uppercase header `Active Sessions` / count · agent rows (7px status dot + name, mono handle indented 15px; selected = `--ctrl-dark`) · white full-width `New Agent` button pinned bottom.
- **Conversation** — caption line (white lead + inline chips) · mono tool row with status chip · needs-cards.
- **Needs card** — header (28px icon box, title + meta, right chip) with animated 1px rule · body: change list (bold white labels), red danger callout, approval bar (mono code + amber timer, Approve green / Deny red) **or** decision question + option buttons with colored dots. Resolves to a tinted `resolved-banner`.
- **Composer** — transparent input (`Listening...`), controls row (round `+`, model chip w/ chevron, mono `Gate-Enforced` chip, `MCP` chip; right: Moonshine local pill, violet-glow mic, round cancel), 54px full-bleed canvas dot-matrix waveform (3px dots, 2.5px gap; teal → blue/violet → pink/magenta).
- **Panel 1 (progress)** — title + mono elapsed · `Throughput / sec` row · 52px canvas sparkline (2.5px bars on 5px step, amber/yellow/idle) · worker rows `1fr 112px` with 16-cell segmented bar (14px tall, 2px gap, cells fill green/amber/red).
- **Panel 2 (tokens)** — mono `148.2K` + `of 1.0M tokens`, Compact button · 54px canvas pixel-dot grid (3.5px dots, 6px step, 5 colour bands, empty `#2a3038` @ .45) · 2-col legend with 7px swatches.
- **Panel 3 (effort)** — title + cyan status · 4 segments (6px tall, cyan glow when active) over canvas spark overlay (teal/amber 3px particles) · ticks `Off / Low / Recommended / Max` · `Faster` ↔ `Smarter` footer.

## Motion

`cubic-bezier(0.22, 1, 0.36, 1)` throughout: columns fade in 400ms (40/100/160ms stagger), cards rise 10px over 450ms (180/300ms), header rule draws 500ms after 350ms, segment cells fill with 28ms stagger. Hover transitions 150ms. All disabled under `prefers-reduced-motion`.
