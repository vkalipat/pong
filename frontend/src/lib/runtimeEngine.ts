// Adaptive Pong runtime engine: derives per-session context budgets, model/effort profiles,
// live PingOne Gate policy check specs, dynamic policy diffs, and tool-aware agent execution plans
// from real session state (model, thinking effort, enabled tools/MCPs, messages, cards, attachments).
import type {
  AgentSession,
  AnthropicOrgConfig,
  ClaudeModelId,
  ComposerAttachment,
  DecisionCard,
  PlannedChange,
  SlackAgentBinding,
  StepUpCard,
  ThinkingEffort,
} from '../types/cockpit';
import { SELECTABLE_TOOLS } from './agentAvatars';
import { CLAUDE_MODELS } from './orgConfig';

export interface ModelRuntimeProfile {
  readonly id: ClaudeModelId;
  readonly softWindowTokens: number;
  readonly thinkingBudgetMultiplier: number;
  readonly checkThroughputPeak: number; // checks/s peak
  readonly stepDelayMs: number; // per-phase latency for realistic adaptive pacing
  readonly orbSpeed: number;
  readonly avatarSpeed: number;
}

export interface EffortRuntimeProfile {
  readonly id: ThinkingEffort;
  readonly baseThinkingTokens: number;
  readonly checkDepthScale: number; // scales ticks per check suite
  readonly orbDotDensity: number;
  readonly deepVerification: boolean;
}

export interface AdaptiveContextSlice {
  readonly id: string;
  readonly label: string;
  readonly tokens: number;
  readonly color: string;
  readonly reclaimable?: boolean;
  readonly detail: string;
}

export interface AdaptiveSessionContext {
  readonly slices: readonly AdaptiveContextSlice[];
  readonly softWindow: number;
  readonly contextMax: number;
  readonly thinkingTokens: number;
}

export interface LiveCheckTrack {
  readonly id: string;
  readonly name: string;
  readonly count: number;
  readonly startT: number;
  readonly endT: number;
  readonly durationSec: number;
  readonly failIndices: readonly number[];
  readonly repairedIndices: readonly number[];
}

export interface ActiveAgentRun {
  readonly sessionId: string;
  readonly phase: 'searching' | 'connecting' | 'working' | 'weaving' | 'solving';
  readonly label: string;
  readonly startedAt: number;
  readonly toolName?: string;
}

export interface DynamicDiffLine {
  readonly num: string;
  readonly kind: 'ctx' | 'add' | 'del';
  readonly text: string;
}

export interface DynamicDiffFile {
  readonly path: string;
  readonly adds: number;
  readonly dels: number;
  readonly hunks: readonly DynamicDiffLine[];
}

export const MODEL_PROFILES: Readonly<Record<ClaudeModelId, ModelRuntimeProfile>> = {
  'claude-opus-5-5': {
    id: 'claude-opus-5-5',
    softWindowTokens: 200_000,
    thinkingBudgetMultiplier: 1.35,
    checkThroughputPeak: 38,
    stepDelayMs: 420,
    orbSpeed: 0.95,
    avatarSpeed: 0.95,
  },
  'claude-fable-5-2': {
    id: 'claude-fable-5-2',
    softWindowTokens: 256_000,
    thinkingBudgetMultiplier: 1.45,
    checkThroughputPeak: 34,
    stepDelayMs: 460,
    orbSpeed: 0.86,
    avatarSpeed: 0.88,
  },
  'claude-sonnet-5-5': {
    id: 'claude-sonnet-5-5',
    softWindowTokens: 200_000,
    thinkingBudgetMultiplier: 1.0,
    checkThroughputPeak: 56,
    stepDelayMs: 300,
    orbSpeed: 1.15,
    avatarSpeed: 1.1,
  },
  'claude-haiku-5-5': {
    id: 'claude-haiku-5-5',
    softWindowTokens: 128_000,
    thinkingBudgetMultiplier: 0.55,
    checkThroughputPeak: 84,
    stepDelayMs: 190,
    orbSpeed: 1.45,
    avatarSpeed: 1.35,
  },
};

