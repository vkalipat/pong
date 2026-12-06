// Unified Pong Settings dialog matching the frosted floating-panel design system:
// PingOne Gate, Model Route, MCP Connectors, and Slack Routing with live connection tests.
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { useCockpit } from '../../lib/cockpitController';
import { getHalftoneByIndex } from '../../lib/halftoneAllocator';
import { parseImportedMcpJson, validateOrgConfig } from '../../lib/orgConfig';
import { generateSlackAppManifest } from '../../lib/slackIntegration';
import {
  createCustomMcpServer,
  createMcpServerFromPreset,
  isCoreMcpServer,
  MCP_CONNECTOR_PRESETS,
  testMcpConnector,
  testModelRouteConnector,
  testPingOneConnector,
  testSlackConnector,
  validateImportedMcpServer,
  type ConnectorTestResult,
} from '../../lib/toolRegistry';
import type { AnthropicOrgConfig, AnthropicRouteKind, SlackAgentBinding, SlackWorkspaceConfig } from '../../types/cockpit';
import { PixelSelect } from '../widgets/PixelGridPopover';
import '../../styles/extensions.css';

export type SettingsTabId = 'pingone' | 'route' | 'mcp' | 'slack';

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

/** Frosted glass dialog with Tab focus trapping, Escape dismissal, and opener focus restoration. */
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

/** One-click copy button with brief confirmation. */
export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(false), 1400);
    return () => window.clearTimeout(t);
  }, [copied]);
  return (
    <button
      className="compact-btn"
      type="button"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => setCopied(true), () => undefined);
      }}
    >
      {copied ? 'Copied' : label}
    </button>
  );
}

const SETTINGS_TABS: readonly { readonly id: SettingsTabId; readonly label: string }[] = [
  { id: 'pingone', label: 'PingOne' },
  { id: 'route', label: 'Route' },
  { id: 'mcp', label: 'Connectors' },
  { id: 'slack', label: 'Slack' },
];

const ROUTES: readonly { readonly value: AnthropicRouteKind; readonly label: string }[] = [
  { value: 'anthropic-org', label: 'Anthropic API' },
  { value: 'bedrock', label: 'Amazon Bedrock' },
  { value: 'vertex', label: 'Google Vertex' },
];

const TRANSPORTS: readonly { readonly value: 'http' | 'stdio'; readonly label: string }[] = [
  { value: 'http', label: 'HTTP' },
  { value: 'stdio', label: 'Stdio' },
];

const SLACK_MODES: readonly { readonly value: SlackWorkspaceConfig['transportMode']; readonly label: string }[] = [
  { value: 'socket-mode', label: 'Socket Mode' },
  { value: 'events-api', label: 'Events API' },
];

type TextField =
  | 'orgId'
  | 'workspaceId'
  | 'workspaceName'
  | 'bedrockRegion'
  | 'bedrockRoleArn'
  | 'vertexProjectId'
  | 'vertexRegion'
  | 'pingOneHomeEnv'
  | 'pingOneSandboxEnv';

const ROUTE_INPUTS: Readonly<Record<AnthropicRouteKind, readonly { field: TextField; label: string }[]>> = {
  'anthropic-org': [
    { field: 'orgId', label: 'Org ID' },
    { field: 'workspaceId', label: 'Workspace ID' },
    { field: 'workspaceName', label: 'Workspace' },
  ],
  bedrock: [
    { field: 'bedrockRegion', label: 'Region' },
    { field: 'bedrockRoleArn', label: 'Role ARN' },
  ],
  vertex: [
    { field: 'vertexProjectId', label: 'Project ID' },
    { field: 'vertexRegion', label: 'Region' },
  ],
};

const parseChannels = (raw: string) =>
  raw
    .split(/[\s,]+/)
    .map((c) => c.trim())
    .filter(Boolean)
    .map((c) => (c.startsWith('#') ? c : `#${c}`));

function ChannelsInput({ binding, onCommit }: { binding: SlackAgentBinding; onCommit: (channels: string[]) => void }) {
  const joined = binding.channels.join(', ');
  const [draft, setDraft] = useState(joined);
  const commit = () => {
    const next = parseChannels(draft);
    if (next.join(', ') !== joined) onCommit(next);
    setDraft(next.join(', '));
  };
  return (
    <input
      className="set-input mono"
      value={draft}
      aria-label={`Channels for ${binding.handle}`}
      placeholder="Any channel"
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
      }}
    />
  );
}

