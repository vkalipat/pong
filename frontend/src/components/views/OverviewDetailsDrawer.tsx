// Docked / slide-over right-hand Details & Quick-Ask drawer for Pong's Dither Overview Board.
// Inspects real local AgentSessions, live ApprovalCards, or discovered Git Repositories,
// with inert-guarded collapsed disclosures, full approval visibility, and per-target Quick-Ask.
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { BotAvatar } from 'bot-avatars';
import { usePong } from '../../lib/pongController';
import { getHalftoneByIndex } from '../../lib/halftoneAllocator';
import { avatarPropsForSession, sessionDisplayTitle } from '../../lib/agentAvatars';
import { shortModelLabel, THINKING_EFFORTS } from '../../lib/pongCatalog';
import { triggerEffortHaptic, triggerHaptic } from '../../lib/haptics';
import type { PongAnalyticsPayload, RepoAnalyticsItem } from '../../types/pong';
import { ActionSealStrip, DitherDiffBlocks, DitherMiniBars, formatCompactCount, formatRelativeAge } from '../widgets';

export type OverviewDetailTarget =
  | { readonly kind: 'session'; readonly sessionId: string }
  | { readonly kind: 'approval'; readonly approvalId: string }
  | { readonly kind: 'repo'; readonly repoPath: string };

export interface OverviewDetailsDrawerProps {
  readonly open: boolean;
  readonly target: OverviewDetailTarget | null;
  readonly analytics: PongAnalyticsPayload | null;
  readonly onClose: () => void;
  readonly onSelectTarget: (next: OverviewDetailTarget) => void;
  readonly onOpenAgentChat: (sessionId: string) => void;
  readonly onOpenLaunchAgent: (presetProjectPath?: string, initialTab?: 'new' | 'resume') => void;
}

const effortLabelOf = (id: string) => THINKING_EFFORTS.find((e) => e.id === id)?.label ?? id;

const samePath = (a?: string, b?: string) => {
  if (!a || !b) return false;
  const na = a.replace(/\/+$/, '');
  const nb = b.replace(/\/+$/, '');
  return na === nb || na.toLowerCase() === nb.toLowerCase();
};

function formatResolvedNote(iso?: string): string {
  const rel = formatRelativeAge(iso);
  if (rel === '—') return 'Resolved.';
  if (rel === 'just now') return 'Resolved just now.';
  return `Resolved ${rel} ago.`;
}

function Disclosure({
  title,
  count,
  defaultOpen = true,
  children,
}: {
  readonly title: string;
  readonly count?: number;
  readonly defaultOpen?: boolean;
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="dd-acc" data-open={open}>
      <button
        type="button"
        className="dd-acc-head"
        aria-expanded={open}
        onClick={() => {
          triggerHaptic('alignment');
          setOpen((v) => !v);
        }}
      >
        <svg className="dd-acc-tri" width="9" height="9" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M3 1.5L7.5 5L3 8.5V1.5Z" fill="currentColor" />
        </svg>
        <span>{title}</span>
        {count !== undefined && <span className="dd-acc-count mono">{count}</span>}
      </button>
      <div className="dd-acc-panel" inert={!open}>
        <div className="dd-acc-inner">{children}</div>
      </div>
    </section>
  );
}

function targetKey(target: OverviewDetailTarget | null): string {
  if (!target) return 'none';
  if (target.kind === 'session') return `s:${target.sessionId}`;
  if (target.kind === 'approval') return `a:${target.approvalId}`;
  return `r:${target.repoPath}`;
}

