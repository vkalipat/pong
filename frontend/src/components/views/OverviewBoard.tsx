// Central Overview board: calm header with reticle-accented Liquid tabs, focused Approvals queue
// (pending items first, resolved tucked behind a toggle), minimal Agents grid + engineering
// workflow starters, and integrated SHA-256 hash-chained Audit Trail.
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent } from 'react';
import { BotAvatar } from 'bot-avatars';
import { Liquid } from 'liquid-gooey';
import { usePong } from '../../lib/pongController';
import { getHalftoneByIndex } from '../../lib/halftoneAllocator';
import { avatarPropsForSession, sessionDisplayTitle } from '../../lib/agentAvatars';
import { shortModelLabel, THINKING_EFFORTS, WORKFLOW_PRESETS } from '../../lib/pongCatalog';
import { triggerEffortHaptic } from '../../lib/haptics';
import type { AgentSession, ApprovalCard } from '../../types/pong';
import { ToolApprovalCard } from './AgentChatView';
import { AuditTrailView } from './AuditTrailView';
import '../../styles/extensions.css';

export type OverviewSectionId = 'approvals' | 'agents' | 'trail';

const OVERVIEW_TABS: readonly { readonly id: OverviewSectionId; readonly label: string }[] = [
  { id: 'approvals', label: 'Approvals' },
  { id: 'agents', label: 'Agents' },
  { id: 'trail', label: 'Audit' },
];

const effortLabelOf = (id: AgentSession['thinkingEffort']) =>
  THINKING_EFFORTS.find((e) => e.id === id)?.label ?? id;

function statusMeta(
  status: AgentSession['status'],
  pendingCount: number,
  isRunning: boolean,
): { readonly label: string; readonly tone: string } {
  if (pendingCount > 0 || status === 'needs-approval') return { label: 'Needs approval', tone: 'amber' };
  if (isRunning || status === 'running') return { label: 'Running', tone: 'teal' };
  if (status === 'error') return { label: 'Error', tone: 'rose' };
  return { label: 'Ready', tone: 'green' };
}

export interface OverviewBoardProps {
  readonly onOpenAgentChat: (sessionId: string) => void;
  readonly onOpenLaunchAgent: (presetProjectPath?: string, initialTab?: 'new' | 'resume') => void;
}