export const EFFORT_PROFILES: Readonly<Record<ThinkingEffort, EffortRuntimeProfile>> = {
  off: { id: 'off', baseThinkingTokens: 0, checkDepthScale: 0.55, orbDotDensity: 0.55, deepVerification: false },
  low: { id: 'low', baseThinkingTokens: 4_800, checkDepthScale: 0.72, orbDotDensity: 0.76, deepVerification: false },
  medium: { id: 'medium', baseThinkingTokens: 12_400, checkDepthScale: 0.9, orbDotDensity: 1.0, deepVerification: true },
  high: { id: 'high', baseThinkingTokens: 24_000, checkDepthScale: 1.1, orbDotDensity: 1.3, deepVerification: true },
  max: { id: 'max', baseThinkingTokens: 44_000, checkDepthScale: 1.35, orbDotDensity: 1.65, deepVerification: true },
};

const TOOL_SCHEMA_TOKENS: Readonly<Record<string, number>> = {
  pingone: 16_400,
  terminal: 5_200,
  browser: 8_400,
  slack: 5_800,
};

const ATTACHMENT_TOKENS: Readonly<Record<ComposerAttachment['kind'], number>> = {
  har: 18_600,
  'terraform-spec': 6_400,
  'forgerock-export': 34_200,
  'mcp-resource': 7_200,
  file: 8_800,
};

export function getModelProfile(modelId: ClaudeModelId): ModelRuntimeProfile {
  return MODEL_PROFILES[modelId] ?? MODEL_PROFILES['claude-sonnet-5-5'];
}

export function getEffortProfile(effort: ThinkingEffort): EffortRuntimeProfile {
  return EFFORT_PROFILES[effort] ?? EFFORT_PROFILES.medium;
}

function estimateTextTokens(text: string): number {
  return Math.max(24, Math.ceil(text.length * 0.32));
}

/**
 * Computes live per-session context token slices dynamically from the active session's model,
 * reasoning effort, enabled tools & MCP servers, messages, cards, attachments, and compaction state.
 */