export function OverviewDetailsDrawer({
  open,
  target,
  analytics,
  onClose,
  onSelectTarget,
  onOpenAgentChat,
  onOpenLaunchAgent,
}: OverviewDetailsDrawerProps) {
  const { controller, vm } = usePong();
  const { sessions, approvals, projects } = vm.state;
  const [draftsByKey, setDraftsByKey] = useState<Record<string, string>>({});
  const [notesByApproval, setNotesByApproval] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const asideRef = useRef<HTMLElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const currentKeyRef = useRef<string>('none');
  const prevOpenRef = useRef(false);

  const key = targetKey(target);
  currentKeyRef.current = key;
  const draft = draftsByKey[key] ?? '';
  const approvalNote = target?.kind === 'approval' ? (notesByApproval[target.approvalId] ?? '') : '';

  useEffect(() => {
    setErrorMsg(null);
  }, [key]);

  // Focus the drawer when it opens so keyboard users land inside the active inspector
  useEffect(() => {
    if (open && !prevOpenRef.current) {
      requestAnimationFrame(() => asideRef.current?.focus({ preventScroll: true }));
    }
    prevOpenRef.current = open;
  }, [open]);

  // Escape closes the drawer only when no modal is above it and focus is not editing outside the drawer
  useEffect(() => {
    if (!open) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      const el = e.target as HTMLElement | null;
      const editingOutside =
        el &&
        !asideRef.current?.contains(el) &&
        (el.isContentEditable || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT');
      if (editingOutside) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  // Resolve active target entity from live state + analytics
  const session =
    target?.kind === 'session' ? sessions.find((s) => s.id === target.sessionId) : undefined;
  const approval =
    target?.kind === 'approval' ? approvals.find((a) => a.id === target.approvalId) : undefined;
  const repo: RepoAnalyticsItem | undefined = (() => {
    if (target?.kind !== 'repo') return undefined;
    const found = analytics?.repos.find((r) => samePath(r.path, target.repoPath));
    if (found) return found;
    const fallbackProj =
      projects.find((p) => samePath(p.path, target.repoPath)) ??
      vm.discovery.discoveredProjects.find((p) => samePath(p.path, target.repoPath));
    if (!fallbackProj) return undefined;
    return {
      id: fallbackProj.id,
      name: fallbackProj.name,
      path: fallbackProj.path,
      branch: fallbackProj.branch || 'main',
      isGitRepo: fallbackProj.isGitRepo,
      dirtyCount: null,
      commitsWeek: 0,
      commitsMonth: 0,
      additionsWeek: 0,
      deletionsWeek: 0,
      language: 'Code',
      languageColor: '#2dd4bf',
      dailyActivity: Array.from({ length: 14 }, () => 0),
      activeAgents: sessions.filter((s) => samePath(s.repoRoot || s.cwd, fallbackProj.path)).length,
    };
  })();

  const sessionRun = session ? vm.activeRuns[session.id] : undefined;
  const repoAgents = repo
    ? sessions.filter((s) => samePath(s.repoRoot || s.cwd, repo.path))
    : [];
  const repoCommits = repo
    ? (repo.recentCommits && repo.recentCommits.length > 0
        ? repo.recentCommits
        : (analytics?.recentCommits ?? []).filter((c) => samePath(c.repoPath, repo.path))
      ).slice(0, 6)
    : [];

  const handleApprovalDecision = async (decision: 'allow' | 'allow-session' | 'deny') => {
    if (!approval || submitting) return;
    setSubmitting(true);
    setErrorMsg(null);
    triggerHaptic(decision === 'deny' ? 'levelChange' : 'alignment');
    try {
      const updated = await controller.respondApproval(approval.id, decision, approvalNote.trim() || undefined);
      if (!updated) {
        setErrorMsg('Could not deliver decision to the active CLI process.');
        return;
      }
      setNotesByApproval((prev) => {
        const next = { ...prev };
        delete next[approval.id];
        return next;
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Approval response failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleQuickAsk = async (e?: FormEvent) => {
    e?.preventDefault();
    const clean = draft.trim();
    if (!clean || submitting) return;
    const submitKey = key;
    setErrorMsg(null);

    if (session) {
      if (sessionRun) return;
      setSubmitting(true);
      try {
        const ok = await controller.sendPrompt(clean, session.id);
        if (!ok) {
          setErrorMsg('Failed to send prompt to agent.');
          return;
        }
        setDraftsByKey((prev) => ({ ...prev, [submitKey]: '' }));
        requestAnimationFrame(() => {
          if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
        });
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to send prompt.');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (repo) {
      const provider = vm.state.profile.defaultProvider;
      const perm = vm.state.profile.defaultPermissionMode;
      // Never silently loosen "ask" to "acceptEdits" when Antigravity cannot honor interactive ask mode
      if (provider === 'agy' && perm === 'ask') {
        onOpenLaunchAgent(repo.path, 'new');
        return;
      }
      setSubmitting(true);
      try {
        const created = await controller.createSession({
          cwd: repo.path,
          name: repo.name,
          displayTitle: repo.name,
          provider,
          model: vm.state.profile.defaultModel,
          thinkingEffort: 'medium',
          permissionMode: perm,
        });
        if (!created) {
          setErrorMsg('Could not create agent in this repository.');
          return;
        }
        const ok = await controller.sendPrompt(clean, created.id);
        if (!ok) {
          setErrorMsg('Agent created, but initial prompt failed to send.');
          return;
        }
        setDraftsByKey((prev) => ({ ...prev, [submitKey]: '' }));
        if (currentKeyRef.current === submitKey) {
          onSelectTarget({ kind: 'session', sessionId: created.id });
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to launch agent in repository.');
      } finally {
        setSubmitting(false);
      }
    }
  };

  const onComposerKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleQuickAsk();
    }
  };

  const headerAction = (() => {
    if (session) {
      return (
        <button
          type="button"
          className="dd-btn dd-btn-ghost"
          onClick={() => onOpenAgentChat(session.id)}
        >
          Open chat
        </button>
      );
    }
    if (approval) {
      const owner = sessions.find((s) => s.id === approval.sessionId);
      if (owner) {
        return (
          <button
            type="button"
            className="dd-btn dd-btn-ghost"
            onClick={() => onOpenAgentChat(owner.id)}
          >
            Open agent
          </button>
        );
      }
    }
    if (repo) {
      return (
        <button
          type="button"
          className="dd-btn dd-btn-ghost"
          onClick={() => onOpenLaunchAgent(repo.path, 'new')}
        >
          + Agent
        </button>
      );
    }
    return null;
  })();

  const showComposer = Boolean(session || repo);
  const defaultProviderLabel =
    (session?.provider ?? vm.state.profile.defaultProvider) === 'codex'
      ? 'Codex'
      : (session?.provider ?? vm.state.profile.defaultProvider) === 'agy'
        ? 'Antigravity'
        : 'Claude';

  return (
    <aside
      ref={asideRef}
      tabIndex={-1}
      className="dd-details"
      data-open={open}
      aria-label="Inspector details"
      aria-hidden={!open}
      inert={!open}
    >
      <header className="dd-details-bar">
        <span className="dd-details-heading">Details</span>
        <div className="dd-details-bar-actions">
          {headerAction}
          <button
            type="button"
            className="dd-icon-btn"
            aria-label="Close details panel"
            onClick={onClose}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      </header>

      <div
        ref={scrollRef}
        className={`dd-details-scroll${showComposer ? ' has-composer' : ''}`}
      >
        <div key={key} className="dd-details-body">
          {session && (() => {
            const bg = getHalftoneByIndex(session.backgroundIndex);
            const title = sessionDisplayTitle(session, bg);
            const pendingCount = approvals.filter(
              (a) => a.sessionId === session.id && a.status === 'pending',
            ).length;
            const tone =
              pendingCount > 0 || session.status === 'needs-approval'
                ? 'amber'
                : sessionRun || session.status === 'running'
                  ? 'teal'
                  : session.status === 'error'
                    ? 'rose'
                    : 'green';
            const statusText = sessionRun
              ? sessionRun.label
              : pendingCount > 0
                ? `${pendingCount} pending approval`
                : session.status === 'error'
                  ? 'Error'
                  : 'Ready';
            const av = avatarPropsForSession(
              session,
              sessionRun,
              session.id === vm.activeSessionId ? vm.composer.voiceStatus : undefined,
            );
            const providerInfo = vm.discovery.providers.find((p) => p.id === session.provider);
            const models = providerInfo?.models ?? [];
            const foundIdx = models.findIndex((m) => m.id === session.model);
            const modelLabel = foundIdx >= 0 ? (models[foundIdx]?.label ?? session.model) : session.model;
            const effortIdx = Math.max(0, THINKING_EFFORTS.findIndex((e) => e.id === session.thinkingEffort));
            const inputPlusCache =
              session.provider === 'codex'
                ? Math.max(session.tokenUsage?.input || 0, session.tokenUsage?.cached || 0)
                : (session.tokenUsage?.input || 0) + (session.tokenUsage?.cached || 0);
            const totalTok = inputPlusCache + (session.tokenUsage?.output || 0);
            const recentTools = [...session.toolEvents].slice(-6).reverse();
            const recentMsgs = session.messages.slice(-5);

            return (
              <>
                <div className="dd-details-status-row">
                  <BotAvatar
                    type={av.type}
                    state={av.state}
                    speed={av.speed}
                    whirl={av.whirl}
                    glasses={av.glasses}
                    headphones={av.headphones}
                    color={bg.horizonHex}
                    shading="plastic"
                    size={26}
                    theme="dark"
                  />
                  <span className={`dd-status-text tone-${tone}`}>
                    <span className={`ov-dot ${tone}`} aria-hidden="true" />
                    {statusText}
                  </span>
                </div>

                <h2 className="dd-details-title">{title}</h2>

                <dl className="dd-kv">
                  <div>
                    <dt>Engine</dt>
                    <dd className="mono">{session.provider}</dd>
                  </div>
                  <div>
                    <dt>Model</dt>
                    <dd>
                      {models.length > 1 ? (
                        <button
                          type="button"
                          className="dd-kv-chip mono"
                          title="Cycle model"
                          onClick={() => {
                            const next = models[(foundIdx + 1) % models.length];
                            if (next) void controller.updateSession(session.id, { model: next.id }).catch(() => {});
                          }}
                        >
                          {shortModelLabel(modelLabel)}
                        </button>
                      ) : (
                        <span className="mono">{shortModelLabel(modelLabel)}</span>
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>Effort</dt>
                    <dd>
                      <button
                        type="button"
                        className="dd-kv-chip mono"
                        title="Cycle reasoning effort"
                        onClick={() => {
                          const nextIdx = (effortIdx + 1) % THINKING_EFFORTS.length;
                          triggerEffortHaptic(nextIdx);
                          void controller
                            .updateSession(session.id, { thinkingEffort: THINKING_EFFORTS[nextIdx]!.id })
                            .catch(() => {});
                        }}
                      >
                        {effortLabelOf(session.thinkingEffort)}
                      </button>
                    </dd>
                  </div>
                  <div>
                    <dt>Repository</dt>
                    <dd className="mono" title={session.cwd}>
                      {session.projectName}
                      {session.branch ? ` · ${session.branch}` : ''}
                    </dd>
                  </div>
                  <div>
                    <dt>Permissions</dt>
                    <dd className="mono">{session.permissionMode}</dd>
                  </div>
                  <div>
                    <dt>Tokens</dt>
                    <dd className="mono">
                      {formatCompactCount(totalTok)}
                      {typeof session.costUsd === 'number' && session.costUsd > 0
                        ? ` · $${session.costUsd.toFixed(3)}`
                        : ''}
                    </dd>
                  </div>
                </dl>

                <Disclosure title="Tool activity" count={session.toolEvents.length} defaultOpen={recentTools.length > 0}>
                  {recentTools.length > 0 ? (
                    <ul className="dd-mini-list">
                      {recentTools.map((ev) => (
                        <li key={ev.id} className="dd-mini-item">
                          <span
                            className={`ov-dot ${ev.status === 'error' ? 'rose' : ev.status === 'running' ? 'teal' : 'green'}`}
                            aria-hidden="true"
                          />
                          <div className="dd-mini-item-main">
                            <span className="dd-mini-item-title mono">{ev.toolName}</span>
                            <span className="dd-mini-item-sub">{ev.summary}</span>
                          </div>
                          {typeof ev.durationMs === 'number' && (
                            <span className="dd-mini-item-age mono">{ev.durationMs}ms</span>
                          )}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="dd-acc-empty">No tool calls recorded in this thread yet.</p>
                  )}
                </Disclosure>

                <Disclosure title="Recent messages" count={session.messages.length} defaultOpen>
                  {recentMsgs.length > 0 ? (
                    <div className="dd-thread">
                      {recentMsgs.map((m) => (
                        <div key={m.id} className={`dd-msg dd-msg-${m.role}`}>
                          <p>{m.text.length > 360 ? `${m.text.slice(0, 360)}…` : m.text}</p>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="dd-acc-empty">No messages yet. Ask this agent directly below.</p>
                  )}
                </Disclosure>
              </>
            );
          })()}

          {approval && (() => {
            const owner = sessions.find((s) => s.id === approval.sessionId);
            const ownerBg = owner ? getHalftoneByIndex(owner.backgroundIndex) : undefined;
            const ownerLabel = owner && ownerBg ? sessionDisplayTitle(owner, ownerBg) : approval.provider;
            const tone =
              approval.status === 'pending'
                ? 'amber'
                : approval.status === 'approved'
                  ? 'green'
                  : 'rose';
            const label =
              approval.status === 'pending'
                ? 'Needs approval'
                : approval.status === 'approved'
                  ? 'Approved'
                  : 'Denied';

            return (
              <>
                <div className="dd-details-status-row">
                  <span className={`dd-status-text tone-${tone}`}>
                    <span className={`ov-dot ${tone}`} aria-hidden="true" />
                    {label}
                  </span>
                </div>

                <h2 className="dd-details-title">{approval.summary}</h2>

                <div className="dd-seal-wrap">
                  <ActionSealStrip card={approval} />
                </div>

                <dl className="dd-kv">
                  <div>
                    <dt>Agent</dt>
                    <dd>{ownerLabel}</dd>
                  </div>
                  <div>
                    <dt>Tool</dt>
                    <dd className="mono">{approval.toolName}</dd>
                  </div>
                  <div>
                    <dt>Provider</dt>
                    <dd className="mono">{approval.provider}</dd>
                  </div>
                  <div>
                    <dt>Requested</dt>
                    <dd className="mono">{formatRelativeAge(approval.createdAt)}</dd>
                  </div>
                </dl>

                <div className="dd-cwd-box">
                  <span className="dd-cwd-label mono">Working directory</span>
                  <code className="dd-cwd-path mono">{approval.cwd}</code>
                </div>

                {approval.risks.length > 0 && (
                  <div className="dd-risk-row">
                    {approval.risks.map((r, i) => (
                      <span key={`${r.kind}-${i}`} className="dd-risk-chip mono">
                        {r.label}
                      </span>
                    ))}
                  </div>
                )}

                <Disclosure title="Command & payload" defaultOpen>
                  {approval.command && (
                    <pre className="dd-code-block mono">{approval.command}</pre>
                  )}
                  {approval.paths && approval.paths.length > 0 && (
                    <div className="dd-path-list">
                      {approval.paths.map((p) => (
                        <code key={p} className="dd-code-chip mono">
                          {p}
                        </code>
                      ))}
                    </div>
                  )}
                  {approval.inputPreview && (
                    <pre className="dd-code-block mono">
                      {approval.inputPreview}
                      {approval.inputTruncated ? '\n… (truncated)' : ''}
                    </pre>
                  )}
                  {!approval.command && (!approval.paths || approval.paths.length === 0) && !approval.inputPreview && (
                    <p className="dd-acc-empty">No structured arguments attached to this request.</p>
                  )}
                </Disclosure>

                {approval.status === 'pending' ? (
                  <div className="dd-approval-actions">
                    <input
                      type="text"
                      className="dd-note-input"
                      value={approvalNote}
                      onChange={(e) =>
                        setNotesByApproval((prev) => ({ ...prev, [approval.id]: e.target.value }))
                      }
                      placeholder="Optional audit note…"
                      aria-label="Approval note"
                    />
                    <div className="dd-approval-btn-row">
                      <button
                        type="button"
                        className="dd-btn dd-btn-approve"
                        disabled={submitting}
                        onClick={() => void handleApprovalDecision('allow')}
                      >
                        Approve once
                      </button>
                      {approval.allowSessionAllowed !== false && (
                        <button
                          type="button"
                          className="dd-btn dd-btn-safe"
                          disabled={submitting}
                          onClick={() => void handleApprovalDecision('allow-session')}
                        >
                          Allow safe {approval.toolName} calls for this session
                        </button>
                      )}
                      <button
                        type="button"
                        className="dd-btn dd-btn-deny"
                        disabled={submitting}
                        onClick={() => void handleApprovalDecision('deny')}
                      >
                        Deny
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="dd-resolved-note">
                    {approval.responseNote || formatResolvedNote(approval.resolvedAt)}
                  </p>
                )}
              </>
            );
          })()}

          {repo && (
            <>
              <div className="dd-details-status-row">
                <span className="dd-lang-dot" style={{ background: repo.languageColor }} aria-hidden="true" />
                <span className="dd-status-text tone-teal">{repo.language}</span>
                {repo.dirtyCount !== null ? (
                  <span className={`dd-tag mono${repo.dirtyCount > 0 ? ' is-dirty' : ''}`}>
                    {repo.dirtyCount > 0 ? `${repo.dirtyCount} dirty` : 'clean'}
                  </span>
                ) : repo.stale ? (
                  <span className="dd-tag mono">status unknown</span>
                ) : null}
              </div>

              <h2 className="dd-details-title">{repo.name}</h2>
              <p className="dd-details-path mono" title={repo.path}>
                {repo.path}
              </p>

              <div className="dd-details-pulse">
                <span className="dd-details-pulse-label mono">14-day commit pulse</span>
                <DitherMiniBars activity={repo.dailyActivity} />
              </div>

              <dl className="dd-kv">
                <div>
                  <dt>Branch</dt>
                  <dd className="mono">{repo.branch}</dd>
                </div>
                <div>
                  <dt>Commits (7d / 30d)</dt>
                  <dd className="mono">
                    {repo.commitsWeek} / {repo.commitsMonth}
                  </dd>
                </div>
                <div>
                  <dt>7d delta</dt>
                  <dd>
                    <DitherDiffBlocks additions={repo.additionsWeek} deletions={repo.deletionsWeek} />
                  </dd>
                </div>
                <div>
                  <dt>Active agents</dt>
                  <dd className="mono">{repoAgents.length}</dd>
                </div>
                <div>
                  <dt>Last commit</dt>
                  <dd className="mono">{formatRelativeAge(repo.lastCommitAt)}</dd>
                </div>
              </dl>

              <Disclosure title="Recent commits" count={repoCommits.length} defaultOpen>
                {repoCommits.length > 0 ? (
                  <ul className="dd-mini-list">
                    {repoCommits.map((c) => (
                      <li key={`${c.repoPath}:${c.hash}`} className="dd-mini-item">
                        <span className="dd-commit-hash mono">{c.hash}</span>
                        <div className="dd-mini-item-main">
                          <span className="dd-mini-item-title">{c.subject}</span>
                          <span className="dd-mini-item-sub mono">
                            +{formatCompactCount(c.additions)} −{formatCompactCount(c.deletions)} · {formatRelativeAge(c.timestamp)}
                          </span>
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="dd-acc-empty">No recent commits recorded.</p>
                )}
              </Disclosure>

              <Disclosure title="Agents in repo" count={repoAgents.length} defaultOpen={repoAgents.length > 0}>
                {repoAgents.length > 0 ? (
                  <ul className="dd-mini-list">
                    {repoAgents.map((s) => {
                      const sBg = getHalftoneByIndex(s.backgroundIndex);
                      return (
                        <li key={s.id} className="dd-mini-item is-clickable">
                          <button
                            type="button"
                            className="dd-mini-row-btn"
                            onClick={() => onSelectTarget({ kind: 'session', sessionId: s.id })}
                          >
                            <span className={`ov-dot ${vm.activeRuns[s.id] ? 'teal' : 'green'}`} aria-hidden="true" />
                            <span className="dd-mini-item-title">{sessionDisplayTitle(s, sBg)}</span>
                            <span className="dd-mini-item-age mono">{s.provider}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="dd-acc-empty">No agents open in this repository yet. Ask below to launch one.</p>
                )}
              </Disclosure>
            </>
          )}

          {!session && !approval && !repo && (
            <div className="dd-details-empty">
              Select any agent, approval, or local repository to inspect activity and send prompts directly.
            </div>
          )}

          {errorMsg && (
            <div className="dd-error-banner" role="alert">
              {errorMsg}
            </div>
          )}
        </div>
      </div>

      {showComposer && (
        <div className="dd-composer-slot">
          <form className="dd-composer" onSubmit={handleQuickAsk}>
            <textarea
              className="dd-composer-input"
              rows={1}
              value={draft}
              onChange={(e) => setDraftsByKey((prev) => ({ ...prev, [key]: e.target.value }))}
              onKeyDown={onComposerKeyDown}
              placeholder={
                session
                  ? `Message ${sessionDisplayTitle(session, getHalftoneByIndex(session.backgroundIndex))}…`
                  : `Launch ${defaultProviderLabel} in ${repo?.name ?? 'repo'}…`
              }
              aria-label={session ? 'Send message to agent' : 'Launch agent with prompt'}
              disabled={submitting || Boolean(sessionRun)}
            />
            <div className="dd-composer-row">
              <span className="dd-composer-chip mono">{defaultProviderLabel}</span>
              {session && sessionRun && (
                <button
                  type="button"
                  className="dd-btn dd-btn-deny"
                  onClick={() => void controller.cancelSession(session.id)}
                >
                  Stop
                </button>
              )}
              <button
                type="submit"
                className="dd-send-btn"
                aria-label="Send prompt"
                disabled={draft.trim().length === 0 || submitting || Boolean(sessionRun)}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <line x1="12" y1="19" x2="12" y2="5" />
                  <polyline points="5 12 12 5 19 12" />
                </svg>
              </button>
            </div>
          </form>
        </div>
      )}
    </aside>
  );
}