export function OverviewBoard({ onOpenAgentChat, onOpenLaunchAgent }: OverviewBoardProps) {
  const { controller, vm } = usePong();
  const { sessions, approvals, projects } = vm.state;
  const uid = useId();
  const [section, setSection] = useState<OverviewSectionId>('approvals');
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [directives, setDirectives] = useState<Record<string, string>>({});
  const [showResolved, setShowResolved] = useState(false);

  const { pendingCards, resolvedCards, pendingBySession } = useMemo(() => {
    const pending: ApprovalCard[] = [];
    const resolved: ApprovalCard[] = [];
    const map = new Map<string, number>();
    for (const card of approvals) {
      if (card.status === 'pending') {
        pending.push(card);
        map.set(card.sessionId, (map.get(card.sessionId) ?? 0) + 1);
      } else {
        resolved.push(card);
      }
    }
    return { pendingCards: pending, resolvedCards: resolved, pendingBySession: map };
  }, [approvals]);

  const livePendingCount = pendingCards.length;
  const chainVerified = Boolean(vm.auditVerification.verified);
  const chainValid = vm.auditVerification.valid;
  const summaryTone = !chainVerified ? 'amber' : !chainValid ? 'rose' : livePendingCount > 0 ? 'amber' : 'green';
  const chainSummary = !chainVerified ? 'Not verified' : chainValid ? 'Chain intact' : 'Chain broken';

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

  const launchPreset = async (presetId: string) => {
    const preset = WORKFLOW_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    // Never launch a new agent inside another agent's disposable git worktree; target its owning repo instead
    const targetCwd =
      vm.activeSession?.repoRoot ||
      (!vm.activeSession?.worktreePath ? vm.activeSession?.cwd : undefined) ||
      projects[0]?.path ||
      vm.discovery.discoveredProjects[0]?.path ||
      vm.discovery.homeDir;
    if (!targetCwd) {
      onOpenLaunchAgent(undefined, 'new');
      return;
    }
    const provider = vm.state.profile.defaultProvider;
    const perm = provider === 'agy' && preset.permissionMode === 'ask' ? 'acceptEdits' : preset.permissionMode;
    try {
      const created = await controller.createSession({
        cwd: targetCwd,
        name: preset.name,
        displayTitle: preset.name,
        provider,
        model: vm.state.profile.defaultModel,
        thinkingEffort: preset.effort,
        permissionMode: perm,
      });
      if (created) {
        onOpenAgentChat(created.id);
        void controller.sendPrompt(preset.starterPrompt, created.id);
      }
    } catch (err) {
      controller.updateComposer({});
      window.alert(err instanceof Error ? err.message : 'Failed to launch preset agent.');
    }
  };

  const renderCard = (card: ApprovalCard) => {
    const target = sessions.find((s) => s.id === card.sessionId);
    const bg = target ? getHalftoneByIndex(target.backgroundIndex) : undefined;
    const agentLabel = target && bg ? sessionDisplayTitle(target, bg) : card.provider;
    const openTarget = target ? () => onOpenAgentChat(target.id) : undefined;
    const targetAv = target
      ? avatarPropsForSession(
          target,
          vm.activeRuns[target.id],
          target.id === vm.activeSessionId ? vm.composer.voiceStatus : undefined,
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
    return (
      <ToolApprovalCard
        key={card.id}
        card={card}
        busy={busy.has(card.id)}
        agentLabel={agentLabel}
        agentAvatar={agentAvatar}
        integrated
        onOpenAgent={openTarget}
        onRespond={(decision, note) => run(card.id, () => controller.respondApproval(card.id, decision, note))}
      />
    );
  };

  return (
    <section className="ov-board" aria-label="Overview board">
      <header className="ov-head">
        <div className="ov-head-top">
          <div className="ov-head-left">
            <h1 className="ov-title">Overview</h1>
            <span className="ov-summary mono" aria-label="Workspace summary">
              <span className={`ov-dot ${summaryTone}`} aria-hidden="true" />
              <span>
                {livePendingCount} pending · {sessions.length} {sessions.length === 1 ? 'agent' : 'agents'} · {chainSummary}
              </span>
            </span>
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
      </header>

      <div
        id={`${uid}-panel`}
        role="tabpanel"
        aria-labelledby={`${uid}-tab-${section}`}
        className="ov-body"
      >
        {vm.lastNotice && (
          <div className="empty-note" style={{ margin: '0 auto 14px', maxWidth: 920 }} role="status">
            {vm.lastNotice}
          </div>
        )}
        <div className="ov-inner">
          {section === 'approvals' && (
            <div className="ov-queue">
              {pendingCards.length > 0 ? (
                pendingCards.map(renderCard)
              ) : (
                <div className="ov-empty">
                  All approvals clear. Mid-turn shell commands and edits from supervised agents appear here.
                </div>
              )}

              {resolvedCards.length > 0 && (
                <div className="ov-resolved-section">
                  <button
                    type="button"
                    className="ov-resolved-toggle"
                    aria-expanded={showResolved}
                    onClick={() => setShowResolved((v) => !v)}
                  >
                    <span>Resolved</span>
                    <span className="mono">{resolvedCards.length}</span>
                    <svg
                      width="12"
                      height="12"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className={showResolved ? 'is-open' : undefined}
                      aria-hidden="true"
                    >
                      <polyline points="6 9 12 15 18 9" />
                    </svg>
                  </button>
                  {showResolved && <div className="ov-queue">{resolvedCards.map(renderCard)}</div>}
                </div>
              )}
            </div>
          )}

          {section === 'agents' && (
            <div className="ov-agents-wrap">
              <div className="ov-section-bar">
                <h2 className="ov-section-label">Active agents</h2>
                <button className="compact-btn" type="button" onClick={() => onOpenLaunchAgent(undefined, 'new')}>
                  + New agent
                </button>
              </div>

              {sessions.length > 0 ? (
                <div className="ov-agent-grid">
                  {sessions.map((s) => {
                    const bg = getHalftoneByIndex(s.backgroundIndex);
                    const title = sessionDisplayTitle(s, bg);
                    const pending = pendingBySession.get(s.id) ?? 0;
                    const activeRun = vm.activeRuns[s.id];
                    const meta = statusMeta(s.status, pending, Boolean(activeRun));
                    const av = avatarPropsForSession(
                      s,
                      activeRun,
                      s.id === vm.activeSessionId ? vm.composer.voiceStatus : undefined,
                    );
                    const providerInfo = vm.discovery.providers.find((p) => p.id === s.provider);
                    const models = providerInfo?.models ?? [];
                    const foundModelIdx = models.findIndex((m) => m.id === s.model);
                    const currentModelLabel = foundModelIdx >= 0 ? (models[foundModelIdx]?.label ?? s.model) : s.model;
                    const effortIdx = Math.max(0, THINKING_EFFORTS.findIndex((e) => e.id === s.thinkingEffort));
                    const draft = directives[s.id] ?? '';

                    const cycleModel = () => {
                      if (models.length === 0) return;
                      const nextIdx = foundModelIdx >= 0 ? (foundModelIdx + 1) % models.length : 0;
                      const next = models[nextIdx]!;
                      void controller.updateSession(s.id, { model: next.id }).catch(() => {});
                    };

                    const cycleEffort = () => {
                      const nextIdx = (effortIdx + 1) % THINKING_EFFORTS.length;
                      triggerEffortHaptic(nextIdx);
                      void controller.updateSession(s.id, { thinkingEffort: THINKING_EFFORTS[nextIdx]!.id }).catch(() => {});
                    };

                    const submitDirective = (e: FormEvent) => {
                      e.preventDefault();
                      const clean = draft.trim();
                      if (!clean) return;
                      void controller.sendPrompt(clean, s.id);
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
                        <div className="ov-agent-accent" aria-hidden="true" />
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
                              size={30}
                              theme="dark"
                              interactive
                            />
                            <div className="ov-agent-titles">
                              <h3 className="card-title">{title}</h3>
                              <span className="ov-status-pill">
                                <span className={`ov-dot ${meta.tone}`} aria-hidden="true" />
                                <span>{activeRun ? activeRun.label : meta.label}</span>
                                <span className="muted mono">· {s.projectName}{s.branch ? ` (${s.branch})` : ''}</span>
                              </span>
                            </div>
                            {pending > 0 && <span className="ov-waiting-pill mono">{pending} waiting</span>}
                          </div>

                          <div className="ov-agent-meta">
                            <span className="ov-meta-chip mono">{s.provider}</span>
                            <button
                              type="button"
                              className="ov-meta-chip is-interactive"
                              title="Switch model"
                              onClick={cycleModel}
                            >
                              {shortModelLabel(currentModelLabel)}
                            </button>
                            <button
                              type="button"
                              className="ov-meta-chip is-interactive"
                              title="Switch reasoning effort"
                              onClick={cycleEffort}
                            >
                              <span className="iv-effort-dot" data-level={effortIdx} aria-hidden="true" />
                              <span>{effortLabelOf(s.thinkingEffort)}</span>
                            </button>
                            <button
                              className="ov-open-btn"
                              type="button"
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
                              placeholder={`Message ${title}…`}
                              aria-label={`Direct prompt to ${title}`}
                            />
                            <button
                              className="compact-btn"
                              type="submit"
                              disabled={draft.trim().length === 0 || Boolean(activeRun)}
                            >
                              Send
                            </button>
                          </form>
                        </div>
                      </article>
                    );
                  })}
                </div>
              ) : (
                <div className="ov-empty">
                  No local agents running yet. Launch a new agent or resume an existing Claude or Codex session.
                </div>
              )}

              <div className="ov-section-bar is-spaced">
                <h2 className="ov-section-label">Quick launch</h2>
                <span className="ov-section-count mono">
                  {vm.activeSession?.projectName || projects[0]?.name || vm.discovery.discoveredProjects[0]?.name || 'Local workspace'}
                </span>
              </div>

              <div className="ov-tpl-grid">
                {WORKFLOW_PRESETS.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    className="ov-tpl-card"
                    aria-label={`Launch ${t.name}`}
                    onClick={() => void launchPreset(t.id)}
                  >
                    <span className="ov-tpl-card-name">{t.name}</span>
                    <span className="ov-tpl-card-meta mono">{t.permissionMode}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {section === 'trail' && <AuditTrailView integrated />}
        </div>
      </div>
    </section>
  );
}
