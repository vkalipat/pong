import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useCockpit } from '../../lib/cockpitController';
import { parseImportedMcpJson, validateOrgConfig } from '../../lib/orgConfig';
import type { AnthropicOrgConfig, AnthropicRouteKind } from '../../types/cockpit';
import '../../styles/extensions.css';

// --- shared modal primitives (also used by SlackAgentsModal, NewAgentModal and CrewsView) ---

export interface ModalFrameProps {
  readonly title: string;
  readonly subtitle?: string;
  readonly wide?: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

/** Frosted dialog: backdrop click or Escape closes it. */
export function ModalFrame({ title, subtitle, wide, onClose, children }: ModalFrameProps) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  // Mount-only: trap Tab focus inside the modal, close on Escape, and restore opener focus on close.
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
        className={`modal-panel${wide ? ' wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <div className="modal-header">
          <div>
            <div className="modal-title" id={titleId}>{title}</div>
            {subtitle && <div className="card-meta">{subtitle}</div>}
          </div>
          <button className="round-btn" type="button" aria-label="Close" onClick={onClose}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

/** One-click copy with a short "Copied" confirmation. */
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

// --- Anthropic Organization setup ---

const ROUTES: readonly { readonly id: AnthropicRouteKind; readonly label: string }[] = [
  { id: 'anthropic-org', label: 'Anthropic Org API' },
  { id: 'bedrock', label: 'Amazon Bedrock' },
  { id: 'vertex', label: 'Google Vertex AI' },
];

type TextField = 'orgId' | 'workspaceId' | 'workspaceName' | 'bedrockRegion' | 'bedrockRoleArn' | 'vertexProjectId' | 'vertexRegion' | 'pingOneHomeEnv' | 'pingOneSandboxEnv';

const ROUTE_INPUTS: Readonly<Record<AnthropicRouteKind, readonly { field: TextField; label: string }[]>> = {
  'anthropic-org': [
    { field: 'orgId', label: 'Organization ID' },
    { field: 'workspaceId', label: 'Workspace ID' },
    { field: 'workspaceName', label: 'Workspace name' },
  ],
  bedrock: [
    { field: 'bedrockRegion', label: 'Bedrock region' },
    { field: 'bedrockRoleArn', label: 'Invoke role ARN' },
  ],
  vertex: [
    { field: 'vertexProjectId', label: 'Vertex project ID' },
    { field: 'vertexRegion', label: 'Vertex region' },
  ],
};

export function OrgSetupModal({ onClose }: { onClose: () => void }) {
  const { controller, vm } = useCockpit();
  const org = vm.state.orgConfig;
  const setup = org.importedSetup;
  const check = validateOrgConfig(org);
  const [rawJson, setRawJson] = useState('');
  const [importMsg, setImportMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const patch = (p: Partial<AnthropicOrgConfig>) => controller.updateOrgConfig(p);

  const importServers = () => {
    const result = parseImportedMcpJson(rawJson);
    const known = new Set(setup.mcpServers.map((m) => m.id));
    const added = result.servers.filter((s) => !known.has(s.id));
    if (added.length > 0) {
      patch({ importedSetup: { ...setup, mcpServers: [...setup.mcpServers, ...added] } });
    }
    const skipped = result.servers.length - added.length;
    const parts = [
      `Imported ${added.length} server${added.length === 1 ? '' : 's'} (disabled until you enable them; env and headers dropped).`,
      ...(skipped > 0 ? [`${skipped} already present.`] : []),
      ...result.errors,
    ];
    setImportMsg({ ok: result.errors.length === 0 || added.length > 0, text: parts.join(' ') });
  };

  const field = (f: TextField, label: string) => (
    <label key={f} className="field">
      <span className="field-label">{label}</span>
      <input
        className="field-input mono"
        value={org[f] ?? ''}
        onChange={(e) => patch({ [f]: e.target.value } as Partial<AnthropicOrgConfig>)}
      />
    </label>
  );

  const posture: readonly { label: string; ok: boolean }[] = [
    { label: `PreToolUse hook ${setup.preToolUseGateHook ? 'installed' : 'missing'}`, ok: setup.preToolUseGateHook },
    { label: `PreToolUse hook onFailure: ${setup.hookOnFailure}`, ok: setup.hookOnFailure === 'block' },
    {
      label: setup.settingSourcesPolicy === 'isolated-empty' ? 'settingSources: []' : 'settingSources: org allowlist',
      ok: true,
    },
    { label: setup.scrubbedWorkerEnv ? 'Scrubbed worker env' : 'Worker env not scrubbed', ok: setup.scrubbedWorkerEnv },
  ];

  return (
    <ModalFrame
      title="Anthropic Organization"
      subtitle={`${org.orgName || 'Not connected'} · ${org.userEmail || 'no user'}`}
      wide
      onClose={onClose}
    >
      <section className="modal-section">
        <div className="section-title">Model route</div>
        <div className="segmented" role="tablist">
          {ROUTES.map((r) => (
            <button
              key={r.id}
              className={`nav-tab${org.route === r.id ? ' active' : ''}`}
              type="button"
              role="tab"
              aria-selected={org.route === r.id}
              onClick={() => patch({ route: r.id })}
            >
              {r.label}
            </button>
          ))}
        </div>
        <div className="field-grid">{ROUTE_INPUTS[org.route].map((i) => field(i.field, i.label))}</div>
        <div className="badge-row">
          {check.valid ? (
            <span className="check-badge ok">✓ Route configured</span>
          ) : (
            check.errors.map((e) => <span key={e} className="check-badge err">✕ {e}</span>)
          )}
          {check.warnings.map((w) => <span key={w} className="check-badge warn">! {w}</span>)}
        </div>
      </section>

      <section className="modal-section">
        <div className="section-title">PingOne</div>
        <label className="toggle-row">
          <input
            type="checkbox"
            className="toggle"
            checked={org.pingOneSsoEnabled}
            onChange={(e) => patch({ pingOneSsoEnabled: e.target.checked })}
          />
          <span>PingOne SSO for cockpit sign-in</span>
        </label>
        <div className="field-grid">
          {field('pingOneHomeEnv', 'Home environment')}
          {field('pingOneSandboxEnv', 'Sandbox environment')}
        </div>
        <div className="section-title">Gate security posture</div>
        <div className="badge-row">
          {posture.map((p) => (
            <span key={p.label} className={`check-badge ${p.ok ? 'ok' : 'err'}`}>
              <span aria-hidden="true">{p.ok ? '✓' : '✕'}</span>
              <span className="mono">{p.label}</span>
            </span>
          ))}
        </div>
      </section>

      <section className="modal-section">
        <div className="section-title">Import existing Claude Code setup</div>
        <div className="card-meta">
          Paste a <code>.mcp.json</code> or the <code>mcpServers</code> block of <code>~/.claude.json</code>. Only names,
          transports and commands or URLs are kept.
        </div>
        <textarea
          className="field-input field-textarea mono"
          rows={6}
          spellCheck={false}
          placeholder={'{\n  "mcpServers": {\n    "pingone": { "command": "pingone-mcp-server", "args": ["run"] }\n  }\n}'}
          value={rawJson}
          onChange={(e) => setRawJson(e.target.value)}
        />
        <div className="badge-row">
          <button className="compact-btn" type="button" disabled={!rawJson.trim()} onClick={importServers}>
            Import MCP Servers
          </button>
          {importMsg && <span className={`check-badge ${importMsg.ok ? 'ok' : 'err'}`}>{importMsg.text}</span>}
        </div>
        <div className="row-list">
          {setup.mcpServers.map((m) => (
            <div key={m.id} className="list-row">
              <span className="mono strong">{m.name}</span>
              <span className="tool-pill mono">{m.transport}</span>
              <span className="list-row-grow mono muted">{m.endpointOrCommand}</span>
              <span className="tool-pill">{m.source}</span>
              <span className={`check-badge ${m.enabled ? 'ok' : 'warn'}`}>{m.enabled ? 'Enabled' : 'Disabled'}</span>
            </div>
          ))}
        </div>
      </section>
    </ModalFrame>
  );
}