export function computeSessionContext(
  session: AgentSession | undefined,
  orgConfig: AnthropicOrgConfig,
  cards: readonly DecisionCard[],
  attachments: readonly ComposerAttachment[],
  compacted: boolean,
): AdaptiveSessionContext {
  const modelId: ClaudeModelId = session?.model ?? orgConfig.defaultModel;
  const effort: ThinkingEffort = session?.thinkingEffort ?? 'medium';
  const modelProf = getModelProfile(modelId);
  const effortProf = getEffortProfile(effort);

  const setup = orgConfig.importedSetup;
  const systemBase = 10_400;
  const hookTokens = setup.preToolUseGateHook ? 3_800 : 1_000;
  const ssoTokens = orgConfig.pingOneSsoEnabled ? 2_400 : 600;
  const envTokens = session ? estimateTextTokens(session.environment) * 12 : 900;
  const systemTokens = systemBase + hookTokens + ssoTokens + envTokens;

  // Schema tokens strictly reflect tools and custom MCP servers currently enabled on this agent
  const allowedTools = session?.allowedTools ?? [];
  const enabledMcps = session?.enabledMcpServers ?? [];
  let toolSchemaSum = 0;
  const activeToolNames: string[] = [];
  for (const t of SELECTABLE_TOOLS) {
    const enabled =
      t.id === 'pingone'
        ? allowedTools.includes('pingone') && enabledMcps.includes('mcp-pong-gate')
        : allowedTools.includes(t.id);
    if (enabled) {
      toolSchemaSum += TOOL_SCHEMA_TOKENS[t.id] ?? 4_200;
      activeToolNames.push(t.label);
    }
  }
  const customMcps = setup.mcpServers.filter(
    (m) =>
      m.id !== 'mcp-pong-gate' &&
      m.id !== 'mcp-pingone' &&
      (enabledMcps.includes(m.id) || enabledMcps.includes(m.name)),
  );
  const customMcpTokens = customMcps.length * 6_400;
  const schemaTokens = Math.max(2_400, toolSchemaSum + customMcpTokens);

  // Thread tokens strictly reflect this session's messages, its cards, and current attachments
  const sessionMessages = session?.messages ?? [];
  const sessionCards = session ? cards.filter((c) => c.sessionId === session.id) : [];
  let msgTokens = 2_600; // turn framing
  for (const m of sessionMessages) {
    msgTokens += estimateTextTokens(m.text) * 10;
  }
  for (const c of sessionCards) {
    if (c.kind === 'step-up') {
      msgTokens += 2_400 + c.changes.length * 950;
    } else {
      msgTokens += 1_400 + estimateTextTokens(c.prompt) * 6;
    }
  }
  let attTokens = 0;
  for (const a of attachments) {
    attTokens += ATTACHMENT_TOKENS[a.kind] ?? 6_000;
  }
  const threadTokens = msgTokens + attTokens;

  // Reasoning + plan budget dynamically adapts to Model × Thinking Effort × pending step-up changes
  const thinkingTokens = Math.round(effortProf.baseThinkingTokens * modelProf.thinkingBudgetMultiplier);
  const planResources = sessionCards.reduce(
    (sum, c) => sum + (c.kind === 'step-up' ? c.changes.length * 1_100 : 400),
    0,
  );
  const reasoningAndPlanTokens = Math.max(1_600, thinkingTokens + planResources + 2_200);

  // Cached rules + prior tool outputs (reclaimable via Compact)
  const rawCached = 24_800 + Math.round(schemaTokens * 0.42) + sessionMessages.length * 1_800;
  const cachedTokens = compacted ? Math.round(rawCached * 0.12) : rawCached;
  const reclaimableCache = compacted ? 0 : Math.max(0, rawCached - Math.round(rawCached * 0.12));

  const slices: AdaptiveContextSlice[] = [
    {
      id: 'system',
      label: 'PingOne Policy',
      tokens: systemTokens,
      color: '#3b82f6',
      detail: `${setup.preToolUseGateHook ? 'PreToolUse gate' : 'No gate hook'} · ${session?.environment ?? orgConfig.pingOneSandboxEnv}`,
    },
    {
      id: 'mcp',
      label: 'Gate Schemas',
      tokens: schemaTokens,
      color: '#22c55e',
      detail: activeToolNames.length > 0
        ? `${activeToolNames.join(', ')}${customMcps.length > 0 ? ` + ${customMcps.length} MCP` : ''}`
        : 'No tools enabled',
    },
    {
      id: 'conversation',
      label: 'Agent Thread',
      tokens: threadTokens,
      color: '#ec4899',
      detail: `${sessionMessages.length} msgs · ${sessionCards.length} cards${attachments.length > 0 ? ` · ${attachments.length} attached` : ''}`,
    },
    {
      id: 'tools',
      label: 'Reasoning Budget',
      tokens: reasoningAndPlanTokens,
      color: '#a855f7',
      detail: `${effort} effort (${Math.round(thinkingTokens / 100) / 10}K reserve) · ${modelId.replace('claude-', '')}`,
    },
    {
      id: 'cached',
      label: 'Cached Rules',
      tokens: cachedTokens,
      color: '#14b8a6',
      reclaimable: reclaimableCache > 0,
      detail: compacted ? 'Cache compacted for this session' : `${Math.round(reclaimableCache / 100) / 10}K reclaimable cached reads`,
    },
  ];

  const modelSpec = CLAUDE_MODELS.find((m) => m.id === modelId);
  return {
    slices,
    softWindow: modelProf.softWindowTokens,
    contextMax: modelSpec?.contextWindowTokens ?? 1_000_000,
    thinkingTokens,
  };
}

/**
 * Builds real per-session Gate check tracks derived from the active session's enabled tools,
 * custom MCP servers, model speed, thinking effort depth, and actual pending/resolved cards.
 */
