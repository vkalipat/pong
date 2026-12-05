// First-run Pong workspace onboarding modal following the frosted liquid-glass design system.
// 4 lean steps: Identity -> Model -> Connectors -> Launch.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Liquid } from 'liquid-gooey';
import { useCockpit } from '../../lib/cockpitController';
import { CLAUDE_MODELS, parseImportedMcpJson } from '../../lib/orgConfig';
import {
  BUILTIN_TOOLS,
  createMcpServerFromPreset,
  MCP_CONNECTOR_PRESETS,
  testModelRouteConnector,
  validateImportedMcpServer,
} from '../../lib/toolRegistry';
import type { AnthropicOrgConfig, AnthropicRouteKind, ClaudeModelId, ImportedMcpServer } from '../../types/cockpit';
import { PongLogo } from '../PongLogo';
import { PixelSelect } from '../widgets/PixelGridPopover';
import { ModalFrame } from './SettingsModal';
import '../../styles/extensions.css';

export const ONBOARDING_STORAGE_KEY = 'pong.onboarded.v1';

export function shouldAutoOpenOnboarding(
  storage: Pick<Storage, 'getItem'> | undefined,
  search = '',
): boolean {
  if (typeof search === 'string' && new URLSearchParams(search).get('skipOnboarding') === '1') {
    return false;
  }
  try {
    return storage?.getItem(ONBOARDING_STORAGE_KEY) !== '1';
  } catch {
    return false;
  }
}

