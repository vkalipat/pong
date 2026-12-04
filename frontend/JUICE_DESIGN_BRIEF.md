# Juice Design Brief — Pong Agent Cockpit

Use this brief verbatim (or minimally adapted) when calling the Juice MCP `create_generation` tool after browser OAuth is complete. Per `juice/SKILL.md`, keep the design 1:1 from Juice's returned `juice.html` and port all CSS tokens, typography, spacing, and frosted-glass surfaces faithfully into React.

## Prompt for `create_generation`

> Design the main dashboard screen for **Pong**, a local AI agent cockpit for Ping Identity employees in an Anthropic Organization.
>
> Look and feel: clean, frosted glass panels floating over a full-bleed two-tone halftone landmark background (each agent session swaps to its own halftone background), easy to scan and operate, with subtle reactive elements.
>
> Layout and real product content:
> - Top bar or slim frosted rail with the **Pong** wordmark, three primary views (**Needs you** with a badge count, **Crews**, **Trail**), an **Anthropic Organization · Ping Identity** connection pill (showing Claude Org / Bedrock / Vertex route and PingOne Gate active), and a **Slack `@` Agents** button.
> - Left frosted sidebar listing active agent crews and sessions (e.g. **Demo Tenant Builder** with `@pong-demo-builder`, **Case Reader** with `@pong-case-reader`, **Help Desk** with `@pong-helpdesk`, plus a **+ New Agent** button that assigns a fresh halftone background and unique `@pong-...` Slack handle).
> - Main frosted workspace showing the active session thread alongside the **Needs you** cards:
>   1. A **PingOne Step-Up Approval** card written by the Gate (never agent prose) for `bank-demo`, showing exact planned changes, a red warning badge ("Removes the second-factor rule"), an 8-character phone approval code (`7K4M-9P2X`), a 5-minute countdown, and Approve / Deny buttons.
>   2. A **`yoji:ask` Decision Card** from the Captain with clickable option buttons ("Approve build plan", "Revise policy").
>   3. A **Slack `@pong-demo-builder`** live badge showing which channels can `@`-mention this agent.
> - Bottom **audio-reactive voice composer** (dark frosted glass rounded panel):
>   - Live prompt / transcription area (`Listening...` / `Ask me anything...`),
>   - Controls row with a round `+` attachment button, Claude model selector (`Claude Opus 5.5`), thinking effort selector (`High`), harness mode selector (`Gate-Enforced`), MCP tools badge, local open-source voice model status (`Moonshine Tiny · Local`), and a round microphone / waveform toggle button + cancel button,
>   - Along the bottom edge inside the composer: a glowing multicolor dot-matrix LED waveform that reacts to audio while listening and shimmers smoothly while thinking.

## Optional `images` to pass to `create_generation`

Pass up to 2 reference visuals if helpful:
1. One of the saved halftone backgrounds (e.g. `halftone-01.webp` Eiffel Tower deep teal-to-cream) as the canvas backdrop example.
2. The Inspora audio-reactive voice visualizer poster (`https://media.inspora.design/posts/8450e0c8-a450-42f0-9c43-8a2837c28d56.webp`) as the bottom composer reference.
