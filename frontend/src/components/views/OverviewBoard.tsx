// Central Overview board accessible from the left rail: aggregates Pending Approvals,
// Active Agents, and the PingOne Gate Audit Trail so individual chats stay uncluttered.
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { BotAvatar } from 'bot-avatars';
import { Liquid } from 'liquid-gooey';
import { useCockpit } from '../../lib/cockpitController';
import { getHalftoneByIndex } from '../../lib/halftoneAllocator';
import { avatarStateForSession, avatarTypeForSession, sessionDisplayTitle } from '../../lib/agentAvatars';
import { CLAUDE_MODELS, CREW_TEMPLATES, THINKING_EFFORTS } from '../../lib/orgConfig';
import {
  DecisionAskCard,
  isCardActionablyPending,
  maxPendingStepUpExpiry,
  sortDecisionCards,
  StepUpApprovalCard,
  useLiveClock,
} from './AgentChatView';
import { AuditTrailView } from './AuditTrailView';
import '../../styles/extensions.css';

export type OverviewSectionId = 'approvals' | 'agents' | 'trail';

const OVERVIEW_TABS: readonly { readonly id: OverviewSectionId; readonly label: string }[] = [
  { id: 'approvals', label: 'Approvals' },
  { id: 'agents', label: 'Agents' },
  { id: 'trail', label: 'Audit Trail' },
];

const labelOf = <T extends string>(list: readonly { readonly id: T; readonly label: string }[], id: T) =>
  list.find((x) => x.id === id)?.label ?? id;

export interface OverviewBoardProps {
  readonly onOpenAgentChat: (sessionId: string) => void;
}

export function OverviewBoard({ onOpenAgentChat }: OverviewBoardProps) {
  const { controller, vm } = useCockpit();
  const { sessions, cards: allCards } = vm.state;
  const uid = useId();
  const [section, setSection] = useState<OverviewSectionId>('approvals');
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());

  const cards = sortDecisionCards(allCards, vm.state.activeSessionId);
  const now = useLiveClock(maxPendingStepUpExpiry(cards));
  const livePendingCount = cards.filter((c) => isCardActionablyPending(c, now)).length;

  // Moving liquid tab indicator for Overview sub-tabs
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

  const labelForCard = (sessionId: string, crewId: string): string | undefined => {
    const s = sessionForCard(sessionId, crewId);
    if (!s) return undefined;
    return sessionDisplayTitle(s, getHalftoneByIndex(s.backgroundIndex));
  };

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
    <div className="overview-shell">
      <header className="hl-chat-head">
        <div className="hl-head-row">
          <div className="hl-head-left">
            <h1 className="hl-head-name">Overview</h1>
          </div>
          <Liquid
            ref={tabWrapRef}
            className="hl-goo-tabs"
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
      </header>

      <div
        id={`${uid}-panel`}
        role="tabpanel"
        aria-labelledby={`${uid}-tab-${section}`}
        className="hl-chat-scroll"
      >
        {section === 'approvals' && (
          <div className="conversation">
            {cards.map((card) => {
              const target = sessionForCard(card.sessionId, card.crewId);
              const agentLabel = labelForCard(card.sessionId, card.crewId);
              const openTarget = target ? () => onOpenAgentChat(target.id) : undefined;
              return card.kind === 'step-up' ? (
                <StepUpApprovalCard
                  key={card.id}
                  card={card}
                  now={now}
                  busy={busy.has(card.id)}
                  agentLabel={agentLabel}
                  onOpenAgent={openTarget}
                  onApprove={() => run(card.id, () => controller.approveStepUp(card.id))}
                  onDeny={() => run(card.id, () => controller.denyStepUpCard(card.id))}
                />
              ) : (
                <DecisionAskCard
                  key={card.id}
                  card={card}
                  busy={busy.has(card.id)}
                  agentLabel={agentLabel}
                  onOpenAgent={openTarget}
                  onAnswer={(optionId) => run(card.id, () => controller.answerAsk(card.id, optionId))}
                />
              );
            })}
            {cards.length === 0 && <div className="empty-note">All approvals clear.</div>}
          </div>
        )}

        {section === 'agents' && (
          <div className="conversation">
            <section className="view-section" aria-label="Active agents">
              <h2 className="section-title">Active agents</h2>
              <div className="crew-grid">
                {sessions.map((s) => {
                  const bg = getHalftoneByIndex(s.backgroundIndex);
                  const title = sessionDisplayTitle(s, bg);
                  return (
                    <article key={s.id} className="crew-tile">
                      <img className="scene-thumbnail" src={bg.src} alt={bg.description} />
                      <div className="crew-tile-body">
                        <div className="crew-tile-head">
                          <div className="crew-tile-id">
                            <BotAvatar
                              type={avatarTypeForSession(s)}
                              state={avatarStateForSession(s.status)}
                              color={bg.horizonHex}
                              shading="plastic"
                              size={28}
                              theme="dark"
                            />
                            <h3 className="card-title">{title}</h3>
                          </div>
                        </div>
                        <div className="pill-list">
                          <span className="tool-pill">{labelOf(CLAUDE_MODELS, s.model)}</span>
                          <span className="tool-pill">{labelOf(THINKING_EFFORTS, s.thinkingEffort)}</span>
                        </div>
                        <button
                          className="compact-btn"
                          type="button"
                          onClick={() => onOpenAgentChat(s.id)}
                        >
                          Open chat
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>

            <section className="view-section" aria-label="Templates">
              <h2 className="section-title">Templates</h2>
              <div className="template-grid">
                {CREW_TEMPLATES.filter((t) => t.id !== 'custom').map((t) => (
                  <article key={t.id} className="template-tile">
                    <h3 className="card-title">{t.name}</h3>
                    <div className="template-foot">
                      <span className="tool-pill">{labelOf(CLAUDE_MODELS, t.defaultModel)}</span>
                      <button className="compact-btn" type="button" onClick={() => deployTemplate(t.id)}>
                        Launch
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            </section>
          </div>
        )}

        {section === 'trail' && <AuditTrailView onHijackCreated={() => setSection('approvals')} />}
      </div>
    </div>
  );
}
