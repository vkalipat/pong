// Active agent chat stream: conversation messages, inline PingOne Gate approval cards with
// interactive scoped controls, and the adaptive bottom ThinkingOrb harness ticker.
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Liquid } from 'liquid-gooey';
import { ThinkingOrb } from 'thinking-orbs';
import { useCockpit } from '../../lib/cockpitController';
import { orbPropsForSession } from '../../lib/agentAvatars';
import { CibaSealStrip } from '../widgets';
import type { AskCard, DangerFlagKind, DecisionCard, StepUpCard } from '../../types/cockpit';
import '../../styles/extensions.css';

const DANGER_LABELS: Readonly<Record<DangerFlagKind, string>> = {
  'weaker-sign-on-rule': 'Weakens a sign-on rule',
  'new-worker-application': 'Creates a worker application',
  'role-assignment': 'Changes admin role assignment',
  secret: 'Reads or rotates a secret',
  webhook: 'Modifies a webhook target',
  'identity-provider': 'Modifies an identity provider',
};

const ShieldIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
  </svg>
);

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

function formatRemaining(ms: number): string {
  const total = Math.min(300, Math.max(0, Math.floor(ms / 1000)));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

/** Latest expiry timestamp (ms) among stored pending step-up cards, or null if none exist. */
export function maxPendingStepUpExpiry(cards: readonly DecisionCard[]): number | null {
  let maxExp: number | null = null;
  for (const c of cards) {
    if (c.kind === 'step-up' && c.status === 'pending') {
      const exp = Date.parse(c.expiresAt);
      if (Number.isFinite(exp) && (maxExp === null || exp > maxExp)) maxExp = exp;
    }
  }
  return maxExp;
}

/** Wall clock that ticks once a second while `untilMs` is in the future, stopping cleanly on expiry. */
export function useLiveClock(untilMs: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (untilMs === null) return;
    const current = Date.now();
    setNow(current);
    if (current >= untilMs) return;
    const t = window.setInterval(() => {
      const tick = Date.now();
      setNow(tick);
      if (tick >= untilMs) window.clearInterval(t);
    }, 1000);
    return () => window.clearInterval(t);
  }, [untilMs]);
  return now;
}

/** Returns true when a card is still actionable (non-expired pending step-up, or pending ask). */
export function isCardActionablyPending(card: DecisionCard, now: number): boolean {
  if (card.status !== 'pending') return false;
  if (card.kind === 'step-up') return Date.parse(card.expiresAt) > now;
  return true;
}

export function sortDecisionCards(cards: readonly DecisionCard[], activeSessionId: string): DecisionCard[] {
  const rank = (c: DecisionCard) =>
    (c.status === 'pending' ? 0 : 4) +
    (c.sessionId === activeSessionId ? 0 : 2) +
    (c.kind === 'step-up' ? 0 : 1);
  return [...cards].sort((a, b) => rank(a) - rank(b) || b.createdAt.localeCompare(a.createdAt));
}

export function AgentStatusTicker() {
  const { vm } = useCockpit();
  const session = vm.activeSession;
  const activeRun = session ? vm.telemetry.activeRuns[session.id] : undefined;
  const orb = orbPropsForSession(session, activeRun, vm.state.composer.voiceStatus);
  if (!orb.visible) return null;

  return (
    <div className="chat-ticker-bar">
      <div className="chat-thinking-ticker" aria-live="polite">
        <span className="chat-thinking-orb" aria-hidden="true">
          <ThinkingOrb
            state={orb.state}
            speed={orb.speed}
            dots={orb.dots}
            size={20}
            theme="dark"
          />
        </span>
        <span className="chat-thinking-label">{orb.label}</span>
      </div>
    </div>
  );
}

export interface AgentChatViewProps {
  readonly isVisible?: boolean;
}

