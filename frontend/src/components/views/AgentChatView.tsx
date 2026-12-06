// Active agent conversation stream: full scrollable history with code formatting, live streaming
// deltas, collapsible tool-call trace, interactive mid-turn Tool Approval cards, and clean empty state.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Liquid } from 'liquid-gooey';
import { ThinkingOrb } from 'thinking-orbs';
import { usePong } from '../../lib/pongController';
import { orbPropsForSession } from '../../lib/agentAvatars';
import { ActionSealStrip } from '../widgets';
import type { ApprovalCard } from '../../types/pong';
import '../../styles/extensions.css';

const AlertIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
    <line x1="12" y1="9" x2="12" y2="13" />
    <line x1="12" y1="17" x2="12.01" y2="17" />
  </svg>
);

const CheckIcon = ({ color }: { color: string }) => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

/** Minimal, safe formatter rendering fenced ```code``` blocks cleanly alongside readable prose. */
function FormattedMessageText({ text, streaming }: { readonly text: string; readonly streaming?: boolean }) {
  const parts = text.split(/(```[\s\S]*?```)/g);
  return (
    <div className="message-text">
      {parts.map((part, idx) => {
        if (part.startsWith('```') && part.endsWith('```')) {
          const inner = part.slice(3, -3).replace(/^[a-zA-Z0-9_-]*\n/, '');
          return (
            <pre key={idx} className="msg-code-block mono">
              <code>{inner}</code>
            </pre>
          );
        }
        return part ? <span key={idx}>{part}</span> : null;
      })}
      {streaming && <span className="msg-stream-cursor" aria-hidden="true" />}
    </div>
  );
}

export function AgentStatusTicker() {
  const { vm } = usePong();
  const session = vm.activeSession;
  const activeRun = session ? vm.activeRuns[session.id] : undefined;
  const orb = orbPropsForSession(session, activeRun, vm.composer.voiceStatus);
  if (!orb.visible) return null;

  return (
    <div className="chat-ticker-bar">
      <div className="chat-thinking-ticker" aria-live="polite">
        <span className="chat-thinking-orb" aria-hidden="true">
          <ThinkingOrb state={orb.state} speed={orb.speed} dots={orb.dots} size={20} theme="dark" />
        </span>
        <span className="chat-thinking-label">{orb.label}</span>
      </div>
    </div>
  );
}

export interface AgentChatViewProps {
  readonly isVisible?: boolean;
  readonly onOpenLaunchAgent?: (presetProjectPath?: string, initialTab?: 'new' | 'resume') => void;
  readonly onOpenOnboarding?: () => void;
}