export interface SettingsModalProps {
  readonly initialTab?: SettingsTabId;
  readonly onClose: () => void;
  readonly onOpenOnboarding?: () => void;
}

export function SettingsModal({ initialTab = 'pingone', onClose, onOpenOnboarding }: SettingsModalProps) {
  const { controller, vm } = useCockpit();
  const { orgConfig: org, slackBindings, slackMentions, slackWorkspace, sessions } = vm.state;
  const setup = org.importedSetup;
  const check = validateOrgConfig(org);

  const uid = useId();
  const [tab, setTab] = useState<SettingsTabId>(initialTab);
  const [rawJson, setRawJson] = useState('');
  const [showImport, setShowImport] = useState(false);
  const [importMsg, setImportMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [showManifest, setShowManifest] = useState(false);

  // Add-connector quick form state
  const [newName, setNewName] = useState('');
  const [newTransport, setNewTransport] = useState<'http' | 'stdio'>('http');
  const [newEndpoint, setNewEndpoint] = useState('');
  const [newGated, setNewGated] = useState(true);
  const [connectorNotice, setConnectorNotice] = useState<{ ok: boolean; text: string } | null>(null);

  // Live connector probe states (generation-guarded against stale async responses)
  const [pingTest, setPingTest] = useState<ConnectorTestResult | null>(null);
  const [pingTesting, setPingTesting] = useState(false);
  const [gateUrlError, setGateUrlError] = useState<string | null>(null);
  const [routeTest, setRouteTest] = useState<ConnectorTestResult | null>(null);
  const [slackTest, setSlackTest] = useState<ConnectorTestResult | null>(null);
  const [mcpTests, setMcpTests] = useState<Record<string, ConnectorTestResult | 'testing'>>({});
  const pingGenRef = useRef(0);
  const mcpGenRef = useRef<Record<string, number>>({});
  const gateServer = setup.mcpServers.find((m) => m.id === 'mcp-pong-gate');
  const [gateUrlDraft, setGateUrlDraft] = useState(gateServer?.endpointOrCommand ?? '');
  useEffect(() => {
    setGateUrlDraft(gateServer?.endpointOrCommand ?? '');
  }, [gateServer?.endpointOrCommand]);

  // Moving liquid highlight in left settings nav
  const navRef = useRef<HTMLDivElement>(null);
  const navBtnRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [navPill, setNavPill] = useState<{ top: number; height: number }>({ top: 0, height: 0 });

  const onNavKeyDown = (idx: number) => (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    const last = SETTINGS_TABS.length - 1;
    let nextIdx: number | null = null;
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') nextIdx = idx === last ? 0 : idx + 1;
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') nextIdx = idx === 0 ? last : idx - 1;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = last;
    if (nextIdx === null) return;
    e.preventDefault();
    setTab(SETTINGS_TABS[nextIdx]!.id);
    navBtnRefs.current[nextIdx]?.focus();
  };

  const gateStatus = pingTest
    ? { tone: pingTest.status, label: pingTest.label }
    : !setup.preToolUseGateHook
      ? { tone: 'err', label: 'Unprotected' }
      : setup.hookOnFailure !== 'block'
        ? { tone: 'warn', label: 'Fail-open' }
        : { tone: 'ok', label: 'Enforced' };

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

  // Slack mention simulator state
  const [pickedHandle, setPickedHandle] = useState(vm.activeSlackBinding?.handle ?? slackBindings[0]?.handle ?? '');
  const handle = slackBindings.some((b) => b.handle === pickedHandle)
    ? pickedHandle
    : (vm.activeSlackBinding?.handle ?? slackBindings[0]?.handle ?? '');
  const selectedBinding = slackBindings.find((b) => b.handle === handle);
  const channelOptions = selectedBinding?.channels.length ? selectedBinding.channels : slackWorkspace.defaultChannels;
  const [channel, setChannel] = useState(channelOptions[0] ?? '#pong-demo');
  const [customChannelMode, setCustomChannelMode] = useState(false);
  const [sender, setSender] = useState(org.userDisplayName || 'Owner');
  const [text, setText] = useState('Build the retail bank demo tenant in bank-demo');

  const manifest = generateSlackAppManifest(slackWorkspace, slackBindings);
  const recentMentions = [...slackMentions].reverse().slice(0, 4);

  const patch = (p: Partial<AnthropicOrgConfig>) => controller.updateOrgConfig(p);

  const nameOf = (agentId: string) => {
    const s = sessions.find((x) => x.id === agentId);
    return s ? (s.displayTitle?.trim() || getHalftoneByIndex(s.backgroundIndex).title) : agentId;
  };

  const pickHandle = (next: string) => {
    setPickedHandle(next);
    setCustomChannelMode(false);
    const b = slackBindings.find((x) => x.handle === next);
    const opts = b?.channels.length ? b.channels : slackWorkspace.defaultChannels;
    setChannel(opts[0] ?? '#pong-demo');
  };

  const runPingTest = async () => {
    const gen = ++pingGenRef.current;
    setPingTesting(true);
    try {
      const res = await testPingOneConnector(org);
      if (gen === pingGenRef.current) setPingTest(res);
    } finally {
      if (gen === pingGenRef.current) setPingTesting(false);
    }
  };

  const runMcpTest = async (serverId: string) => {
    const server = setup.mcpServers.find((m) => m.id === serverId);
    if (!server) return;
    const gen = (mcpGenRef.current[serverId] ?? 0) + 1;
    mcpGenRef.current[serverId] = gen;
    setMcpTests((prev) => ({ ...prev, [serverId]: 'testing' }));
    try {
      const res = await testMcpConnector(server);
      if (mcpGenRef.current[serverId] === gen) {
        setMcpTests((prev) => ({ ...prev, [serverId]: res }));
      }
    } catch {
      if (mcpGenRef.current[serverId] === gen) {
        setMcpTests((prev) => ({
          ...prev,
          [serverId]: { status: 'err', label: 'Error', detail: 'Connector test failed.' },
        }));
      }
    }
  };

  const addPreset = (presetId: string) => {
    const server = createMcpServerFromPreset(presetId, { enabled: true });
    if (!server) return;
    const res = controller.addMcpServer(server);
    if (!res.added) {
      setConnectorNotice({ ok: false, text: `${server.name} is already added.` });
      return;
    }
    setConnectorNotice({
      ok: true,
      text: res.activated
        ? `Added ${server.name} and enabled on active agent.`
        : `Added ${server.name}.`,
    });
  };

  const addCustomConnector = (e: FormEvent) => {
    e.preventDefault();
    const built = createCustomMcpServer(
      {
        name: newName,
        transport: newTransport,
        endpointOrCommand: newEndpoint,
        gatedByPingOne: newGated,
        enabled: true,
      },
      setup.mcpServers,
    );
    if (!built.ok) {
      setConnectorNotice({ ok: false, text: built.error });
      return;
    }
    const res = controller.addMcpServer(built.server);
    if (!res.added) {
      setConnectorNotice({ ok: false, text: `"${built.server.name}" already exists.` });
      return;
    }
    setNewName('');
    setNewEndpoint('');
    setConnectorNotice({
      ok: true,
      text: res.gatedBlocked
        ? `Added ${built.server.name}. Enable Gate on this connector for gated agents.`
        : `Added ${built.server.name}.`,
    });
  };

  const importServers = () => {
    const result = parseImportedMcpJson(rawJson);
    const errors = [...result.errors];
    const runningExisting = [...setup.mcpServers];
    let addedCount = 0;
    for (const s of result.servers) {
      const valid = validateImportedMcpServer(s, runningExisting);
      if (!valid.ok) {
        errors.push(valid.error);
        continue;
      }
      if (controller.addMcpServer(s).added) {
        runningExisting.push(s);
        addedCount += 1;
      }
    }
    const parts = [
      `Imported ${addedCount} connector${addedCount === 1 ? '' : 's'}.`,
      ...errors,
    ];
    setImportMsg({ ok: errors.length === 0 || addedCount > 0, text: parts.join(' ') });
    if (addedCount > 0) setRawJson('');
  };

  const downloadManifest = () => {
    const url = URL.createObjectURL(new Blob([manifest.yaml], { type: 'application/x-yaml' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'pong-slack-manifest.yaml';
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  const textRow = (f: TextField, label: string) => (
    <label key={f} className="set-row">
      <span className="set-row-label">{label}</span>
      <input
        className="set-input mono"
        value={org[f] ?? ''}
        onChange={(e) => {
          if (f === 'pingOneHomeEnv' || f === 'pingOneSandboxEnv') {
            pingGenRef.current += 1;
            setPingTest(null);
            setPingTesting(false);
          } else {
            setRouteTest(null);
          }
          patch({ [f]: e.target.value } as Partial<AnthropicOrgConfig>);
        }}
      />
    </label>
  );

  const installedIds = new Set(setup.mcpServers.map((m) => m.id));
  const availablePresets = MCP_CONNECTOR_PRESETS.filter((p) => !installedIds.has(p.id));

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
          <div
            ref={navRef}
            className="set-nav-track"
            role="tablist"
            aria-orientation="vertical"
          >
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

        <div
          id={`${uid}-panel`}
          className="set-content"
          role="tabpanel"
          aria-labelledby={`${uid}-tab-${tab}`}
        >
          {tab === 'pingone' && (
            <div className="set-pane">
              <div className="set-pane-head">
                <h3 className="set-pane-title">PingOne</h3>
                <div className="set-head-actions">
                  <span className={`set-status-dot ${gateStatus.tone}`}>
                    {gateStatus.label}
                  </span>
                  <button className="compact-btn" type="button" disabled={pingTesting} onClick={() => void runPingTest()}>
                    {pingTesting ? 'Testing…' : 'Test'}
                  </button>
                </div>
              </div>

              <div className="set-group">
                <div className="set-row">
                  <span className="set-row-label">SSO</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={org.pingOneSsoEnabled}
                    aria-label="PingOne SSO"
                    className="set-switch-hit"
                    onClick={() => patch({ pingOneSsoEnabled: !org.pingOneSsoEnabled })}
                  >
                    <span className={org.pingOneSsoEnabled ? 'iv-switch on' : 'iv-switch'} aria-hidden="true" />
                  </button>
                </div>
                {textRow('pingOneHomeEnv', 'Home env')}
                {textRow('pingOneSandboxEnv', 'Sandbox env')}
                {gateServer && (
                  <label className="set-row">
                    <span className="set-row-label">Gate URL</span>
                    <input
                      className="set-input mono"
                      value={gateUrlDraft}
                      onChange={(e) => {
                        const next = e.target.value;
                        setGateUrlDraft(next);
                        pingGenRef.current += 1;
                        setPingTest(null);
                        setPingTesting(false);
                        const res = controller.setOrgMcpServerState('mcp-pong-gate', { endpointOrCommand: next });
                        setGateUrlError(res.error ?? null);
                      }}
                    />
                  </label>
                )}
              </div>

              {gateUrlError && <div className="set-note err">{gateUrlError}</div>}
              {!gateUrlError && pingTest && <div className={`set-note ${pingTest.status}`}>{pingTest.detail}</div>}

              <div className="set-group">
                <div className="set-row">
                  <span className="set-row-label">PreToolUse hook</span>
                  <span className="set-row-val mono">{setup.preToolUseGateHook ? `onFailure: ${setup.hookOnFailure}` : 'missing'}</span>
                </div>
                <div className="set-row">
                  <span className="set-row-label">Setting sources</span>
                  <span className="set-row-val mono">{setup.settingSourcesPolicy === 'isolated-empty' ? 'isolated []' : 'org allowlist'}</span>
                </div>
                <div className="set-row">
                  <span className="set-row-label">Worker env</span>
                  <span className="set-row-val mono">{setup.scrubbedWorkerEnv ? 'scrubbed' : 'unscrubbed'}</span>
                </div>
              </div>
            </div>
          )}

          {tab === 'route' && (
            <div className="set-pane">
              <div className="set-pane-head">
                <h3 className="set-pane-title">Route</h3>
                <div className="set-head-actions">
                  <span className={`set-status-dot ${routeTest ? routeTest.status : check.valid ? 'ok' : 'err'}`}>
                    {routeTest ? routeTest.label : check.valid ? 'Ready' : 'Incomplete'}
                  </span>
                  <button
                    className="compact-btn"
                    type="button"
                    onClick={() => setRouteTest(testModelRouteConnector(org))}
                  >
                    Test
                  </button>
                </div>
              </div>

              <div className="set-group">
                <div className="set-row">
                  <span className="set-row-label">Provider</span>
                  <div className="set-select-wrap">
                    <PixelSelect
                      label="Model provider"
                      className="set-input"
                      value={org.route}
                      options={ROUTES}
                      onChange={(next) => {
                        setRouteTest(null);
                        patch({ route: next });
                      }}
                    />
                  </div>
                </div>
                {ROUTE_INPUTS[org.route].map((i) => textRow(i.field, i.label))}
              </div>

              {routeTest && <div className={`set-note ${routeTest.status}`}>{routeTest.detail}</div>}

              {(!check.valid || check.warnings.length > 0) && (
                <div className="set-notes">
                  {check.errors.map((e) => (
                    <div key={e} className="set-note err">{e}</div>
                  ))}
                  {check.warnings.map((w) => (
                    <div key={w} className="set-note warn">{w}</div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'mcp' && (
            <div className="set-pane">
              <div className="set-pane-head">
                <h3 className="set-pane-title">Connectors</h3>
                <div className="set-head-actions">
                  <span className="set-count mono">{setup.mcpServers.filter((m) => m.enabled).length}/{setup.mcpServers.length}</span>
                  <button
                    className="compact-btn"
                    type="button"
                    onClick={() => setShowImport((v) => !v)}
                  >
                    {showImport ? 'Hide JSON' : 'Import JSON'}
                  </button>
                </div>
              </div>

              <div className="set-group">
                {setup.mcpServers.map((m) => {
                  const probe = mcpTests[m.id];
                  const core = isCoreMcpServer(m.id);
                  return (
                    <div key={m.id} className="set-conn-row">
                      <div className="set-mcp-id">
                        <div className="set-conn-title">
                          <span className="set-mcp-name mono">{m.name}</span>
                          <span className="set-tag mono">{m.transport}</span>
                          <button
                            type="button"
                            className={`set-gate-pill${m.gatedByPingOne ? ' on' : ''}`}
                            disabled={core}
                            title={
                              m.id === 'mcp-pong-gate'
                                ? 'Always enforced via PingOne Gate'
                                : m.id === 'mcp-pingone'
                                  ? 'Direct PingOne server (workers use pong-gate)'
                                  : m.gatedByPingOne
                                    ? 'Enforced via PingOne Gate'
                                    : 'Direct (not allowed in gated mode)'
                            }
                            onClick={() => controller.setOrgMcpServerState(m.id, { gatedByPingOne: !m.gatedByPingOne })}
                          >
                            {m.gatedByPingOne ? 'Gate' : 'Direct'}
                          </button>
                        </div>
                        <span className="set-mcp-end mono">{m.endpointOrCommand}</span>
                        {probe && probe !== 'testing' && (
                          <span className={`set-probe-note ${probe.status}`}>
                            {probe.label} · {probe.detail}
                          </span>
                        )}
                      </div>

                      <div className="set-conn-actions">
                        <button
                          className="compact-btn"
                          type="button"
                          disabled={probe === 'testing'}
                          onClick={() => void runMcpTest(m.id)}
                        >
                          {probe === 'testing' ? '…' : 'Test'}
                        </button>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={m.enabled}
                          aria-label={`Enable ${m.name}`}
                          className="set-switch-hit"
                          onClick={() => {
                            const res = controller.setOrgMcpServerState(m.id, { enabled: !m.enabled });
                            if (res.blockedByGate) {
                              setConnectorNotice({
                                ok: false,
                                text: `Turn on Gate for ${m.name} to use it on gated agents.`,
                              });
                            }
                          }}
                        >
                          <span className={m.enabled ? 'iv-switch on' : 'iv-switch'} aria-hidden="true" />
                        </button>
                        {!core && (
                          <button
                            type="button"
                            className="set-remove-btn"
                            aria-label={`Remove ${m.name}`}
                            title="Remove connector"
                            onClick={() => {
                              mcpGenRef.current[m.id] = (mcpGenRef.current[m.id] ?? 0) + 1;
                              setMcpTests((prev) => {
                                const next = { ...prev };
                                delete next[m.id];
                                return next;
                              });
                              controller.removeMcpServer(m.id);
                              setConnectorNotice({ ok: true, text: `Removed ${m.name}.` });
                            }}
                          >
                            ×
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {availablePresets.length > 0 && (
                <div className="set-presets">
                  <span className="set-preset-label">Quick add</span>
                  <div className="set-preset-chips">
                    {availablePresets.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        className="inline-chip"
                        title={`${p.summary} (${p.endpointOrCommand})`}
                        onClick={() => addPreset(p.id)}
                      >
                        + {p.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <form className="set-add-box" onSubmit={addCustomConnector}>
                <div className="set-add-grid">
                  <input
                    className="set-input"
                    placeholder="Name"
                    aria-label="Connector name"
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                  />
                  <PixelSelect
                    label="Transport"
                    className="set-input"
                    value={newTransport}
                    options={TRANSPORTS}
                    onChange={setNewTransport}
                  />
                  <input
                    className="set-input mono"
                    placeholder={newTransport === 'http' ? 'https://mcp.example.com/mcp' : 'npx -y @org/mcp-server'}
                    aria-label={newTransport === 'http' ? 'Endpoint URL' : 'Stdio command'}
                    value={newEndpoint}
                    onChange={(e) => setNewEndpoint(e.target.value)}
                  />
                </div>
                <div className="set-import-bar">
                  <button
                    type="button"
                    className={`set-gate-pill${newGated ? ' on' : ''}`}
                    aria-pressed={newGated}
                    onClick={() => setNewGated((g) => !g)}
                  >
                    {newGated ? 'Gate enforced' : 'Direct'}
                  </button>
                  <button
                    className="btn-primary set-add-submit"
                    type="submit"
                    disabled={!newName.trim() || !newEndpoint.trim()}
                  >
                    Add
                  </button>
                  {connectorNotice && (
                    <span className={`set-note ${connectorNotice.ok ? 'ok' : 'err'}`}>{connectorNotice.text}</span>
                  )}
                </div>
              </form>

              {showImport && (
                <div className="set-import-box">
                  <textarea
                    className="set-textarea mono"
                    rows={4}
                    spellCheck={false}
                    placeholder="Paste .mcp.json or mcpServers JSON (env/headers stripped)"
                    value={rawJson}
                    onChange={(e) => setRawJson(e.target.value)}
                  />
                  <div className="set-import-bar">
                    <button className="btn-primary" type="button" disabled={!rawJson.trim()} onClick={importServers}>
                      Import
                    </button>
                    {importMsg && <span className={`set-note ${importMsg.ok ? 'ok' : 'err'}`}>{importMsg.text}</span>}
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === 'slack' && (
            <div className="set-pane">
              <div className="set-pane-head">
                <h3 className="set-pane-title">Slack</h3>
                <div className="set-head-actions">
                  {slackTest && <span className={`set-status-dot ${slackTest.status}`}>{slackTest.label}</span>}
                  <button
                    className="compact-btn"
                    type="button"
                    onClick={() => setSlackTest(testSlackConnector(slackWorkspace, slackBindings))}
                  >
                    Test
                  </button>
                  <button
                    className="compact-btn"
                    type="button"
                    onClick={() => setShowManifest((s) => !s)}
                  >
                    {showManifest ? 'Hide' : 'Manifest'}
                  </button>
                </div>
              </div>

              {showManifest ? (
                <div className="set-import-box">
                  <pre className="manifest-pre">{manifest.yaml}</pre>
                  <div className="set-import-bar">
                    <CopyButton text={manifest.yaml} label="Copy YAML" />
                    <button className="compact-btn" type="button" onClick={downloadManifest}>
                      Download .yaml
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="set-group">
                    <label className="set-row">
                      <span className="set-row-label">Domain</span>
                      <input
                        className="set-input mono"
                        value={slackWorkspace.workspaceDomain}
                        placeholder="team.slack.com"
                        onChange={(e) => {
                          setSlackTest(null);
                          controller.updateSlackWorkspace({ workspaceDomain: e.target.value });
                        }}
                      />
                    </label>
                    <div className="set-row">
                      <span className="set-row-label">Transport</span>
                      <div className="set-select-wrap">
                        <PixelSelect
                          label="Slack transport"
                          className="set-input"
                          value={slackWorkspace.transportMode}
                          options={SLACK_MODES}
                          onChange={(next) => {
                            setSlackTest(null);
                            controller.updateSlackWorkspace({ transportMode: next });
                          }}
                        />
                      </div>
                    </div>
                    {slackWorkspace.transportMode === 'events-api' && (
                      <label className="set-row">
                        <span className="set-row-label">Events URL</span>
                        <input
                          className="set-input mono"
                          value={slackWorkspace.eventsEndpointUrl}
                          placeholder="https://pong.example.com/slack/events"
                          onChange={(e) => {
                            setSlackTest(null);
                            controller.updateSlackWorkspace({ eventsEndpointUrl: e.target.value });
                          }}
                        />
                      </label>
                    )}
                  </div>

                  {slackTest && <div className={`set-note ${slackTest.status}`}>{slackTest.detail}</div>}

                  <div className="set-group">
                    {slackBindings.map((b) => (
                      <div key={b.agentId} className="set-slack-row">
                        <div className="set-mcp-id">
                          <span className="set-mcp-name mono">{b.handle}</span>
                          <span className="set-mcp-end">{nameOf(b.agentId)}</span>
                        </div>
                        <ChannelsInput
                          key={b.channels.join(',')}
                          binding={b}
                          onCommit={(channels) => controller.updateSlackBinding(b.agentId, { channels })}
                        />
                        <CopyButton text={b.handle} />
                        <button
                          type="button"
                          role="switch"
                          aria-checked={b.enabled}
                          aria-label={`Enable ${b.handle}`}
                          className="set-switch-hit"
                          onClick={() => controller.updateSlackBinding(b.agentId, { enabled: !b.enabled })}
                        >
                          <span className={b.enabled ? 'iv-switch on' : 'iv-switch'} aria-hidden="true" />
                        </button>
                      </div>
                    ))}
                  </div>

                  <div className="set-sim-block">
                    <div className="set-sim-grid">
                      <PixelSelect
                        label="Agent handle"
                        className="set-input mono"
                        value={handle}
                        options={slackBindings.map((b) => ({ value: b.handle, label: b.handle }))}
                        onChange={pickHandle}
                      />
                      {customChannelMode ? (
                        <div className="custom-select-row">
                          <input
                            className="set-input mono"
                            value={channel}
                            placeholder="#channel"
                            aria-label="Channel"
                            onChange={(e) => setChannel(e.target.value)}
                          />
                          <button
                            type="button"
                            className="custom-select-back"
                            title="Choose from configured channels"
                            onClick={() => {
                              setCustomChannelMode(false);
                              if (!channelOptions.includes(channel) && channelOptions[0]) {
                                setChannel(channelOptions[0]);
                              }
                            }}
                          >
                            List
                          </button>
                        </div>
                      ) : (
                        <PixelSelect
                          label="Channel"
                          className="set-input mono"
                          value={channelOptions.includes(channel) ? channel : (channelOptions[0] ?? '__custom_ch__')}
                          options={[
                            ...channelOptions.map((c) => ({ value: c, label: c })),
                            { value: '__custom_ch__', label: 'Custom channel…' },
                          ]}
                          onChange={(next) => {
                            if (next === '__custom_ch__') {
                              setCustomChannelMode(true);
                              setChannel('#');
                            } else {
                              setChannel(next);
                            }
                          }}
                        />
                      )}
                      <input
                        className="set-input"
                        value={sender}
                        aria-label="Sender"
                        onChange={(e) => setSender(e.target.value)}
                      />
                    </div>
                    <div className="set-sim-send">
                      <input
                        className="set-input"
                        value={text}
                        aria-label="Test mention message"
                        onChange={(e) => setText(e.target.value)}
                      />
                      <button
                        className="btn-primary"
                        type="button"
                        disabled={!handle || !text.trim() || !channel.trim()}
                        onClick={() =>
                          controller.simulateSlackMention({
                            handle,
                            channel: channel.trim(),
                            senderName: sender.trim() || 'Owner',
                            text,
                          })
                        }
                      >
                        Send
                      </button>
                    </div>
                    {recentMentions.length > 0 && (
                      <div className="set-mentions">
                        {recentMentions.map((m) => (
                          <div key={m.id} className="set-mention-line">
                            <span className={`set-status-dot${m.status === 'routed' ? ' ok' : ' err'}`}>{m.status}</span>
                            <span className="mono">{m.handle}</span>
                            <span className="set-mcp-end">{m.channel} · {m.text}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </ModalFrame>
  );
}
