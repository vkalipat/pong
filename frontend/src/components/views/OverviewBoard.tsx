// Pong × ObsidianUI Dither Command Overview:
// Four clean tabs (Overview, Repositories, Approvals, Audit) backed 100% by real local git
// telemetry and live pongd multi-agent state, paired with a docked Details & Quick-Ask drawer.
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from 'react';
import { BotAvatar } from 'bot-avatars';
import { Liquid } from 'liquid-gooey';
import { usePong } from '../../lib/pongController';
import { getHalftoneByIndex } from '../../lib/halftoneAllocator';
import { avatarPropsForSession, sessionDisplayTitle } from '../../lib/agentAvatars';
import { shortModelLabel, WORKFLOW_PRESETS } from '../../lib/pongCatalog';
import { triggerHaptic } from '../../lib/haptics';
import type {
  AgentSession,
  AnalyticsRangeId,
  ApprovalCard,
  PongAnalyticsPayload,
  RepoAnalyticsItem,
} from '../../types/pong';
import {
  DitherActivityChart,
  DitherDiffBlocks,
  DitherDigits,
  DitherMiniBars,
  DitherSegmented,
  DitherSparkline,
  formatCompactCount,
  formatRelativeAge,
} from '../widgets';
import { AuditTrailView } from './AuditTrailView';
import { OverviewDetailsDrawer, type OverviewDetailTarget } from './OverviewDetailsDrawer';
import '../../styles/extensions.css';
import '../../styles/overview-dither.css';

export type OverviewSectionId = 'overview' | 'repos' | 'approvals' | 'trail';
type RepoSortId = 'recent' | 'name' | 'dirty';
type ApprovalFilterId = 'all' | 'pending' | 'approved' | 'denied';

const STARRED_REPOS_KEY = 'pong.starredRepos.v1';

const OVERVIEW_TABS: readonly { readonly id: OverviewSectionId; readonly label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'repos', label: 'Repositories' },
  { id: 'approvals', label: 'Approvals' },
  { id: 'trail', label: 'Audit' },
];

const RANGE_OPTIONS: readonly { readonly id: AnalyticsRangeId; readonly label: string }[] = [
  { id: 'today', label: 'Today' },
  { id: 'week', label: 'Week' },
  { id: 'month', label: 'Month' },
];

const REPO_SORT_OPTIONS: readonly { readonly id: RepoSortId; readonly label: string }[] = [
  { id: 'recent', label: 'Recent' },
  { id: 'name', label: 'Name' },
  { id: 'dirty', label: 'Dirty' },
];

function normalizePathKey(p: string): string {
  return p.replace(/\/+$/, '').toLowerCase();
}