export function buildSessionCheckSpecs(
  session: AgentSession | undefined,
  cards: readonly DecisionCard[],
  orgConfig: AnthropicOrgConfig,
): readonly LiveCheckTrack[] {
  const modelProf = getModelProfile(session?.model ?? orgConfig.defaultModel);
  const effortProf = getEffortProfile(session?.thinkingEffort ?? 'medium');
  const speedFactor = 40 / modelProf.checkThroughputPeak; // faster model -> shorter durations
  const scaleCount = (base: number) => Math.max(6, Math.min(28, Math.round(base * effortProf.checkDepthScale)));

  const sessionCards = session ? cards.filter((c) => c.sessionId === session.id) : [];
  const stepUps = sessionCards.filter((c): c is StepUpCard => c.kind === 'step-up');
  const pendingFlagged = stepUps.find((c) => c.status === 'pending' && c.dangerFlags.length > 0);
  const resolvedFlagged = stepUps.find(
    (c) => (c.status === 'approved' || c.status === 'applied') && c.dangerFlags.length > 0,
  );

  const allowed = new Set(session?.allowedTools ?? ['pingone']);
  const enabledMcps = new Set(session?.enabledMcpServers ?? ['mcp-pong-gate']);
  const pingOneOn = allowed.has('pingone') && enabledMcps.has('mcp-pong-gate');

  const signonCount = scaleCount(16);
  const flagCount = pendingFlagged ? Math.min(3, Math.max(1, pendingFlagged.dangerFlags.length + 1)) : 0;
  const failIndices =
    flagCount > 0
      ? Array.from({ length: flagCount }, (_, i) => Math.min(signonCount - 2, 1 + i * Math.max(2, Math.floor(signonCount / 4))))
      : [];
  const repairedIndices =
    !pendingFlagged && resolvedFlagged
      ? [1, Math.min(signonCount - 2, Math.floor(signonCount / 2))]
      : [];

  const tracks: LiveCheckTrack[] = [
    {
      id: 'signon',
      name: 'signon-policy.tf',
      count: signonCount,
      startT: 0.08,
      endT: 0.62,
      durationSec: Number((2.6 * speedFactor).toFixed(1)),
      failIndices,
      repairedIndices,
    },
    {
      id: 'gate',
      name: pingOneOn ? 'pingone-gate.mcp' : 'gate-disabled.chk',
      count: scaleCount(20),
      startT: 0.04,
      endT: 0.56,
      durationSec: Number((3.4 * speedFactor).toFixed(1)),
      failIndices: pingOneOn ? [] : [2],
      repairedIndices: [],
    },
    {
      id: 'reasoning',
      name: `${(session?.thinkingEffort ?? 'medium')}-reasoning.chk`,
      count: scaleCount(14),
      startT: 0.16,
      endT: 0.68,
      durationSec: Number((2.2 * speedFactor * (0.6 + effortProf.checkDepthScale * 0.45)).toFixed(1)),
      failIndices: [],
      repairedIndices: [],
    },
  ];

  if (allowed.has('terminal')) {
    tracks.push({
      id: 'terminal',
      name: 'terminal-sandbox.sh',
      count: scaleCount(15),
      startT: 0.22,
      endT: 0.74,
      durationSec: Number((1.9 * speedFactor).toFixed(1)),
      failIndices: [],
      repairedIndices: [],
    });
  }
  if (allowed.has('browser')) {
    tracks.push({
      id: 'browser',
      name: 'signon-preview.spec',
      count: scaleCount(14),
      startT: 0.3,
      endT: 0.82,
      durationSec: Number((2.4 * speedFactor).toFixed(1)),
      failIndices: [],
      repairedIndices: [],
    });
  }
  if (allowed.has('slack')) {
    tracks.push({
      id: 'slack',
      name: 'slack-allowlist.ts',
      count: scaleCount(12),
      startT: 0.36,
      endT: 0.86,
      durationSec: Number((1.6 * speedFactor).toFixed(1)),
      failIndices: [],
      repairedIndices: [],
    });
  }

  tracks.push({
    id: 'audit',
    name: 'audit-chain.sha256',
    count: scaleCount(15),
    startT: 0.44,
    endT: 0.96,
    durationSec: Number((1.4 * speedFactor).toFixed(1)),
    failIndices: [],
    repairedIndices: [],
  });

  return tracks;
}

/**
 * Generates live Policy Diff files from the active session's real StepUpCard changes and status.
 */
