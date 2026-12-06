// Unified Ping-free Pong Settings dialog:
// General (profile, defaults, offline voice STT), Engines (local CLI detection & overrides),
// Workspaces (local repos & folder picker), and MCP (discovered + custom + live health probes).
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { usePong } from '../../lib/pongController';
import { MCP_PRESETS, parseImportedMcpJson, permissionModesForProvider } from '../../lib/pongCatalog';
import { LOCAL_VOICE_MODELS } from '../../lib/localSttClient';
import type { LocalVoiceModelId, McpProbeResult, ProviderId } from '../../types/pong';
import { PixelSelect } from '../widgets/PixelGridPopover';
import '../../styles/extensions.css';

export type SettingsTabId = 'general' | 'engines' | 'workspaces' | 'mcp';

export interface ModalFrameProps {
  readonly title: string;
  readonly subtitle?: string;
  readonly icon?: ReactNode;
  readonly headerActions?: ReactNode;
  readonly wide?: boolean;
  readonly flush?: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

/** High-contrast frosted dialog with Tab focus trapping, Escape dismissal, and opener focus restoration. */
export function ModalFrame({ title, subtitle, icon, headerActions, wide, flush, onClose, children }: ModalFrameProps) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const panel = panelRef.current;
    const focusables = () =>
      panel
        ? Array.from(
            panel.querySelectorAll<HTMLElement>(
              'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
            ),
          )
        : [];
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeRef.current();
        return;
      }
      if (e.key !== 'Tab' || !panel) return;
      const items = focusables();
      if (items.length === 0) {
        e.preventDefault();
        panel.focus();
        return;
      }
      const first = items[0]!;
      const last = items[items.length - 1]!;
      if (e.shiftKey && (document.activeElement === first || document.activeElement === panel)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    panel?.focus();
    return () => {
      window.removeEventListener('keydown', onKey);
      if (opener && opener.isConnected) opener.focus();
    };
  }, []);

  return (
    <div
      className="modal-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        className={`modal-panel${wide ? ' wide' : ''}${flush ? ' flush' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <div className="modal-header">
          <div className="modal-header-id">
            {icon && <span className="modal-header-icon">{icon}</span>}
            <div className="modal-header-titles">
              <h2 className="modal-title" id={titleId}>{title}</h2>
              {subtitle && <span className="modal-subtitle">{subtitle}</span>}
            </div>
          </div>
          <div className="modal-header-right">
            {headerActions}
            <button className="round-btn" type="button" aria-label="Close" onClick={onClose}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
        </div>
        <div className={flush ? 'modal-body is-flush' : 'modal-body'}>{children}</div>
      </div>
    </div>
  );
}

const SETTINGS_TABS: readonly { readonly id: SettingsTabId; readonly label: string }[] = [
  { id: 'general', label: 'General' },
  { id: 'engines', label: 'Engines' },
  { id: 'workspaces', label: 'Workspaces' },
  { id: 'mcp', label: 'MCP' },
];

const TRANSPORTS: readonly { readonly value: 'http' | 'stdio'; readonly label: string }[] = [
  { value: 'http', label: 'HTTP' },
  { value: 'stdio', label: 'Stdio' },
];

export interface SettingsModalProps {
  readonly initialTab?: SettingsTabId;
  readonly onClose: () => void;
  readonly onOpenOnboarding?: () => void;
}

