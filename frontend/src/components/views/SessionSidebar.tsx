import { useCockpit } from '../../lib/cockpitController';
import { getHalftoneByIndex } from '../../lib/halftoneAllocator';
import type { AgentSession } from '../../types/cockpit';
import { sceneLabel } from './HalftoneBackdrop';
import '../../styles/extensions.css';

const ACTIVE_STATUSES: ReadonlySet<AgentSession['status']> = new Set(['running', 'waiting-human', 'waiting-step-up']);

export interface SessionSidebarProps {
  readonly onOpenNewAgent: () => void;
}

export function SessionSidebar({ onOpenNewAgent }: SessionSidebarProps) {
  const { controller, vm } = useCockpit();
  const { sessions, activeSessionId } = vm.state;

  return (
    <aside className="sidebar glass-col" aria-label="Agent sessions">
      <div>
        <div className="sidebar-header">
          <span>Active Sessions</span>
          <span>{sessions.length}</span>
        </div>
        <div className="agent-list">
          {sessions.map((s) => {
            const bg = getHalftoneByIndex(s.backgroundIndex);
            return (
              <button
                key={s.id}
                className={`agent-row${s.id === activeSessionId ? ' selected' : ''}`}
                type="button"
                aria-pressed={s.id === activeSessionId}
                onClick={() => controller.selectSession(s.id)}
              >
                <div className="agent-row-top">
                  <span className="agent-name-wrap">
                    <span className={`status-dot ${ACTIVE_STATUSES.has(s.status) ? 'active' : 'idle'}`} />
                    <span className="agent-name">{s.name}</span>
                  </span>
                  <span
                    className="scene-swatch"
                    title={`Scene ${sceneLabel(bg)}`}
                    style={{ background: `linear-gradient(180deg, ${bg.skyHex}, ${bg.horizonHex})` }}
                  />
                </div>
                <span className="agent-handle">{s.slackHandle}</span>
              </button>
            );
          })}
        </div>
      </div>

      <button className="new-agent-btn" type="button" onClick={onOpenNewAgent}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <line x1="12" y1="5" x2="12" y2="19" />
          <line x1="5" y1="12" x2="19" y2="12" />
        </svg>
        New Agent
      </button>
    </aside>
  );
}
