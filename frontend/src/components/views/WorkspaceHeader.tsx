// Floating workspace header for an active Pong agent:
// BotAvatar + session name + repo/branch/engine metadata + landmark scene swatch + Command-T panes.
import { useEffect, useRef, useState } from 'react';
import { BotAvatar } from 'bot-avatars';
import { Liquid } from 'liquid-gooey';
import { usePong } from '../../lib/pongController';
import { avatarPropsForSession, sessionDisplayTitle } from '../../lib/agentAvatars';
import { LandmarkScenePicker } from './LandmarkBackdrop';
import { TabKindIcon, type WorkspaceTab } from './WorkspacePanes';
import '../../styles/extensions.css';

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
  const { vm } = usePong();
  const session = vm.activeSession;
  const bg = vm.activeBackground;
  const title = session ? sessionDisplayTitle(session, bg) : 'Pong';
  const ap = session
    ? avatarPropsForSession(session, vm.activeRuns[session.id], vm.composer.voiceStatus)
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
                theme="dark"
              />
            </span>
          )}
          <div className="hl-head-titles">
            <h1 className="hl-head-name">{title}</h1>
            {session && (
              <span className="hl-head-sub mono" title={session.cwd}>
                {session.projectName}
                {session.branch ? ` · ${session.branch}` : ''}
                {session.worktreePath ? ' · worktree' : ''}
                {` · ${session.provider}`}
              </span>
            )}
          </div>
        </div>
        <div className="hl-head-right">
          <LandmarkScenePicker />
          <button
            type="button"
            className="hl-cmdt-btn"
            onClick={onOpenCommandT}
            title="Open Terminal, Git Diff, or Local Preview (⌘T)"
            aria-keyshortcuts="Meta+t"
            disabled={!session}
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
            fill="#ffffff"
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
                <div key={t.id} data-nav={t.id} className={`hl-goo-tab hl-pane-tab${active ? ' active' : ''}`}>
                  <button
                    type="button"
                    role="tab"
                    className="hl-pane-tab-btn"
                    aria-selected={active}
                    onClick={() => onSelectTab(t.id)}
                  >
                    <TabKindIcon kind={t.kind} />
                    <span>{t.title}</span>
                  </button>
                  <button
                    type="button"
                    className="hl-pane-close"
                    aria-label={`Close ${t.title}`}
                    onClick={() => onCloseTab(t.id)}
                  >
                    ×
                  </button>
                </div>
              );
            })}
          </Liquid>
        </div>
      )}
    </header>
  );
}
