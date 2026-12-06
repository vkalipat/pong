// Auto-detects running agent CLIs, recent CLI sessions, active repositories, and local dev servers
// on this Mac and folds selected items cleanly into Pong without disturbing external processes.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePong } from '../../lib/pongController';
import { triggerHaptic } from '../../lib/haptics';
import type {
  DeviceFoldResult,
  DeviceFoldSessionInput,
  DeviceScanPayload,
  DeviceScanSession,
  RunningDeviceAgent,
} from '../../types/pong';
import { formatRelativeAge } from '../widgets';
import { PongLogo } from '../PongLogo';
import { ModalFrame } from './SettingsModal';
import '../../styles/overview-dither.css';

function runningKey(a: RunningDeviceAgent): string {
  return a.cliSessionId ? `cli:${a.provider}:${a.cliSessionId}` : `live:${a.provider}:${a.pid}`;
}

function sessionKey(s: DeviceScanSession): string {
  return `cli:${s.provider}:${s.cliSessionId}`;
}

function computeVisibleSlices(scan: DeviceScanPayload, compact: boolean) {
  const seenRunKeys = new Set<string>();
  const uniqueRunning: RunningDeviceAgent[] = [];
  for (const a of scan.runningAgents) {
    const k = runningKey(a);
    if (seenRunKeys.has(k)) continue;
    seenRunKeys.add(k);
    uniqueRunning.push(a);
  }
  const extraRecentAll = scan.recentSessions.filter((s) => !seenRunKeys.has(sessionKey(s)));
  // Place unfolded items first so hidden folded threads never block newly available sessions
  const visibleRecent = [...extraRecentAll]
    .sort((a, b) => Number(a.alreadyFolded) - Number(b.alreadyFolded))
    .slice(0, compact ? 6 : 12);
  const visibleRepos = [...scan.repositories]
    .sort((a, b) => Number(a.alreadyFolded) - Number(b.alreadyFolded))
    .slice(0, compact ? 10 : 18);
  return { uniqueRunning, visibleRecent, visibleRepos };
}

export interface DeviceSyncPanelProps {
  readonly compact?: boolean;
  readonly primaryActionLabel?: string;
  readonly onFolded?: (result: DeviceFoldResult, foldedRepoPaths: readonly string[]) => void;
  readonly onScanLoaded?: (scan: DeviceScanPayload) => void;
}

