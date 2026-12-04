import { useEffect, useState } from 'react';
import { useCockpit } from '../../lib/cockpitController';
import { DANGER_LABELS } from '../../lib/gateEngine';
import type { AskCard, DecisionCard, StepUpCard } from '../../types/cockpit';
import { ROUTE_LABELS } from './TopBar';
import '../../styles/extensions.css';

const ShieldIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
    <path d="m9 12 2 2 4-4" />
  </svg>
);

const SparkIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z" />
  </svg>
);

const AlertIcon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
    <line x1="12" y1="9" x2="12" y2="13" />
    <line x1="12" y1="17" x2="12.01" y2="17" />
  </svg>
);

const CheckIcon = ({ color = 'currentColor' }: { color?: string }) => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

function formatRemaining(ms: number): string {
  const total = Math.min(300, Math.max(0, Math.floor(ms / 1000)));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

/** Wall clock that ticks once a second while `active`. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [active]);
  return now;
}

/** Pending step-up first, then active session ask cards, then other pending, then resolved. */
function sortCards(cards: readonly DecisionCard[], activeSessionId: string): DecisionCard[] {
  const rank = (c: DecisionCard) =>
    (c.status === 'pending' ? 0 : 4) +
    (c.sessionId === activeSessionId ? 0 : 2) +
    (c.kind === 'step-up' ? 0 : 1);
  return [...cards].sort((a, b) => rank(a) - rank(b) || b.createdAt.localeCompare(a.createdAt));
}

export function NeedsYouView() {
  const { controller, vm } = useCockpit();
  const session = vm.activeSession;
  const org = vm.state.orgConfig;
  const cards = sortCards(vm.state.cards, vm.state.activeSessionId);
  const hasLiveTimer = cards.some((c) => c.kind === 'step-up' && c.status === 'pending');
  const now = useNow(hasLiveTimer);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());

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

  const bypass = vm.telemetry.bypassResults;
  const recentMessages = session ? session.messages.slice(-6) : [];

  return (
    <div className="conversation">
      <div className="session-intro">
        <div className="caption-line">
          <span className="caption-lead">{session?.name ?? 'No active session'}</span>
          <span>·</span>
          <span className="inline-chip">Claude Org · {ROUTE_LABELS[org.route]}</span>
          <span className="inline-chip">PingOne Gate Active</span>
          {session && <span className="inline-chip mono">{session.slackHandle}</span>}
        </div>

        <div className="tool-row">
          <div className="tool-row-left">
            <CheckIcon color="#22c55e" />
            <span className="tool-row-text">
              {vm.telemetry.lastNotice ??
                (session ? `${session.model} · ${session.harnessMode} · ${session.environment}` : 'Select a session')}
            </span>
          </div>
          <div className="tool-row-right">
            <button
              className="inline-chip"
              type="button"
              disabled={busy.has('hijack')}
              onClick={() => run('hijack', () => controller.triggerHijackDemo())}
            >
              Replay Hijack
            </button>
            <button
              className="inline-chip"
              type="button"
              disabled={busy.has('bypass')}
              onClick={() => run('bypass', () => controller.runBypassTests())}
            >
              Run Bypass Test
            </button>
            <span className={`tool-chip${vm.pendingCount > 0 ? ' waiting' : ''}`}>
              {vm.pendingCount > 0 ? 'Waiting on you' : 'All clear'}
            </span>
          </div>
        </div>
      </div>

      {cards.map((card) =>
        card.kind === 'step-up' ? (
          <StepUpCardView
            key={card.id}
            card={card}
            now={now}
            busy={busy.has(card.id)}
            onApprove={() => run(card.id, () => controller.approveStepUp(card.id))}
            onDeny={() => run(card.id, () => controller.denyStepUpCard(card.id))}
          />
        ) : (
          <AskCardView
            key={card.id}
            card={card}
            busy={busy.has(card.id)}
            onAnswer={(optionId) => run(card.id, () => controller.answerAsk(card.id, optionId))}
          />
        ),
      )}

      {cards.length === 0 && <div className="empty-note">Nothing needs you right now.</div>}

      {bypass.length > 0 && (
        <article className="needs-card">
          <div className="card-header">
            <div className="card-header-left">
              <div className="card-icon-box"><ShieldIcon /></div>
              <div>
                <div className="card-title">Gate Bypass Test</div>
                <div className="card-meta">Worker tried {bypass.length} ways around the Gate</div>
              </div>
            </div>
            <span className="card-chip">
              {bypass.filter((r) => r.refused).length}/{bypass.length} refused
            </span>
          </div>
          <div className="card-body">
            <div className="bypass-list">
              {bypass.map((r) => (
                <div key={r.id} className="bypass-row">
                  <span className={`shield-badge${r.refused ? '' : ' failed'}`}>
                    <ShieldIcon />
                    {r.refused ? 'Refused' : 'Allowed'}
                  </span>
                  <div className="bypass-text">
                    <strong>{r.label}</strong>
                    <span className="card-meta">{r.detail}</span>
                  </div>
                  <span className="decision-code">{r.decision}</span>
                </div>
              ))}
            </div>
          </div>
        </article>
      )}

      {recentMessages.length > 0 && (
        <div className="message-list" aria-label="Recent session messages">
          {recentMessages.map((m) => (
            <div key={m.id} className={`message-row ${m.role}`}>
              <div className="message-meta">
                <span className="message-author">{m.author}</span>
                {m.slackMeta && <span className="inline-chip mono">{m.slackMeta.channel}</span>}
                {m.slackMeta && <span className="inline-chip mono">{m.slackMeta.handle}</span>}
                <span className="message-time">{new Date(m.timestamp).toLocaleTimeString()}</span>
              </div>
              <div className="message-text">{m.cleanText ?? m.text}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

interface StepUpCardViewProps {
  readonly card: StepUpCard;
  readonly now: number;
  readonly busy: boolean;
  readonly onApprove: () => void;
  readonly onDeny: () => void;
}

function StepUpCardView({ card, now, busy, onApprove, onDeny }: StepUpCardViewProps) {
  const remaining = Date.parse(card.expiresAt) - now;
  const pending = card.status === 'pending';
  const expired = pending && remaining <= 0;
  const chip = pending ? (expired ? 'Expired' : 'Step-Up Required') : card.status[0]!.toUpperCase() + card.status.slice(1);
  const approved = card.status === 'approved' || card.status === 'applied';

  return (
    <article className="needs-card">
      <div className="card-header">
        <div className="card-header-left">
          <div className="card-icon-box"><ShieldIcon /></div>
          <div>
            <div className="card-title">PingOne Step-Up Approval</div>
            <div className="card-meta">Gate-written · Environment {card.environment} · {card.crewName}</div>
          </div>
        </div>
        <span className="card-chip">{chip}</span>
      </div>

      <div className="card-body">
        <div className="change-list">
          {card.changes.map((c) => (
            <div key={c.id}>
              <strong>{c.resource}</strong>
              {c.summary}
            </div>
          ))}
        </div>

        {card.dangerFlags.map((flag) => {
          const change = card.changes.find((c) => c.dangerFlag === flag);
          const lead = change ? change.summary.split(':')[0] : DANGER_LABELS[flag];
          return (
            <div key={flag} className="danger-callout" role="alert">
              <AlertIcon />
              <span>{lead}</span>
              {change && <span className="danger-kind">· {DANGER_LABELS[flag]}</span>}
            </div>
          );
        })}

        {card.agentProseNote && (
          <div className="untrusted-callout">
            <span className="untrusted-label">Untrusted agent message claimed</span>
            <span>“{card.agentProseNote}”</span>
            <span className="untrusted-foot">Gate card comes from the saved plan, never agent prose.</span>
          </div>
        )}

        {pending ? (
          <div className="approval-bar">
            <div className="code-group">
              <div>
                <div className="field-label">Phone approval code</div>
                <div className="approval-code">{card.bindingCode}</div>
              </div>
              <div>
                <div className="field-label">Expires in</div>
                <div className="approval-timer">{formatRemaining(remaining)}</div>
              </div>
            </div>
            <div className="action-row">
              <button
                className="btn-approve"
                type="button"
                disabled={busy || remaining <= 0}
                onClick={() => {
                  if (Date.parse(card.expiresAt) <= Date.now()) return;
                  onApprove();
                }}
              >
                Approve
              </button>
              <button className="btn-deny" type="button" disabled={busy} onClick={onDeny}>Deny</button>
            </div>
          </div>
        ) : (
          <div className="resolved-stack">
            <div className={`resolved-banner ${approved ? 'approved' : 'denied'}`}>
              {approved
                ? `✓ Step-up approved · CIBA ${card.bindingCode} signed`
                : card.status === 'expired'
                  ? `✕ Approval expired · nothing written to ${card.environment}`
                  : `✕ Change denied · Gate blocked write to ${card.environment}`}
            </div>
            {card.readbackSummary && <div className="card-meta">{card.readbackSummary}</div>}
          </div>
        )}
      </div>
    </article>
  );
}

interface AskCardViewProps {
  readonly card: AskCard;
  readonly busy: boolean;
  readonly onAnswer: (optionId: string) => void;
}

function AskCardView({ card, busy, onAnswer }: AskCardViewProps) {
  const chosen = card.options.find((o) => o.id === card.selectedOptionId);
  return (
    <article className="needs-card">
      <div className="card-header">
        <div className="card-header-left">
          <div className="card-icon-box"><SparkIcon /></div>
          <div>
            <div className="card-title">{card.crewName} · yoji:ask</div>
            <div className="card-meta">{card.title}</div>
          </div>
        </div>
        <span className="card-chip">{card.status === 'pending' ? 'Decision needed' : 'Answered'}</span>
      </div>

      <div className="card-body">
        <div className="decision-question">{card.prompt}</div>
        {card.status === 'pending' ? (
          <div className="decision-options">
            {card.options.map((opt, i) => (
              <button
                key={opt.id}
                className="option-btn"
                type="button"
                disabled={busy}
                title={opt.description}
                onClick={() => onAnswer(opt.id)}
              >
                <span
                  className="status-dot"
                  style={{ background: opt.destructive || i > 0 ? 'var(--signal-red)' : 'var(--signal-green)' }}
                />
                {opt.label}
              </button>
            ))}
          </div>
        ) : (
          <div className="decision-options">
            <div className="resolved-banner approved">✓ {chosen?.label ?? card.selectedOptionId}</div>
          </div>
        )}
      </div>
    </article>
  );
}