export function SettingsModal({ initialTab = 'general', onClose, onOpenOnboarding }: SettingsModalProps) {
  const { controller, vm } = usePong();
  const { profile, projects } = vm.state;
  const { providers } = vm.discovery;

  const uid = useId();
  const [tab, setTab] = useState<SettingsTabId>(initialTab);
  const [rescanning, setRescanning] = useState(false);

  // Workspaces state
  const [newProjPath, setNewProjPath] = useState('');
  const [projNotice, setProjNotice] = useState<{ ok: boolean; text: string } | null>(null);

  // MCP state
  const [newMcpName, setNewMcpName] = useState('');
  const [newMcpTransport, setNewMcpTransport] = useState<'http' | 'stdio'>('http');
  const [newMcpEndpoint, setNewMcpEndpoint] = useState('');
  const [mcpNotice, setMcpNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [mcpProbes, setMcpProbes] = useState<Record<string, McpProbeResult | 'testing'>>({});
  const [showImport, setShowImport] = useState(false);
  const [rawJson, setRawJson] = useState('');

  // Left nav active highlight pill
  const navRef = useRef<HTMLDivElement>(null);
  const navBtnRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [navPill, setNavPill] = useState<{ top: number; height: number }>({ top: 0, height: 0 });

  useEffect(() => {
    const wrap = navRef.current;
    const measure = () => {
      const btn = wrap?.querySelector<HTMLElement>(`[data-set-tab="${tab}"]`);
      if (!wrap || !btn) return;
      setNavPill({ top: btn.offsetTop, height: btn.offsetHeight });
    };
    measure();
    const ro = wrap ? new ResizeObserver(measure) : null;
    if (wrap) ro?.observe(wrap);
    return () => ro?.disconnect();
  }, [tab]);

  const onNavKeyDown = (idx: number) => (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    const last = SETTINGS_TABS.length - 1;
    let nextIdx: number | null = null;
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') nextIdx = idx === last ? 0 : idx + 1;
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') nextIdx = idx === 0 ? last : idx - 1;
    if (nextIdx === null) return;
    e.preventDefault();
    setTab(SETTINGS_TABS[nextIdx]!.id);
    navBtnRefs.current[nextIdx]?.focus();
  };

  const activeDefaultProv = providers.find((p) => p.id === profile.defaultProvider);
  const isMacDesktop = Boolean(typeof window !== 'undefined' && window.pongDesktop?.isDesktop);

  // Buffered text inputs so fast typing never loses characters or triggers a PATCH per keystroke
  const [nameDraft, setNameDraft] = useState(profile.userName);
  const [pathDrafts, setPathDrafts] = useState<Partial<Record<ProviderId, string>>>(() => ({ ...profile.providerPaths }));

  useEffect(() => {
    setNameDraft(profile.userName);
  }, [profile.userName]);

  useEffect(() => {
    setPathDrafts({ ...profile.providerPaths });
  }, [profile.providerPaths]);

  const commitName = () => {
    const clean = nameDraft.trim();
    if (clean !== profile.userName) {
      void controller.updateProfile({ userName: clean || 'User' }).catch(() => {});
    }
  };

  const commitProviderPath = (providerId: ProviderId) => {
    const nextVal = (pathDrafts[providerId] ?? '').trim();
    const prevVal = (profile.providerPaths[providerId] ?? '').trim();
    if (nextVal !== prevVal) {
      void controller.updateProfile({
        providerPaths: { ...profile.providerPaths, [providerId]: nextVal },
      }).catch(() => {});
    }
  };

  const handleRescan = async () => {
    setRescanning(true);
    try {
      await controller.rescanDiscovery();
    } finally {
      setRescanning(false);
    }
  };

  const handleAddProject = async (e: FormEvent) => {
    e.preventDefault();
    if (!newProjPath.trim()) return;
    setProjNotice(null);
    try {
      const added = await controller.addProject(newProjPath.trim());
      if (added) {
        setNewProjPath('');
        setProjNotice({ ok: true, text: `Added ${added.name}.` });
      }
    } catch (err) {
      setProjNotice({ ok: false, text: err instanceof Error ? err.message : 'Directory not found.' });
    }
  };

  const handlePickProject = async () => {
    setProjNotice(null);
    try {
      const added = await controller.pickProjectFolder();
      if (added) setProjNotice({ ok: true, text: `Added ${added.name}.` });
    } catch (err) {
      setProjNotice({ ok: false, text: err instanceof Error ? err.message : 'Folder picker unavailable.' });
    }
  };

  const handleTestMcp = async (id: string) => {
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

  const handleAddMcp = async (e: FormEvent) => {
    e.preventDefault();
    setMcpNotice(null);
    try {
      const added = await controller.addMcp({
        name: newMcpName.trim(),
        transport: newMcpTransport,
        endpointOrCommand: newMcpEndpoint.trim(),
      });
      if (added) {
        setNewMcpName('');
        setNewMcpEndpoint('');
        setMcpNotice({ ok: true, text: `Added ${added.name}.` });
      }
    } catch (err) {
      setMcpNotice({ ok: false, text: err instanceof Error ? err.message : 'Failed to add server.' });
    }
  };

  const handleImportJson = async () => {
    const parsed = parseImportedMcpJson(rawJson);
    let count = 0;
    for (const s of parsed.servers) {
      const res = await controller.addMcp(s).catch(() => null);
      if (res) count += 1;
    }
    setMcpNotice({
      ok: count > 0,
      text: [count > 0 ? `Imported ${count} server${count === 1 ? '' : 's'}.` : '', ...parsed.errors].filter(Boolean).join(' '),
    });
    if (count > 0) {
      setRawJson('');
      setShowImport(false);
    }
  };

  return (
    <ModalFrame
      title="Settings"
      wide
      flush
      onClose={onClose}
      headerActions={
        onOpenOnboarding && (
          <button
            className="compact-btn"
            type="button"
            onClick={() => {
              onClose();
              onOpenOnboarding();
            }}
          >
            Setup
          </button>
        )
      }
    >
      <div className="set-shell">
        <nav className="set-nav" aria-label="Settings sections">
          <div ref={navRef} className="set-nav-track" role="tablist" aria-orientation="vertical">
            {navPill.height > 0 && (
              <div
                className="set-nav-pill"
                style={{ transform: `translateY(${navPill.top}px)`, height: navPill.height }}
                aria-hidden="true"
              />
            )}
            {SETTINGS_TABS.map((item, idx) => (
              <button
                key={item.id}
                ref={(el) => {
                  navBtnRefs.current[idx] = el;
                }}
                id={`${uid}-tab-${item.id}`}
                type="button"
                role="tab"
                tabIndex={tab === item.id ? 0 : -1}
                aria-controls={`${uid}-panel`}
                data-set-tab={item.id}
                className={`set-nav-btn${tab === item.id ? ' active' : ''}`}
                aria-selected={tab === item.id}
                onClick={() => setTab(item.id)}
                onKeyDown={onNavKeyDown(idx)}
              >
                {item.label}
              </button>
            ))}
          </div>
        </nav>

        <div id={`${uid}-panel`} className="set-content" role="tabpanel" aria-labelledby={`${uid}-tab-${tab}`}>
          {tab === 'general' && (
            <div className="set-pane">
              <div className="set-pane-head">
                <h3 className="set-pane-title">General</h3>
              </div>

              <div className="set-group">
                <label className="set-row">
                  <span className="set-row-label">Display name</span>
                  <input
                    className="set-input"
                    value={nameDraft}
                    onChange={(e) => setNameDraft(e.target.value)}
                    onBlur={commitName}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.currentTarget.blur();
                      }
                    }}
                  />
                </label>
                <div className="set-row">
                  <span className="set-row-label">Default engine</span>
                  <div className="set-select-wrap">
                    <PixelSelect
                      label="Default engine"
                      className="set-input"
                      value={profile.defaultProvider}
                      options={providers.map((p) => ({
                        value: p.id,
                        label: p.available ? p.label : `${p.label} (missing)`,
                      }))}
                      onChange={(next: ProviderId) => {
                        const info = providers.find((p) => p.id === next);
                        void controller.updateProfile({
                          defaultProvider: next,
                          ...(info?.models[0] ? { defaultModel: info.models[0].id } : {}),
                          ...(next === 'agy' && profile.defaultPermissionMode === 'ask' ? { defaultPermissionMode: 'acceptEdits' } : {}),
                        }).catch(() => {});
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
                      value={profile.defaultModel}
                      options={(activeDefaultProv?.models ?? [{ id: profile.defaultModel, label: profile.defaultModel, contextWindow: 1_000_000 }]).map((m) => ({
                        value: m.id,
                        label: m.label,
                      }))}
                      onChange={(next) => void controller.updateProfile({ defaultModel: next }).catch(() => {})}
                    />
                  </div>
                </div>
                <div className="set-row">
                  <span className="set-row-label">Default permissions</span>
                  <div className="set-select-wrap">
                    <PixelSelect
                      label="Default permissions"
                      className="set-input"
                      value={profile.defaultPermissionMode}
                      options={permissionModesForProvider(profile.defaultProvider).map((m) => ({ value: m.id, label: m.label }))}
                      onChange={(next) => void controller.updateProfile({ defaultPermissionMode: next }).catch(() => {})}
                    />
                  </div>
                </div>
                <div className="set-row">
                  <span className="set-row-label">Local voice STT</span>
                  <div className="set-select-wrap">
                    <PixelSelect
                      label="Local voice model"
                      className="set-input"
                      value={vm.composer.voiceModelId}
                      options={LOCAL_VOICE_MODELS.map((m) => ({
                        value: m.id,
                        label: `${m.label} (${m.approxSizeMb} MB)`,
                      }))}
                      onChange={(next: LocalVoiceModelId) => controller.updateComposer({ voiceModelId: next })}
                    />
                  </div>
                </div>
              </div>
            </div>
          )}

          {tab === 'engines' && (
            <div className="set-pane">
              <div className="set-pane-head">
                <h3 className="set-pane-title">Local CLI Engines</h3>
                <button className="compact-btn" type="button" disabled={rescanning} onClick={() => void handleRescan()}>
                  {rescanning ? 'Scanning…' : 'Rescan'}
                </button>
              </div>

              <div className="set-group">
                {providers.map((p) => (
                  <div key={p.id} className="set-conn-row">
                    <div className="set-mcp-id">
                      <div className="set-conn-title">
                        <span className="strong">{p.label}</span>
                        <span className={`set-status-dot ${p.available ? 'ok' : 'warn'}`}>
                          {p.available ? 'Ready' : 'Not found'}
                        </span>
                      </div>
                      <span className="set-mcp-end mono">
                        {p.version ? `${p.version} · ` : ''}
                        {p.binaryPath || 'Install on PATH or set binary override'}
                      </span>
                    </div>
                    <input
                      className="set-input mono"
                      style={{ width: 190 }}
                      placeholder={`Custom ${p.id} path`}
                      value={pathDrafts[p.id] ?? ''}
                      onChange={(e) => setPathDrafts((prev) => ({ ...prev, [p.id]: e.target.value }))}
                      onBlur={() => commitProviderPath(p.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') e.currentTarget.blur();
                      }}
                    />
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === 'workspaces' && (
            <div className="set-pane">
              <div className="set-pane-head">
                <h3 className="set-pane-title">Workspaces</h3>
                {isMacDesktop && (
                  <button className="compact-btn" type="button" onClick={() => void handlePickProject()}>
                    + Add folder…
                  </button>
                )}
              </div>

              <div className="set-group">
                {projects.map((p) => (
                  <div key={p.id} className="set-conn-row">
                    <div className="set-mcp-id">
                      <div className="set-conn-title">
                        <span className="strong">{p.name}</span>
                        {p.branch && <span className="set-tag mono">{p.branch}</span>}
                      </div>
                      <span className="set-mcp-end mono">{p.path}</span>
                    </div>
                    <button
                      className="set-remove-btn"
                      type="button"
                      aria-label={`Remove ${p.name}`}
                      onClick={() =>
                        void controller.removeProject(p.id).catch((err) => {
                          setProjNotice({ ok: false, text: err instanceof Error ? err.message : 'Failed to remove project.' });
                        })
                      }
                    >
                      ×
                    </button>
                  </div>
                ))}
                {projects.length === 0 && (
                  <div className="set-row">
                    <span className="card-meta">No pinned project folders yet.</span>
                  </div>
                )}
              </div>

              <form className="set-sim-send" onSubmit={(e) => void handleAddProject(e)}>
                <input
                  className="set-input mono"
                  placeholder="~/Projects/my-repo"
                  value={newProjPath}
                  onChange={(e) => setNewProjPath(e.target.value)}
                />
                <button className="btn-primary set-add-submit" type="submit" disabled={!newProjPath.trim()}>
                  Add
                </button>
              </form>
              {projNotice && <div className={`set-note ${projNotice.ok ? 'ok' : 'err'}`}>{projNotice.text}</div>}
            </div>
          )}

          {tab === 'mcp' && (
            <div className="set-pane">
              <div className="set-pane-head">
                <h3 className="set-pane-title">MCP Servers</h3>
                <div className="set-head-actions">
                  <span className="set-count mono">
                    {vm.allMcpServers.filter((s) => s.enabled).length}/{vm.allMcpServers.length}
                  </span>
                  <button className="compact-btn" type="button" onClick={() => setShowImport((v) => !v)}>
                    {showImport ? 'Hide JSON' : 'Import JSON'}
                  </button>
                </div>
              </div>

              {showImport && (
                <div className="set-import-box">
                  <textarea
                    className="set-textarea mono"
                    rows={4}
                    placeholder='Paste .mcp.json or ~/.claude.json snippet (env & headers are discarded)'
                    value={rawJson}
                    onChange={(e) => setRawJson(e.target.value)}
                  />
                  <div className="set-import-bar">
                    <button className="btn-primary set-add-submit" type="button" onClick={() => void handleImportJson()}>
                      Import
                    </button>
                  </div>
                </div>
              )}

              <div className="set-group">
                <div className="set-row">
                  <span className="card-meta">
                    Local MCP inventory from your Claude, Codex, and project configs (redacted for display; CLI runtime enablement follows your CLI config files).
                  </span>
                </div>
                {vm.allMcpServers.map((s) => {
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
                          onClick={() => void handleTestMcp(s.id)}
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
                        {s.source === 'pong' && (
                          <button
                            className="set-remove-btn"
                            type="button"
                            aria-label={`Remove ${s.name}`}
                            onClick={() =>
                              void controller.removeMcp(s.id).catch((err) => {
                                setMcpNotice({ ok: false, text: err instanceof Error ? err.message : 'Failed to remove server.' });
                              })
                            }
                          >
                            ×
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="set-presets">
                <span className="set-preset-label">Quick add</span>
                <div className="set-preset-chips">
                  {MCP_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      className="compact-btn"
                      type="button"
                      onClick={() => void controller.addMcp({ name: p.name, transport: p.transport, endpointOrCommand: p.endpointOrCommand })}
                    >
                      + {p.name}
                    </button>
                  ))}
                </div>
              </div>

              <form className="set-add-box" onSubmit={(e) => void handleAddMcp(e)}>
                <div className="set-add-grid">
                  <input
                    className="set-input"
                    placeholder="Name"
                    value={newMcpName}
                    onChange={(e) => setNewMcpName(e.target.value)}
                  />
                  <PixelSelect
                    label="Transport"
                    className="set-input"
                    value={newMcpTransport}
                    options={TRANSPORTS}
                    onChange={setNewMcpTransport}
                  />
                  <input
                    className="set-input mono"
                    placeholder={newMcpTransport === 'http' ? 'https://mcp.example.com/mcp' : 'npx -y @org/mcp-server'}
                    value={newMcpEndpoint}
                    onChange={(e) => setNewMcpEndpoint(e.target.value)}
                  />
                </div>
                <div className="set-import-bar">
                  <button
                    className="btn-primary set-add-submit"
                    type="submit"
                    disabled={!newMcpName.trim() || !newMcpEndpoint.trim()}
                  >
                    Add
                  </button>
                  {mcpNotice && <span className={`set-note ${mcpNotice.ok ? 'ok' : 'err'}`}>{mcpNotice.text}</span>}
                </div>
              </form>
            </div>
          )}
        </div>
      </div>
    </ModalFrame>
  );
}