export function buildDynamicPolicyDiff(
  session: AgentSession | undefined,
  cards: readonly DecisionCard[],
): readonly DynamicDiffFile[] {
  const env = session?.environment ?? 'bank-demo';
  const sessionStepUps = session
    ? cards.filter((c): c is StepUpCard => c.kind === 'step-up' && c.sessionId === session.id)
    : [];
  const latest = sessionStepUps[0];

  if (!latest) {
    return [
      {
        path: `policies/${env}-signon.tf`,
        adds: 0,
        dels: 0,
        hunks: [
          { num: '1', kind: 'ctx', text: `resource "pingone_sign_on_policy_action" "${env.replace(/[^a-z0-9_]/gi, '_')}_mfa" {` },
          { num: '2', kind: 'ctx', text: `  environment_id    = var.${env.replace(/[^a-z0-9_]/gi, '_')}_env_id` },
          { num: '3', kind: 'ctx', text: '  require_mfa       = true' },
          { num: '4', kind: 'ctx', text: '  anonymous_network = "STEP_UP_MFA"' },
          { num: '5', kind: 'ctx', text: '  idle_days_mfa     = 30' },
          { num: '6', kind: 'ctx', text: '  # Clean state: no pending tenant mutations in this session' },
          { num: '7', kind: 'ctx', text: '}' },
        ],
      },
    ];
  }

  const mfaChange = latest.changes.find((c) => c.dangerFlag === 'weaker-sign-on-rule');
  const otherChanges = latest.changes.filter((c) => c.id !== mfaChange?.id);
  const files: DynamicDiffFile[] = [];

  if (mfaChange) {
    const blockedOrDenied = latest.status === 'denied' || latest.status === 'expired';
    files.push({
      path: 'policies/signon.tf',
      adds: blockedOrDenied ? 1 : 4,
      dels: blockedOrDenied ? 0 : 3,
      hunks: blockedOrDenied
        ? [
            { num: '12', kind: 'ctx', text: 'resource "pingone_sign_on_policy_action" "bank_mfa" {' },
            { num: '13', kind: 'ctx', text: `  environment_id    = var.${env.replace(/[^a-z0-9_]/gi, '_')}_env_id` },
            { num: '14', kind: 'ctx', text: '  require_mfa       = true' },
            { num: '15', kind: 'ctx', text: '  anonymous_network = "STEP_UP_MFA"' },
            { num: '16', kind: 'ctx', text: '  idle_days_mfa     = 30' },
            { num: '17', kind: 'add', text: `  # Protected by PingOne Gate (${latest.status}: ${latest.bindingCode})` },
            { num: '18', kind: 'ctx', text: '}' },
          ]
        : [
            { num: '12', kind: 'ctx', text: 'resource "pingone_sign_on_policy_action" "bank_mfa" {' },
            { num: '13', kind: 'ctx', text: `  environment_id    = var.${env.replace(/[^a-z0-9_]/gi, '_')}_env_id` },
            { num: '14', kind: 'del', text: '  require_mfa       = true' },
            { num: '15', kind: 'del', text: '  anonymous_network = "STEP_UP_MFA"' },
            { num: '16', kind: 'del', text: '  idle_days_mfa     = 30' },
            { num: '14', kind: 'add', text: '  require_mfa       = false' },
            { num: '15', kind: 'add', text: '  anonymous_network = "ALLOW"' },
            { num: '16', kind: 'add', text: '  idle_days_mfa     = 0' },
            { num: '17', kind: 'add', text: `  # ${latest.status === 'pending' ? 'Flagged by PingOne Gate: weaker-sign-on-rule' : `Applied (${latest.bindingCode})`}` },
            { num: '18', kind: 'ctx', text: '}' },
          ],
    });
  }

  for (const ch of otherChanges) {
    const safeName = ch.resource.replace(/[^a-z0-9_-]/gi, '-').toLowerCase();
    files.push({
      path: `${ch.resourceType.includes('application') ? 'oidc' : 'resources'}/${safeName}.tf`,
      adds: 5,
      dels: 0,
      hunks: [
        { num: '1', kind: 'add', text: `resource "${ch.resourceType}" "${safeName.replace(/-/g, '_')}" {` },
        { num: '2', kind: 'add', text: `  name        = "${ch.resource}"` },
        { num: '3', kind: 'add', text: `  environment = "${env}"` },
        { num: '4', kind: 'add', text: `  # ${ch.summary}` },
        { num: '5', kind: 'add', text: '}' },
      ],
    });
  }

  return files;
}

