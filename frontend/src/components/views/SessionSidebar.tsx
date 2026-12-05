import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { BotAvatar } from 'bot-avatars';
import { Liquid } from 'liquid-gooey';
import { useCockpit } from '../../lib/cockpitController';
import { getHalftoneByIndex } from '../../lib/halftoneAllocator';
import { avatarStateForSession, avatarTypeForSession, sessionDisplayTitle } from '../../lib/agentAvatars';
import { SlackIcon } from './TopBar';
import '../../styles/extensions.css';

export interface SessionSidebarProps {
  readonly onOpenNewAgent: () => void;
  readonly onOpenOrgModal: () => void;
  readonly onOpenSlackModal: () => void;
}

export function SessionSidebar({ onOpenNewAgent, onOpenOrgModal, onOpenSlackModal }: SessionSidebarProps) {
  const { controller, vm } = useCockpit();
  const { sessions, activeSessionId, cards, orgConfig } = vm.state;
  const [query, setQuery] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');

  // Liquid moving-droplet highlight tracking the selected agent row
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

  const pendingBySession = new Map<string, number>();
  for (const c of cards) {
    if (c.status === 'pending') pendingBySession.set(c.sessionId, (pendingBySession.get(c.sessionId) ?? 0) + 1);
  }

  useEffect(() => {
    const measure = () => {
      const container = listRef.current;
      const row = container?.querySelector<HTMLElement>(`[data-session-id="${activeSessionId}"]`);
      if (!container || !row) {
        setSelRect(null);
        return;
      }
      setSelRect({ top: row.offsetTop, height: row.offsetHeight });
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [activeSessionId, visible.length, query, editingId]);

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

  return (
    <aside className="hl-sidebar" aria-label="Agents">
      <div className="hl-sidebar-top">
        <button className="hl-brand" type="button" onClick={onOpenOrgModal} title="Organization setup">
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

        <button className="hl-new-agent" type="button" onClick={onOpenNewAgent} aria-keyshortcuts="c">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
          <span>New agent</span>
          <span className="hl-kbd" aria-hidden="true">C</span>
        </button>
      </div>

      <div className="hl-list-label">
        <h2 className="hl-list-heading">Agents</h2>
        <span className="hl-list-count">{q ? `${visible.length}/${sessions.length}` : sessions.length}</span>
      </div>

      <nav className="hl-agent-list" aria-label="Agent sessions">
        <Liquid
          ref={listRef}
          className="hl-agent-liquid"
          blur={10}
          contrast={22}
          fill="#ffffff"
          shadow="inset 0 1px 0 rgba(255, 255, 255, 0.35)"
        >
          {selRect && (
            <Liquid.Item
              effect="move"
              move={{ springiness: 0.52, wobble: 0.45, stretch: 0.34, trail: 0.6 }}
            >
              <div
                className="hl-agent-aura"
                style={
                  {
                    transform: `translateY(${selRect.top}px)`,
                    height: selRect.height,
                    '--row-sky': activeBg.skyHex,
                    '--row-horizon': activeBg.horizonHex,
                    '--row-accent': activeBg.accentHex,
                  } as CSSProperties
                }
                aria-hidden="true"
              >
                <span className="hl-reticle tl" />
                <span className="hl-reticle tr" />
                <span className="hl-reticle bl" />
                <span className="hl-reticle br" />
              </div>
            </Liquid.Item>
          )}

          {visible.map((s) => {
            const bg = getHalftoneByIndex(s.backgroundIndex);
            const title = sessionDisplayTitle(s, bg);
            const pending = pendingBySession.get(s.id) ?? 0;
            const selected = s.id === activeSessionId;
            const isEditing = editingId === s.id;

            return (
              <div
                key={s.id}
                data-session-id={s.id}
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
                  onClick={() => controller.selectSession(s.id)}
                  onDoubleClick={() => beginRename(s.id, title)}
                >
                  <span className="hl-bot-wrap" aria-hidden="true">
                    <BotAvatar
                      type={avatarTypeForSession(s)}
                      state={avatarStateForSession(s.status)}
                      color={bg.horizonHex}
                      shading="plastic"
                      size={26}
                      theme="dark"
                      interactive={selected}
                    />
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
        <Liquid className="hl-foot-group" blur={5} contrast={18} fill="#ffffff">
          <Liquid.Item morph={{ shape: true }}>
            <button
              className="hl-foot-btn"
              type="button"
              onClick={onOpenOrgModal}
              title="Organization setup"
            >
              Org
            </button>
          </Liquid.Item>
          <Liquid.Item morph={{ shape: true }}>
            <button className="hl-foot-btn" type="button" onClick={onOpenSlackModal} title="Slack agents" aria-label="Slack agents">
              <SlackIcon size={12} />
            </button>
          </Liquid.Item>
        </Liquid>
      </div>
    </aside>
  );
}
