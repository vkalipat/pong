// Personalized 4-step first-run onboarding wizard:
// 1. Local CLI Engines & Defaults  2. Local Projects  3. Discovered MCP Servers  4. Launch / Resume
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Liquid } from 'liquid-gooey';
import { usePong } from '../../lib/pongController';
import { permissionModesForProvider } from '../../lib/pongCatalog';
import type { McpProbeResult, PermissionMode, ProviderId } from '../../types/pong';
import { PongLogo } from '../PongLogo';
import { PixelSelect } from '../widgets/PixelGridPopover';
import { DeviceSyncPanel } from './DeviceSyncModal';
import { ModalFrame } from './SettingsModal';
import '../../styles/extensions.css';

type StepId = 'scan' | 'engines' | 'projects' | 'mcp' | 'launch';

const STEPS: readonly { readonly id: StepId; readonly label: string }[] = [
  { id: 'scan', label: '1. Live Scan' },
  { id: 'engines', label: '2. Engines' },
  { id: 'projects', label: '3. Projects' },
  { id: 'mcp', label: '4. MCP' },
  { id: 'launch', label: '5. Start' },
];

export interface OnboardingModalProps {
  readonly onClose: () => void;
  readonly onLaunched?: (sessionId: string) => void;
}

export function OnboardingModal({ onClose, onLaunched }: OnboardingModalProps) {
  const { controller, vm } = usePong();
  const { profile, projects } = vm.state;
  const { providers, discoveredProjects, resumableSessions, homeDir } = vm.discovery;

  const uid = useId();
  const [step, setStep] = useState<StepId>('scan');
  const [userName, setUserName] = useState(profile.userName || '');
  const [defaultProvider, setDefaultProvider] = useState<ProviderId>(
    providers.find((p) => p.id === profile.defaultProvider && p.available)?.id ??
      providers.find((p) => p.available)?.id ??
      'claude',
  );
  const provInfo = providers.find((p) => p.id === defaultProvider);
  const initialDefaultModel =
    profile.defaultModel && provInfo?.models.some((m) => m.id === profile.defaultModel)
      ? profile.defaultModel
      : (provInfo?.models[0]?.id || profile.defaultModel);
  const [defaultModel, setDefaultModel] = useState(initialDefaultModel);
  const [defaultPermissionMode, setDefaultPermissionMode] = useState<PermissionMode>(
    defaultProvider === 'agy' && profile.defaultPermissionMode === 'ask' ? 'acceptEdits' : profile.defaultPermissionMode,
  );

  const [pinnedPaths, setPinnedPaths] = useState<string[]>(() => {
    if (projects.length > 0) return projects.map((p) => p.path);
    return discoveredProjects.slice(0, 3).map((p) => p.path);
  });
  const [manualPath, setManualPath] = useState('');
  const [projectErr, setProjectErr] = useState<string | null>(null);

  const [mcpProbes, setMcpProbes] = useState<Record<string, McpProbeResult | 'testing'>>({});
  const [startMode, setStartMode] = useState<'fresh' | 'resume' | 'empty'>('fresh');
  const [selectedResumeId, setSelectedResumeId] = useState<string>(resumableSessions[0]?.cliSessionId ?? '');
  const [resumableLoading, setResumableLoading] = useState(false);
  const [isolateWorktree, setIsolateWorktree] = useState(false);
  const [saving, setSaving] = useState(false);
  const [finishErr, setFinishErr] = useState<string | null>(null);

  // Opt-in fetch of resumable CLI sessions only when the user reaches Step 4
  useEffect(() => {
    if (step !== 'launch') return;
    if (resumableSessions.length > 0) {
      if (!selectedResumeId && resumableSessions[0]) setSelectedResumeId(resumableSessions[0].cliSessionId);
      return;
    }
    setResumableLoading(true);
    void controller
      .loadResumableCliSessions()
      .then((list) => {
        if (list[0]) setSelectedResumeId((prev) => prev || list[0]!.cliSessionId);
      })
      .catch(() => {})
      .finally(() => setResumableLoading(false));
  }, [step, controller, resumableSessions, selectedResumeId]);

  const stepIdx = STEPS.findIndex((s) => s.id === step);
  const stepWrapRef = useRef<HTMLDivElement>(null);
  const [pill, setPill] = useState<{ left: number; top: number; width: number; height: number }>({
    left: 0,
    top: 0,
    width: 0,
    height: 0,
  });

  useEffect(() => {
    const wrap = stepWrapRef.current;
    const measure = () => {
      const el = wrap?.querySelector<HTMLElement>(`[data-ob-step="${step}"]`);
      if (!wrap || !el) return;
      setPill({ left: el.offsetLeft, top: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight });
    };
    measure();
    const ro = wrap ? new ResizeObserver(measure) : null;
    if (wrap) ro?.observe(wrap);
    return () => ro?.disconnect();
  }, [step]);

  const onStepKeyDown = (idx: number) => (e: KeyboardEvent<HTMLButtonElement>) => {
    const last = STEPS.length - 1;
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight') nextIdx = idx === last ? 0 : idx + 1;
    else if (e.key === 'ArrowLeft') nextIdx = idx === 0 ? last : idx - 1;
    if (nextIdx === null) return;
    e.preventDefault();
    setStep(STEPS[nextIdx]!.id);
  };

  const toggleProjectPin = (dirPath: string) => {
    setPinnedPaths((prev) => (prev.includes(dirPath) ? prev.filter((p) => p !== dirPath) : [...prev, dirPath]));
  };

  const addCustomFolder = async () => {
    const clean = manualPath.trim();
    if (!clean) return;
    setProjectErr(null);
    try {
      const added = await controller.addProject(clean);
      if (added) {
        setPinnedPaths((prev) => (prev.includes(added.path) ? prev : [added.path, ...prev]));
        setManualPath('');
      }
    } catch (err) {
      setProjectErr(err instanceof Error ? err.message : 'Folder not found.');
    }
  };

  const browseFolder = async () => {
    setProjectErr(null);
    try {
      const added = await controller.pickProjectFolder();
      if (added) {
        setPinnedPaths((prev) => (prev.includes(added.path) ? prev : [added.path, ...prev]));
      }
    } catch (err) {
      setProjectErr(err instanceof Error ? err.message : 'Folder picker unavailable.');
    }
  };

  const probeMcp = async (id: string) => {
    const srv = vm.allMcpServers.find((m) => m.id === id);
    if (!srv) return;
    setMcpProbes((prev) => ({ ...prev, [id]: 'testing' }));
    try {
      const res = await controller.testMcp(srv);
      setMcpProbes((prev) => ({ ...prev, [id]: res }));
    } catch (err) {
      setMcpProbes((prev) => ({
        ...prev,
        [id]: { status: 'err', label: 'Failed', detail: err instanceof Error ? err.message : 'Probe failed.' },
      }));
    }
  };

  const dismissWithoutChanges = async () => {
    setSaving(true);
    setFinishErr(null);
    try {
      if (!profile.onboardingCompleted) {
        await controller.updateProfile({ onboardingCompleted: true });
      }
      onClose();
    } catch (err) {
      setFinishErr(err instanceof Error ? err.message : 'Could not save setup state.');
    } finally {
      setSaving(false);
    }
  };

  const primaryProjectPath = pinnedPaths[0] || '';
  const primaryProjectInfo = useMemo(
    () => [...projects, ...discoveredProjects].find((p) => p.path === primaryProjectPath),
    [projects, discoveredProjects, primaryProjectPath],
  );
  const primaryCanWorktree = Boolean(primaryProjectInfo?.isGitRepo);

  const finishSetup = async () => {
    setSaving(true);
    setFinishErr(null);
    try {
      const permMode = defaultProvider === 'agy' && defaultPermissionMode === 'ask' ? 'acceptEdits' : defaultPermissionMode;

      // Validate before mutating onboarding completion
      if (startMode === 'fresh') {
        if (!provInfo?.available) {
          throw new Error(`${provInfo?.label || defaultProvider} CLI is not installed on PATH. Pick an available engine or choose "Open clean workspace".`);
        }
        if (!primaryProjectPath && !homeDir) {
          throw new Error('Select at least one project folder or choose "Open clean workspace".');
        }
      }
      if (startMode === 'resume' && !selectedResumeId) {
        throw new Error('Select a local CLI session to resume, or switch to another start mode.');
      }

      // Sync pinned projects (add new pins and remove un-pinned projects)
      const desiredSet = new Set(pinnedPaths);
      for (const existing of projects) {
        if (!desiredSet.has(existing.path)) {
          await controller.removeProject(existing.id);
        }
      }
      for (const p of pinnedPaths) {
        await controller.addProject(p);
      }

      if (startMode === 'resume' && selectedResumeId) {
        const match = resumableSessions.find((s) => s.cliSessionId === selectedResumeId);
        if (!match) throw new Error('Selected CLI session is no longer available.');
        const imported = await controller.importCliSession(match);
        if (imported) onLaunched?.(imported.id);
      } else if (startMode === 'fresh') {
        const targetCwd = primaryProjectPath || homeDir;
        const created = await controller.createSession({
          cwd: targetCwd,
          provider: defaultProvider,
          model: defaultModel,
          permissionMode: permMode,
          isolateWorktree: Boolean(isolateWorktree && primaryCanWorktree),
        });
        if (created) onLaunched?.(created.id);
      }

      await controller.updateProfile({
        userName: userName.trim() || profile.userName,
        defaultProvider,
        defaultModel,
        defaultPermissionMode: permMode,
        onboardingCompleted: true,
      });
      onClose();
    } catch (err) {
      setFinishErr(err instanceof Error ? err.message : 'Failed to finish setup.');
    } finally {
      setSaving(false);
    }
  };

  const projectChoices = useMemo(() => {
    const map = new Map<string, { path: string; name: string; branch?: string }>();
    for (const p of [...projects, ...discoveredProjects]) {
      if (!map.has(p.path)) map.set(p.path, p);
    }
    return [...map.values()].slice(0, 12);
  }, [projects, discoveredProjects]);

  const isMacDesktop = Boolean(typeof window !== 'undefined' && window.pongDesktop?.isDesktop);

  return (
    <ModalFrame
      title="Pong"
      subtitle="Personalize your local agent workspace"
      icon={<PongLogo size={26} active />}
      wide
      onClose={() => void dismissWithoutChanges()}
      headerActions={
        <button className="compact-btn" type="button" disabled={saving} onClick={() => void dismissWithoutChanges()}>
          Skip
        </button>
      }
    >
      <div className="ob-shell">
        <Liquid
          ref={stepWrapRef}
          className="hl-goo-tabs ov-tabs ob-steps"
          blur={4}
          contrast={20}
          fill="#ffffff"
          shadow="inset 0 1px 0 rgba(255, 255, 255, 0.35)"
          role="tablist"
          aria-label="Setup steps"
        >
          {pill.width > 0 && (
            <Liquid.Item effect="move" move={{ springiness: 0.64, wobble: 0.3, stretch: 0.24, trail: 0.28 }}>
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
          {STEPS.map((s, idx) => (
            <button
              key={s.id}
              id={`${uid}-step-${s.id}`}
              type="button"
              role="tab"
              data-ob-step={s.id}
              tabIndex={step === s.id ? 0 : -1}
              aria-selected={step === s.id}
              className={`hl-goo-tab ob-step-btn${step === s.id ? ' active' : ''}`}
              onClick={() => setStep(s.id)}
              onKeyDown={onStepKeyDown(idx)}
            >
              {s.label}
            </button>
          ))}
        </Liquid>

        <div className="ob-body">
          {step === 'scan' && (
            <div className="set-pane">
              <DeviceSyncPanel
                compact
                primaryActionLabel="Fold selected into Pong"
                onFolded={(res, foldedRepoPaths) => {
                  if (foldedRepoPaths.length > 0) {
                    setPinnedPaths((prev) => [...new Set([...foldedRepoPaths, ...prev])]);
                  }
                  if (res.foldedSessions > 0) {
                    setStartMode('empty');
                  }
                }}
              />
            </div>
          )}

          {step === 'engines' && (
            <div className="set-pane">
              <div className="set-group">
                {providers.map((p) => (
                  <div key={p.id} className="set-row">
                    <div>
                      <div className="set-row-label">{p.label}</div>
                      <div className="card-meta mono">{p.available ? p.version || p.binaryPath : 'Not detected on PATH'}</div>
                    </div>
                    <span className={`set-status-dot ${p.available ? 'ok' : 'warn'}`}>
                      {p.available ? 'Detected' : 'Missing'}
                    </span>
                  </div>
                ))}
              </div>

              <div className="set-group">
                <label className="set-row">
                  <span className="set-row-label">Your name</span>
                  <input className="set-input" value={userName} onChange={(e) => setUserName(e.target.value)} />
                </label>
                <div className="set-row">
                  <span className="set-row-label">Default engine</span>
                  <div className="set-select-wrap">
                    <PixelSelect
                      label="Default engine"
                      className="set-input"
                      value={defaultProvider}
                      options={providers.map((p) => ({
                        value: p.id,
                        label: p.available ? p.label : `${p.label} (missing)`,
                      }))}
                      onChange={(next) => {
                        setDefaultProvider(next);
                        const info = providers.find((x) => x.id === next);
                        if (info?.models[0]) setDefaultModel(info.models[0].id);
                        if (next === 'agy' && defaultPermissionMode === 'ask') {
                          setDefaultPermissionMode('acceptEdits');
                        }
                      }}
                    />
                  </div>
                </div>
                <div className="set-row">
                  <span className="set-row-label">Default model</span>
                  <div className="set-select-wrap">
                    <PixelSelect
                      label="Default model"
                      className="set-input"
                      value={defaultModel}
                      options={(provInfo?.models ?? [{ id: defaultModel, label: defaultModel, contextWindow: 1_000_000 }]).map((m) => ({
                        value: m.id,
                        label: m.label,
                      }))}
                      onChange={setDefaultModel}
                    />
                  </div>
                </div>
                <div className="set-row">
                  <span className="set-row-label">Permissions</span>
                  <div className="set-select-wrap">
                    <PixelSelect
                      label="Default permission mode"
                      className="set-input"
                      value={defaultPermissionMode}
                      options={permissionModesForProvider(defaultProvider).map((m) => ({ value: m.id, label: m.label }))}
                      onChange={setDefaultPermissionMode}
                    />
                  </div>
                </div>
              </div>
            </div>
          )}

          {step === 'projects' && (
            <div className="set-pane">
              <div className="set-pane-head">
                <span className="card-meta">Select local git repositories to organize in Pong:</span>
                {isMacDesktop && (
                  <button className="compact-btn" type="button" onClick={() => void browseFolder()}>
                    + Add folder…
                  </button>
                )}
              </div>

              <div className="ob-tool-grid">
                {projectChoices.map((p) => {
                  const pinned = pinnedPaths.includes(p.path);
                  return (
                    <button
                      key={p.path}
                      type="button"
                      className={`ob-tool-tile${pinned ? ' on' : ''}`}
                      aria-pressed={pinned}
                      onClick={() => toggleProjectPin(p.path)}
                    >
                      <span className="ob-tool-top">
                        <span className="strong">{p.name}</span>
                        <span className="mono">{pinned ? '✓' : '+'}</span>
                      </span>
                      <span className="ob-tool-sub mono">{p.branch || p.path}</span>
                    </button>
                  );
                })}
              </div>

              <div className="set-sim-send">
                <input
                  className="set-input mono"
                  placeholder="Or paste a folder path (e.g. ~/Projects/my-app)"
                  value={manualPath}
                  onChange={(e) => setManualPath(e.target.value)}
                />
                <button className="compact-btn" type="button" onClick={() => void addCustomFolder()}>
                  Add
                </button>
              </div>
              {projectErr && <div className="set-note err">{projectErr}</div>}
            </div>
          )}

          {step === 'mcp' && (
            <div className="set-pane">
              <div className="card-meta">
                Discovered from your local Claude and Codex configs (credentials stay in your local CLI configs and are never stored by Pong):
              </div>
              <div className="set-group">
                {vm.allMcpServers.slice(0, 8).map((s) => {
                  const probe = mcpProbes[s.id];
                  return (
                    <div key={s.id} className="set-conn-row">
                      <div className="set-mcp-id">
                        <div className="set-conn-title">
                          <span className="set-mcp-name mono">{s.name}</span>
                          <span className="set-tag mono">{s.transport}</span>
                          <span className="set-tag mono">{s.source}</span>
                        </div>
                        <span className="set-mcp-end mono">{s.endpointOrCommand}</span>
                        {probe && probe !== 'testing' && (
                          <span className={`set-probe-note ${probe.status}`}>{probe.detail}</span>
                        )}
                      </div>
                      <div className="set-conn-actions">
                        <button
                          className="compact-btn"
                          type="button"
                          disabled={probe === 'testing'}
                          onClick={() => void probeMcp(s.id)}
                        >
                          {probe === 'testing' ? '…' : 'Test'}
                        </button>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={s.enabled}
                          aria-label={`Toggle ${s.name}`}
                          className="set-switch-hit"
                          onClick={() => void controller.toggleMcp(s.id, !s.enabled)}
                        >
                          <span className={s.enabled ? 'iv-switch on' : 'iv-switch'} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  );
                })}
                {vm.allMcpServers.length === 0 && (
                  <div className="set-row">
                    <span className="card-meta">No local MCP servers detected yet. You can add them anytime in Settings &gt; MCP.</span>
                  </div>
                )}
              </div>
            </div>
          )}

          {step === 'launch' && (
            <div className="set-pane">
              <div className="ob-tool-grid">
                <button
                  type="button"
                  className={`ob-tool-tile${startMode === 'fresh' ? ' on' : ''}`}
                  onClick={() => setStartMode('fresh')}
                >
                  <span className="ob-tool-top">
                    <span className="strong">Start fresh agent</span>
                    <span className="mono">{startMode === 'fresh' ? '✓' : ''}</span>
                  </span>
                  <span className="ob-tool-sub">Launch {provInfo?.label || defaultProvider} in your top project</span>
                </button>
                <button
                  type="button"
                  className={`ob-tool-tile${startMode === 'resume' ? ' on' : ''}`}
                  disabled={resumableLoading || resumableSessions.length === 0}
                  onClick={() => setStartMode('resume')}
                >
                  <span className="ob-tool-top">
                    <span className="strong">Resume CLI session</span>
                    <span className="mono">{startMode === 'resume' ? '✓' : ''}</span>
                  </span>
                  <span className="ob-tool-sub">
                    {resumableLoading ? 'Scanning local CLI threads…' : `${resumableSessions.length} local sessions found`}
                  </span>
                </button>
                <button
                  type="button"
                  className={`ob-tool-tile${startMode === 'empty' ? ' on' : ''}`}
                  onClick={() => setStartMode('empty')}
                >
                  <span className="ob-tool-top">
                    <span className="strong">Open clean workspace</span>
                    <span className="mono">{startMode === 'empty' ? '✓' : ''}</span>
                  </span>
                  <span className="ob-tool-sub">Create agents manually when you are ready</span>
                </button>
              </div>

              {startMode === 'fresh' && primaryCanWorktree && (
                <div className="set-group">
                  <div className="set-row">
                    <span className="set-row-label">Isolate in git worktree</span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={isolateWorktree}
                      aria-label="Isolate first agent in git worktree"
                      className="set-switch-hit"
                      onClick={() => setIsolateWorktree((v) => !v)}
                    >
                      <span className={isolateWorktree ? 'iv-switch on' : 'iv-switch'} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              )}

              {finishErr && <div className="set-note err">{finishErr}</div>}

              {startMode === 'resume' && resumableSessions.length > 0 && (
                <div className="set-group">
                  <div className="set-row">
                    <span className="set-row-label">Session</span>
                    <div className="set-select-wrap">
                      <PixelSelect
                        label="CLI session to resume"
                        className="set-input"
                        value={selectedResumeId}
                        options={resumableSessions.slice(0, 12).map((s) => ({
                          value: s.cliSessionId,
                          label: `${s.projectName} · ${s.provider}`,
                        }))}
                        onChange={setSelectedResumeId}
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        <footer className="ob-foot">
          <div className="ob-foot-left">
            {stepIdx > 0 && (
              <button className="compact-btn" type="button" onClick={() => setStep(STEPS[stepIdx - 1]!.id)}>
                Back
              </button>
            )}
          </div>
          <div className="ob-foot-right">
            {stepIdx < STEPS.length - 1 ? (
              <button className="btn-primary" type="button" onClick={() => setStep(STEPS[stepIdx + 1]!.id)}>
                Next
              </button>
            ) : (
              <button className="btn-primary" type="button" disabled={saving} onClick={() => void finishSetup()}>
                {saving ? 'Starting…' : 'Launch Pong'}
              </button>
            )}
          </div>
        </footer>
      </div>
    </ModalFrame>
  );
}
