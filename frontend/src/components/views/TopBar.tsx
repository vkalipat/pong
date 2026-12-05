import { useState } from 'react';
import { useCockpit } from '../../lib/cockpitController';
import type { AnthropicRouteKind, CockpitView } from '../../types/cockpit';
import { HalftoneSceneChip } from './HalftoneBackdrop';
import { STATUS_TEXT, StatusIcon, statusGlyph } from './StatusIcon';
import '../../styles/extensions.css';

export const ROUTE_LABELS: Readonly<Record<AnthropicRouteKind, string>> = {
  'anthropic-org': 'API',
  bedrock: 'Bedrock',
  vertex: 'Vertex',
};

const TABS: readonly { readonly id: CockpitView; readonly label: string }[] = [
  { id: 'needs-you', label: 'Needs you' },
  { id: 'crews', label: 'Crews' },
  { id: 'trail', label: 'Trail' },
];

/** Juice's slack icon, verbatim. */
export function SlackIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M14.5 10c-.83 0-1.5-.67-1.5-1.5v-5c0-.83.67-1.5 1.5-1.5s1.5.67 1.5 1.5v5c0 .83-.67 1.5-1.5 1.5z" />
      <path d="M20.5 10H19V8.5c0-.83.67-1.5 1.5-1.5s1.5.67 1.5 1.5-.67 1.5-1.5 1.5z" />
      <path d="M9.5 14c.83 0 1.5.67 1.5 1.5v5c0 .83-.67 1.5-1.5 1.5S8 21.33 8 20.5v-5c0-.83.67-1.5 1.5-1.5z" />
      <path d="M3.5 14H5v1.5c0 .83-.67 1.5-1.5 1.5S2 16.33 2 15.5 2.67 14 3.5 14z" />
      <path d="M14 14.5c0-.83.67-1.5 1.5-1.5h5c.83 0 1.5.67 1.5 1.5s-.67 1.5-1.5 1.5h-5c-.83 0-1.5-.67-1.5-1.5z" />
      <path d="M15.5 19H14v1.5c0 .83.67 1.5 1.5 1.5s1.5-.67 1.5-1.5-.67-1.5-1.5-1.5z" />
      <path d="M10 9.5C10 10.33 9.33 11 8.5 11h-5C2.67 11 2 10.33 2 9.5S2.67 8 3.5 8h5c.83 0 1.5.67 1.5 1.5z" />
      <path d="M8.5 5H10V3.5C10 2.67 9.33 2 8.5 2S7 2.67 7 3.5 7.67 5 8.5 5z" />
    </svg>
  );
}

export interface TopBarProps {
  readonly onOpenSlackModal: () => void;
}

/** Frosted header inside the top of the chat window, modeled on Hoplite's `Running · thread title` strip. */
export function TopBar({ onOpenSlackModal }: TopBarProps) {
  const { controller, vm } = useCockpit();
  const session = vm.activeSession;
  const active = vm.state.activeView;
  const [busy, setBusy] = useState<'hijack' | 'bypass' | null>(null);

  const run = async (key: 'hijack' | 'bypass', action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(key);
    try {
      await action();
    } finally {
      setBusy(null);
    }
  };

  const status = session?.status ?? 'idle';
  const glyph = statusGlyph(status);

  return (
    <header className="hl-chat-head">
      <div className="hl-head-row">
        <div className="hl-head-left">
          <span className={`hl-run-pill ${glyph}`}>
            <StatusIcon status={status} />
            {STATUS_TEXT[glyph]}
          </span>
          <span className="hl-head-name" title={session?.name}>{session?.name ?? 'No agent selected'}</span>
          {session && (
            <button className="hl-handle-pill" type="button" title="Slack @ agent bindings" onClick={onOpenSlackModal}>
              {session.slackHandle}
            </button>
          )}
        </div>
        <HalftoneSceneChip />
      </div>

      <div className="hl-head-row">
        <nav className="hl-tabs" aria-label="Chat views">
          {TABS.map((tab) => (
            <button
              key={tab.id}
              className={`hl-tab${active === tab.id ? ' active' : ''}`}
              type="button"
              aria-current={active === tab.id ? 'page' : undefined}
              onClick={() => controller.setActiveView(tab.id)}
            >
              {tab.label}
              {tab.id === 'needs-you' && (
                <span className={`hl-tab-badge${vm.pendingCount === 0 ? ' zero' : ''}`}>{vm.pendingCount}</span>
              )}
            </button>
          ))}
        </nav>
        <div className="hl-head-right">
          <button
            className="hl-ghost-btn danger"
            type="button"
            title="Replay the prompt-injection hijack demo"
            disabled={busy !== null}
            onClick={() => run('hijack', () => controller.triggerHijackDemo())}
          >
            Hijack
          </button>
          <button
            className="hl-ghost-btn"
            type="button"
            title="Run the Gate bypass test suite"
            disabled={busy !== null}
            onClick={() => run('bypass', () => controller.runBypassTests())}
          >
            Bypass
          </button>
        </div>
      </div>
    </header>
  );
}
