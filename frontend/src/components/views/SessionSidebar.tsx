import { useState } from 'react';
import { useCockpit } from '../../lib/cockpitController';
import { getHalftoneByIndex } from '../../lib/halftoneAllocator';
import { StatusIcon } from './StatusIcon';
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

  const q = query.trim().toLowerCase();
  const visible = q
    ? sessions.filter((s) => {
        const bg = getHalftoneByIndex(s.backgroundIndex);
        return (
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

  return (
    <aside className="hl-sidebar" aria-label="Agents">
      <div className="hl-sidebar-top">
        <button className="hl-brand" type="button" onClick={onOpenOrgModal} title="Anthropic Organization setup">
          <span className="hl-brand-mark" aria-hidden="true">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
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
            placeholder="Search agents"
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
        {visible.map((s) => {
          const bg = getHalftoneByIndex(s.backgroundIndex);
          const pending = pendingBySession.get(s.id) ?? 0;
          const selected = s.id === activeSessionId;
          return (
            <button
              key={s.id}
              className={`hl-agent-row${selected ? ' selected' : ''}`}
              type="button"
              aria-current={selected ? 'true' : undefined}
              title={`${bg.title} · ${s.name}`}
              onClick={() => controller.selectSession(s.id)}
            >
              <StatusIcon status={s.status} />
              <span className="hl-agent-text">
                <span className="hl-agent-name">{bg.title}</span>
                <span className="hl-agent-handle">
                  <span
                    className="hl-scene-dot"
                    style={{ background: `linear-gradient(180deg, ${bg.skyHex}, ${bg.horizonHex})` }}
                  />
                  <span>{s.slackHandle}</span>
                </span>
              </span>
              {pending > 0 ? (
                <span className="hl-needs-badge" title={`${pending} pending`}>
                  {pending}
                </span>
              ) : (
                <span />
              )}
            </button>
          );
        })}
        {visible.length === 0 && <div className="hl-empty-list">No agents match “{query}”.</div>}
      </nav>

      <div className="hl-user-row">
        <span className="hl-user-name">{orgConfig.userDisplayName || 'Demo Owner'}</span>
        <button
          className="hl-foot-btn"
          type="button"
          onClick={onOpenOrgModal}
          title={`Anthropic Org · ${orgConfig.orgName || 'Not connected'}`}
        >
          <span className="hl-gate-dot" aria-hidden="true" />
          Org
        </button>
        <button className="hl-foot-btn" type="button" onClick={onOpenSlackModal} title="Slack @ agents" aria-label="Slack @ agents">
          <SlackIcon size={12} />
          @
        </button>
      </div>
    </aside>
  );
}
