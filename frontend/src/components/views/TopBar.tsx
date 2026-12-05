import { useEffect, useRef, useState } from 'react';
import { BotAvatar } from 'bot-avatars';
import { Liquid } from 'liquid-gooey';
import { ThinkingOrb } from 'thinking-orbs';
import { useCockpit } from '../../lib/cockpitController';
import { avatarStateForSession, avatarTypeForSession, orbStateForSession, sessionDisplayTitle } from '../../lib/agentAvatars';
import type { AnthropicRouteKind, CockpitView } from '../../types/cockpit';
import { HalftoneSceneChip } from './HalftoneBackdrop';
import { TabKindIcon, type WorkspaceTab } from './WorkspacePanes';
import '../../styles/extensions.css';

export const ROUTE_LABELS: Readonly<Record<AnthropicRouteKind, string>> = {
  'anthropic-org': 'API',
  bedrock: 'Bedrock',
  vertex: 'Vertex',
};

const AGENT_VIEWS: readonly { readonly id: CockpitView; readonly label: string }[] = [
  { id: 'needs-you', label: 'Needs you' },
  { id: 'crews', label: 'Agents' },
  { id: 'trail', label: 'Trail' },
];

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
  readonly tabs: readonly WorkspaceTab[];
  readonly activeTabId: string;
  readonly onSelectTab: (id: string) => void;
  readonly onCloseTab: (id: string) => void;
  readonly onOpenCommandT: () => void;
}

/** Minimal frosted workspace header with BotAvatar, ThinkingOrb, gooey tabs, and Command-T trigger. */
export function TopBar({ tabs, activeTabId, onSelectTab, onCloseTab, onOpenCommandT }: TopBarProps) {
  const { controller, vm } = useCockpit();
  const session = vm.activeSession;
  const activeView = vm.state.activeView;
  const voiceStatus = vm.state.composer.voiceStatus;
  const bg = vm.activeBackground;
  const title = session ? sessionDisplayTitle(session, bg) : 'Pong';
  const showOrb =
    voiceStatus === 'listening' ||
    voiceStatus === 'transcribing' ||
    session?.status === 'running' ||
    session?.status === 'waiting-human' ||
    session?.status === 'waiting-step-up';

  const navWrapRef = useRef<HTMLDivElement>(null);
  const [pill, setPill] = useState<{ left: number; width: number }>({ left: 0, width: 0 });
  const isAgentTab = activeTabId === 'tab-agent';
  const activeNavKey = isAgentTab ? `view-${activeView}` : activeTabId;

  useEffect(() => {
    const measure = () => {
      const wrap = navWrapRef.current;
      const el = wrap?.querySelector<HTMLElement>(`[data-nav="${activeNavKey}"]`);
      if (!wrap || !el) {
        setPill({ left: 0, width: 0 });
        return;
      }
      setPill({ left: el.offsetLeft, width: el.offsetWidth });
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [activeNavKey, tabs.length, vm.pendingCount]);

  return (
    <header className="hl-chat-head">
      <div className="hl-head-row">
        <div className="hl-head-left">
          {session && (
            <span className="hl-head-avatar" aria-hidden="true">
              <BotAvatar
                type={avatarTypeForSession(session)}
                state={avatarStateForSession(session.status)}
                color={bg.horizonHex}
                shading="plastic"
                size={30}
                theme="dark"
              />
            </span>
          )}
          <h1 className="hl-head-name">{title}</h1>
          {session && showOrb && (
            <span className="hl-head-orb" title="Thinking">
              <ThinkingOrb
                state={orbStateForSession(session.status, voiceStatus)}
                size={20}
                theme="dark"
              />
            </span>
          )}
        </div>
        <HalftoneSceneChip />
      </div>

      <div className="hl-head-row hl-nav-strip">
        <Liquid
          ref={navWrapRef}
          className="hl-goo-tabs"
          blur={6}
          contrast={18}
          fill="#ffffff"
          shadow="inset 0 1px 0 rgba(255, 255, 255, 0.35)"
          role="tablist"
          aria-label="Workspace tabs"
        >
          {pill.width > 0 && (
            <Liquid.Item
              effect="move"
              move={{ springiness: 0.56, wobble: 0.45, stretch: 0.36, trail: 0.56 }}
            >
              <span
                className="hl-goo-pill"
                style={{ transform: `translateX(${pill.left}px)`, width: pill.width }}
                aria-hidden="true"
              />
            </Liquid.Item>
          )}

          {AGENT_VIEWS.map((view) => {
            const active = isAgentTab && activeView === view.id;
            return (
              <button
                key={view.id}
                type="button"
                role="tab"
                data-nav={`view-${view.id}`}
                className={`hl-goo-tab${active ? ' active' : ''}`}
                aria-selected={active}
                onClick={() => {
                  onSelectTab('tab-agent');
                  controller.setActiveView(view.id);
                }}
              >
                {view.label}
                {view.id === 'needs-you' && vm.pendingCount > 0 && (
                  <span className="hl-tab-badge">{vm.pendingCount}</span>
                )}
              </button>
            );
          })}

          {tabs
            .filter((t) => t.kind !== 'agent')
            .map((t) => {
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

        <button
          type="button"
          className="hl-cmdt-btn"
          onClick={onOpenCommandT}
          title="Open Terminal, Diff, Agent, or Browser (⌘T)"
          aria-keyshortcuts="Meta+t"
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
          <span className="hl-kbd-sm">⌘T</span>
        </button>
      </div>
    </header>
  );
}