function readStarredRepos(): ReadonlySet<string> {
  try {
    const raw = window.localStorage.getItem(STARRED_REPOS_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? new Set(parsed.filter((x): x is string => typeof x === 'string').map(normalizePathKey))
      : new Set();
  } catch {
    return new Set();
  }
}

function saveStarredRepos(set: ReadonlySet<string>): void {
  try {
    window.localStorage.setItem(STARRED_REPOS_KEY, JSON.stringify([...set]));
  } catch {
    // Ignore storage failures
  }
}

function statusMeta(
  status: AgentSession['status'],
  pendingCount: number,
  isRunning: boolean,
): { readonly label: string; readonly tone: 'amber' | 'teal' | 'rose' | 'green' } {
  if (pendingCount > 0 || status === 'needs-approval') return { label: 'Needs approval', tone: 'amber' };
  if (isRunning || status === 'running') return { label: 'Running', tone: 'teal' };
  if (status === 'error') return { label: 'Error', tone: 'rose' };
  return { label: 'Ready', tone: 'green' };
}

function approvalTone(status: ApprovalCard['status']): 'amber' | 'green' | 'rose' {
  if (status === 'pending') return 'amber';
  if (status === 'approved') return 'green';
  return 'rose';
}

function approvalLabel(status: ApprovalCard['status']): string {
  if (status === 'pending') return 'Pending';
  if (status === 'approved') return 'Approved';
  return 'Denied';
}

function repoMonogram(name: string): string {
  const clean = name.replace(/[^a-zA-Z0-9]/g, '');
  return (clean.slice(0, 2) || 'RP').toUpperCase();
}

export interface OverviewBoardProps {
  readonly onOpenAgentChat: (sessionId: string) => void;
  readonly onOpenLaunchAgent: (presetProjectPath?: string, initialTab?: 'new' | 'resume') => void;
  readonly onOpenDeviceSync?: () => void;
}

export function OverviewBoard({ onOpenAgentChat, onOpenLaunchAgent, onOpenDeviceSync }: OverviewBoardProps) {
  const { controller, vm } = usePong();
  const { sessions, approvals, projects, auditTrail } = vm.state;
  const uid = useId();

  const [section, setSection] = useState<OverviewSectionId>('overview');
  const [range, setRange] = useState<AnalyticsRangeId>('week');
  const [repoQuery, setRepoQuery] = useState('');
  const [repoSort, setRepoSort] = useState<RepoSortId>('recent');
  const [approvalFilter, setApprovalFilter] = useState<ApprovalFilterId>('all');
  const [starredRepos, setStarredRepos] = useState<ReadonlySet<string>>(() => readStarredRepos());

  const [analytics, setAnalytics] = useState<PongAnalyticsPayload | null>(null);
  const [analyticsLoading, setAnalyticsLoading] = useState(false);
  const [analyticsError, setAnalyticsError] = useState<string | null>(null);
  const analyticsSeqRef = useRef(0);

  const [detailTarget, setDetailTarget] = useState<OverviewDetailTarget | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const openerRef = useRef<HTMLElement | null>(null);

  const loadAnalytics = useCallback(
    async (refresh = false) => {
      const seq = ++analyticsSeqRef.current;
      setAnalyticsLoading(true);
      setAnalyticsError(null);
      try {
        const data = await controller.getAnalytics(refresh);
        if (seq === analyticsSeqRef.current) {
          if (data) {
            setAnalytics(data);
            setAnalyticsError(null);
          } else {
            setAnalyticsError('Daemon offline');
          }
        }
      } catch (err) {
        if (seq === analyticsSeqRef.current) {
          setAnalyticsError(err instanceof Error ? err.message : 'Unable to refresh local git telemetry');
        }
      } finally {
        if (seq === analyticsSeqRef.current) {
          setAnalyticsLoading(false);
        }
      }
    },
    [controller],
  );

  const runningCount = Object.keys(vm.activeRuns).length;
  const prevRunningRef = useRef(runningCount);

  // Fetch local git + agent analytics on mount and whenever project/session/audit counts shift
  useEffect(() => {
    void loadAnalytics(false);
  }, [loadAnalytics, sessions.length, projects.length, auditTrail.length]);

  // Refresh when an active agent run finishes so updated tokens and commits appear immediately
  useEffect(() => {
    if (prevRunningRef.current > runningCount) {
      void loadAnalytics(true);
    }
    prevRunningRef.current = runningCount;
  }, [runningCount, loadAnalytics]);

  // Refresh when the window regains focus and on a gentle 60s cadence while Overview is mounted
  useEffect(() => {
    const onFocus = () => void loadAnalytics(false);
    window.addEventListener('focus', onFocus);
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void loadAnalytics(false);
    }, 60_000);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.clearInterval(timer);
    };
  }, [loadAnalytics]);

  const { pendingCards, approvedCards, deniedCards, pendingBySession } = useMemo(() => {
    const pending: ApprovalCard[] = [];
    const approved: ApprovalCard[] = [];
    const denied: ApprovalCard[] = [];
    const map = new Map<string, number>();
    for (const card of approvals) {
      if (card.status === 'pending') {
        pending.push(card);
        map.set(card.sessionId, (map.get(card.sessionId) ?? 0) + 1);
      } else if (card.status === 'approved') {
        approved.push(card);
      } else {
        denied.push(card);
      }
    }
    return { pendingCards: pending, approvedCards: approved, deniedCards: denied, pendingBySession: map };
  }, [approvals]);

  const livePendingCount = pendingCards.length;
  const chainVerified = Boolean(vm.auditVerification.verified);
  const chainValid = vm.auditVerification.valid;
  const summaryTone = !chainVerified ? 'amber' : !chainValid ? 'rose' : livePendingCount > 0 ? 'amber' : 'green';
  const chainSummary = !chainVerified ? 'Chain unverified' : chainValid ? 'Chain intact' : 'Chain broken';

  // Merge git telemetry into the full deduplicated project inventory so uninspected/non-git projects never vanish
  const resolvedRepos: readonly RepoAnalyticsItem[] = useMemo(() => {
    const byKey = new Map<string, RepoAnalyticsItem>();
    for (const r of analytics?.repos ?? []) {
      byKey.set(normalizePathKey(r.path), r);
    }
    for (const p of [...projects, ...vm.discovery.discoveredProjects]) {
      const k = normalizePathKey(p.path);
      if (byKey.has(k)) continue;
      byKey.set(k, {
        id: p.id,
        name: p.name,
        path: p.path,
        branch: p.branch || (p.isGitRepo ? 'main' : 'folder'),
        isGitRepo: p.isGitRepo,
        dirtyCount: null,
        commitsWeek: 0,
        commitsMonth: 0,
        additionsWeek: 0,
        deletionsWeek: 0,
        language: p.isGitRepo ? 'Git' : 'Folder',
        languageColor: '#2dd4bf',
        dailyActivity: Array.from({ length: 14 }, () => 0),
        activeAgents: sessions.filter((s) => normalizePathKey(s.repoRoot || s.cwd) === k).length,
      });
    }
    return [...byKey.values()];
  }, [analytics, projects, vm.discovery.discoveredProjects, sessions]);

  // Unified Quick Launch target so the label and launched repository always match
  const quickLaunchTarget = useMemo(() => {
    const activeRoot =
      vm.activeSession?.repoRoot || (!vm.activeSession?.worktreePath ? vm.activeSession?.cwd : undefined);
    if (activeRoot) {
      return {
        name: vm.activeSession?.projectName || activeRoot.split('/').filter(Boolean).pop() || 'Workspace',
        path: activeRoot,
      };
    }
    if (projects[0]) return { name: projects[0].name, path: projects[0].path };
    if (resolvedRepos[0]) return { name: resolvedRepos[0].name, path: resolvedRepos[0].path };
    if (vm.discovery.homeDir) return { name: 'Home workspace', path: vm.discovery.homeDir };
    return null;
  }, [vm.activeSession, projects, resolvedRepos, vm.discovery.homeDir]);

  const rangeBundle = analytics?.ranges[range] ?? null;

  const filteredRepos = useMemo(() => {
    const q = repoQuery.trim().toLowerCase();
    const list = resolvedRepos.filter((r) => {
      if (!q) return true;
      return (
        r.name.toLowerCase().includes(q) ||
        r.branch.toLowerCase().includes(q) ||
        r.language.toLowerCase().includes(q) ||
        (r.lastCommitSubject ?? '').toLowerCase().includes(q)
      );
    });
    return [...list].sort((a, b) => {
      const sa = starredRepos.has(normalizePathKey(a.path)) ? 1 : 0;
      const sb = starredRepos.has(normalizePathKey(b.path)) ? 1 : 0;
      if (sa !== sb) return sb - sa;
      if (repoSort === 'name') return a.name.localeCompare(b.name);
      if (repoSort === 'dirty') {
        return (b.dirtyCount ?? -1) - (a.dirtyCount ?? -1) || b.commitsWeek - a.commitsWeek;
      }
      const aTs = a.lastCommitAt ? Date.parse(a.lastCommitAt) : 0;
      const bTs = b.lastCommitAt ? Date.parse(b.lastCommitAt) : 0;
      return bTs - aTs || b.commitsWeek - a.commitsWeek || a.name.localeCompare(b.name);
    });
  }, [resolvedRepos, repoQuery, repoSort, starredRepos]);

  const filteredApprovals = useMemo(() => {
    if (approvalFilter === 'pending') return pendingCards;
    if (approvalFilter === 'approved') return approvedCards;
    if (approvalFilter === 'denied') return deniedCards;
    return [...pendingCards, ...approvedCards, ...deniedCards];
  }, [approvalFilter, pendingCards, approvedCards, deniedCards]);

  // Leaderboard strictly reflects the selected time range (never falls back to monthly totals under "Today")
  const leaderboard = useMemo(() => {
    if (!rangeBundle) return [];
    const total = Math.max(1, rangeBundle.commitsTotal);
    return rangeBundle.seriesMeta
      .filter((m) => m.key !== '__other__')
      .map((m) => {
        const commits = (rangeBundle.series[m.key] ?? []).reduce((a, b) => a + b, 0);
        const diff = rangeBundle.lines[m.key] ?? { added: 0, removed: 0 };
        return {
          key: m.key,
          name: m.label,
          path: m.path,
          color: m.color,
          commits,
          share: commits / total,
          pct: Math.round((commits / total) * 100),
          added: diff.added,
          removed: diff.removed,
        };
      });
  }, [rangeBundle]);

  // Agent distribution breakdown by engine (truthful visual for Active Agents KPI card)
  const agentBreakdown = useMemo(() => {
    const counts = { claude: 0, codex: 0, agy: 0 };
    for (const s of sessions) {
      counts[s.provider] = (counts[s.provider] ?? 0) + 1;
    }
    return [
      { id: 'claude', label: 'Claude', count: counts.claude, color: '#2dd4bf' },
      { id: 'codex', label: 'Codex', count: counts.codex, color: '#f08a3c' },
      { id: 'agy', label: 'Agy', count: counts.agy, color: '#9d8df5' },
    ];
  }, [sessions]);

  // Liquid tab pill measurement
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
    triggerHaptic('alignment');
    setSection(OVERVIEW_TABS[nextIdx]!.id);
    tabBtnRefs.current[nextIdx]?.focus();
  };

  const openDetails = (target: OverviewDetailTarget, opener?: HTMLElement | null) => {
    openerRef.current = opener ?? null;
    triggerHaptic('alignment');
    setDetailTarget(target);
    setDetailOpen(true);
  };

  const closeDetails = useCallback(() => {
    setDetailOpen(false);
    const opener = openerRef.current;
    if (opener && opener.isConnected) {
      requestAnimationFrame(() => opener.focus());
    }
  }, []);

  const toggleDetailsPanel = (btn: HTMLButtonElement) => {
    if (detailOpen) {
      closeDetails();
      return;
    }
    openerRef.current = btn;
    if (!detailTarget) {
      if (pendingCards[0]) {
        setDetailTarget({ kind: 'approval', approvalId: pendingCards[0].id });
      } else if (sessions[0]) {
        setDetailTarget({ kind: 'session', sessionId: sessions[0].id });
      } else if (resolvedRepos[0]) {
        setDetailTarget({ kind: 'repo', repoPath: resolvedRepos[0].path });
      }
    }
    setDetailOpen(true);
  };

  const toggleStarRepo = (repoPath: string) => {
    triggerHaptic('alignment');
    const k = normalizePathKey(repoPath);
    setStarredRepos((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      saveStarredRepos(next);
      return next;
    });
  };

  const launchPreset = async (presetId: string) => {
    const preset = WORKFLOW_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    if (!quickLaunchTarget) {
      onOpenLaunchAgent(undefined, 'new');
      return;
    }
    const provider = vm.state.profile.defaultProvider;
    // Never silently loosen "ask" to "acceptEdits" when Antigravity cannot honor interactive ask mode
    if (provider === 'agy' && preset.permissionMode === 'ask') {
      onOpenLaunchAgent(quickLaunchTarget.path, 'new');
      return;
    }
    try {
      const created = await controller.createSession({
        cwd: quickLaunchTarget.path,
        name: preset.name,
        displayTitle: preset.name,
        provider,
        model: vm.state.profile.defaultModel,
        thinkingEffort: preset.effort,
        permissionMode: preset.permissionMode,
      });
      if (created) {
        onOpenAgentChat(created.id);
        void controller.sendPrompt(preset.starterPrompt, created.id);
      }
    } catch (err) {
      window.alert(err instanceof Error ? err.message : 'Failed to launch preset agent.');
    }
  };

  const isTargetSelected = (candidate: OverviewDetailTarget): boolean => {
    if (!detailOpen || !detailTarget || detailTarget.kind !== candidate.kind) return false;
    if (candidate.kind === 'session' && detailTarget.kind === 'session') {
      return detailTarget.sessionId === candidate.sessionId;
    }
    if (candidate.kind === 'approval' && detailTarget.kind === 'approval') {
      return detailTarget.approvalId === candidate.approvalId;
    }
    if (candidate.kind === 'repo' && detailTarget.kind === 'repo') {
      return normalizePathKey(detailTarget.repoPath) === normalizePathKey(candidate.repoPath);
    }
    return false;
  };

  const totalTokens = rangeBundle?.totalTokens ?? 0;
  const totalCostUsd = rangeBundle?.totalCostUsd ?? 0;
  const commitsTotal = rangeBundle?.commitsTotal ?? 0;
  const commitsDelta = rangeBundle?.commitsDelta ?? null;
  const commitSpark = rangeBundle?.commitSpark ?? [0, 0, 0, 0, 0, 0, 0];
  const toolCount = rangeBundle?.toolCount ?? 0;
  const toolSuccessRate = rangeBundle?.toolSuccessRate ?? 100;
  const toolSpark = rangeBundle?.toolSpark ?? [0, 0, 0, 0, 0, 0, 0];
  const auditSpark = rangeBundle?.auditSpark ?? [0, 0, 0, 0, 0, 0, 0];

  const commitDeltaLabel =
    commitsDelta !== null
      ? commitsDelta >= 1000
        ? `↑ ${Math.round((commitsDelta + 100) / 100).toLocaleString('en-US')}×`
        : commitsDelta > 0
          ? `↑ +${commitsDelta}%`
          : commitsDelta < 0
            ? `↓ ${commitsDelta}%`
            : '0%'
      : commitsTotal > 0
        ? 'new'
        : range;
  const commitDeltaTone =
    commitsDelta !== null
      ? commitsDelta > 0
        ? 'good'
        : commitsDelta < 0
          ? 'bad'
          : 'neutral'
      : commitsTotal > 0
        ? 'good'
        : 'neutral';

  const approvalFilterOptions = useMemo(
    () => [
      { id: 'all' as const, label: <>All <span className="dd-seg-count mono">{approvals.length}</span></> },
      { id: 'pending' as const, label: <>Pending <span className="dd-seg-count mono">{pendingCards.length}</span></> },
      { id: 'approved' as const, label: <>Approved <span className="dd-seg-count mono">{approvedCards.length}</span></> },
      { id: 'denied' as const, label: <>Denied <span className="dd-seg-count mono">{deniedCards.length}</span></> },
    ],
    [approvals.length, pendingCards.length, approvedCards.length, deniedCards.length],
  );

  const isDesktop = typeof window !== 'undefined' && Boolean(window.pongDesktop?.isDesktop);
  const telemetryCaption = rangeBundle
    ? `${rangeBundle.caption} · ${resolvedRepos.length} local repositories${analyticsError ? ' · refresh failed' : ''}`
    : analyticsLoading
      ? 'Scanning local git repositories…'
      : analyticsError
        ? `Telemetry unavailable (${analyticsError})`
        : `${resolvedRepos.length} local repositories`;

  return (
    <section className="ov-board dd-board" aria-label="Overview command board">
      <div className="dd-frame" data-details-open={detailOpen}>
        <div className="dd-main">
          <header className="ov-head dd-head">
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

              <div className="dd-head-right">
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
                      onClick={() => {
                        triggerHaptic('alignment');
                        setSection(t.id);
                      }}
                      onKeyDown={onTabKeyDown(idx)}
                    >
                      {t.label}
                      {t.id === 'approvals' && livePendingCount > 0 && (
                        <span className="hl-tab-badge">{livePendingCount}</span>
                      )}
                    </button>
                  ))}
                </Liquid>

                {onOpenDeviceSync && (
                  <button
                    type="button"
                    className="dd-btn dd-btn-ghost"
                    title="Auto-detect running agents, sessions, and local servers on this Mac"
                    onClick={() => {
                      triggerHaptic('alignment');
                      onOpenDeviceSync();
                    }}
                  >
                    Sync device
                  </button>
                )}

                <button
                  type="button"
                  className={`dd-icon-btn${analyticsLoading ? ' is-spinning' : ''}`}
                  title="Refresh local git analytics"
                  aria-label="Refresh local git analytics"
                  onClick={() => {
                    triggerHaptic('alignment');
                    void loadAnalytics(true);
                  }}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                    <path d="M3 3v5h5" />
                    <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
                    <path d="M16 16h5v5" />
                  </svg>
                </button>

                <button
                  type="button"
                  className={`dd-icon-btn${detailOpen ? ' is-active' : ''}`}
                  title={detailOpen ? 'Hide details panel' : 'Open details panel'}
                  aria-label={detailOpen ? 'Hide details panel' : 'Open details panel'}
                  aria-pressed={detailOpen}
                  onClick={(e) => toggleDetailsPanel(e.currentTarget)}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="3" y="3" width="18" height="18" rx="3" />
                    <line x1="15" y1="3" x2="15" y2="21" />
                  </svg>
                </button>
              </div>
            </div>
          </header>

          <div
            id={`${uid}-panel`}
            role="tabpanel"
            aria-labelledby={`${uid}-tab-${section}`}
            className="ov-body dd-scroll"
          >
            {vm.lastNotice && (
              <div className="empty-note dd-notice" role="status">
                {vm.lastNotice}
              </div>
            )}

            <div className="dd-page">
              {section === 'overview' && (
                <>
                  <div className="dd-page-head">
                    <div className="dd-page-head-text">
                      <span className="dd-page-eyebrow mono">Command telemetry</span>
                      <p key={`${range}-${Boolean(analyticsError)}`} className="dd-page-sub dd-swap-in">
                        {telemetryCaption}
                        {analyticsError && (
                          <button
                            type="button"
                            className="dd-link-btn mono"
                            style={{ marginLeft: 8 }}
                            onClick={() => void loadAnalytics(true)}
                          >
                            Retry
                          </button>
                        )}
                      </p>
                    </div>
                    <div className="dd-page-head-actions">
                      <DitherSegmented
                        label="Time range"
                        options={RANGE_OPTIONS}
                        value={range}
                        onChange={setRange}
                      />
                      <button
                        type="button"
                        className="dd-btn dd-btn-primary"
                        onClick={() => onOpenLaunchAgent(undefined, 'new')}
                      >
                        + New agent
                      </button>
                    </div>
                  </div>

                  {/* 4 KPI Stat Cards */}
                  <section className="dd-stats" aria-label="Workspace key metrics">
                    <article className="dd-stat dd-card">
                      <div className="dd-stat-head">
                        <span className="dd-stat-label">
                          <svg className="dd-stat-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <circle cx="12" cy="12" r="3" />
                            <line x1="3" y1="12" x2="9" y2="12" />
                            <line x1="15" y1="12" x2="21" y2="12" />
                          </svg>
                          Commits
                        </span>
                        <span className="dd-delta mono" data-tone={commitDeltaTone}>
                          {commitDeltaLabel}
                        </span>
                      </div>
                      <div className="dd-stat-row">
                        <span className="dd-stat-value">
                          <DitherDigits key={`c-${range}-${commitsTotal}`} value={commitsTotal} delay={40} />
                        </span>
                      </div>
                      <DitherSparkline data={commitSpark} tone="teal" />
                    </article>

                    <article className="dd-stat dd-card">
                      <div className="dd-stat-head">
                        <span className="dd-stat-label">
                          <svg className="dd-stat-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <rect x="4" y="5" width="16" height="14" rx="3" />
                            <circle cx="9" cy="12" r="1.2" fill="currentColor" />
                            <circle cx="15" cy="12" r="1.2" fill="currentColor" />
                          </svg>
                          Active agents
                        </span>
                        <span className="dd-delta mono" data-tone={runningCount > 0 ? 'good' : 'neutral'}>
                          {runningCount > 0 ? `${runningCount} live` : `${resolvedRepos.length} repos`}
                        </span>
                      </div>
                      <div className="dd-stat-row">
                        <span className="dd-stat-value">
                          <DitherDigits key={`a-${sessions.length}`} value={sessions.length} delay={80} />
                        </span>
                      </div>
                      <div className="dd-agent-mix" aria-label="Active agents by engine">
                        <div className="dd-agent-mix-bar" aria-hidden="true">
                          {sessions.length > 0 ? (
                            agentBreakdown
                              .filter((b) => b.count > 0)
                              .map((b) => (
                                <span
                                  key={b.id}
                                  className="dd-agent-mix-seg"
                                  style={{ flexGrow: b.count, '--seg-color': b.color } as CSSProperties}
                                />
                              ))
                          ) : (
                            <span className="dd-agent-mix-empty" />
                          )}
                        </div>
                        <div className="dd-agent-mix-legend mono">
                          {agentBreakdown.map((b) => (
                            <span key={b.id} className={b.count > 0 ? 'is-lit' : undefined}>
                              <i style={{ background: b.color }} aria-hidden="true" />
                              {b.label} {b.count}
                            </span>
                          ))}
                        </div>
                      </div>
                    </article>

                    <article className="dd-stat dd-card">
                      <div className="dd-stat-head">
                        <span className="dd-stat-label">
                          <svg className="dd-stat-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <polyline points="4 17 10 11 4 5" />
                            <line x1="12" y1="19" x2="20" y2="19" />
                          </svg>
                          Tool calls
                        </span>
                        <span
                          className="dd-delta mono"
                          data-tone={toolCount === 0 ? 'neutral' : toolSuccessRate >= 90 ? 'good' : 'amber'}
                        >
                          {toolCount > 0 ? `${toolSuccessRate}% ok` : 'idle'}
                        </span>
                      </div>
                      <div className="dd-stat-row">
                        <span className="dd-stat-value">
                          <DitherDigits key={`t-${range}-${toolCount}`} value={toolCount} delay={120} />
                        </span>
                      </div>
                      <DitherSparkline data={toolSpark} tone="teal" />
                    </article>

                    <article className="dd-stat dd-card">
                      <div className="dd-stat-head">
                        <span className="dd-stat-label">
                          <svg className="dd-stat-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M12 2L4 6v6c0 5 3.4 9.6 8 10 4.6-.4 8-5 8-10V6l-8-4z" />
                          </svg>
                          {livePendingCount > 0 ? 'Approvals' : totalTokens > 0 ? 'Session tokens' : 'Audit ledger'}
                        </span>
                        <span
                          className="dd-delta mono"
                          data-tone={
                            livePendingCount > 0
                              ? 'amber'
                              : !chainVerified
                                ? 'amber'
                                : !chainValid
                                  ? 'bad'
                                  : totalTokens > 0 && totalCostUsd > 0
                                    ? 'neutral'
                                    : 'good'
                          }
                        >
                          {livePendingCount > 0
                            ? 'review needed'
                            : totalTokens > 0
                              ? totalCostUsd > 0
                                ? `$${totalCostUsd.toFixed(2)}`
                                : 'active total'
                              : !chainVerified
                                ? 'unverified'
                                : chainValid
                                  ? 'SHA-256 ok'
                                  : 'check chain'}
                        </span>
                      </div>
                      <div className="dd-stat-row">
                        <span className="dd-stat-value">
                          {livePendingCount > 0 ? (
                            <DitherDigits key={`p-${livePendingCount}`} value={livePendingCount} delay={160} />
                          ) : totalTokens > 0 ? (
                            <DitherDigits key={`tok-${totalTokens}`} value={formatCompactCount(totalTokens)} delay={160} />
                          ) : (
                            <DitherDigits key={`aud-${auditTrail.length}`} value={auditTrail.length} delay={160} />
                          )}
                        </span>
                      </div>
                      <DitherSparkline
                        data={auditSpark}
                        tone={livePendingCount > 0 ? 'amber' : !chainVerified ? 'amber' : chainValid ? 'good' : 'bad'}
                      />
                    </article>
                  </section>

                  {/* 2-Column Mid Grid: Stacked Dither Commit Activity + Ranked Top Repositories */}
                  <section className="dd-mid-grid" aria-label="Activity and repository breakdown">
                    <article className="dd-card dd-panel-card">
                      <div className="dd-card-head">
                        <h2 className="dd-card-title">Commit activity</h2>
                        {rangeBundle && rangeBundle.seriesMeta.length > 0 && (
                          <ul className="dd-legend">
                            {rangeBundle.seriesMeta.map((m) => (
                              <li key={m.key}>
                                <i style={{ '--c': m.color } as CSSProperties} />
                                <span>{m.label}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                      {rangeBundle ? (
                        <DitherActivityChart
                          labels={rangeBundle.labels}
                          seriesMeta={rangeBundle.seriesMeta}
                          series={rangeBundle.series}
                          unit="commits"
                        />
                      ) : analyticsLoading ? (
                        <div className="dd-chart-placeholder mono">Loading local commit history…</div>
                      ) : (
                        <div className="dd-chart-placeholder mono">
                          {analyticsError ? 'Commit history unavailable.' : 'No local git repositories found.'}
                        </div>
                      )}
                    </article>

                    <article className="dd-card dd-panel-card">
                      <div className="dd-card-head">
                        <h2 className="dd-card-title">Top repositories</h2>
                        <span className="dd-card-meta mono">
                          {rangeBundle ? rangeBundle.label : 'Local'}
                        </span>
                      </div>
                      {leaderboard.length > 0 ? (
                        <ol className="dd-leaders">
                          {leaderboard.map((item, rowIdx) => {
                            const selected = isTargetSelected({ kind: 'repo', repoPath: item.path });
                            return (
                              <li key={item.key}>
                                <button
                                  type="button"
                                  className="dd-leader"
                                  data-selected={selected}
                                  onClick={(e) =>
                                    openDetails({ kind: 'repo', repoPath: item.path }, e.currentTarget)
                                  }
                                >
                                  <span
                                    className="dd-leader-badge mono"
                                    style={{ '--c': item.color } as CSSProperties}
                                    aria-hidden="true"
                                  >
                                    {repoMonogram(item.name)}
                                  </span>
                                  <div className="dd-leader-main">
                                    <div className="dd-leader-line">
                                      <span className="dd-leader-name">{item.name}</span>
                                      <span className="dd-leader-count mono">
                                        {item.commits} {item.commits === 1 ? 'commit' : 'commits'}
                                      </span>
                                    </div>
                                    <div className="dd-share" aria-hidden="true">
                                      <span
                                        className="dd-share-fill"
                                        style={
                                          {
                                            '--share': Math.max(item.commits > 0 ? 0.06 : 0, item.share),
                                            '--c': item.color,
                                            '--row': rowIdx,
                                          } as CSSProperties
                                        }
                                      />
                                    </div>
                                    <div className="dd-leader-meta">
                                      <span className="dd-badge dd-badge-add mono">
                                        +{formatCompactCount(item.added)}
                                      </span>
                                      <span className="dd-badge dd-badge-del mono">
                                        −{formatCompactCount(item.removed)}
                                      </span>
                                      <span className="dd-leader-pct mono">{item.pct}% of commits</span>
                                    </div>
                                  </div>
                                </button>
                              </li>
                            );
                          })}
                        </ol>
                      ) : (
                        <div className="dd-inline-empty">
                          {rangeBundle
                            ? `No commits recorded in ${rangeBundle.label.toLowerCase()}.`
                            : analyticsLoading
                              ? 'Loading repositories…'
                              : 'No git repositories discovered yet.'}
                        </div>
                      )}
                    </article>
                  </section>

                  {/* Pending Approvals Strip (always routes through Review drawer so full command & risks are inspected) */}
                  {pendingCards.length > 0 && (
                    <section className="dd-block" aria-label="Pending approvals">
                      <div className="dd-block-head">
                        <h2 className="dd-block-title">Needs approval</h2>
                        <button
                          type="button"
                          className="dd-link-btn mono"
                          onClick={() => setSection('approvals')}
                        >
                          View all ({approvals.length})
                        </button>
                      </div>
                      <ul className="dd-row-list">
                        {pendingCards.slice(0, 4).map((card) => {
                          const selected = isTargetSelected({ kind: 'approval', approvalId: card.id });
                          return (
                            <li key={card.id} className="dd-row" data-selected={selected}>
                              <span className="dd-status-box tone-amber" aria-hidden="true">
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                                  <path d="M12 2L4 6v6c0 5 3.4 9.6 8 10 4.6-.4 8-5 8-10V6l-8-4z" />
                                  <line x1="12" y1="8" x2="12" y2="12" />
                                  <circle cx="12" cy="16" r="0.8" fill="currentColor" />
                                </svg>
                              </span>
                              <div className="dd-row-main">
                                <span className="dd-row-title">{card.summary}</span>
                                <span className="dd-row-meta mono">
                                  <span>{card.toolName}</span>
                                  <span>· {card.provider}</span>
                                  <span>· {formatRelativeAge(card.createdAt)}</span>
                                </span>
                              </div>
                              {card.risks.length > 0 && (
                                <span className="dd-risk-chip mono">
                                  {card.risks.length} {card.risks.length === 1 ? 'risk' : 'risks'}
                                </span>
                              )}
                              <span className="dd-pill tone-amber">Pending</span>
                              <button
                                type="button"
                                className="dd-btn dd-btn-primary"
                                onClick={(e) =>
                                  openDetails({ kind: 'approval', approvalId: card.id }, e.currentTarget)
                                }
                              >
                                Review
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    </section>
                  )}

                  {/* Active Agents Queue */}
                  <section className="dd-block" aria-label="Active agents">
                    <div className="dd-block-head">
                      <h2 className="dd-block-title">Active agents</h2>
                      <div className="dd-block-actions">
                        <button
                          type="button"
                          className="dd-link-btn mono"
                          onClick={() => onOpenLaunchAgent(undefined, 'resume')}
                        >
                          Resume CLI
                        </button>
                      </div>
                    </div>
                    {sessions.length > 0 ? (
                      <ul className="dd-row-list">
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
                          const modelLabel =
                            providerInfo?.models.find((m) => m.id === s.model)?.label ?? s.model;
                          const selected = isTargetSelected({ kind: 'session', sessionId: s.id });

                          return (
                            <li key={s.id} className="dd-row" data-selected={selected}>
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
                              />
                              <div className="dd-row-main">
                                <span className="dd-row-title">{title}</span>
                                <span className="dd-row-meta mono">
                                  <span>{s.projectName}{s.branch ? ` (${s.branch})` : ''}</span>
                                  <span>· {s.provider}</span>
                                  <span>· {shortModelLabel(modelLabel)}</span>
                                  <span>· {formatRelativeAge(s.updatedAt)}</span>
                                </span>
                              </div>
                              <span className={`dd-pill tone-${meta.tone}`}>
                                <span className={`ov-dot ${meta.tone}`} aria-hidden="true" />
                                {activeRun ? activeRun.label : meta.label}
                              </span>
                              <button
                                type="button"
                                className="dd-btn dd-btn-ghost"
                                onClick={(e) =>
                                  openDetails({ kind: 'session', sessionId: s.id }, e.currentTarget)
                                }
                              >
                                Details
                              </button>
                              <button
                                type="button"
                                className="dd-btn dd-btn-subtle"
                                onClick={() => onOpenAgentChat(s.id)}
                              >
                                Open
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    ) : (
                      <div className="dd-empty-card">
                        <span>No local agents running yet. Fold active sessions from this Mac or launch a fresh agent.</span>
                        <div className="dd-empty-actions">
                          {onOpenDeviceSync && (
                            <button
                              type="button"
                              className="dd-btn dd-btn-primary"
                              onClick={onOpenDeviceSync}
                            >
                              Scan & fold device
                            </button>
                          )}
                          <button
                            type="button"
                            className="dd-btn dd-btn-ghost"
                            onClick={() => onOpenLaunchAgent(undefined, 'new')}
                          >
                            + Launch agent
                          </button>
                        </div>
                      </div>
                    )}
                  </section>

                  {/* Recent Local Commits */}
                  {analytics && analytics.recentCommits.length > 0 && (
                    <section className="dd-block" aria-label="Recent local commits">
                      <div className="dd-block-head">
                        <h2 className="dd-block-title">Recent local commits</h2>
                        <button
                          type="button"
                          className="dd-link-btn mono"
                          onClick={() => setSection('repos')}
                        >
                          All repositories
                        </button>
                      </div>
                      <ul className="dd-row-list">
                        {analytics.recentCommits.slice(0, 5).map((c) => {
                          const selected = isTargetSelected({ kind: 'repo', repoPath: c.repoPath });
                          return (
                            <li key={`${c.repoPath}:${c.hash}`} className="dd-row" data-selected={selected}>
                              <span className="dd-commit-pill mono">{c.hash}</span>
                              <div className="dd-row-main">
                                <span className="dd-row-title">{c.subject}</span>
                                <span className="dd-row-meta mono">
                                  <span>{c.repoName}</span>
                                  <span>· {c.author}</span>
                                  <span>· {formatRelativeAge(c.timestamp)}</span>
                                </span>
                              </div>
                              <DitherDiffBlocks additions={c.additions} deletions={c.deletions} />
                              <button
                                type="button"
                                className="dd-btn dd-btn-ghost"
                                onClick={(e) =>
                                  openDetails({ kind: 'repo', repoPath: c.repoPath }, e.currentTarget)
                                }
                              >
                                Details
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    </section>
                  )}

                  {/* Compact Quick-Launch Workflow Starters */}
                  <section className="dd-block" aria-label="Quick launch workflows">
                    <div className="dd-block-head">
                      <h2 className="dd-block-title">Quick launch</h2>
                      <span className="dd-card-meta mono">
                        {quickLaunchTarget?.name ?? 'Local workspace'}
                      </span>
                    </div>
                    <div className="dd-preset-strip">
                      {WORKFLOW_PRESETS.map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          className="dd-preset-pill"
                          onClick={() => void launchPreset(t.id)}
                        >
                          <span className="dd-preset-name">{t.name}</span>
                          <span className="dd-preset-perm mono">{t.permissionMode}</span>
                        </button>
                      ))}
                    </div>
                  </section>
                </>
              )}

              {section === 'repos' && (
                <>
                  <div className="dd-page-head">
                    <div className="dd-page-head-text">
                      <span className="dd-page-eyebrow mono">Local git inventory</span>
                      <p className="dd-page-sub">
                        {filteredRepos.length} of {resolvedRepos.length} repositories · 14-day local commit telemetry
                      </p>
                    </div>
                    {isDesktop && (
                      <button
                        type="button"
                        className="dd-btn dd-btn-primary"
                        onClick={() => void controller.pickProjectFolder()}
                      >
                        + Add folder
                      </button>
                    )}
                  </div>

                  <div className="dd-toolbar">
                    <label className="dd-search">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <circle cx="11" cy="11" r="7" />
                        <line x1="21" y1="21" x2="16.65" y2="16.65" />
                      </svg>
                      <input
                        type="search"
                        value={repoQuery}
                        onChange={(e) => setRepoQuery(e.target.value)}
                        placeholder="Filter repositories, branches, or languages…"
                        aria-label="Filter repositories"
                      />
                    </label>
                    <DitherSegmented
                      label="Sort repositories"
                      options={REPO_SORT_OPTIONS}
                      value={repoSort}
                      onChange={setRepoSort}
                    />
                  </div>

                  {filteredRepos.length > 0 ? (
                    <div className="dd-repo-grid">
                      {filteredRepos.map((repo) => {
                        const starred = starredRepos.has(normalizePathKey(repo.path));
                        const selected = isTargetSelected({ kind: 'repo', repoPath: repo.path });
                        return (
                          <article
                            key={repo.path}
                            className="dd-card dd-repo-card"
                            data-selected={selected}
                          >
                            <div className="dd-repo-head">
                              <svg className="dd-repo-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <line x1="6" y1="3" x2="6" y2="15" />
                                <circle cx="18" cy="6" r="3" />
                                <circle cx="6" cy="18" r="3" />
                                <path d="M18 9a9 9 0 0 1-9 9" />
                              </svg>
                              <h3 className="dd-repo-name" title={repo.path}>
                                {repo.name}
                              </h3>
                              <span className="dd-tag mono">{repo.branch}</span>
                              {repo.dirtyCount !== null && repo.dirtyCount > 0 && (
                                <span className="dd-tag is-dirty mono">{repo.dirtyCount} dirty</span>
                              )}
                              <button
                                type="button"
                                className="dd-star-btn"
                                aria-label={starred ? `Unpin ${repo.name}` : `Pin ${repo.name}`}
                                aria-pressed={starred}
                                onClick={() => toggleStarRepo(repo.path)}
                              >
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                  <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                                </svg>
                              </button>
                            </div>

                            <p className="dd-repo-desc">
                              {repo.lastCommitSubject || repo.path}
                            </p>

                            <DitherMiniBars activity={repo.dailyActivity} />

                            <div className="dd-repo-foot">
                              <span className="dd-repo-lang">
                                <i style={{ background: repo.languageColor }} aria-hidden="true" />
                                {repo.language}
                              </span>
                              <span className="dd-repo-stat mono">
                                {repo.commitsWeek} / 7d
                              </span>
                              {(repo.additionsWeek > 0 || repo.deletionsWeek > 0) && (
                                <span className="dd-repo-stat mono">
                                  <span className="diff-add">+{formatCompactCount(repo.additionsWeek)}</span>
                                  <span className="diff-del">−{formatCompactCount(repo.deletionsWeek)}</span>
                                </span>
                              )}
                              {repo.activeAgents > 0 && (
                                <span className="dd-pill tone-teal">
                                  {repo.activeAgents} {repo.activeAgents === 1 ? 'agent' : 'agents'}
                                </span>
                              )}
                              <div className="dd-repo-actions">
                                <button
                                  type="button"
                                  className="dd-btn dd-btn-ghost"
                                  onClick={(e) =>
                                    openDetails({ kind: 'repo', repoPath: repo.path }, e.currentTarget)
                                  }
                                >
                                  Details
                                </button>
                                <button
                                  type="button"
                                  className="dd-btn dd-btn-subtle"
                                  onClick={() => onOpenLaunchAgent(repo.path, 'new')}
                                >
                                  + Agent
                                </button>
                              </div>
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="dd-empty-card">
                      <span>No repositories match "{repoQuery}".</span>
                      <button
                        type="button"
                        className="dd-btn dd-btn-ghost"
                        onClick={() => setRepoQuery('')}
                      >
                        Clear filter
                      </button>
                    </div>
                  )}
                </>
              )}

              {section === 'approvals' && (
                <>
                  <div className="dd-page-head">
                    <div className="dd-page-head-text">
                      <span className="dd-page-eyebrow mono">Mid-turn tool approval gate</span>
                      <p className="dd-page-sub">
                        {pendingCards.length > 0
                          ? `${pendingCards.length} waiting on your review · ${approvals.length} total recorded`
                          : 'All approvals clear. Supervised shell commands and file edits appear here.'}
                      </p>
                    </div>
                  </div>

                  <div className="dd-toolbar">
                    <DitherSegmented
                      label="Filter approvals"
                      options={approvalFilterOptions}
                      value={approvalFilter}
                      onChange={setApprovalFilter}
                    />
                  </div>

                  {filteredApprovals.length > 0 ? (
                    <ul className="dd-row-list">
                      {filteredApprovals.map((card) => {
                        const tone = approvalTone(card.status);
                        const owner = sessions.find((s) => s.id === card.sessionId);
                        const ownerBg = owner ? getHalftoneByIndex(owner.backgroundIndex) : undefined;
                        const ownerName = owner && ownerBg ? sessionDisplayTitle(owner, ownerBg) : card.provider;
                        const selected = isTargetSelected({ kind: 'approval', approvalId: card.id });

                        return (
                          <li key={card.id} className="dd-row" data-selected={selected}>
                            <span className={`dd-status-box tone-${tone}`} aria-hidden="true">
                              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M12 2L4 6v6c0 5 3.4 9.6 8 10 4.6-.4 8-5 8-10V6l-8-4z" />
                              </svg>
                            </span>
                            <div className="dd-row-main">
                              <span className="dd-row-title">{card.summary}</span>
                              <span className="dd-row-meta mono">
                                <span>{card.toolName}</span>
                                <span>· {ownerName}</span>
                                <span>· {card.actionSha256.slice(0, 8)}</span>
                                <span>· {formatRelativeAge(card.createdAt)}</span>
                              </span>
                            </div>
                            {card.risks.length > 0 && (
                              <span className="dd-risk-chip mono">
                                {card.risks.length} {card.risks.length === 1 ? 'risk' : 'risks'}
                              </span>
                            )}
                            <span className={`dd-pill tone-${tone}`}>{approvalLabel(card.status)}</span>
                            <button
                              type="button"
                              className={card.status === 'pending' ? 'dd-btn dd-btn-primary' : 'dd-btn dd-btn-ghost'}
                              onClick={(e) =>
                                openDetails({ kind: 'approval', approvalId: card.id }, e.currentTarget)
                              }
                            >
                              {card.status === 'pending' ? 'Review' : 'Details'}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <div className="dd-empty-card">
                      <span>
                        {approvalFilter === 'all'
                          ? 'No approval requests recorded yet. Launch an agent with "Ask every tool" to intercept tool calls here.'
                          : `No ${approvalFilter} approvals.`}
                      </span>
                    </div>
                  )}
                </>
              )}

              {section === 'trail' && <AuditTrailView integrated />}
            </div>
          </div>
        </div>

        {/* Responsive scrim when Details drawer slides over on narrow containers */}
        <button
          type="button"
          className="dd-scrim"
          aria-label="Close details panel"
          tabIndex={detailOpen ? 0 : -1}
          onClick={closeDetails}
        />

        <OverviewDetailsDrawer
          open={detailOpen}
          target={detailTarget}
          analytics={analytics}
          onClose={closeDetails}
          onSelectTarget={(next) => setDetailTarget(next)}
          onOpenAgentChat={onOpenAgentChat}
          onOpenLaunchAgent={onOpenLaunchAgent}
        />
      </div>
    </section>
  );
}
