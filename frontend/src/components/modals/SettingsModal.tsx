// Unified Pong Settings dialog matching the frosted floating-panel design system:
// PingOne Gate & Environments, Model Route, Custom MCP Servers, and Slack Routing.
import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { Liquid } from 'liquid-gooey';
import { useCockpit } from '../../lib/cockpitController';
import { getHalftoneByIndex } from '../../lib/halftoneAllocator';
import { parseImportedMcpJson, validateOrgConfig } from '../../lib/orgConfig';
import { generateSlackAppManifest } from '../../lib/slackIntegration';
import { liquidFillForTheme, useTheme } from '../../lib/theme';
import type { AnthropicOrgConfig, AnthropicRouteKind, SlackAgentBinding } from '../../types/cockpit';
import { PixelSelect } from '../widgets/PixelGridPopover';
import '../../styles/extensions.css';

export type SettingsTabId = 'pingone' | 'route' | 'mcp' | 'slack';

export interface ModalFrameProps {
  readonly title: string;
  readonly subtitle?: string;
  readonly wide?: boolean;
  readonly flush?: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

/** Frosted glass dialog with Tab focus trapping, Escape dismissal, and opener focus restoration. */
export function ModalFrame({ title, subtitle, wide, flush, onClose, children }: ModalFrameProps) {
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
          <div className="modal-header-titles">
            <h2 className="modal-title" id={titleId}>{title}</h2>
            {subtitle && <span className="modal-subtitle">{subtitle}</span>}
          </div>
          <button className="round-btn" type="button" aria-label="Close" onClick={onClose}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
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
  { id: 'route', label: 'Model Route' },
  { id: 'mcp', label: 'MCP Servers' },
  { id: 'slack', label: 'Slack' },
];

const ROUTES: readonly { readonly value: AnthropicRouteKind; readonly label: string }[] = [
  { value: 'anthropic-org', label: 'Anthropic Org API' },
  { value: 'bedrock', label: 'Amazon Bedrock' },
  { value: 'vertex', label: 'Google Vertex AI' },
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
    { field: 'orgId', label: 'Organization ID' },
    { field: 'workspaceId', label: 'Workspace ID' },
    { field: 'workspaceName', label: 'Workspace name' },
  ],
  bedrock: [
    { field: 'bedrockRegion', label: 'Region' },
    { field: 'bedrockRoleArn', label: 'Invoke role ARN' },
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
}

export function SettingsModal({ initialTab = 'pingone', onClose }: SettingsModalProps) {
  const { controller, vm } = useCockpit();
  const { theme, setTheme } = useTheme();
  const { orgConfig: org, slackBindings, slackMentions, slackWorkspace, sessions } = vm.state;
  const setup = org.importedSetup;
  const check = validateOrgConfig(org);

  const uid = useId();
  const [tab, setTab] = useState<SettingsTabId>(initialTab);
  const [rawJson, setRawJson] = useState('');
  const [importMsg, setImportMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [showManifest, setShowManifest] = useState(false);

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

  const gateStatus = !setup.preToolUseGateHook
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
  const [sender, setSender] = useState(org.userDisplayName || 'Demo Owner');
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
    const b = slackBindings.find((x) => x.handle === next);
    const opts = b?.channels.length ? b.channels : slackWorkspace.defaultChannels;
    setChannel(opts[0] ?? '#pong-demo');
  };

  const importServers = () => {
    const result = parseImportedMcpJson(rawJson);
    const known = new Set(setup.mcpServers.map((m) => m.id));
    const added = result.servers.filter((s) => !known.has(s.id));
    if (added.length > 0) {
      patch({ importedSetup: { ...setup, mcpServers: [...setup.mcpServers, ...added] } });
    }
    const skipped = result.servers.length - added.length;
    const parts = [
      `Imported ${added.length} server${added.length === 1 ? '' : 's'}.`,
      ...(skipped > 0 ? [`${skipped} already present.`] : []),
      ...result.errors,
    ];
    setImportMsg({ ok: result.errors.length === 0 || added.length > 0, text: parts.join(' ') });
    if (added.length > 0) setRawJson('');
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
        onChange={(e) => patch({ [f]: e.target.value } as Partial<AnthropicOrgConfig>)}
      />
    </label>
  );

  return (
    <ModalFrame title="Settings" wide flush onClose={onClose}>
      <div className="set-shell">
        <nav className="set-nav" aria-label="Settings sections">
          <Liquid
            ref={navRef}
            className="set-nav-liquid"
            blur={4}
            contrast={20}
            fill={liquidFillForTheme(theme)}
            shadow="inset 0 1px 0 rgba(255, 255, 255, 0.35)"
            role="tablist"
            aria-orientation="vertical"
          >
            {navPill.height > 0 && (
              <Liquid.Item effect="move" move={{ springiness: 0.56, wobble: 0.4, stretch: 0.28, trail: 0.5 }}>
                <span
                  className="set-nav-pill"
                  style={{ transform: `translateY(${navPill.top}px)`, height: navPill.height }}
                  aria-hidden="true"
                />
              </Liquid.Item>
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
          </Liquid>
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
                <h3 className="set-pane-title">PingOne Gate</h3>
                <span className={`set-status-dot ${gateStatus.tone}`}>
                  {gateStatus.label}
                </span>
              </div>

              <div className="set-group">
                <div className="set-row">
                  <span className="set-row-label">Liquid glass theme</span>
                  <div className="set-theme-group" role="group" aria-label="Appearance">
                    <button
                      type="button"
                      className={`set-theme-btn${theme === 'light' ? ' active' : ''}`}
                      aria-pressed={theme === 'light'}
                      onClick={() => setTheme('light')}
                    >
                      Light
                    </button>
                    <button
                      type="button"
                      className={`set-theme-btn${theme === 'dark' ? ' active' : ''}`}
                      aria-pressed={theme === 'dark'}
                      onClick={() => setTheme('dark')}
                    >
                      Dark
                    </button>
                  </div>
                </div>
                <div className="set-row">
                  <span className="set-row-label">PingOne SSO</span>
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
                {textRow('pingOneHomeEnv', 'Home environment')}
                {textRow('pingOneSandboxEnv', 'Sandbox environment')}
              </div>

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
                  <span className="set-row-label">Worker environment</span>
                  <span className="set-row-val mono">{setup.scrubbedWorkerEnv ? 'scrubbed' : 'unscrubbed'}</span>
                </div>
              </div>
            </div>
          )}

          {tab === 'route' && (
            <div className="set-pane">
              <div className="set-pane-head">
                <h3 className="set-pane-title">Model Route</h3>
                <span className={`set-status-dot${check.valid ? ' ok' : ' err'}`}>
                  {check.valid ? 'Configured' : 'Incomplete'}
                </span>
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
                      onChange={(next) => patch({ route: next })}
                    />
                  </div>
                </div>
                {ROUTE_INPUTS[org.route].map((i) => textRow(i.field, i.label))}
              </div>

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
                <h3 className="set-pane-title">MCP Servers</h3>
                <span className="set-count mono">{setup.mcpServers.length}</span>
              </div>

              <div className="set-group">
                {setup.mcpServers.map((m) => (
                  <div key={m.id} className="set-row">
                    <div className="set-mcp-id">
                      <span className="set-mcp-name mono">{m.name}</span>
                      <span className="set-mcp-end mono">{m.endpointOrCommand}</span>
                    </div>
                    <span className={`set-status-dot${m.enabled ? ' ok' : ''}`}>
                      {m.enabled ? 'Active' : 'Off'}
                    </span>
                  </div>
                ))}
              </div>

              <div className="set-import-box">
                <textarea
                  className="set-textarea mono"
                  rows={4}
                  spellCheck={false}
                  placeholder="Paste .mcp.json or mcpServers JSON"
                  value={rawJson}
                  onChange={(e) => setRawJson(e.target.value)}
                />
                <div className="set-import-bar">
                  <button className="btn-primary" type="button" disabled={!rawJson.trim()} onClick={importServers}>
                    Import servers
                  </button>
                  {importMsg && <span className={`set-note ${importMsg.ok ? 'ok' : 'err'}`}>{importMsg.text}</span>}
                </div>
              </div>
            </div>
          )}

          {tab === 'slack' && (
            <div className="set-pane">
              <div className="set-pane-head">
                <h3 className="set-pane-title">Slack Routing</h3>
                <button
                  className="compact-btn"
                  type="button"
                  onClick={() => setShowManifest((s) => !s)}
                >
                  {showManifest ? 'Hide manifest' : 'App manifest'}
                </button>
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
                      <input
                        className="set-input mono"
                        list="pong-slack-channels"
                        value={channel}
                        aria-label="Channel"
                        onChange={(e) => setChannel(e.target.value)}
                      />
                      <datalist id="pong-slack-channels">
                        {channelOptions.map((c) => <option key={c} value={c} />)}
                      </datalist>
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
                        Test mention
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
