// Central floating frosted-glass Overview command board matching the left and right sidebars:
// live status pulse header, reticle-accented Liquid tabs, integrated hairline Approvals queue,
// reticle-framed Agent tiles + Quick Launch strip, and integrated hash-chained Audit Trail.
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent } from 'react';
import { BotAvatar } from 'bot-avatars';
import { Liquid } from 'liquid-gooey';
import { useCockpit } from '../../lib/cockpitController';
import { getHalftoneByIndex } from '../../lib/halftoneAllocator';
import { avatarPropsForSession, sessionDisplayTitle } from '../../lib/agentAvatars';
import { CLAUDE_MODELS, CREW_TEMPLATES, THINKING_EFFORTS } from '../../lib/orgConfig';
import type { AgentSession } from '../../types/cockpit';
import {
  DecisionAskCard,
  isCardActionablyPending,
  maxPendingStepUpExpiry,
  sortDecisionCards,
  StepUpApprovalCard,
  useLiveClock,
} from './AgentChatView';
import { AuditTrailView } from './AuditTrailView';
import { FleetPulseCanvas } from '../widgets';
import '../../styles/extensions.css';

export type OverviewSectionId = 'approvals' | 'agents' | 'trail';

const OVERVIEW_TABS: readonly { readonly id: OverviewSectionId; readonly label: string }[] = [
  { id: 'approvals', label: 'Approvals' },
  { id: 'agents', label: 'Agents' },
  { id: 'trail', label: 'Audit' },
];

const labelOf = <T extends string>(list: readonly { readonly id: T; readonly label: string }[], id: T) =>
  list.find((x) => x.id === id)?.label ?? id;

const shortModelLabel = (label: string) => label.replace(/^Claude\s+/i, '');

function statusMeta(
  status: AgentSession['status'],
  pendingCount: number,
): { readonly label: string; readonly tone: string } {
  if (pendingCount > 0) return { label: 'Needs input', tone: 'amber' };
  if (status === 'running') return { label: 'Running', tone: 'teal' };
  if (status === 'blocked') return { label: 'Held', tone: 'rose' };
  if (status === 'done') return { label: 'Done', tone: 'green' };
  return { label: 'Ready', tone: 'green' };
}

export interface OverviewBoardProps {
  readonly onOpenAgentChat: (sessionId: string) => void;
}

