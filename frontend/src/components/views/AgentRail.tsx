// Left translucent floating navigation rail: transparent Pong logo, search, New agent [C],
// Overview entry, project-grouped local agents (with branch, provider, inline rename & remove),
// opt-in CLI session resume, and real local user footer.
import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { BotAvatar } from 'bot-avatars';
import { Liquid } from 'liquid-gooey';
import { usePong } from '../../lib/pongController';
import { DaemonHttpError } from '../../lib/daemonClient';
import { getHalftoneByIndex } from '../../lib/halftoneAllocator';
import { avatarPropsForSession, sessionDisplayTitle } from '../../lib/agentAvatars';
import { PongLogo } from '../PongLogo';
import type { AgentSession } from '../../types/pong';
import type { SettingsTabId } from '../modals';

export interface AgentRailProps {
  readonly surfaceMode: 'chat' | 'overview';
  readonly onSelectOverview: () => void;
  readonly onSelectAgent: (sessionId: string) => void;
  readonly onOpenLaunchAgent: (presetProjectPath?: string, initialTab?: 'new' | 'resume') => void;
  readonly onOpenSettings: (tab?: SettingsTabId) => void;
}

const PROVIDER_SHORT: Readonly<Record<string, string>> = {
  claude: 'CLD',
  codex: 'CDX',
  agy: 'AGY',
};

