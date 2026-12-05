// Left floating frosted navigation rail: central Overview board entry + Agent sessions
// with moving liquid-gooey selection aura, inline session renaming, and unified Settings footer.
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { BotAvatar } from 'bot-avatars';
import { Liquid } from 'liquid-gooey';
import { useCockpit } from '../../lib/cockpitController';
import { getHalftoneByIndex } from '../../lib/halftoneAllocator';
import { avatarPropsForSession, sessionDisplayTitle } from '../../lib/agentAvatars';
import { liquidFillForTheme, useTheme } from '../../lib/theme';
import type { SettingsTabId } from '../modals';
import { isCardActionablyPending, maxPendingStepUpExpiry, useLiveClock } from './AgentChatView';
import { SlackIcon } from './WorkspaceHeader';
import '../../styles/extensions.css';

export type SurfaceMode = 'overview' | 'agent';

export interface AgentRailProps {
  readonly surfaceMode: SurfaceMode;
  readonly onSelectOverview: () => void;
  readonly onSelectAgent: (sessionId: string) => void;
  readonly onOpenLaunchAgent: () => void;
  readonly onOpenSettings: (tab?: SettingsTabId) => void;
}

export function AgentRail({
  surfaceMode,
  onSelectOverview,
  onSelectAgent,
  onOpenLaunchAgent,
  onOpenSettings,
}: AgentRailProps) {
  const { controller, vm } = useCockpit();
  const { theme, toggleTheme } = useTheme();
  const { sessions, activeSessionId, cards, orgConfig } = vm.state;
  const [query, setQuery] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');

  // Liquid moving-droplet highlight tracking Overview or the selected agent row
  const listRef = useRef<HTMLDivElement>(null);
  const [selRect, setSelRect] = useState<{ top: number; height: number } | null>(null);

  const q = query.trim().toLowerCase();
  const visible = q
    ? sessions.filter((s) => {
        const bg = getHalftoneByIndex(s.backgroundIndex);
        const label = sessionDisplayTitle(s, bg);
        return (
          label.toLowerCase().includes(q) ||
          bg.title.toLowerCase().includes(q) ||
          s.name.toLowerCase().includes(q) ||
          s.slackHandle.toLowerCase().includes(q)
        );
      })
    : sessions;

  const now = useLiveClock(maxPendingStepUpExpiry(cards));

  const pendingBySession = new Map<string, number>();
  let totalPending = 0;
  for (const c of cards) {
    if (isCardActionablyPending(c, now)) {
      totalPending += 1;
      pendingBySession.set(c.sessionId, (pendingBySession.get(c.sessionId) ?? 0) + 1);
    }
  }

  const activeRailKey = surfaceMode === 'overview' ? 'overview' : activeSessionId;

  useEffect(() => {
    const container = listRef.current;
    const measure = () => {
      const row = container?.querySelector<HTMLElement>(`[data-rail-item="${activeRailKey}"]`);
      if (!container || !row) {
        setSelRect(null);
        return;
      }
      setSelRect({ top: row.offsetTop, height: row.offsetHeight });
    };
    measure();
    const ro = container ? new ResizeObserver(measure) : null;
    if (container) ro?.observe(container);
    window.addEventListener('resize', measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [activeRailKey, visible.length, query, editingId]);

  const beginRename = (id: string, current: string) => {
    setEditingId(id);
    setDraftName(current);
  };

  const commitRename = (id: string) => {
    if (editingId !== id) return;
    controller.renameSession(id, draftName);
    setEditingId(null);
  };

  const onRenameKey = (id: string) => (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitRename(id);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setEditingId(null);
    }
  };

  const activeBg = vm.activeBackground;
  const auraStyle = (
    surfaceMode === 'overview'
      ? {
          transform: `translateY(${selRect?.top ?? 0}px)`,
          height: selRect?.height ?? 0,
          '--row-sky': '#0b222c',
          '--row-horizon': '#2dd4bf',
          '--row-accent': '#5eead4',
        }
      : {
          transform: `translateY(${selRect?.top ?? 0}px)`,
          height: selRect?.height ?? 0,
          '--row-sky': activeBg.skyHex,
          '--row-horizon': activeBg.horizonHex,
          '--row-accent': activeBg.accentHex,
        }
  ) as CSSProperties;

  return (
    <aside className="hl-sidebar" aria-label="Workspace navigation">
      <div className="hl-sidebar-top">
        <button className="hl-brand" type="button" onClick={() => onOpenSettings('pingone')} title="Pong Settings">
          <span className="hl-brand-mark" aria-hidden="true">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none">
              <path d="M8.5 18V6h5a3.5 3.5 0 0 1 0 7h-5" stroke="#fafafa" strokeWidth="2.4" strokeLinecap="square" />
            </svg>
          </span>
          <span className="hl-brand-name">pong</span>
        </button>

        <label className="hl-search">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
          <input
            type="search"
            placeholder="Search"
            aria-label="Search agents"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setQuery('')}
          />
        </label>

        <button className="hl-new-agent" type="button" onClick={onOpenLaunchAgent} aria-keyshortcuts="c">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
          <span>New agent</span>
          <span className="hl-kbd" aria-hidden="true">C</span>
        </button>
      </div>

      <nav className="hl-agent-list" aria-label="Overview and agent sessions">
        <Liquid
          ref={listRef}
          className="hl-agent-liquid"
          blur={4}
          contrast={22}
          fill={liquidFillForTheme(theme)}
          shadow="inset 0 1px 0 rgba(255, 255, 255, 0.35)"
        >
          {selRect && (
            <Liquid.Item
              effect="move"
              move={{ springiness: 0.68, wobble: 0.28, stretch: 0.22, trail: 0.24 }}
            >
              <div className="hl-agent-aura" style={auraStyle} aria-hidden="true">
                <span className="hl-reticle tl" />
                <span className="hl-reticle tr" />
                <span className="hl-reticle bl" />
                <span className="hl-reticle br" />
              </div>
            </Liquid.Item>
          )}

          {/* Central Overview board entry */}
          <div
            data-rail-item="overview"
            className={`hl-agent-row hl-overview-row${surfaceMode === 'overview' ? ' selected' : ''}`}
          >
            <button
              className="hl-agent-hit"
              type="button"
              aria-current={surfaceMode === 'overview' ? 'page' : undefined}
              onClick={onSelectOverview}
            >
              <span className="hl-rail-icon" aria-hidden="true">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="3" width="7" height="7" rx="1.5" />
                  <rect x="14" y="3" width="7" height="7" rx="1.5" />
                  <rect x="3" y="14" width="7" height="7" rx="1.5" />
                  <rect x="14" y="14" width="7" height="7" rx="1.5" />
                </svg>
              </span>
              <span className="hl-agent-name">Overview</span>
            </button>
            {totalPending > 0 && (
              <div className="hl-agent-right">
                <span className="hl-needs-badge" title={`${totalPending} pending approvals`}>
                  {totalPending}
                </span>
              </div>
            )}
          </div>

          <div className="hl-list-label">
            <h2 className="hl-list-heading">Agents</h2>
            <span className="hl-list-count">{q ? `${visible.length}/${sessions.length}` : sessions.length}</span>
          </div>

          {visible.map((s) => {
            const bg = getHalftoneByIndex(s.backgroundIndex);
            const title = sessionDisplayTitle(s, bg);
            const pending = pendingBySession.get(s.id) ?? 0;
            const selected = surfaceMode === 'agent' && s.id === activeSessionId;
            const isEditing = editingId === s.id;

            return (
              <div
                key={s.id}
                data-rail-item={s.id}
                className={`hl-agent-row${selected ? ' selected' : ''}`}
                style={
                  {
                    '--row-sky': bg.skyHex,
                    '--row-horizon': bg.horizonHex,
                  } as CSSProperties
                }
              >
                <button
                  className="hl-agent-hit"
                  type="button"
                  aria-current={selected ? 'true' : undefined}
                  onClick={() => onSelectAgent(s.id)}
                  onDoubleClick={() => beginRename(s.id, title)}
                >
                  <span className="hl-bot-wrap" aria-hidden="true">
                    {(() => {
                      const ap = avatarPropsForSession(
                        s,
                        vm.telemetry.activeRuns[s.id],
                        s.id === activeSessionId ? vm.state.composer.voiceStatus : undefined,
                      );
                      return (
                        <BotAvatar
                          type={ap.type}
                          state={ap.state}
                          speed={ap.speed}
                          whirl={ap.whirl}
                          glasses={ap.glasses}
                          headphones={ap.headphones}
                          color={bg.horizonHex}
                          shading="plastic"
                          size={26}
                          theme="auto"
                          interactive={selected}
                        />
                      );
                    })()}
                  </span>
                  {isEditing ? (
                    <input
                      className="hl-rename-input"
                      type="text"
                      value={draftName}
                      autoFocus
                      maxLength={40}
                      aria-label="Rename session"
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setDraftName(e.target.value)}
                      onBlur={() => commitRename(s.id)}
                      onKeyDown={onRenameKey(s.id)}
                    />
                  ) : (
                    <span className="hl-agent-name">{title}</span>
                  )}
                </button>

                <div className="hl-agent-right">
                  {!isEditing && (
                    <button
                      type="button"
                      className="hl-rename-btn"
                      aria-label={`Rename ${title}`}
                      title="Rename session"
                      onClick={(e) => {
                        e.stopPropagation();
                        beginRename(s.id, title);
                      }}
                    >
                      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M12 20h9" />
                        <path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z" />
                      </svg>
                    </button>
                  )}
                  {pending > 0 && (
                    <span className="hl-needs-badge" title={`${pending} waiting`}>
                      {pending}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
          {visible.length === 0 && <div className="hl-empty-list">No matches.</div>}
        </Liquid>
      </nav>

      <div className="hl-user-row">
        <span className="hl-user-name">{orgConfig.userDisplayName || 'Demo Owner'}</span>
        <div className="hl-foot-group">
          <button
            className="hl-foot-btn hl-theme-btn"
            type="button"
            onClick={toggleTheme}
            title={theme === 'light' ? 'Switch to dark liquid glass' : 'Switch to light liquid glass'}
            aria-label={theme === 'light' ? 'Switch to dark liquid glass' : 'Switch to light liquid glass'}
          >
            {theme === 'light' ? (
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
              </svg>
            ) : (
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
              </svg>
            )}
          </button>
          <button
            className="hl-foot-btn"
            type="button"
            onClick={() => onOpenSettings('pingone')}
            title="Pong Settings"
          >
            Settings
          </button>
          <button
            className="hl-foot-btn"
            type="button"
            onClick={() => onOpenSettings('slack')}
            title="Slack routing"
            aria-label="Slack routing"
          >
            <SlackIcon size={12} />
          </button>
        </div>
      </div>
    </aside>
  );
}