export function OverviewBoard({ onOpenAgentChat }: OverviewBoardProps) {
  const { controller, vm } = useCockpit();
  const { sessions, cards: allCards } = vm.state;
  const uid = useId();
  const [section, setSection] = useState<OverviewSectionId>('approvals');
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [directives, setDirectives] = useState<Record<string, string>>({});

  const cards = useMemo(() => sortDecisionCards(allCards, vm.state.activeSessionId), [allCards, vm.state.activeSessionId]);
  const now = useLiveClock(maxPendingStepUpExpiry(cards));
  const pendingKey = cards
    .map((c) => `${c.id}:${isCardActionablyPending(c, now) ? '1' : '0'}`)
    .join(',');
  const { livePendingCount, pendingBySession } = useMemo(() => {
    const map = new Map<string, number>();
    let count = 0;
    for (const c of cards) {
      if (isCardActionablyPending(c, now)) {
        count += 1;
        map.set(c.sessionId, (map.get(c.sessionId) ?? 0) + 1);
      }
    }
    return { livePendingCount: count, pendingBySession: map };
    // Recompute map only when actionable pending set actually changes (not every 1s clock tick)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingKey]);
  const chainChecking = vm.telemetry.trailRevision !== vm.telemetry.verifiedTrailRevision;
  const chainValid = vm.telemetry.trailVerification.valid;
  const chainTone = chainChecking ? 'amber' : chainValid ? 'green' : 'rose';
  const chainLabel = chainChecking ? 'Checking chain' : chainValid ? 'Chain intact' : 'Chain broken';

  // Moving liquid tab indicator with micro-dither sheen & corner reticles
  const tabWrapRef = useRef<HTMLDivElement>(null);
  const tabBtnRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [pill, setPill] = useState<{ left: number; top: number; width: number; height: number }>({
    left: 0,
    top: 0,
    width: 0,
    height: 0,
  });

  useEffect(() => {
    const wrap = tabWrapRef.current;
    const measure = () => {
      const el = wrap?.querySelector<HTMLElement>(`[data-ov="${section}"]`);
      if (!wrap || !el) return;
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
  }, [section, livePendingCount]);

  const onTabKeyDown = (idx: number) => (e: KeyboardEvent<HTMLButtonElement>) => {
    const last = OVERVIEW_TABS.length - 1;
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight') nextIdx = idx === last ? 0 : idx + 1;
    else if (e.key === 'ArrowLeft') nextIdx = idx === 0 ? last : idx - 1;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = last;
    if (nextIdx === null) return;
    e.preventDefault();
    setSection(OVERVIEW_TABS[nextIdx]!.id);
    tabBtnRefs.current[nextIdx]?.focus();
  };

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

  const sessionForCard = (sessionId: string, crewId: string) =>
    sessions.find((s) => s.id === sessionId) ?? sessions.find((s) => s.crewId === crewId);

  const deployTemplate = (templateId: (typeof CREW_TEMPLATES)[number]['id']) => {
    const template = CREW_TEMPLATES.find((t) => t.id === templateId);
    if (!template) return;
    const created = controller.createAgent({
      name: template.name,
      crewTemplate: template.id,
      model: template.defaultModel,
    });
    controller.updateSessionThinking(created.id, template.defaultThinking);
    onOpenAgentChat(created.id);
  };

  return (
    <section className="ov-board" aria-label="Overview board">
      <header className="ov-head">
        <div className="ov-head-top">
          <div className="ov-head-left">
            <h1 className="ov-title">Overview</h1>
            <div className="ov-stat-strip" aria-label="Workspace summary">
              <span className="ov-stat">
                <span className={`ov-dot ${livePendingCount > 0 ? 'amber' : 'green'}`} aria-hidden="true" />
                <span className="mono">{livePendingCount} pending</span>
              </span>
              <span className="ov-stat">
                <span className="ov-dot teal" aria-hidden="true" />
                <span className="mono">{sessions.length} agents</span>
              </span>
              <span className="ov-stat">
                <span className={`ov-dot ${chainTone}`} aria-hidden="true" />
                <span className="mono">{chainLabel}</span>
              </span>
              <span className="ov-stat">
                <span className="ov-dot green" aria-hidden="true" />
                <span className="mono">
                  {(() => {
                    const n = vm.state.orgConfig.importedSetup.mcpServers.filter((m) => m.enabled).length;
                    return `${n} ${n === 1 ? 'connector' : 'connectors'}`;
                  })()}
                </span>
              </span>
            </div>
          </div>

          <Liquid
            ref={tabWrapRef}
            className="hl-goo-tabs ov-tabs"
            blur={4}
            contrast={20}
            fill="#ffffff"
            shadow="inset 0 1px 0 rgba(255, 255, 255, 0.35)"
            role="tablist"
            aria-label="Overview sections"
          >
            {pill.width > 0 && (
              <Liquid.Item
                effect="move"
                move={{ springiness: 0.64, wobble: 0.3, stretch: 0.24, trail: 0.28 }}
              >
                <span
                  className="hl-goo-pill ov-tab-pill"
                  style={{
                    transform: `translate(${pill.left}px, ${pill.top}px)`,
                    width: pill.width,
                    height: pill.height,
                  }}
                  aria-hidden="true"
                >
                  <span className="hl-reticle tl" />
                  <span className="hl-reticle tr" />
                  <span className="hl-reticle bl" />
                  <span className="hl-reticle br" />
                </span>
              </Liquid.Item>
            )}
            {OVERVIEW_TABS.map((t, idx) => (
              <button
                key={t.id}
                ref={(el) => {
                  tabBtnRefs.current[idx] = el;
                }}
                id={`${uid}-tab-${t.id}`}
                type="button"
                role="tab"
                tabIndex={section === t.id ? 0 : -1}
                aria-controls={`${uid}-panel`}
                data-ov={t.id}
                className={`hl-goo-tab${section === t.id ? ' active' : ''}`}
                aria-selected={section === t.id}
                onClick={() => setSection(t.id)}
                onKeyDown={onTabKeyDown(idx)}
              >
                {t.label}
                {t.id === 'approvals' && livePendingCount > 0 && (
                  <span className="hl-tab-badge">{livePendingCount}</span>
                )}
              </button>
            ))}
          </Liquid>
        </div>

        <FleetPulseCanvas
          sessions={sessions}
          activeRuns={vm.telemetry.activeRuns}
          pendingBySession={pendingBySession}
          onOpenAgent={onOpenAgentChat}
        />
      </header>

      <div
        id={`${uid}-panel`}
        role="tabpanel"
        aria-labelledby={`${uid}-tab-${section}`}
        className="ov-body"
      >
        {section === 'approvals' && (
          <div className="ov-queue">
            {cards.map((card) => {
              const target = sessionForCard(card.sessionId, card.crewId);
              const bg = target ? getHalftoneByIndex(target.backgroundIndex) : undefined;
              const agentLabel = target && bg ? sessionDisplayTitle(target, bg) : undefined;
              const openTarget = target ? () => onOpenAgentChat(target.id) : undefined;
              const targetAv = target
                ? avatarPropsForSession(
                    target,
                    vm.telemetry.activeRuns[target.id],
                    target.id === vm.state.activeSessionId ? vm.state.composer.voiceStatus : undefined,
                  )
                : undefined;
              const agentAvatar = target && bg && targetAv ? (
                <BotAvatar
                  type={targetAv.type}
                  state={targetAv.state}
                  speed={targetAv.speed}
                  whirl={targetAv.whirl}
                  glasses={targetAv.glasses}
                  headphones={targetAv.headphones}
                  color={bg.horizonHex}
                  shading="plastic"
                  size={18}
                  theme="dark"
                />
              ) : undefined;
              return card.kind === 'step-up' ? (
                <StepUpApprovalCard
                  key={card.id}
                  card={card}
                  now={now}
                  busy={busy.has(card.id)}
                  agentLabel={agentLabel}
                  agentAvatar={agentAvatar}
                  integrated
                  onOpenAgent={openTarget}
                  onApprove={(opts) => run(card.id, () => controller.approveStepUp(card.id, opts))}
                  onDeny={(note) => run(card.id, () => controller.denyStepUpCard(card.id, note))}
                  onRevise={(directive) => run(card.id, () => controller.requestCardRevision(card.id, directive))}
                />
              ) : (
                <DecisionAskCard
                  key={card.id}
                  card={card}
                  busy={busy.has(card.id)}
                  agentLabel={agentLabel}
                  agentAvatar={agentAvatar}
                  integrated
                  onOpenAgent={openTarget}
                  onAnswer={(optionId, note) => run(card.id, () => controller.answerAsk(card.id, optionId, note))}
                  onSendGuidance={(directive) => controller.sendDirectiveToSession(card.sessionId, directive)}
                />
              );
            })}
            {cards.length === 0 && <div className="ov-empty">All approvals clear.</div>}
          </div>
        )}

        {section === 'agents' && (
          <div className="ov-agents-wrap">
            <div className="ov-section-bar">
              <h2 className="ov-section-label">Active agents</h2>
              <span className="ov-section-count mono">{sessions.length}</span>
            </div>

            <div className="ov-agent-grid">
              {sessions.map((s) => {
                const bg = getHalftoneByIndex(s.backgroundIndex);
                const title = sessionDisplayTitle(s, bg);
                const pending = pendingBySession.get(s.id) ?? 0;
                const activeRun = vm.telemetry.activeRuns[s.id];
                const meta = statusMeta(activeRun ? 'running' : s.status, pending);
                const av = avatarPropsForSession(
                  s,
                  activeRun,
                  s.id === vm.state.activeSessionId ? vm.state.composer.voiceStatus : undefined,
                );
                const effortIdx = Math.max(0, THINKING_EFFORTS.findIndex((e) => e.id === s.thinkingEffort));
                const modelIdx = Math.max(0, CLAUDE_MODELS.findIndex((m) => m.id === s.model));
                const draft = directives[s.id] ?? '';

                const cycleModel = () => {
                  const next = CLAUDE_MODELS[(modelIdx + 1) % CLAUDE_MODELS.length]!;
                  controller.updateSessionModel(s.id, next.id);
                };

                const cycleEffort = () => {
                  const next = THINKING_EFFORTS[(effortIdx + 1) % THINKING_EFFORTS.length]!;
                  controller.updateSessionThinking(s.id, next.id);
                };

                const submitDirective = (e: FormEvent) => {
                  e.preventDefault();
                  const clean = draft.trim();
                  if (!clean) return;
                  controller.sendDirectiveToSession(s.id, clean);
                  setDirectives((prev) => ({ ...prev, [s.id]: '' }));
                };

                return (
                  <article
                    key={s.id}
                    className="ov-agent-card"
                    style={
                      {
                        '--row-sky': bg.skyHex,
                        '--row-horizon': bg.horizonHex,
                      } as CSSProperties
                    }
                  >
                    <div className="ov-agent-banner">
                      <img src={bg.src} alt={bg.description} />
                      <span className="hl-reticle tl" aria-hidden="true" />
                      <span className="hl-reticle tr" aria-hidden="true" />
                      <span className="hl-reticle bl" aria-hidden="true" />
                      <span className="hl-reticle br" aria-hidden="true" />
                      {pending > 0 && (
                        <span className="ov-banner-badge mono">{pending} waiting</span>
                      )}
                    </div>

                    <div className="ov-agent-card-body">
                      <div className="ov-agent-row-top">
                        <BotAvatar
                          type={av.type}
                          state={av.state}
                          speed={av.speed}
                          whirl={av.whirl}
                          glasses={av.glasses}
                          headphones={av.headphones}
                          color={bg.horizonHex}
                          shading="plastic"
                          size={28}
                          theme="dark"
                          interactive
                        />
                        <div className="ov-agent-titles">
                          <h3 className="card-title">{title}</h3>
                          <span className="ov-status-pill">
                            <span className={`ov-dot ${meta.tone}`} aria-hidden="true" />
                            <span>{activeRun ? activeRun.label : meta.label}</span>
                          </span>
                        </div>
                      </div>

                      <div className="ov-agent-meta">
                        <button
                          type="button"
                          className="ov-meta-chip is-interactive"
                          title="Switch model"
                          aria-label={`Model for ${title}: ${shortModelLabel(labelOf(CLAUDE_MODELS, s.model))}. Click to switch.`}
                          onClick={cycleModel}
                        >
                          {shortModelLabel(labelOf(CLAUDE_MODELS, s.model))}
                        </button>
                        <button
                          type="button"
                          className="ov-meta-chip is-interactive"
                          title="Switch reasoning effort"
                          aria-label={`Effort for ${title}: ${labelOf(THINKING_EFFORTS, s.thinkingEffort)}. Click to switch.`}
                          onClick={cycleEffort}
                        >
                          <span className="iv-effort-dot" data-level={effortIdx} aria-hidden="true" />
                          <span>{labelOf(THINKING_EFFORTS, s.thinkingEffort)}</span>
                        </button>
                        <button
                          className="ov-open-btn"
                          type="button"
                          aria-label={`Open chat with ${title}`}
                          onClick={() => onOpenAgentChat(s.id)}
                        >
                          Open
                        </button>
                      </div>

                      <form className="ov-directive-form" onSubmit={submitDirective}>
                        <input
                          className="ov-directive-input"
                          type="text"
                          value={draft}
                          onChange={(e) => setDirectives((prev) => ({ ...prev, [s.id]: e.target.value }))}
                          placeholder={`Send instruction to ${title}…`}
                          aria-label={`Direct instruction to ${title}`}
                        />
                        <button
                          className="compact-btn"
                          type="submit"
                          disabled={draft.trim().length === 0}
                        >
                          Send
                        </button>
                      </form>
                    </div>
                  </article>
                );
              })}
            </div>

            <div className="ov-section-bar is-spaced">
              <h2 className="ov-section-label">Quick launch</h2>
              <span className="ov-section-count mono">Templates</span>
            </div>

            <div className="ov-tpl-list">
              {CREW_TEMPLATES.filter((t) => t.id !== 'custom').map((t) => (
                <div key={t.id} className="ov-tpl-row">
                  <span className="ov-dot teal" aria-hidden="true" />
                  <h3 className="ov-tpl-name">{t.name}</h3>
                  <span className="ov-tpl-model mono">{shortModelLabel(labelOf(CLAUDE_MODELS, t.defaultModel))}</span>
                  <button
                    className="ov-open-btn"
                    type="button"
                    aria-label={`Launch ${t.name}`}
                    onClick={() => deployTemplate(t.id)}
                  >
                    Launch
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {section === 'trail' && <AuditTrailView integrated onHijackCreated={() => setSection('approvals')} />}
      </div>
    </section>
  );
}