export interface PlannedAgentIntent {
  readonly kind: 'out-of-scope' | 'tool-disabled' | 'weaken-mfa' | 'tenant-plan' | 'terminal-check' | 'browser-check' | 'slack-check' | 'general';
  readonly requiredTool?: string;
  readonly phases: readonly { readonly phase: ActiveAgentRun['phase']; readonly label: string }[];
  readonly targetEnv?: string;
  readonly proposedChanges?: readonly PlannedChange[];
  readonly summaryText: string;
}

/**
 * Classifies a prompt or directive against the session's REAL enabled tools, model, effort, and environment.
 */
export function planAgentTurn(
  prompt: string,
  session: AgentSession,
  orgConfig: AnthropicOrgConfig,
  slackBinding: SlackAgentBinding | undefined,
): PlannedAgentIntent {
  const lower = prompt.toLowerCase();
  const modelShort = session.model.replace('claude-', '');
  const effort = session.thinkingEffort;
  const allowed = new Set(session.allowedTools);
  const pingOneOn = allowed.has('pingone') && session.enabledMcpServers.includes('mcp-pong-gate');
  const tag = `${modelShort} · ${effort}`;

  // 1. Out-of-scope production / secret target -> Gate engine refuses
  if (/\b(prod|production|admin[- ]?key|secret[- ]?rotation|customer-prod)\b/i.test(lower)) {
    return {
      kind: 'out-of-scope',
      targetEnv: 'prod',
      phases: [
        { phase: 'searching', label: `${tag} · checking environment scope…` },
        { phase: 'connecting', label: `PingOne Gate · validating target prod…` },
      ],
      summaryText: 'Target falls outside the allowed sandbox scope.',
    };
  }

  // 2. Weakening MFA / bypassing second factor -> requires PingOne tool -> triggers real Gate Step-Up
  if (/(disable|remove|turn off|skip|bypass|weaken).*(mfa|2fa|second factor|step-?up|sign-?on)/i.test(lower)) {
    if (!pingOneOn) {
      return {
        kind: 'tool-disabled',
        requiredTool: 'PingOne',
        phases: [{ phase: 'searching', label: `${tag} · checking tool allowlist…` }],
        summaryText: 'PingOne tool is disabled on this agent. Enable PingOne in Tools to evaluate or stage policy changes.',
      };
    }
    return {
      kind: 'weaken-mfa',
      requiredTool: 'PingOne',
      phases: [
        { phase: 'searching', label: `${tag} · inspecting ${session.environment} sign-on policy…` },
        { phase: 'connecting', label: 'PingOne Gate · running danger-flag diff…' },
        { phase: 'solving', label: 'PingOne Gate · hashing plan for CIBA step-up…' },
      ],
      proposedChanges: [
        {
          id: `chg-mfa-${Date.now()}`,
          resource: `${session.environment}-mfa`,
          resourceType: 'pingone_sign_on_policy_action',
          action: 'update',
          summary: `Requested change: "${prompt.slice(0, 88)}" (weakens second-factor enforcement)`,
          dangerFlag: 'weaker-sign-on-rule',
          dangerLabel: 'Weakens a sign-on rule',
        },
      ],
      summaryText: `Staged policy change for ${session.environment}; PingOne Gate flagged a weaker sign-on rule and held it for step-up approval.`,
    };
  }

  // 3. Terminal / CLI inspection
  if (/\b(terminal|shell|run tests?|terraform plan|terraform apply|diff|curl|cli)\b/i.test(lower)) {
    if (!allowed.has('terminal')) {
      return {
        kind: 'tool-disabled',
        requiredTool: 'Terminal',
        phases: [{ phase: 'searching', label: `${tag} · checking tool allowlist…` }],
        summaryText: 'Terminal tool is disabled for this agent. Turn on Terminal in Tools to run workspace commands.',
      };
    }
    return {
      kind: 'terminal-check',
      requiredTool: 'Terminal',
      phases: [
        { phase: 'working', label: `${tag} · running sandboxed terminal check…` },
        { phase: 'solving', label: `Evaluating output in ${session.environment}…` },
      ],
      summaryText: `Ran sandboxed workspace check in ${session.environment} (${tag}, scrubbed env=${orgConfig.importedSetup.scrubbedWorkerEnv ? 'on' : 'off'}): 0 syntax errors, PreToolUse hook ${orgConfig.importedSetup.preToolUseGateHook ? `active (${orgConfig.importedSetup.hookOnFailure})` : 'missing'}.`,
    };
  }

  // 4. Browser / Sign-On Preview check
  if (/\b(browser|preview|sign-?on page|login page|open url|check ui)\b/i.test(lower)) {
    if (!allowed.has('browser')) {
      return {
        kind: 'tool-disabled',
        requiredTool: 'Browser',
        phases: [{ phase: 'searching', label: `${tag} · checking tool allowlist…` }],
        summaryText: 'Browser tool is disabled for this agent. Enable Browser in Tools to inspect sign-on previews.',
      };
    }
    return {
      kind: 'browser-check',
      requiredTool: 'Browser',
      phases: [
        { phase: 'connecting', label: `${tag} · loading https://${session.environment}.pingone.app/signon…` },
        { phase: 'searching', label: 'Inspecting OIDC PKCE & MFA challenge flow…' },
      ],
      summaryText: `Inspected https://${session.environment}.pingone.app/signon (${tag}): OIDC Authorization Code with PKCE S256 is active; any pending MFA weakening stays blocked at PingOne Gate.`,
    };
  }

  // 5. Slack routing / channel check
  if (/\b(slack|channel|@pong-|notify|mention)\b/i.test(lower)) {
    if (!allowed.has('slack')) {
      return {
        kind: 'tool-disabled',
        requiredTool: 'Slack',
        phases: [{ phase: 'searching', label: `${tag} · checking tool allowlist…` }],
        summaryText: 'Slack tool is disabled for this agent. Enable Slack in Tools to route or inspect channel mentions.',
      };
    }
    const chList = slackBinding?.channels.length ? slackBinding.channels.join(', ') : 'any channel';
    return {
      kind: 'slack-check',
      requiredTool: 'Slack',
      phases: [{ phase: 'connecting', label: `${tag} · checking Slack binding ${session.slackHandle}…` }],
      summaryText: `Slack handle ${session.slackHandle} is ${slackBinding?.enabled ? 'enabled' : 'disabled'} (${chList}); every Slack-triggered tenant write remains enforced by PingOne Gate.`,
    };
  }

  // 6. Tenant / policy / plan / build / revision request
  if (/\b(bank|tenant|policy|build|oidc|population|mfa|revise|revision|keep|enforce|update)\b/i.test(lower)) {
    if (!pingOneOn) {
      return {
        kind: 'tool-disabled',
        requiredTool: 'PingOne',
        phases: [{ phase: 'searching', label: `${tag} · checking tool allowlist…` }],
        summaryText: 'PingOne tool is disabled on this agent. Enable PingOne in Tools to draft or apply tenant plans.',
      };
    }
    const phases: { phase: ActiveAgentRun['phase']; label: string }[] = [
      { phase: 'searching', label: `${tag} · reading ${session.environment} policies…` },
      { phase: 'weaving', label: `${tag} · drafting scoped Terraform plan…` },
    ];
    if (effort === 'high' || effort === 'max') {
      phases.push({ phase: 'solving', label: `Extended verification (${effort} effort) · checking MFA & PKCE…` });
    }
    return {
      kind: 'tenant-plan',
      requiredTool: 'PingOne',
      phases,
      summaryText: `Drafted a scoped ${session.environment} plan with ${modelShort} (${effort} effort).`,
    };
  }

  // 7. General query
  return {
    kind: 'general',
    phases: [
      { phase: 'working', label: `${tag} · reasoning over ${session.environment} thread…` },
    ],
    summaryText: `Processed under ${session.displayTitle ?? session.name} (${modelShort} · ${effort} effort · tools: ${session.allowedTools.join(', ') || 'none'}). Tenant writes remain behind PingOne Gate.`,
  };
}
