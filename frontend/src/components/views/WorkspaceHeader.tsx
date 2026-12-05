// Minimal frosted floating workspace header for an active Pong agent:
// BotAvatar + session name + landmark scene swatch + Chat & Command-T workspace tabs only.
import { useEffect, useRef, useState } from 'react';
import { BotAvatar } from 'bot-avatars';
import { Liquid } from 'liquid-gooey';
import { useCockpit } from '../../lib/cockpitController';
import { avatarPropsForSession, sessionDisplayTitle } from '../../lib/agentAvatars';
import { liquidFillForTheme, useTheme } from '../../lib/theme';
import type { AnthropicRouteKind } from '../../types/cockpit';
import { LandmarkScenePicker } from './LandmarkBackdrop';
import { TabKindIcon, type WorkspaceTab } from './WorkspacePanes';
import '../../styles/extensions.css';

export const ROUTE_LABELS: Readonly<Record<AnthropicRouteKind, string>> = {
  'anthropic-org': 'API',
  bedrock: 'Bedrock',
  vertex: 'Vertex',
};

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

export interface WorkspaceHeaderProps {
  readonly tabs: readonly WorkspaceTab[];
  readonly activeTabId: string;
  readonly onSelectTab: (id: string) => void;
  readonly onCloseTab: (id: string) => void;
  readonly onOpenCommandT: () => void;
}

export function WorkspaceHeader({
  tabs,
  activeTabId,
  onSelectTab,
  onCloseTab,
  onOpenCommandT,
}: WorkspaceHeaderProps) {
  const { vm } = useCockpit();
  const { theme } = useTheme();
  const session = vm.activeSession;
  const bg = vm.activeBackground;
  const title = session ? sessionDisplayTitle(session, bg) : 'Pong';
  const ap = session
    ? avatarPropsForSession(session, vm.telemetry.activeRuns[session.id], vm.state.composer.voiceStatus)
    : null;

  const navWrapRef = useRef<HTMLDivElement>(null);
  const [pill, setPill] = useState<{ left: number; top: number; width: number; height: number }>({
    left: 0,
    top: 0,
    width: 0,
    height: 0,
  });

  useEffect(() => {
    const wrap = navWrapRef.current;
    const measure = () => {
      const el = wrap?.querySelector<HTMLElement>(`[data-nav="${activeTabId}"]`);
      if (!wrap || !el) {
        setPill({ left: 0, top: 0, width: 0, height: 0 });
        return;
      }
      setPill({ left: el.offsetLeft, top: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight });
    };
    measure();
    const ro = wrap ? new ResizeObserver(measure) : null;
    if (wrap) ro?.observe(wrap);
    window.addEventListener('resize', measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [activeTabId, tabs.length]);

  const extraTabs = tabs.filter((t) => t.kind !== 'agent');

  return (
    <header className="hl-chat-head">
      <div className="hl-head-row">
        <div className="hl-head-left">
          {session && ap && (
            <span className="hl-head-avatar" aria-hidden="true">
              <BotAvatar
                type={ap.type}
                state={ap.state}
                speed={ap.speed}
                whirl={ap.whirl}
                glasses={ap.glasses}
                headphones={ap.headphones}
                color={bg.horizonHex}
                shading="plastic"
                size={30}
                theme="auto"
              />
            </span>
          )}
          <h1 className="hl-head-name">{title}</h1>
        </div>
        <div className="hl-head-right">
          <LandmarkScenePicker />
          <button
            type="button"
            className="hl-cmdt-btn"
            onClick={onOpenCommandT}
            title="Open Terminal, Policy Diff, or Sign-On Preview (⌘T)"
            aria-keyshortcuts="Meta+t"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
              <path d="M12 5v14M5 12h14" />
            </svg>
            <span className="hl-kbd-sm">⌘T</span>
          </button>
        </div>
      </div>

      {extraTabs.length > 0 && (
        <div className="hl-head-row hl-nav-strip">
          <Liquid
            ref={navWrapRef}
            className="hl-goo-tabs"
            blur={4}
            contrast={20}
            fill={liquidFillForTheme(theme)}
            shadow="inset 0 1px 0 rgba(255, 255, 255, 0.35)"
            role="tablist"
            aria-label="Workspace panes"
          >
            {pill.width > 0 && (
              <Liquid.Item
                effect="move"
                move={{ springiness: 0.56, wobble: 0.45, stretch: 0.36, trail: 0.56 }}
              >
                <span
                  className="hl-goo-pill"
                  style={{
                    transform: `translate(${pill.left}px, ${pill.top}px)`,
                    width: pill.width,
                    height: pill.height,
                  }}
                  aria-hidden="true"
                />
              </Liquid.Item>
            )}

            <button
              type="button"
              role="tab"
              data-nav="tab-agent"
              className={`hl-goo-tab${activeTabId === 'tab-agent' ? ' active' : ''}`}
              aria-selected={activeTabId === 'tab-agent'}
              onClick={() => onSelectTab('tab-agent')}
            >
              Chat
            </button>

            {extraTabs.map((t) => {
              const active = activeTabId === t.id;
              return (
                <span key={t.id} data-nav={t.id} className={`hl-goo-tab hl-pane-tab${active ? ' active' : ''}`}>
                  <button
                    type="button"
                    role="tab"
                    className="hl-pane-tab-btn"
                    aria-selected={active}
                    onClick={() => onSelectTab(t.id)}
                  >
                    <TabKindIcon kind={t.kind} />
                    <span>{t.label}</span>
                  </button>
                  <button
                    type="button"
                    className="hl-pane-close"
                    aria-label={`Close ${t.label}`}
                    onClick={() => onCloseTab(t.id)}
                  >
                    ×
                  </button>
                </span>
              );
            })}
          </Liquid>
        </div>
      )}
    </header>
  );
}