export function AgentRail({
  surfaceMode,
  onSelectOverview,
  onSelectAgent,
  onOpenLaunchAgent,
  onOpenSettings,
}: AgentRailProps) {
  const { controller, vm } = usePong();
  const { sessions, approvals, profile } = vm.state;
  const [query, setQuery] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const [collapsedProjects, setCollapsedProjects] = useState<ReadonlySet<string>>(() => new Set());
  const listRef = useRef<HTMLDivElement>(null);
  const [selRect, setSelRect] = useState<{ top: number; height: number } | null>(null);

  const needle = query.trim().toLowerCase();
  const visible = useMemo(
    () =>
      needle
        ? sessions.filter((s) => {
            const title = sessionDisplayTitle(s, getHalftoneByIndex(s.backgroundIndex));
            return (
              title.toLowerCase().includes(needle) ||
              s.projectName.toLowerCase().includes(needle) ||
              (s.branch?.toLowerCase().includes(needle) ?? false) ||
              s.provider.toLowerCase().includes(needle)
            );
          })
        : sessions,
    [sessions, needle],
  );

  // Group visible agents cleanly by local project folder
  const groupedProjects = useMemo(() => {
    const map = new Map<string, { id: string; name: string; path: string; branch?: string; sessions: AgentSession[] }>();
    for (const s of visible) {
      const key = s.projectId || s.projectName || 'workspace';
      const existing = map.get(key);
      if (existing) {
        existing.sessions.push(s);
      } else {
        const proj = vm.state.projects.find((p) => p.id === s.projectId);
        map.set(key, {
          id: key,
          name: proj?.name || s.projectName || 'Workspace',
          path: proj?.path || s.repoRoot || s.cwd,
          branch: proj?.branch || s.branch,
          sessions: [s],
        });
      }
    }
    return [...map.values()];
  }, [visible, vm.state.projects]);

  const pendingBySession = useMemo(() => {
    const map = new Map<string, number>();
    for (const a of approvals) {
      if (a.status === 'pending') map.set(a.sessionId, (map.get(a.sessionId) ?? 0) + 1);
    }
    return map;
  }, [approvals]);

  const totalPending = vm.pendingApprovalsCount;
  const activeRailKey = surfaceMode === 'overview' ? 'overview' : (vm.activeSessionId ?? 'overview');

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
  }, [activeRailKey, visible.length, query, editingId, collapsedProjects]);

  const toggleProject = (id: string) => {
    setCollapsedProjects((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const beginRename = (id: string, current: string) => {
    setEditingId(id);
    setDraftName(current);
  };

  const commitRename = (id: string) => {
    if (editingId !== id) return;
    const clean = draftName.trim();
    if (clean) void controller.updateSession(id, { displayTitle: clean });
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
        <button className="hl-brand" type="button" onClick={() => onOpenSettings('general')} title="Pong Settings">
          <span className="hl-brand-mark" aria-hidden="true">
            <PongLogo size={24} active={Object.keys(vm.activeRuns).length > 0} />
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
            placeholder="Search agents or repos"
            aria-label="Search agents"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setQuery('')}
          />
        </label>

        <div className="hl-top-actions">
          <button className="hl-new-agent" type="button" onClick={() => onOpenLaunchAgent(undefined, 'new')} aria-keyshortcuts="c">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M12 5v14M5 12h14" />
            </svg>
            <span>New agent</span>
            <span className="hl-kbd" aria-hidden="true">C</span>
          </button>
          <button
            className="hl-resume-btn"
            type="button"
            title="Import or resume an existing local CLI session"
            onClick={() => onOpenLaunchAgent(undefined, 'resume')}
          >
            Resume
          </button>
        </div>
      </div>

      <nav className="hl-agent-list" aria-label="Overview and agent workspaces">
        <Liquid
          ref={listRef}
          className="hl-agent-liquid"
          blur={4}
          contrast={22}
          fill="#ffffff"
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
            <span className="hl-list-heading">Workspaces</span>
            <span className="hl-list-count">{sessions.length}</span>
          </div>

          {groupedProjects.map((group) => {
            const isCollapsed = collapsedProjects.has(group.id);
            return (
              <div key={group.id} className="hl-proj-group">
                <div className="hl-proj-header">
                  <button
                    type="button"
                    className="hl-proj-toggle"
                    aria-expanded={!isCollapsed}
                    onClick={() => toggleProject(group.id)}
                    title={group.path}
                  >
                    <svg
                      width="11"
                      height="11"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className={isCollapsed ? 'is-collapsed' : undefined}
                      aria-hidden="true"
                    >
                      <polyline points="6 9 12 15 18 9" />
                    </svg>
                    <span className="hl-proj-name">{group.name}</span>
                    {group.branch && <span className="hl-proj-branch mono">{group.branch}</span>}
                  </button>
                  <button
                    type="button"
                    className="hl-proj-add"
                    title={`New agent in ${group.name}`}
                    aria-label={`New agent in ${group.name}`}
                    onClick={() => onOpenLaunchAgent(group.path, 'new')}
                  >
                    +
                  </button>
                </div>

                {!isCollapsed &&
                  group.sessions.map((s) => {
                    const bg = getHalftoneByIndex(s.backgroundIndex);
                    const selected = surfaceMode === 'chat' && s.id === vm.activeSessionId;
                    const pending = pendingBySession.get(s.id) ?? 0;
                    const title = sessionDisplayTitle(s, bg);
                    const isEditing = editingId === s.id;
                    const ap = avatarPropsForSession(
                      s,
                      vm.activeRuns[s.id],
                      selected ? vm.composer.voiceStatus : undefined,
                    );

                    return (
                      <div
                        key={s.id}
                        data-rail-item={s.id}
                        className={`hl-agent-row${selected ? ' selected' : ''}`}
                      >
                        {isEditing ? (
                          <div className="hl-agent-hit">
                            <span className="hl-bot-wrap" aria-hidden="true">
                              <BotAvatar type={ap.type} state={ap.state} speed={ap.speed} whirl={ap.whirl} glasses={ap.glasses} headphones={ap.headphones} color={bg.horizonHex} shading="plastic" size={24} theme="dark" />
                            </span>
                            <input
                              className="hl-rename-input"
                              value={draftName}
                              maxLength={40}
                              autoFocus
                              aria-label="Rename agent"
                              onChange={(e) => setDraftName(e.target.value)}
                              onBlur={() => commitRename(s.id)}
                              onKeyDown={onRenameKey(s.id)}
                            />
                          </div>
                        ) : (
                          <button
                            className="hl-agent-hit"
                            type="button"
                            aria-current={selected ? 'page' : undefined}
                            onClick={() => {
                              controller.selectSession(s.id);
                              onSelectAgent(s.id);
                            }}
                            onDoubleClick={() => beginRename(s.id, title)}
                            title={`${title} · ${s.provider} · ${s.cwd}`}
                          >
                            <span className="hl-bot-wrap" aria-hidden="true">
                              <BotAvatar type={ap.type} state={ap.state} speed={ap.speed} whirl={ap.whirl} glasses={ap.glasses} headphones={ap.headphones} color={bg.horizonHex} shading="plastic" size={24} theme="dark" />
                            </span>
                            <span className="hl-agent-name">{title}</span>
                          </button>
                        )}
                        <div className="hl-agent-right">
                          {!isEditing && (
                            <>
                              <span className="hl-provider-tag mono">{PROVIDER_SHORT[s.provider] ?? s.provider}</span>
                              <button
                                type="button"
                                className="hl-rename-btn"
                                title="Rename"
                                aria-label={`Rename ${title}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  beginRename(s.id, title);
                                }}
                              >
                                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                  <path d="M12 20h9" />
                                  <path d="M16.5 3.5a2.121 2.121 0 1 1 3 3L7 19l-4 1 1-4Z" />
                                </svg>
                              </button>
                              <button
                                type="button"
                                className="hl-rename-btn"
                                title="Remove agent"
                                aria-label={`Remove ${title}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const msg = s.worktreePath
                                    ? `Remove "${title}" and its isolated git worktree (${s.branch || s.worktreePath})?`
                                    : `Remove agent "${title}" from Pong? (Your repository files stay untouched.)`;
                                  if (!window.confirm(msg)) return;
                                  void controller.deleteSession(s.id).catch((err) => {
                                    if (err instanceof DaemonHttpError && err.code === 'DIRTY_WORKTREE') {
                                      if (window.confirm(`"${title}" has uncommitted changes in its git worktree. Permanently discard them and remove the agent?`)) {
                                        void controller.deleteSession(s.id, { force: true }).catch((forceErr) => {
                                          window.alert(forceErr instanceof Error ? forceErr.message : 'Failed to remove agent.');
                                        });
                                      }
                                    } else {
                                      window.alert(err instanceof Error ? err.message : 'Failed to remove agent.');
                                    }
                                  });
                                }}
                              >
                                ×
                              </button>
                            </>
                          )}
                          {pending > 0 && <span className="hl-needs-badge">{pending}</span>}
                        </div>
                      </div>
                    );
                  })}
              </div>
            );
          })}

          {visible.length === 0 && (
            <div className="hl-empty-list">
              {sessions.length === 0 ? 'No active agents yet.' : 'No agents match your search.'}
            </div>
          )}
        </Liquid>
      </nav>

      <div className="hl-user-row">
        <span className="hl-user-name" title={profile.userEmail || profile.userName}>
          {profile.userName || 'Local User'}
        </span>
        <div className="hl-foot-group">
          <button
            className="hl-foot-btn"
            type="button"
            onClick={() => onOpenSettings('general')}
            aria-label="Open Settings"
          >
            Settings
          </button>
        </div>
      </div>
    </aside>
  );
}