export function markOnboardingComplete(storage: Pick<Storage, 'setItem'> | undefined): void {
  try {
    storage?.setItem(ONBOARDING_STORAGE_KEY, '1');
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

type StepId = 'identity' | 'model' | 'connectors' | 'launch';

const STEPS: readonly { readonly id: StepId; readonly label: string }[] = [
  { id: 'identity', label: '1. Identity' },
  { id: 'model', label: '2. Model' },
  { id: 'connectors', label: '3. Connectors' },
  { id: 'launch', label: '4. Launch' },
];

const ROUTES: readonly { readonly value: AnthropicRouteKind; readonly label: string }[] = [
  { value: 'anthropic-org', label: 'Anthropic API' },
  { value: 'bedrock', label: 'Amazon Bedrock' },
  { value: 'vertex', label: 'Google Vertex' },
];

export interface OnboardingModalProps {
  readonly onComplete: () => void;
  readonly onSkip: () => void;
}

export function OnboardingModal({ onComplete, onSkip }: OnboardingModalProps) {
  const { controller, vm } = useCockpit();
  const { orgConfig: org, slackWorkspace } = vm.state;
  const active = vm.activeSession;

  const [stepIdx, setStepIdx] = useState(0);
  const step = STEPS[stepIdx]!;

  // Step 1: Identity & PingOne
  const [userDisplayName, setUserDisplayName] = useState(org.userDisplayName || 'Demo Owner');
  const [userEmail, setUserEmail] = useState(org.userEmail || 'demo.owner@pingidentity.com');
  const [pingOneHomeEnv, setPingOneHomeEnv] = useState(org.pingOneHomeEnv || 'pong-home');
  const [pingOneSandboxEnv, setPingOneSandboxEnv] = useState(org.pingOneSandboxEnv || 'bank-demo');
  const [pingOneSsoEnabled, setPingOneSsoEnabled] = useState(org.pingOneSsoEnabled);

  // Step 2: Model route
  const [route, setRoute] = useState<AnthropicRouteKind>(org.route);
  const [orgId, setOrgId] = useState(org.orgId);
  const [workspaceId, setWorkspaceId] = useState(org.workspaceId);
  const [bedrockRegion, setBedrockRegion] = useState(org.bedrockRegion ?? 'us-west-2');
  const [bedrockRoleArn, setBedrockRoleArn] = useState(org.bedrockRoleArn ?? '');
  const [vertexProjectId, setVertexProjectId] = useState(org.vertexProjectId ?? '');
  const [vertexRegion, setVertexRegion] = useState(org.vertexRegion ?? 'us-east5');
  const [defaultModel, setDefaultModel] = useState<ClaudeModelId>(org.defaultModel);

  // Step 3: Tools & Connectors
  const builtinIdSet = useMemo(() => new Set(BUILTIN_TOOLS.map((t) => t.id)), []);
  const [starterTools, setStarterTools] = useState<string[]>(() =>
    active ? active.allowedTools.filter((t) => builtinIdSet.has(t)) : ['pingone', 'terminal', 'slack'],
  );
  const [selectedPresets, setSelectedPresets] = useState<string[]>(() =>
    MCP_CONNECTOR_PRESETS.filter((p) => org.importedSetup.mcpServers.some((m) => m.id === p.id && m.enabled)).map((p) => p.id),
  );
  const [showJsonImport, setShowJsonImport] = useState(false);
  const [rawJson, setRawJson] = useState('');
  const [importedExtra, setImportedExtra] = useState<ImportedMcpServer[]>([]);
  const [importNote, setImportNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [slackChannel, setSlackChannel] = useState(slackWorkspace.defaultChannels[0] ?? '#pong-demo');

  // Liquid step pill measurement
  const stepWrapRef = useRef<HTMLDivElement>(null);
  const [pill, setPill] = useState({ left: 0, top: 0, width: 0, height: 0 });
  useEffect(() => {
    const wrap = stepWrapRef.current;
    const measure = () => {
      const btn = wrap?.querySelector<HTMLElement>(`[data-ob-step="${step.id}"]`);
      if (!wrap || !btn) return;
      setPill({ left: btn.offsetLeft, top: btn.offsetTop, width: btn.offsetWidth, height: btn.offsetHeight });
    };
    measure();
    const ro = wrap ? new ResizeObserver(measure) : null;
    if (wrap) ro?.observe(wrap);
    return () => ro?.disconnect();
  }, [step.id]);

  const draftOrg: AnthropicOrgConfig = useMemo(
    () => ({
      ...org,
      userDisplayName,
      userEmail,
      pingOneHomeEnv,
      pingOneSandboxEnv,
      pingOneSsoEnabled,
      route,
      orgId,
      workspaceId,
      bedrockRegion,
      bedrockRoleArn,
      vertexProjectId,
      vertexRegion,
      defaultModel,
    }),
    [
      org,
      userDisplayName,
      userEmail,
      pingOneHomeEnv,
      pingOneSandboxEnv,
      pingOneSsoEnabled,
      route,
      orgId,
      workspaceId,
      bedrockRegion,
      bedrockRoleArn,
      vertexProjectId,
      vertexRegion,
      defaultModel,
    ],
  );
  const routeCheck = useMemo(() => testModelRouteConnector(draftOrg), [draftOrg]);

  const toggleTool = (id: string) => {
    setStarterTools((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const togglePreset = (id: string) => {
    setSelectedPresets((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleImportJson = () => {
    const parsed = parseImportedMcpJson(rawJson);
    if (parsed.servers.length === 0) {
      setImportNote({ ok: false, text: parsed.errors[0] ?? 'No connectors found.' });
      return;
    }
    const presetPool = selectedPresets
      .map((id) => createMcpServerFromPreset(id))
      .filter((s): s is ImportedMcpServer => s !== null);
    const seenPool = [...org.importedSetup.mcpServers, ...presetPool, ...importedExtra];
    const fresh: ImportedMcpServer[] = [];
    const errors = [...parsed.errors];
    for (const s of parsed.servers) {
      const check = validateImportedMcpServer(s, [...seenPool, ...fresh]);
      if (!check.ok) {
        errors.push(check.error);
        continue;
      }
      // Keep unverified JSON imports Direct (gatedByPingOne: false) until explicitly reviewed in Settings
      fresh.push({ ...s, enabled: true, gatedByPingOne: false });
    }
    if (fresh.length > 0) {
      setImportedExtra((prev) => [...prev, ...fresh]);
      setRawJson('');
    }
    setImportNote({
      ok: fresh.length > 0 && errors.length === 0,
      text: [
        fresh.length > 0 ? `Staged ${fresh.length} connector${fresh.length === 1 ? '' : 's'}.` : 'No connectors staged.',
        ...errors,
      ].join(' '),
    });
  };

  const finish = () => {
    const presetServers = selectedPresets
      .map((id) => createMcpServerFromPreset(id, { enabled: true }))
      .filter((s): s is ImportedMcpServer => s !== null);
    const disabledPresetIds = MCP_CONNECTOR_PRESETS
      .filter((p) => !selectedPresets.includes(p.id) && org.importedSetup.mcpServers.some((m) => m.id === p.id))
      .map((p) => p.id);
    const deduped = new Map<string, ImportedMcpServer>();
    for (const s of presetServers) deduped.set(s.id, s);
    for (const s of importedExtra) if (!deduped.has(s.id)) deduped.set(s.id, s);

    controller.completeOnboarding({
      userDisplayName,
      userEmail,
      pingOneHomeEnv,
      pingOneSandboxEnv,
      pingOneSsoEnabled,
      route,
      orgId,
      workspaceId,
      bedrockRegion,
      bedrockRoleArn,
      vertexProjectId,
      vertexRegion,
      defaultModel,
      starterTools,
      addedMcpServers: Array.from(deduped.values()),
      disabledPresetIds,
      defaultSlackChannel: slackChannel,
    });
    onComplete();
  };

  const gateSetup = org.importedSetup;
  const gatePolicyOk =
    gateSetup.preToolUseGateHook && gateSetup.hookOnFailure === 'block' && gateSetup.scrubbedWorkerEnv;
  const launchStatus =
    routeCheck.status === 'err' || !gateSetup.preToolUseGateHook
      ? { tone: 'err', label: routeCheck.status === 'err' ? routeCheck.label : 'Gate hook missing' }
      : routeCheck.status === 'warn' || !gatePolicyOk
        ? { tone: 'warn', label: routeCheck.status === 'warn' ? routeCheck.label : 'Gate policy warning' }
        : { tone: 'ok', label: 'Route & policy ready' };

  const chosenModelLabel = CLAUDE_MODELS.find((m) => m.id === defaultModel)?.label.replace(/^Claude\s+/i, '') ?? defaultModel;
  const chosenToolLabels = BUILTIN_TOOLS.filter((t) => starterTools.includes(t.id)).map((t) => t.label);
  const chosenConnectorNames = [
    ...selectedPresets.map((id) => MCP_CONNECTOR_PRESETS.find((p) => p.id === id)?.label ?? id),
    ...importedExtra.map((s) => s.name),
  ];

  return (
    <ModalFrame
      title="Pong"
      subtitle="Workspace setup"
      icon={<PongLogo size={28} badge />}
      wide
      onClose={onSkip}
      headerActions={
        <button className="compact-btn" type="button" onClick={onSkip}>
          Skip
        </button>
      }
    >
      <div className="ob-shell">
        <Liquid
          ref={stepWrapRef}
          className="hl-goo-tabs ob-steps"
          blur={4}
          contrast={20}
          fill="#ffffff"
          shadow="inset 0 1px 0 rgba(255, 255, 255, 0.35)"
          role="navigation"
          aria-label="Setup steps"
        >
          {pill.width > 0 && (
            <Liquid.Item effect="move" move={{ springiness: 0.68, wobble: 0.22, stretch: 0.18, trail: 0.16 }}>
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
              type="button"
              data-ob-step={s.id}
              aria-current={idx === stepIdx ? 'step' : undefined}
              className={`hl-goo-tab ob-step-btn${idx === stepIdx ? ' active' : ''}`}
              onClick={() => setStepIdx(idx)}
            >
              {s.label}
            </button>
          ))}
        </Liquid>

        <div className="ob-body">
          {step.id === 'identity' && (
            <div className="set-pane">
              <div className="set-group">
                <label className="set-row">
                  <span className="set-row-label">Name</span>
                  <input
                    className="set-input"
                    value={userDisplayName}
                    placeholder="Your name"
                    autoFocus
                    onChange={(e) => setUserDisplayName(e.target.value)}
                  />
                </label>
                <label className="set-row">
                  <span className="set-row-label">Email</span>
                  <input
                    className="set-input mono"
                    value={userEmail}
                    placeholder="you@company.com"
                    onChange={(e) => setUserEmail(e.target.value)}
                  />
                </label>
              </div>

              <div className="set-group">
                <div className="set-row">
                  <span className="set-row-label">PingOne SSO</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={pingOneSsoEnabled}
                    aria-label="PingOne SSO"
                    className="set-switch-hit"
                    onClick={() => setPingOneSsoEnabled((v) => !v)}
                  >
                    <span className={pingOneSsoEnabled ? 'iv-switch on' : 'iv-switch'} aria-hidden="true" />
                  </button>
                </div>
                <label className="set-row">
                  <span className="set-row-label">Home env</span>
                  <input
                    className="set-input mono"
                    value={pingOneHomeEnv}
                    onChange={(e) => setPingOneHomeEnv(e.target.value)}
                  />
                </label>
                <label className="set-row">
                  <span className="set-row-label">Sandbox env</span>
                  <input
                    className="set-input mono"
                    value={pingOneSandboxEnv}
                    onChange={(e) => setPingOneSandboxEnv(e.target.value)}
                  />
                </label>
              </div>
            </div>
          )}

          {step.id === 'model' && (
            <div className="set-pane">
              <div className="set-group">
                <div className="set-row">
                  <span className="set-row-label">Provider</span>
                  <div className="set-select-wrap">
                    <PixelSelect
                      label="Model provider"
                      className="set-input"
                      value={route}
                      options={ROUTES}
                      onChange={setRoute}
                    />
                  </div>
                </div>
                {route === 'anthropic-org' && (
                  <>
                    <label className="set-row">
                      <span className="set-row-label">Org ID</span>
                      <input className="set-input mono" value={orgId} onChange={(e) => setOrgId(e.target.value)} />
                    </label>
                    <label className="set-row">
                      <span className="set-row-label">Workspace ID</span>
                      <input className="set-input mono" value={workspaceId} onChange={(e) => setWorkspaceId(e.target.value)} />
                    </label>
                  </>
                )}
                {route === 'bedrock' && (
                  <>
                    <label className="set-row">
                      <span className="set-row-label">Region</span>
                      <input className="set-input mono" value={bedrockRegion} onChange={(e) => setBedrockRegion(e.target.value)} />
                    </label>
                    <label className="set-row">
                      <span className="set-row-label">Role ARN</span>
                      <input className="set-input mono" value={bedrockRoleArn} onChange={(e) => setBedrockRoleArn(e.target.value)} />
                    </label>
                  </>
                )}
                {route === 'vertex' && (
                  <>
                    <label className="set-row">
                      <span className="set-row-label">Project ID</span>
                      <input className="set-input mono" value={vertexProjectId} onChange={(e) => setVertexProjectId(e.target.value)} />
                    </label>
                    <label className="set-row">
                      <span className="set-row-label">Region</span>
                      <input className="set-input mono" value={vertexRegion} onChange={(e) => setVertexRegion(e.target.value)} />
                    </label>
                  </>
                )}
                <div className="set-row">
                  <span className="set-row-label">Default model</span>
                  <div className="set-select-wrap">
                    <PixelSelect
                      label="Default model"
                      className="set-input"
                      value={defaultModel}
                      options={CLAUDE_MODELS.map((m) => ({ value: m.id, label: m.label.replace(/^Claude\s+/i, '') }))}
                      onChange={setDefaultModel}
                    />
                  </div>
                </div>
              </div>

              <div className="ob-status-line">
                <span className={`set-status-dot ${routeCheck.status}`}>{routeCheck.label}</span>
                <span className="set-note">{routeCheck.detail}</span>
              </div>
            </div>
          )}

          {step.id === 'connectors' && (
            <div className="set-pane">
              <div className="ob-block">
                <span className="field-label">Tools</span>
                <div className="ob-tool-grid">
                  {BUILTIN_TOOLS.map((t) => {
                    const on = starterTools.includes(t.id);
                    return (
                      <button
                        key={t.id}
                        type="button"
                        className={`ob-tool-tile${on ? ' on' : ''}`}
                        aria-pressed={on}
                        onClick={() => toggleTool(t.id)}
                      >
                        <div className="ob-tool-top">
                          <span className="strong">{t.label}</span>
                          <span className="tool-toggle-mark" aria-hidden="true">{on ? '✓' : '+'}</span>
                        </div>
                        <span className="ob-tool-sub">{t.summary}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="ob-block">
                <div className="set-pane-head">
                  <span className="field-label">MCP connectors</span>
                  <button
                    className="compact-btn"
                    type="button"
                    onClick={() => setShowJsonImport((v) => !v)}
                  >
                    {showJsonImport ? 'Hide JSON' : 'Import JSON'}
                  </button>
                </div>
                <div className="ob-tool-grid">
                  {MCP_CONNECTOR_PRESETS.map((p) => {
                    const on = selectedPresets.includes(p.id);
                    return (
                      <button
                        key={p.id}
                        type="button"
                        className={`ob-tool-tile${on ? ' on' : ''}`}
                        aria-pressed={on}
                        onClick={() => togglePreset(p.id)}
                      >
                        <div className="ob-tool-top">
                          <span className="strong">{p.label}</span>
                          <span className="tool-toggle-mark" aria-hidden="true">{on ? '✓' : '+'}</span>
                        </div>
                        <span className="ob-tool-sub">{p.summary}</span>
                      </button>
                    );
                  })}
                </div>

                {showJsonImport && (
                  <div className="set-import-box">
                    <textarea
                      className="set-textarea mono"
                      rows={3}
                      spellCheck={false}
                      placeholder="Paste .mcp.json or mcpServers JSON"
                      value={rawJson}
                      onChange={(e) => setRawJson(e.target.value)}
                    />
                    <div className="set-import-bar">
                      <button className="compact-btn" type="button" disabled={!rawJson.trim()} onClick={handleImportJson}>
                        Stage connectors
                      </button>
                      {importNote && <span className={`set-note ${importNote.ok ? 'ok' : 'err'}`}>{importNote.text}</span>}
                    </div>
                  </div>
                )}
              </div>

              <div className="set-group">
                <label className="set-row">
                  <span className="set-row-label">Slack channel</span>
                  <input
                    className="set-input mono"
                    value={slackChannel}
                    placeholder="#pong-demo"
                    onChange={(e) => setSlackChannel(e.target.value)}
                  />
                </label>
              </div>
            </div>
          )}

          {step.id === 'launch' && (
            <div className="set-pane">
              <div className="set-group">
                <div className="set-row">
                  <span className="set-row-label">Owner</span>
                  <span className="set-row-val">{userDisplayName || 'Owner'} · <span className="mono">{userEmail}</span></span>
                </div>
                <div className="set-row">
                  <span className="set-row-label">PingOne</span>
                  <span className="set-row-val mono">{pingOneHomeEnv} → {pingOneSandboxEnv} · {pingOneSsoEnabled ? 'SSO' : 'Local'}</span>
                </div>
                <div className="set-row">
                  <span className="set-row-label">Model</span>
                  <span className="set-row-val mono">{route} · {chosenModelLabel}</span>
                </div>
                <div className="set-row">
                  <span className="set-row-label">Tools</span>
                  <span className="set-row-val">{chosenToolLabels.length > 0 ? chosenToolLabels.join(', ') : 'None'}</span>
                </div>
                <div className="set-row">
                  <span className="set-row-label">Connectors</span>
                  <span className="set-row-val">
                    {chosenConnectorNames.length > 0 ? chosenConnectorNames.join(', ') : 'PingOne Gate'}
                  </span>
                </div>
                <div className="set-row">
                  <span className="set-row-label">Slack</span>
                  <span className="set-row-val mono">{slackChannel.trim() || '#pong-demo'}</span>
                </div>
              </div>

              <div className="ob-status-line">
                <span className={`set-status-dot ${launchStatus.tone}`}>{launchStatus.label}</span>
                <span className="set-note">
                  PreToolUse hook {gateSetup.preToolUseGateHook ? gateSetup.hookOnFailure : 'missing'} ·{' '}
                  {gateSetup.scrubbedWorkerEnv ? 'scrubbed worker env' : 'unscrubbed worker env'}
                </span>
              </div>
            </div>
          )}
        </div>

        <footer className="ob-foot">
          <div className="ob-foot-left">
            {stepIdx > 0 && (
              <button className="compact-btn" type="button" onClick={() => setStepIdx((i) => Math.max(0, i - 1))}>
                Back
              </button>
            )}
          </div>
          <div className="ob-foot-right">
            {stepIdx < STEPS.length - 1 ? (
              <button className="btn-primary" type="button" onClick={() => setStepIdx((i) => Math.min(STEPS.length - 1, i + 1))}>
                Next
              </button>
            ) : (
              <button className="btn-primary" type="button" onClick={finish}>
                Launch Pong
              </button>
            )}
          </div>
        </footer>
      </div>
    </ModalFrame>
  );
}
