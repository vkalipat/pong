// Launch a new local Pong agent (with repo picker, CLI engine, dynamic model, permission mode,
// and optional git worktree isolation) OR import/resume an existing local CLI session.
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { BotAvatar } from 'bot-avatars';
import { usePong } from '../../lib/pongController';
import { allocateNextHalftoneIndex, getHalftoneByIndex } from '../../lib/halftoneAllocator';
import { avatarTypeForSession } from '../../lib/agentAvatars';
import { permissionModesForProvider } from '../../lib/pongCatalog';
import type { PermissionMode, ProviderId, ResumableCliSession } from '../../types/pong';
import { ModalFrame } from './SettingsModal';
import { PixelSelect } from '../widgets/PixelGridPopover';
import '../../styles/extensions.css';

const MAX_NAME = 48;
const CUSTOM_PATH_SENTINEL = '__custom_path__';

export interface LaunchAgentModalProps {
  readonly presetProjectPath?: string;
  readonly initialTab?: 'new' | 'resume';
  readonly onClose: () => void;
  readonly onCreated?: (sessionId: string) => void;
}

export function LaunchAgentModal({
  presetProjectPath,
  initialTab = 'new',
  onClose,
  onCreated,
}: LaunchAgentModalProps) {
  const { controller, vm } = usePong();
  const { profile, projects, sessions } = vm.state;
  const { providers, discoveredProjects, resumableSessions, homeDir } = vm.discovery;

  const [modeTab, setModeTab] = useState<'new' | 'resume'>(initialTab);
  const [resumeQuery, setResumeQuery] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const allProjects = useMemo(() => {
    const map = new Map<string, { path: string; name: string; branch?: string; isGitRepo: boolean }>();
    for (const p of [...projects, ...discoveredProjects]) {
      if (!map.has(p.path)) map.set(p.path, p);
    }
    return [...map.values()];
  }, [projects, discoveredProjects]);

  const initialCwd = presetProjectPath || projects[0]?.path || allProjects[0]?.path || homeDir;
  const initialProvider: ProviderId =
    providers.find((p) => p.id === profile.defaultProvider && p.available)?.id ??
    providers.find((p) => p.available)?.id ??
    'claude';

  const [name, setName] = useState('');
  const [cwd, setCwd] = useState(initialCwd);
  const [customPathMode, setCustomPathMode] = useState(!allProjects.some((p) => p.path === initialCwd));
  const [provider, setProvider] = useState<ProviderId>(initialProvider);
  const activeProv = providers.find((p) => p.id === provider);
  const initialModel =
    profile.defaultModel && activeProv?.models.some((m) => m.id === profile.defaultModel)
      ? profile.defaultModel
      : (activeProv?.models[0]?.id || profile.defaultModel);
  const [model, setModel] = useState(initialModel);
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(
    initialProvider === 'agy' && profile.defaultPermissionMode === 'ask' ? 'acceptEdits' : profile.defaultPermissionMode,
  );
  const [isolateWorktree, setIsolateWorktree] = useState(false);
  const [branchName, setBranchName] = useState('');
  const [loadingResumable, setLoadingResumable] = useState(false);

  // Opt-in fresh CLI transcript scan whenever the user opens the Resume tab
  useEffect(() => {
    if (modeTab !== 'resume') return;
    setLoadingResumable(true);
    void controller
      .loadResumableCliSessions()
      .catch(() => {})
      .finally(() => setLoadingResumable(false));
  }, [modeTab, controller]);

  const nextScene = getHalftoneByIndex(allocateNextHalftoneIndex(sessions.map((s) => s.backgroundIndex)));
  const selectedProj = allProjects.find((p) => p.path === cwd);

  const onChangeProvider = (next: ProviderId) => {
    setProvider(next);
    const info = providers.find((p) => p.id === next);
    if (info?.models[0]) setModel(info.models[0].id);
    if (next === 'agy' && permissionMode === 'ask') {
      setPermissionMode('acceptEdits');
    }
  };

  const onPickFolder = async () => {
    setError(null);
    try {
      const picked = await controller.pickProjectFolder();
      if (picked) {
        setCwd(picked.path);
        setCustomPathMode(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Folder picker unavailable in browser.');
    }
  };

  const submitNew = async (e: FormEvent) => {
    e.preventDefault();
    if (!cwd.trim()) {
      setError('Choose a project folder or working directory.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const created = await controller.createSession({
        cwd: cwd.trim(),
        name: name.trim() || selectedProj?.name || cwd.split('/').pop() || 'Agent',
        displayTitle: name.trim() || undefined,
        provider,
        model,
        permissionMode,
        isolateWorktree: Boolean(isolateWorktree && (selectedProj ? selectedProj.isGitRepo : true)),
        branchName: branchName.trim() || undefined,
      });
      if (created) {
        onCreated?.(created.id);
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create agent.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResume = async (cli: ResumableCliSession) => {
    setSubmitting(true);
    setError(null);
    try {
      const created = await controller.importCliSession(cli);
      if (created) {
        onCreated?.(created.id);
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to resume session.');
    } finally {
      setSubmitting(false);
    }
  };

  const filteredResumable = useMemo(() => {
    const q = resumeQuery.trim().toLowerCase();
    if (!q) return resumableSessions;
    return resumableSessions.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        s.projectName.toLowerCase().includes(q) ||
        s.provider.toLowerCase().includes(q) ||
        s.preview.toLowerCase().includes(q),
    );
  }, [resumableSessions, resumeQuery]);

  const projectOptions = [
    ...allProjects.map((p) => ({
      value: p.path,
      label: p.branch ? `${p.name} (${p.branch})` : p.name,
    })),
    { value: CUSTOM_PATH_SENTINEL, label: 'Custom folder path…' },
  ];

  const isMacDesktop = Boolean(typeof window !== 'undefined' && window.pongDesktop?.isDesktop);

  return (
    <ModalFrame
      title={modeTab === 'new' ? 'New Agent' : 'Resume Local CLI Session'}
      onClose={onClose}
      headerActions={
        <div className="modal-seg-tabs" role="tablist" aria-label="Launch mode">
          <button
            type="button"
            role="tab"
            aria-selected={modeTab === 'new'}
            className={`compact-btn${modeTab === 'new' ? ' is-selected' : ''}`}
            onClick={() => setModeTab('new')}
          >
            New
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={modeTab === 'resume'}
            className={`compact-btn${modeTab === 'resume' ? ' is-selected' : ''}`}
            onClick={() => setModeTab('resume')}
          >
            Resume ({resumableSessions.length})
          </button>
        </div>
      }
    >
      {modeTab === 'new' ? (
        <form className="modal-form" onSubmit={(e) => void submitNew(e)}>
          <div className="field-grid">
            <label className="field">
              <span className="field-label">Name</span>
              <input
                className="field-input"
                value={name}
                maxLength={MAX_NAME}
                placeholder={selectedProj?.name || nextScene.title}
                autoFocus
                onChange={(e) => setName(e.target.value)}
              />
            </label>

            <div className="field">
              <span className="field-label">Project Folder</span>
              {customPathMode ? (
                <div className="custom-select-row">
                  <input
                    className="field-input mono"
                    aria-label="Project folder path"
                    placeholder="~/Projects/my-app"
                    value={cwd}
                    onChange={(e) => setCwd(e.target.value)}
                  />
                  {isMacDesktop && (
                    <button type="button" className="custom-select-back" onClick={() => void onPickFolder()}>
                      Browse
                    </button>
                  )}
                  {allProjects.length > 0 && (
                    <button
                      type="button"
                      className="custom-select-back"
                      onClick={() => {
                        setCustomPathMode(false);
                        setCwd(allProjects[0]!.path);
                      }}
                    >
                      List
                    </button>
                  )}
                </div>
              ) : (
                <div className="custom-select-row">
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <PixelSelect
                      label="Project Folder"
                      className="field-input mono"
                      value={allProjects.some((p) => p.path === cwd) ? cwd : CUSTOM_PATH_SENTINEL}
                      options={projectOptions}
                      onChange={(next) => {
                        if (next === CUSTOM_PATH_SENTINEL) {
                          setCustomPathMode(true);
                        } else {
                          setCwd(next);
                        }
                      }}
                    />
                  </div>
                  {isMacDesktop && (
                    <button type="button" className="custom-select-back" onClick={() => void onPickFolder()}>
                      Browse
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="field">
              <span className="field-label">Engine</span>
              <PixelSelect
                label="Engine"
                value={provider}
                options={providers.map((p) => ({
                  value: p.id,
                  label: p.available ? p.label : `${p.label} (not installed)`,
                }))}
                onChange={onChangeProvider}
              />
            </div>

            <div className="field">
              <span className="field-label">Model</span>
              <PixelSelect
                label="Model"
                value={model}
                options={(activeProv?.models ?? [{ id: model, label: model, contextWindow: 1_000_000 }]).map((m) => ({
                  value: m.id,
                  label: m.label,
                }))}
                onChange={setModel}
              />
            </div>

            <div className="field">
              <span className="field-label">Permissions</span>
              <PixelSelect
                label="Permissions"
                value={permissionMode}
                options={permissionModesForProvider(provider).map((m) => ({ value: m.id, label: m.label }))}
                onChange={setPermissionMode}
              />
            </div>
          </div>

          {(!selectedProj || selectedProj.isGitRepo) && (
            <div className="set-group">
              <div className="set-row">
                <div>
                  <div className="set-row-label">Isolate in git worktree</div>
                  <div className="card-meta">Creates a dedicated branch &amp; working copy so parallel agents never collide.</div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={isolateWorktree}
                  aria-label="Isolate in git worktree"
                  className="set-switch-hit"
                  onClick={() => setIsolateWorktree((v) => !v)}
                >
                  <span className={isolateWorktree ? 'iv-switch on' : 'iv-switch'} aria-hidden="true" />
                </button>
              </div>
              {isolateWorktree && (
                <label className="set-row">
                  <span className="set-row-label">Branch name</span>
                  <input
                    className="set-input mono"
                    placeholder="pong/feature-branch (auto if blank)"
                    value={branchName}
                    onChange={(e) => setBranchName(e.target.value)}
                  />
                </label>
              )}
            </div>
          )}

          <div className="preview-strip">
            <img className="scene-thumbnail" src={nextScene.src} alt={nextScene.description} />
            <div className="preview-facts">
              <div className="preview-avatar-row">
                <BotAvatar
                  type={avatarTypeForSession({ id: 'preview', backgroundIndex: nextScene.index })}
                  state="default"
                  color={nextScene.horizonHex}
                  shading="plastic"
                  size={36}
                  theme="dark"
                />
                <div>
                  <div className="field-label">Workspace Scene</div>
                  <div className="strong">{nextScene.title}</div>
                  <div className="card-meta mono">{cwd}</div>
                </div>
              </div>
            </div>
          </div>

          {error && <div className="set-note err">{error}</div>}

          <div className="modal-actions">
            <button className="compact-btn" type="button" onClick={onClose}>Cancel</button>
            <button className="btn-primary" type="submit" disabled={submitting || !activeProv?.available}>
              {submitting ? 'Creating…' : 'Create'}
            </button>
          </div>
        </form>
      ) : (
        <div className="modal-form">
          <input
            className="field-input"
            placeholder="Filter Claude or Codex sessions on this Mac…"
            value={resumeQuery}
            onChange={(e) => setResumeQuery(e.target.value)}
            autoFocus
          />

          <div className="resume-session-list">
            {filteredResumable.map((s) => (
              <div key={`${s.provider}-${s.cliSessionId}`} className="resume-session-row">
                <div className="set-mcp-id">
                  <div className="set-conn-title">
                    <span className="set-tag mono">{s.provider}</span>
                    <span className="strong">{s.projectName}</span>
                    <span className="card-meta mono">{new Date(s.updatedAt).toLocaleDateString()}</span>
                  </div>
                  <span className="set-mcp-end">{s.preview}</span>
                </div>
                <button
                  className="compact-btn"
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleResume(s)}
                >
                  Resume
                </button>
              </div>
            ))}
            {filteredResumable.length === 0 && (
              <div className="empty-note">
                {loadingResumable ? 'Scanning local Claude Code and Codex threads…' : 'No matching local CLI sessions found.'}
              </div>
            )}
          </div>

          {error && <div className="set-note err">{error}</div>}

          <div className="modal-actions">
            <button className="compact-btn" type="button" onClick={onClose}>Close</button>
          </div>
        </div>
      )}
    </ModalFrame>
  );
}