export function AgentChatView({ isVisible = true, onOpenLaunchAgent, onOpenOnboarding }: AgentChatViewProps) {
  const { controller, vm } = usePong();
  const session = vm.activeSession;
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [showTools, setShowTools] = useState(false);

  const sessionApprovals = session
    ? vm.state.approvals.filter((a) => a.sessionId === session.id)
    : [];
  const pendingApprovals = sessionApprovals.filter((a) => a.status === 'pending');

  const run = async (key: string, action: () => Promise<unknown>) => {
    if (busy.has(key)) return;
    setBusy((prev) => new Set(prev).add(key));
    try {
      await action();
    } finally {
      setBusy((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  };

  const messages = session?.messages ?? [];
  const lastMessageId = messages[messages.length - 1]?.id ?? null;
  const lastMsgLen = messages[messages.length - 1]?.text.length ?? 0;
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (isVisible && lastMessageId) {
      bottomRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' });
    }
  }, [session?.id, lastMessageId, lastMsgLen, isVisible]);

  if (vm.daemonError) {
    return (
      <div className="conversation">
        <div className="needs-card empty-workspace-card">
          <h3 className="card-title">Local Pong Daemon Offline</h3>
          <p className="muted">{vm.daemonError}</p>
        </div>
      </div>
    );
  }

  if (!session) {
    const installedCount = vm.discovery.providers.filter((p) => p.available).length;
    const repoCount = vm.discovery.discoveredProjects.length;
    return (
      <div className="conversation">
        <div className="needs-card empty-workspace-card">
          <h3 className="card-title">Ready for your local agents</h3>
          <p className="muted">
            Detected {installedCount} local {installedCount === 1 ? 'CLI engine' : 'CLI engines'} and {repoCount}{' '}
            {repoCount === 1 ? 'repository' : 'repositories'} on this Mac. Start a new agent in any folder or resume an existing session.
          </p>
          <div className="empty-workspace-actions">
            {onOpenLaunchAgent && (
              <>
                <button className="btn-primary" type="button" onClick={() => onOpenLaunchAgent(undefined, 'new')}>
                  New Agent
                </button>
                <button className="compact-btn" type="button" onClick={() => onOpenLaunchAgent(undefined, 'resume')}>
                  Resume CLI Session
                </button>
              </>
            )}
            {onOpenOnboarding && (
              <button className="compact-btn" type="button" onClick={onOpenOnboarding}>
                Workspace Setup
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="conversation">
      <h2 className="sr-only">Agent conversation</h2>

      {vm.lastNotice && (
        <div className="tool-row" role="status">
          <div className="tool-row-left">
            <CheckIcon color="#4ade80" />
            <span className="tool-row-text">{vm.lastNotice}</span>
          </div>
        </div>
      )}

      {session.toolEvents.length > 0 && (
        <div className="tool-trace-box">
          <button
            type="button"
            className="tool-trace-toggle"
            aria-expanded={showTools}
            onClick={() => setShowTools((v) => !v)}
          >
            <span className="mono">{session.toolEvents.length} tool {session.toolEvents.length === 1 ? 'call' : 'calls'}</span>
            <span className="muted">{showTools ? 'Hide' : 'Show trace'}</span>
          </button>
          {showTools && (
            <div className="tool-trace-list">
              {session.toolEvents.slice(-12).map((t) => (
                <div key={t.id} className="tool-trace-row mono">
                  <span className={`ov-dot ${t.status === 'error' ? 'rose' : t.status === 'running' ? 'amber' : 'green'}`} />
                  <span className="strong">{t.toolName}</span>
                  <span className="tool-row-text muted">{t.summary}</span>
                  {t.durationMs !== undefined && <span className="muted">{(t.durationMs / 1000).toFixed(1)}s</span>}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {messages.length > 0 ? (
        <div className="message-list" aria-label="Session messages">
          {messages.map((m) => (
            <div key={m.id} className={`message-row ${m.role}`}>
              <div className="message-meta">
                <span className="message-author">{m.author}</span>
                <span className="message-time">{new Date(m.timestamp).toLocaleTimeString()}</span>
              </div>
              <FormattedMessageText text={m.text} streaming={m.streaming} />
            </div>
          ))}
        </div>
      ) : (
        <div className="needs-card empty-workspace-card">
          <h3 className="card-title">{session.displayTitle || session.name}</h3>
          <p className="muted mono">{session.cwd}</p>
          <p className="muted">
            Running {session.provider} ({session.model}) in {session.permissionMode} mode. Send a prompt below or press ⌘T for Terminal, Git Diff, or Local Preview.
          </p>
        </div>
      )}

      {pendingApprovals.map((card) => (
        <ToolApprovalCard
          key={card.id}
          card={card}
          busy={busy.has(card.id)}
          onRespond={(decision, note) => run(card.id, () => controller.respondApproval(card.id, decision, note))}
        />
      ))}

      <div ref={bottomRef} />
    </div>
  );
}

export interface ToolApprovalCardProps {
  readonly card: ApprovalCard;
  readonly busy: boolean;
  readonly agentLabel?: string;
  readonly agentAvatar?: ReactNode;
  readonly integrated?: boolean;
  readonly onOpenAgent?: () => void;
  readonly onRespond: (decision: 'allow' | 'allow-session' | 'deny', note?: string) => void;
}

export function ToolApprovalCard({
  card,
  busy,
  agentLabel,
  agentAvatar,
  integrated = false,
  onOpenAgent,
  onRespond,
}: ToolApprovalCardProps) {
  const [note, setNote] = useState('');
  const pending = card.status === 'pending';
  const approved = card.status === 'approved';
  const toneClass = card.status === 'denied' ? ' is-denied' : approved ? ' is-approved' : ' is-stepup';

  return (
    <article className={integrated ? `ov-card${toneClass}` : 'needs-card'}>
      <div className="card-header">
        <div className="card-header-left">
          <h3 className="card-title">Tool Approval · {card.toolName}</h3>
          {agentLabel && onOpenAgent ? (
            <button type="button" className="card-agent-link" onClick={onOpenAgent}>
              {agentAvatar}
              <span>{agentLabel}</span>
            </button>
          ) : null}
        </div>
        {!pending && <span className="card-chip">{card.status}</span>}
      </div>

      <div className="card-body">
        <ActionSealStrip card={card} />

        <div className="approval-detail-box">
          <div className="approval-summary strong">{card.summary}</div>
          {card.command && <pre className="msg-code-block mono">{card.command}</pre>}
          {card.paths && card.paths.length > 0 && (
            <div className="card-meta mono">
              Targets: {card.paths.join(', ')}
            </div>
          )}
          {!card.command && card.inputPreview && <pre className="msg-code-block mono">{card.inputPreview}</pre>}
          <div className="card-meta mono">{card.cwd}</div>
        </div>

        {card.risks.map((risk, i) => (
          <div key={`${risk.kind}-${i}`} className="danger-callout" role="alert">
            <AlertIcon />
            <span>{risk.label}</span>
          </div>
        ))}

        {pending ? (
          <>
            <div className="card-note-row">
              <input
                className="card-note-input"
                type="text"
                value={note}
                disabled={busy}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Optional note or reason if denying…"
                aria-label="Approval note"
              />
            </div>

            <div className="approval-bar">
              <span className="card-meta mono">{card.provider}</span>
              <Liquid
                className="action-row goo-actions"
                blur={4}
                contrast={24}
                fill="#ffffff"
                shadow="inset 0 1px 0 rgba(255, 255, 255, 0.36)"
              >
                <Liquid.Item morph={{ shape: true }} transition="snappy">
                  <button
                    className="btn-approve"
                    type="button"
                    disabled={busy}
                    onClick={() => onRespond('allow', note.trim() || undefined)}
                  >
                    Approve
                  </button>
                </Liquid.Item>
                {card.allowSessionAllowed !== false && card.risks.length === 0 && (
                  <Liquid.Item morph={{ shape: true }} transition="snappy">
                    <button
                      className="option-btn"
                      type="button"
                      disabled={busy}
                      title={`Allow non-risky ${card.toolName} calls for this session`}
                      onClick={() => onRespond('allow-session', note.trim() || undefined)}
                    >
                      Allow safe {card.toolName}
                    </button>
                  </Liquid.Item>
                )}
                <Liquid.Item morph={{ shape: true }} transition="snappy">
                  <button
                    className="btn-deny"
                    type="button"
                    disabled={busy}
                    onClick={() => onRespond('deny', note.trim() || undefined)}
                  >
                    Deny
                  </button>
                </Liquid.Item>
              </Liquid>
            </div>
          </>
        ) : (
          <div className="resolved-stack">
            <div className={`resolved-banner ${approved ? 'approved' : 'denied'}`}>
              {approved ? 'Approved' : 'Denied'}
            </div>
            {card.responseNote && <div className="card-meta">Note: {card.responseNote}</div>}
          </div>
        )}
      </div>
    </article>
  );
}