export function DeviceSyncPanel({
  compact = false,
  primaryActionLabel,
  onFolded,
  onScanLoaded,
}: DeviceSyncPanelProps) {
  const { controller } = usePong();
  const [scan, setScan] = useState<DeviceScanPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [folding, setFolding] = useState(false);
  const [foldBanner, setFoldBanner] = useState<string | null>(null);

  const [selectedRepos, setSelectedRepos] = useState<ReadonlySet<string>>(new Set());
  const [selectedSessions, setSelectedSessions] = useState<ReadonlySet<string>>(new Set());
  const seqRef = useRef(0);

  const runScan = useCallback(async () => {
    const seq = ++seqRef.current;
    setLoading(true);
    setError(null);
    try {
      const data = await controller.scanDevice();
      if (seq !== seqRef.current) return;
      if (!data) {
        setError('Local daemon is offline.');
        return;
      }
      setScan(data);
      onScanLoaded?.(data);

      // Select defaults ONLY from the visible lists so nothing hidden is ever silently folded
      const { uniqueRunning: visRun, visibleRecent: visRec, visibleRepos: visRep } = computeVisibleSlices(data, compact);
      const nextRepos = new Set<string>();
      for (const r of visRep) {
        if (r.alreadyFolded) continue;
        if (r.source !== 'local-scan' || nextRepos.size < 4) {
          if (nextRepos.size < 8) nextRepos.add(r.path);
        }
      }
      const nextSess = new Set<string>();
      for (const a of visRun) {
        if (!a.alreadyFolded) nextSess.add(runningKey(a));
      }
      let addedRecent = 0;
      for (const s of visRec) {
        if (s.alreadyFolded) continue;
        const k = sessionKey(s);
        if (nextSess.has(k)) continue;
        if (s.isLive || addedRecent < 4) {
          nextSess.add(k);
          if (!s.isLive) addedRecent += 1;
        }
      }
      setSelectedRepos(nextRepos);
      setSelectedSessions(nextSess);
    } catch (err) {
      if (seq === seqRef.current) {
        setError(err instanceof Error ? err.message : 'Device scan failed.');
      }
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, [controller, onScanLoaded, compact]);

  useEffect(() => {
    void runScan();
  }, [runScan]);

  const { uniqueRunning, visibleRecent: additionalRecent, visibleRepos } = useMemo(() => {
    if (!scan) return { uniqueRunning: [], visibleRecent: [], visibleRepos: [] };
    return computeVisibleSlices(scan, compact);
  }, [scan, compact]);

  const toggleRepo = (p: string) => {
    triggerHaptic('alignment');
    setSelectedRepos((prev) => {
      const next = new Set(prev);
      if (next.has(p)) next.delete(p);
      else next.add(p);
      return next;
    });
  };

  const toggleSession = (k: string) => {
    triggerHaptic('alignment');
    setSelectedSessions((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
  };

  const selectAllAvailable = () => {
    if (!scan) return;
    triggerHaptic('alignment');
    setSelectedRepos(new Set(visibleRepos.filter((r) => !r.alreadyFolded).map((r) => r.path)));
    const allS = new Set<string>();
    for (const a of uniqueRunning) if (!a.alreadyFolded) allS.add(runningKey(a));
    for (const s of additionalRecent) if (!s.alreadyFolded) allS.add(sessionKey(s));
    setSelectedSessions(allS);
  };

  const clearSelection = () => {
    triggerHaptic('alignment');
    setSelectedRepos(new Set());
    setSelectedSessions(new Set());
  };

  const totalSelected = selectedRepos.size + selectedSessions.size;

  const handleFold = async () => {
    if (!scan || folding || totalSelected === 0) return;
    setFolding(true);
    setError(null);
    setFoldBanner(null);
    triggerHaptic('levelChange');
    try {
      const sessionsToFold: DeviceFoldSessionInput[] = [];
      for (const a of uniqueRunning) {
        if (!a.alreadyFolded && selectedSessions.has(runningKey(a))) {
          sessionsToFold.push({
            provider: a.provider,
            cwd: a.cwd,
            repoRoot: a.repoRoot,
            cliSessionId: a.cliSessionId,
            livePid: a.pid,
            title: a.title,
            preview: a.preview,
          });
        }
      }
      for (const s of additionalRecent) {
        if (!s.alreadyFolded && selectedSessions.has(sessionKey(s))) {
          sessionsToFold.push({
            provider: s.provider,
            cwd: s.cwd,
            repoRoot: s.repoRoot,
            cliSessionId: s.cliSessionId,
            livePid: s.livePid,
            title: s.title,
            preview: s.preview,
          });
        }
      }

      const repoPaths = [...selectedRepos].filter((p) => visibleRepos.some((r) => r.path === p && !r.alreadyFolded));
      const res = await controller.foldDevice({ repoPaths, sessions: sessionsToFold });
      if (!res) {
        setError('Could not fold items while daemon is offline.');
        return;
      }
      // Notify parent immediately before rescanning so onboarding pinnedPaths stays synchronized
      onFolded?.(res, res.foldedProjectPaths ?? repoPaths);
      setFoldBanner(
        `Folded ${res.foldedRepos} ${res.foldedRepos === 1 ? 'repository' : 'repositories'} and ${res.foldedSessions} ${res.foldedSessions === 1 ? 'session' : 'sessions'} into Pong.`,
      );
      await runScan();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fold device sessions.');
    } finally {
      setFolding(false);
    }
  };

  return (
    <div className="ds-panel">
      <div className="ds-top">
        <div className="ds-summary-strip mono" aria-live="polite">
          {loading ? (
            <span className="ds-scan-pill">
              <span className="ov-dot teal" aria-hidden="true" />
              Scanning running agents, sessions, repos &amp; local ports…
            </span>
          ) : scan ? (
            <>
              <span className="ds-stat-chip">
                <strong>{uniqueRunning.length}</strong> live agents
              </span>
              <span className="ds-stat-chip">
                <strong>{scan.recentSessions.length}</strong> CLI threads
              </span>
              <span className="ds-stat-chip">
                <strong>{scan.repositories.length}</strong> repos
              </span>
              <span className="ds-stat-chip">
                <strong>{scan.devServers.length}</strong> servers
              </span>
            </>
          ) : null}
        </div>

        <div className="ds-top-actions">
          <button type="button" className="dd-link-btn mono" onClick={selectAllAvailable} disabled={loading || !scan}>
            Select all
          </button>
          <button type="button" className="dd-link-btn mono" onClick={clearSelection} disabled={loading || totalSelected === 0}>
            Clear
          </button>
          <button
            type="button"
            className="compact-btn"
            disabled={loading}
            onClick={() => {
              triggerHaptic('alignment');
              void runScan();
            }}
          >
            {loading ? 'Scanning…' : 'Rescan'}
          </button>
        </div>
      </div>

      {error && (
        <div className="set-note err" role="alert">
          {error}
        </div>
      )}
      {foldBanner && (
        <div className="ds-success-banner" role="status">
          <span className="ov-dot green" aria-hidden="true" />
          <span>{foldBanner}</span>
        </div>
      )}

      {!loading && scan && (
        <div className={`ds-sections${compact ? ' is-compact' : ''}`}>
          {/* 1. Live running CLI processes */}
          <section className="ds-section">
            <div className="ds-sec-head">
              <span className="ds-sec-title">Running on this device</span>
              <span className="ds-sec-meta mono">Read-only detection · never interrupts live shells</span>
            </div>
            {uniqueRunning.length > 0 ? (
              <ul className="ds-list">
                {uniqueRunning.map((a) => {
                  const k = runningKey(a);
                  const checked = a.alreadyFolded || selectedSessions.has(k);
                  return (
                    <li key={k}>
                      <button
                        type="button"
                        className={`ds-item${checked ? ' is-selected' : ''}${a.alreadyFolded ? ' is-folded' : ''}`}
                        aria-pressed={checked}
                        disabled={a.alreadyFolded}
                        onClick={() => toggleSession(k)}
                      >
                        <span className="ds-check mono" aria-hidden="true">
                          {a.alreadyFolded ? '✓' : checked ? '✓' : '+'}
                        </span>
                        <span className="ov-dot teal" aria-hidden="true" />
                        <div className="ds-item-main">
                          <span className="ds-item-title">{a.title}</span>
                          <span className="ds-item-sub mono">
                            {a.projectName}
                            {a.branch ? ` (${a.branch})` : ''} · {a.provider} · PID {a.pid}
                          </span>
                        </div>
                        <span className={`ds-badge mono${a.alreadyFolded ? ' is-done' : ''}`}>
                          {a.alreadyFolded ? 'In Pong' : 'Live'}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="ds-empty mono">No external claude, codex, or agy CLI processes currently running.</p>
            )}
          </section>

          {/* 2. Recent CLI threads */}
          {additionalRecent.length > 0 && (
            <section className="ds-section">
              <div className="ds-sec-head">
                <span className="ds-sec-title">Recent CLI sessions</span>
                <span className="ds-sec-meta mono">~/.claude &amp; ~/.codex threads</span>
              </div>
              <ul className="ds-list">
                {additionalRecent.map((s) => {
                  const k = sessionKey(s);
                  const checked = s.alreadyFolded || selectedSessions.has(k);
                  return (
                    <li key={k}>
                      <button
                        type="button"
                        className={`ds-item${checked ? ' is-selected' : ''}${s.alreadyFolded ? ' is-folded' : ''}`}
                        aria-pressed={checked}
                        disabled={s.alreadyFolded}
                        onClick={() => toggleSession(k)}
                      >
                        <span className="ds-check mono" aria-hidden="true">
                          {s.alreadyFolded ? '✓' : checked ? '✓' : '+'}
                        </span>
                        <div className="ds-item-main">
                          <span className="ds-item-title">{s.title}</span>
                          <span className="ds-item-sub mono">
                            {s.projectName}
                            {s.branch ? ` (${s.branch})` : ''} · {s.provider} · {formatRelativeAge(s.updatedAt)}
                          </span>
                        </div>
                        <span className={`ds-badge mono${s.alreadyFolded ? ' is-done' : ''}`}>
                          {s.alreadyFolded ? 'In Pong' : s.provider}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {/* 3. Discovered & active repositories */}
          <section className="ds-section">
            <div className="ds-sec-head">
              <span className="ds-sec-title">Repositories</span>
              <span className="ds-sec-meta mono">Active checkouts &amp; local dev roots</span>
            </div>
            {visibleRepos.length > 0 ? (
              <div className="ds-repo-chips">
                {visibleRepos.map((r) => {
                  const checked = r.alreadyFolded || selectedRepos.has(r.path);
                  return (
                    <button
                      key={r.path}
                      type="button"
                      className={`ds-repo-tile${checked ? ' is-selected' : ''}${r.alreadyFolded ? ' is-folded' : ''}`}
                      aria-pressed={checked}
                      disabled={r.alreadyFolded}
                      onClick={() => toggleRepo(r.path)}
                    >
                      <div className="ds-repo-tile-top">
                        <span className="ds-repo-tile-name">{r.name}</span>
                        <span className="mono">{r.alreadyFolded ? '✓' : checked ? '✓' : '+'}</span>
                      </div>
                      <div className="ds-repo-tile-sub mono">
                        <span>{r.branch || 'local'}</span>
                        {r.liveAgentsCount > 0 && <span className="ds-live-tag">{r.liveAgentsCount} live</span>}
                        {r.livePorts.length > 0 && <span className="ds-port-tag">:{r.livePorts[0]}</span>}
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="ds-empty mono">No local repositories detected yet.</p>
            )}
          </section>

          {/* 4. Local listening dev servers */}
          {scan.devServers.length > 0 && (
            <section className="ds-section">
              <div className="ds-sec-head">
                <span className="ds-sec-title">Local dev servers</span>
                <span className="ds-sec-meta mono">Available inside ⌘T Preview</span>
              </div>
              <div className="ds-server-row">
                {scan.devServers.slice(0, 8).map((srv) => (
                  <span key={`${srv.pid}:${srv.port}`} className="ds-server-pill mono">
                    <span className="ov-dot green" aria-hidden="true" />
                    <span>{srv.command}</span>
                    <strong>:{srv.port}</strong>
                    {srv.projectName && <span className="ds-server-proj">· {srv.projectName}</span>}
                  </span>
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      <div className="ds-action-bar">
        <span className="ds-action-hint mono">
          {totalSelected > 0
            ? `${selectedRepos.size} ${selectedRepos.size === 1 ? 'repo' : 'repos'} · ${selectedSessions.size} ${selectedSessions.size === 1 ? 'session' : 'sessions'} selected`
            : 'Everything detected is already in Pong or unselected'}
        </span>
        <button
          type="button"
          className="btn-primary"
          disabled={loading || folding || totalSelected === 0}
          onClick={() => void handleFold()}
        >
          {folding
            ? 'Folding…'
            : primaryActionLabel || `Fold ${totalSelected > 0 ? totalSelected : ''} into Pong`.replace(/\s+/g, ' ')}
        </button>
      </div>
    </div>
  );
}

export interface DeviceSyncModalProps {
  readonly onClose: () => void;
  readonly onFolded?: (result: DeviceFoldResult) => void;
}

export function DeviceSyncModal({ onClose, onFolded }: DeviceSyncModalProps) {
  return (
    <ModalFrame
      title="Sync this device"
      subtitle="Auto-detect running agents, recent CLI sessions, repositories, and local servers"
      icon={<PongLogo size={24} active />}
      wide
      onClose={onClose}
    >
      <DeviceSyncPanel
        onFolded={(res) => {
          onFolded?.(res);
        }}
      />
    </ModalFrame>
  );
}