export function AgentChatView({ isVisible = true }: AgentChatViewProps) {
  const { controller, vm } = useCockpit();
  const session = vm.activeSession;
  // Scope chat cards strictly to the active session; cross-session approvals live in Overview.
  const sessionCards = session
    ? vm.state.cards.filter((c) => c.sessionId === session.id)
    : [];
  const cards = sortDecisionCards(sessionCards, vm.state.activeSessionId);
  const now = useLiveClock(maxPendingStepUpExpiry(cards));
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
  const recentMessages = session ? session.messages.slice(-8) : [];
  const lastMessageId = recentMessages[recentMessages.length - 1]?.id ?? null;
  const lastMsgRef = useRef<HTMLDivElement>(null);
  const prevMsgRef = useRef<{ sessionId: string | null; msgId: string | null }>({
    sessionId: session?.id ?? null,
    msgId: lastMessageId,
  });

  // Scroll only when a new message is appended to the same active session while Chat is visible.
  useEffect(() => {
    const prev = prevMsgRef.current;
    const curSessionId = session?.id ?? null;
    if (
      isVisible &&
      curSessionId !== null &&
      prev.sessionId === curSessionId &&
      prev.msgId !== null &&
      lastMessageId !== null &&
      lastMessageId !== prev.msgId
    ) {
      lastMsgRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
    prevMsgRef.current = { sessionId: curSessionId, msgId: lastMessageId };
  }, [session?.id, lastMessageId, isVisible]);

  return (
    <div className="conversation">
      <h2 className="sr-only">Agent conversation</h2>

      {vm.telemetry.lastNotice && (
        <div className="tool-row" role="status">
          <div className="tool-row-left">
            <CheckIcon color="#4ade80" />
            <span className="tool-row-text">{vm.telemetry.lastNotice}</span>
          </div>
        </div>
      )}

      {recentMessages.length > 0 && (
        <div className="message-list" aria-label="Session messages">
          {recentMessages.map((m, idx) => (
            <div
              key={m.id}
              ref={idx === recentMessages.length - 1 ? lastMsgRef : undefined}
              className={`message-row ${m.role}`}
            >
              <div className="message-meta">
                <span className="message-author">{m.author}</span>
                {m.slackMeta && <span className="inline-chip mono">{m.slackMeta.channel}</span>}
                <span className="message-time">{new Date(m.timestamp).toLocaleTimeString()}</span>
              </div>
              <div className="message-text">{m.cleanText ?? m.text}</div>
            </div>
          ))}
        </div>
      )}

      {cards.map((card) =>
        card.kind === 'step-up' ? (
          <StepUpApprovalCard
            key={card.id}
            card={card}
            now={now}
            busy={busy.has(card.id)}
            onApprove={(opts) => run(card.id, () => controller.approveStepUp(card.id, opts))}
            onDeny={(note) => run(card.id, () => controller.denyStepUpCard(card.id, note))}
            onRevise={(directive) => run(card.id, () => controller.requestCardRevision(card.id, directive))}
          />
        ) : (
          <DecisionAskCard
            key={card.id}
            card={card}
            busy={busy.has(card.id)}
            onAnswer={(optionId, note) => run(card.id, () => controller.answerAsk(card.id, optionId, note))}
            onSendGuidance={(directive) => controller.sendDirectiveToSession(card.sessionId, directive)}
          />
        ),
      )}

      {bypass.length > 0 && (
        <article className="needs-card">
          <div className="card-header">
            <h3 className="card-title">Gate Bypass Test</h3>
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

      {cards.length === 0 && recentMessages.length === 0 && (
        <div className="empty-note">Start a prompt below to run PingOne policy checks.</div>
      )}
    </div>
  );
}

export interface StepUpApproveOptions {
  readonly note?: string;
  readonly excludedChangeIds?: readonly string[];
}

export interface StepUpApprovalCardProps {
  readonly card: StepUpCard;
  readonly now: number;
  readonly busy: boolean;
  readonly agentLabel?: string;
  readonly agentAvatar?: ReactNode;
  readonly integrated?: boolean;
  readonly onOpenAgent?: () => void;
  readonly onApprove: (options?: StepUpApproveOptions) => void;
  readonly onDeny: (note?: string) => void;
  readonly onRevise?: (directive: string) => void;
}

export function StepUpApprovalCard({
  card,
  now,
  busy,
  agentLabel,
  agentAvatar,
  integrated = false,
  onOpenAgent,
  onApprove,
  onDeny,
  onRevise,
}: StepUpApprovalCardProps) {
  const [excludedIds, setExcludedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [note, setNote] = useState('');

  useEffect(() => {
    setExcludedIds(new Set());
  }, [card.id, card.status]);

  const remaining = Date.parse(card.expiresAt) - now;
  const pending = card.status === 'pending';
  const expired = pending && remaining <= 0;
  const approved = card.status === 'approved' || card.status === 'applied';
  const toneClass = expired || card.status === 'denied' || card.status === 'expired'
    ? ' is-denied'
    : approved
      ? ' is-approved'
      : ' is-stepup';

  const canSelectChanges = pending && !expired && card.changes.length > 1;
  const activeChanges = useMemo(
    () => (canSelectChanges ? card.changes.filter((c) => !excludedIds.has(c.id)) : card.changes),
    [canSelectChanges, card.changes, excludedIds],
  );
  const keptCount = activeChanges.length;
  const originalTotalCount = card.changes.length + (card.excludedChangeIds?.length ?? 0);

  // Derive warnings from ALL currently selected changes (so excluding one of two changes with the
  // same dangerFlag never hides the warning for the remaining selected change).
  const activeDangerCallouts: { readonly key: string; readonly label: string; readonly summary?: string }[] = [];
  const seenKinds = new Set<DangerFlagKind>();
  for (const ch of activeChanges) {
    if (!ch.dangerFlag) continue;
    seenKinds.add(ch.dangerFlag);
    activeDangerCallouts.push({
      key: `${ch.dangerFlag}-${ch.id}`,
      label: DANGER_LABELS[ch.dangerFlag],
      summary: ch.summary,
    });
  }
  for (const flag of card.dangerFlags) {
    if (!seenKinds.has(flag) && !card.changes.some((c) => c.dangerFlag === flag)) {
      activeDangerCallouts.push({ key: flag, label: DANGER_LABELS[flag] });
    }
  }

  const toggleChange = (id: string) => {
    setExcludedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const triggerRevision = () => {
    const clean = note.trim();
    if (!clean || busy || !onRevise) return;
    onRevise(clean);
    setNote('');
  };

  return (
    <article className={integrated ? `ov-card${toneClass}` : 'needs-card'}>
      <div className="card-header">
        <div className="card-header-left">
          <h3 className="card-title">PingOne Step-Up Approval</h3>
          {agentLabel && onOpenAgent ? (
            <button type="button" className="card-agent-link" onClick={onOpenAgent}>
              {agentAvatar}
              <span>{agentLabel}</span>
            </button>
          ) : null}
        </div>
        {!pending || expired ? (
          <span className="card-chip">{expired ? 'Expired' : card.status}</span>
        ) : null}
      </div>

      <div className="card-body">
        <CibaSealStrip
          card={card}
          activeChanges={activeChanges}
          remainingMs={remaining}
          keptCount={keptCount}
          totalCount={originalTotalCount}
          activeDangerCount={activeDangerCallouts.length}
          excludedMask={Array.from(excludedIds).sort().join(',')}
        />

        <div className="change-list">
          {card.changes.map((c) => {
            const excluded = excludedIds.has(c.id);
            if (canSelectChanges) {
              return (
                <label
                  key={c.id}
                  className={`card-change-toggle${excluded ? ' is-excluded' : ''}${c.dangerFlag ? ' is-flagged' : ''}`}
                >
                  <input
                    type="checkbox"
                    checked={!excluded}
                    disabled={busy}
                    onChange={() => toggleChange(c.id)}
                  />
                  <span className="card-change-copy">
                    <strong>{c.resource}</strong>
                    <span>{c.summary}</span>
                  </span>
                </label>
              );
            }
            return (
              <div key={c.id} className="card-change-static">
                <strong>{c.resource}</strong>
                <span>{c.summary}</span>
              </div>
            );
          })}
        </div>

        {activeDangerCallouts.map((warn) => (
          <div key={warn.key} className="danger-callout" role="alert">
            <AlertIcon />
            <span>
              {warn.label}
              {warn.summary ? ` · ${warn.summary}` : ''}
            </span>
          </div>
        ))}

        {card.agentProseNote && (
          <div className="untrusted-callout">
            <span className="untrusted-label">Untrusted agent claim</span>
            <span>“{card.agentProseNote}”</span>
          </div>
        )}

        {pending ? (
          <>
            <div className="card-note-row">
              <input
                className="card-note-input"
                type="text"
                value={note}
                disabled={busy}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Add constraint, rationale, or revision…"
                aria-label={`Constraint or revision note for ${card.bindingCode}`}
              />
              {onRevise && (
                <button
                  className="compact-btn"
                  type="button"
                  disabled={busy || expired || note.trim().length === 0}
                  onClick={triggerRevision}
                >
                  Request revision
                </button>
              )}
            </div>

            <div className="approval-bar">
              <div className="code-group">
                <div>
                  <div className="field-label">Approval code</div>
                  <div className="approval-code">{card.bindingCode}</div>
                </div>
                <div>
                  <div className="field-label">Environment</div>
                  <div className="approval-env mono">{card.environment}</div>
                </div>
                <div>
                  <div className="field-label">Expires</div>
                  <div className="approval-timer">{formatRemaining(remaining)}</div>
                </div>
              </div>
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
                    title="Approves locally using a simulated PingOne token"
                    aria-label={
                      excludedIds.size > 0
                        ? `Approve ${keptCount} of ${card.changes.length} (local simulation)`
                        : 'Approve (local simulation)'
                    }
                    disabled={busy || remaining <= 0 || keptCount === 0}
                    onClick={() => {
                      if (Date.parse(card.expiresAt) <= Date.now()) return;
                      onApprove({
                        note: note.trim() || undefined,
                        excludedChangeIds: excludedIds.size > 0 ? Array.from(excludedIds) : undefined,
                      });
                    }}
                  >
                    {excludedIds.size > 0 ? `Approve ${keptCount} of ${card.changes.length}` : 'Approve'}
                  </button>
                </Liquid.Item>
                <Liquid.Item morph={{ shape: true }} transition="snappy">
                  <button
                    className="btn-deny"
                    type="button"
                    disabled={busy}
                    onClick={() => onDeny(note.trim() || undefined)}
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
              {approved
                ? `Approved locally (sim · ${card.bindingCode})`
                : card.status === 'expired'
                  ? `Expired · no write to ${card.environment}`
                  : `Denied · blocked write to ${card.environment}`}
            </div>
            {card.readbackSummary && <div className="card-meta">{card.readbackSummary}</div>}
          </div>
        )}
      </div>
    </article>
  );
}

export interface DecisionAskCardProps {
  readonly card: AskCard;
  readonly busy: boolean;
  readonly agentLabel?: string;
  readonly agentAvatar?: ReactNode;
  readonly integrated?: boolean;
  readonly onOpenAgent?: () => void;
  readonly onAnswer: (optionId: string, note?: string) => void;
  readonly onSendGuidance?: (directive: string) => void;
}

export function DecisionAskCard({
  card,
  busy,
  agentLabel,
  agentAvatar,
  integrated = false,
  onOpenAgent,
  onAnswer,
  onSendGuidance,
}: DecisionAskCardProps) {
  const [customNote, setCustomNote] = useState('');
  const chosen = card.options.find((o) => o.id === card.selectedOptionId);
  const firstSafeIdx = card.options.findIndex((o) => !o.destructive);
  const toneClass = card.status === 'pending' ? ' is-ask' : ' is-approved';

  // Security invariant (§9): typed text sends a follow-up directive to the agent but NEVER answers the card.
  const submitGuidance = (e: FormEvent) => {
    e.preventDefault();
    const clean = customNote.trim();
    if (!clean || busy || !onSendGuidance) return;
    onSendGuidance(`[Regarding "${card.title}"]: ${clean}`);
    setCustomNote('');
  };

  return (
    <article className={integrated ? `ov-card${toneClass}` : 'needs-card'}>
      <div className="card-header">
        <div className="card-header-left">
          <h3 className="card-title">{card.title}</h3>
          {agentLabel && onOpenAgent ? (
            <button type="button" className="card-agent-link" onClick={onOpenAgent}>
              {agentAvatar}
              <span>{agentLabel}</span>
            </button>
          ) : null}
        </div>
        {card.status !== 'pending' && <span className="card-chip">Answered</span>}
      </div>

      <div className="card-body">
        <div className="decision-question">{card.prompt}</div>
        {card.status === 'pending' ? (
          <>
            <Liquid
              className="decision-options goo-actions"
              blur={4}
              contrast={24}
              fill="#ffffff"
              shadow="inset 0 1px 0 rgba(255, 255, 255, 0.32)"
            >
              {card.options.map((opt, i) => {
                const dotColor = opt.destructive ? '#fb7185' : i === firstSafeIdx ? '#4ade80' : '#a1a1aa';
                return (
                  <Liquid.Item key={opt.id} morph={{ shape: true }} transition="snappy">
                    <button
                      className={opt.destructive ? 'option-btn is-destructive' : 'option-btn'}
                      type="button"
                      disabled={busy}
                      title={opt.description}
                      onClick={() => onAnswer(opt.id, customNote.trim() || undefined)}
                    >
                      <span className="status-dot" style={{ background: dotColor }} />
                      <span>{opt.label}</span>
                      {opt.description ? <span className="option-desc">{opt.description}</span> : null}
                    </button>
                  </Liquid.Item>
                );
              })}
            </Liquid>

            <form className="card-note-row" onSubmit={submitGuidance}>
              <input
                className="card-note-input"
                type="text"
                value={customNote}
                disabled={busy}
                onChange={(e) => setCustomNote(e.target.value)}
                placeholder="Attach a note before choosing, or send guidance to the agent…"
                aria-label={`Guidance note for ${card.title}`}
              />
              {onSendGuidance && (
                <button
                  className="compact-btn"
                  type="submit"
                  disabled={busy || customNote.trim().length === 0}
                >
                  Send note
                </button>
              )}
            </form>
          </>
        ) : (
          <div className="resolved-stack">
            <div className="resolved-banner approved">
              <CheckIcon color="#4ade80" />
              <span>{chosen?.label ?? card.selectedOptionId}</span>
            </div>
            {card.responseNote && <div className="card-meta">Note: “{card.responseNote}”</div>}
          </div>
        )}
      </div>
    </article>
  );
}
