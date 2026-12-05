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
import { CLAUDE_MODELS } from './orgConfig';
import {
  BUILTIN_TOOLS,
  getCustomMcpSchemaTokens,
  getCustomMcpServers,
  getToolSchemaTokens,
  isMcpServerEnabledOnSession,
  normalizeMcpSlug,
} from './toolRegistry';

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
  readonly reclaimableTokens?: number;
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
  readonly acceptedRiskIndices: readonly number[];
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

/** True only when a step-up card is stored as pending AND has not yet passed its expiresAt deadline. */
export function isStepUpPending(card: StepUpCard, nowMs: number = Date.now()): boolean {
  if (card.status !== 'pending') return false;
  const exp = Date.parse(card.expiresAt);
  return Number.isFinite(exp) && exp > nowMs;
}

/** True when a step-up card is explicitly expired, denied, or stored pending past its deadline. */
export function isStepUpBlockedOrExpired(card: StepUpCard, nowMs: number = Date.now()): boolean {
  if (card.status === 'denied' || card.status === 'expired') return true;
  if (card.status === 'pending') return !isStepUpPending(card, nowMs);
  return false;
}

/**
 * Returns the most relevant step-up card for a session: prefers the newest non-expired pending card
 * (scanning from the end since cards are appended), otherwise the newest step-up card overall.
 */
export function getLatestSessionStepUp(
  session: Pick<AgentSession, 'id'> | undefined,
  cards: readonly DecisionCard[],
  nowMs: number = Date.now(),
): StepUpCard | undefined {
  if (!session) return undefined;
  let newestAny: StepUpCard | undefined;
  for (let i = cards.length - 1; i >= 0; i -= 1) {
    const c = cards[i];
    if (!c || c.kind !== 'step-up' || c.sessionId !== session.id) continue;
    if (!newestAny) newestAny = c;
    if (isStepUpPending(c, nowMs)) return c;
  }
  return newestAny;
}

function estimateTextTokens(text: string): number {
  return Math.max(24, Math.ceil(text.length * 0.32));
}

/**
 * Computes live per-session context token slices dynamically from the active session's model,
 * reasoning effort, enabled tools & MCP servers, messages, cards, attachments, and compaction state.
 * `compactedBaseline`: `false` (uncompacted), `true` (fully compacted), or message count at last compaction.
 */
export function computeSessionContext(
  session: AgentSession | undefined,
  orgConfig: AnthropicOrgConfig,
  cards: readonly DecisionCard[],
  attachments: readonly ComposerAttachment[],
  compactedBaseline: boolean | number,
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
  for (const t of BUILTIN_TOOLS) {
    const enabled =
      t.id === 'pingone'
        ? allowedTools.includes('pingone') && enabledMcps.includes('mcp-pong-gate')
        : allowedTools.includes(t.id);
    if (enabled) {
      toolSchemaSum += getToolSchemaTokens(t.id);
      activeToolNames.push(t.label);
    }
  }
  const customMcps = session
    ? getCustomMcpServers(orgConfig).filter((m) => isMcpServerEnabledOnSession(session, m))
    : [];
  const customMcpTokens = customMcps.reduce((sum, m) => sum + getCustomMcpSchemaTokens(m), 0);
  const schemaTokens = Math.max(2_400, toolSchemaSum + customMcpTokens);

  // Thread tokens strictly reflect this session's messages, its cards, and current attachments
  const sessionMessages = session?.messages ?? [];
  const sessionCards = session ? cards.filter((c) => c.sessionId === session.id) : [];
  let msgTokens = 2_600;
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

  // Cached rules + prior tool outputs (persistent compaction retains reclaimed baseline across new prompts)
  const rawCached = 24_800 + Math.round(schemaTokens * 0.42) + sessionMessages.length * 1_800;
  const retainedFloor = Math.round(rawCached * 0.12);
  let cachedTokens: number;
  let reclaimableCache: number;
  if (compactedBaseline === false) {
    cachedTokens = rawCached;
    reclaimableCache = Math.max(0, rawCached - retainedFloor);
  } else if (compactedBaseline === true) {
    cachedTokens = retainedFloor;
    reclaimableCache = 0;
  } else {
    const newMsgs = Math.max(0, sessionMessages.length - compactedBaseline);
    const growth = newMsgs * 1_800;
    cachedTokens = retainedFloor + growth;
    reclaimableCache = Math.round(growth * 0.88);
  }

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
      detail: activeToolNames.length > 0 || customMcps.length > 0
        ? [...activeToolNames, ...customMcps.map((m) => m.name)].join(', ')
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
      reclaimableTokens: reclaimableCache,
      detail: reclaimableCache === 0
        ? 'Cache compacted for this session'
        : `${Math.round(reclaimableCache / 100) / 10}K reclaimable cached reads`,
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
 * custom MCP servers, model speed, thinking effort depth, and latest step-up card disposition.
 */
export function buildSessionCheckSpecs(
  session: AgentSession | undefined,
  cards: readonly DecisionCard[],
  orgConfig: AnthropicOrgConfig,
  nowMs: number = Date.now(),
): readonly LiveCheckTrack[] {
  const modelProf = getModelProfile(session?.model ?? orgConfig.defaultModel);
  const effortProf = getEffortProfile(session?.thinkingEffort ?? 'medium');
  const speedFactor = 40 / modelProf.checkThroughputPeak;
  const scaleCount = (base: number) => Math.max(6, Math.min(28, Math.round(base * effortProf.checkDepthScale)));

  const latest = getLatestSessionStepUp(session, cards, nowMs);
  const pendingFlagged = latest && isStepUpPending(latest, nowMs) && latest.dangerFlags.length > 0 ? latest : undefined;
  const approvedMitigated =
    latest &&
    (latest.status === 'approved' || latest.status === 'applied') &&
    latest.dangerFlags.length === 0 &&
    (latest.excludedChangeIds?.length ?? 0) > 0
      ? latest
      : undefined;
  const approvedAcceptedRisk =
    latest &&
    (latest.status === 'approved' || latest.status === 'applied') &&
    latest.dangerFlags.length > 0
      ? latest
      : undefined;

  const allowed = new Set(session?.allowedTools ?? ['pingone']);
  const enabledMcps = new Set(session?.enabledMcpServers ?? ['mcp-pong-gate']);
  const pingOneOn = allowed.has('pingone') && enabledMcps.has('mcp-pong-gate');

  const signonCount = scaleCount(16);
  const flagCount = pendingFlagged ? Math.min(3, Math.max(1, pendingFlagged.dangerFlags.length + 1)) : 0;
  const failIndices =
    flagCount > 0
      ? Array.from({ length: flagCount }, (_, i) => Math.min(signonCount - 2, 1 + i * Math.max(2, Math.floor(signonCount / 4))))
      : [];
  const repairedIndices = approvedMitigated
    ? [1, Math.min(signonCount - 2, Math.floor(signonCount / 2))]
    : [];
  const acceptedRiskIndices = approvedAcceptedRisk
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
      acceptedRiskIndices,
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
      acceptedRiskIndices: [],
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
      acceptedRiskIndices: [],
    },
  ];

  for (const tool of BUILTIN_TOOLS) {
    if (tool.id === 'pingone') continue;
    if (!allowed.has(tool.id)) continue;
    tracks.push({
      id: tool.id,
      name: tool.checkFileName,
      count: scaleCount(tool.checkBaseCount),
      startT: tool.checkStartT,
      endT: tool.checkEndT,
      durationSec: Number((tool.checkDurationSec * speedFactor).toFixed(1)),
      failIndices: [],
      repairedIndices: [],
      acceptedRiskIndices: [],
    });
  }

  if (session) {
    const activeCustom = getCustomMcpServers(orgConfig)
      .filter((m) => isMcpServerEnabledOnSession(session, m))
      .slice(0, 2);
    activeCustom.forEach((m, idx) => {
      const slug = normalizeMcpSlug(m.name) || 'connector';
      tracks.push({
        id: `mcp-${slug}`,
        name: `${slug}.mcp`,
        count: scaleCount(11),
        startT: 0.38 + idx * 0.04,
        endT: 0.88 + idx * 0.03,
        durationSec: Number((1.5 * speedFactor).toFixed(1)),
        failIndices: [],
        repairedIndices: [],
        acceptedRiskIndices: [],
      });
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
    acceptedRiskIndices: [],
  });

  return tracks;
}

/**
 * Generates live Policy Diff files from the active session's NEWEST StepUpCard changes and disposition.
 */
export function buildDynamicPolicyDiff(
  session: AgentSession | undefined,
  cards: readonly DecisionCard[],
  nowMs: number = Date.now(),
): readonly DynamicDiffFile[] {
  const env = session?.environment ?? 'bank-demo';
  const envIdent = env.replace(/[^a-z0-9_]/gi, '_');
  const latest = getLatestSessionStepUp(session, cards, nowMs);

  if (!latest) {
    return [
      {
        path: `policies/${env}-signon.tf`,
        adds: 0,
        dels: 0,
        hunks: [
          { num: '1', kind: 'ctx', text: `resource "pingone_sign_on_policy_action" "${envIdent}_mfa" {` },
          { num: '2', kind: 'ctx', text: `  environment_id    = var.${envIdent}_env_id` },
          { num: '3', kind: 'ctx', text: '  require_mfa       = true' },
          { num: '4', kind: 'ctx', text: '  anonymous_network = "STEP_UP_MFA"' },
          { num: '5', kind: 'ctx', text: '  idle_days_mfa     = 30' },
          { num: '6', kind: 'ctx', text: '  # Clean state: no pending tenant mutations in this session' },
          { num: '7', kind: 'ctx', text: '}' },
        ],
      },
    ];
  }

  const blockedOrDenied = isStepUpBlockedOrExpired(latest, nowMs);
  const dispositionLabel = blockedOrDenied
    ? `Blocked by PingOne Gate (${latest.status === 'pending' ? 'expired' : latest.status}: ${latest.bindingCode})`
    : latest.status === 'pending'
      ? `Pending PingOne Gate approval (${latest.bindingCode})`
      : `Applied locally (${latest.bindingCode})`;

  const files: DynamicDiffFile[] = [];

  for (const ch of latest.changes) {
    const safeName = ch.resource.replace(/[^a-z0-9_-]/gi, '-').toLowerCase();
    const safeIdent = safeName.replace(/-/g, '_');

    if (ch.dangerFlag === 'weaker-sign-on-rule') {
      files.push({
        path: 'policies/signon.tf',
        adds: blockedOrDenied ? 0 : 4,
        dels: blockedOrDenied ? 0 : 3,
        hunks: blockedOrDenied
          ? [
              { num: '12', kind: 'ctx', text: `resource "${ch.resourceType}" "${safeIdent}" {` },
              { num: '13', kind: 'ctx', text: `  environment_id    = var.${envIdent}_env_id` },
              { num: '14', kind: 'ctx', text: '  require_mfa       = true' },
              { num: '15', kind: 'ctx', text: '  anonymous_network = "STEP_UP_MFA"' },
              { num: '16', kind: 'ctx', text: '  idle_days_mfa     = 30' },
              { num: '17', kind: 'ctx', text: `  # ${dispositionLabel}` },
              { num: '18', kind: 'ctx', text: '}' },
            ]
          : [
              { num: '12', kind: 'ctx', text: `resource "${ch.resourceType}" "${safeIdent}" {` },
              { num: '13', kind: 'ctx', text: `  environment_id    = var.${envIdent}_env_id` },
              { num: '14', kind: 'del', text: '  require_mfa       = true' },
              { num: '15', kind: 'del', text: '  anonymous_network = "STEP_UP_MFA"' },
              { num: '16', kind: 'del', text: '  idle_days_mfa     = 30' },
              { num: '14', kind: 'add', text: '  require_mfa       = false' },
              { num: '15', kind: 'add', text: '  anonymous_network = "ALLOW"' },
              { num: '16', kind: 'add', text: '  idle_days_mfa     = 0' },
              { num: '17', kind: 'add', text: `  # ${dispositionLabel}: weaker-sign-on-rule` },
              { num: '18', kind: 'ctx', text: '}' },
            ],
      });
      continue;
    }

    const dir = ch.resourceType.includes('application') ? 'oidc' : 'resources';
    if (blockedOrDenied) {
      files.push({
        path: `${dir}/${safeName}.tf`,
        adds: 0,
        dels: 0,
        hunks: [
          { num: '1', kind: 'ctx', text: `# ${dispositionLabel}` },
          { num: '2', kind: 'ctx', text: `# Unapplied ${ch.action}: ${ch.resourceType}.${safeIdent} (${ch.summary})` },
        ],
      });
    } else if (ch.action === 'delete') {
      files.push({
        path: `${dir}/${safeName}.tf`,
        adds: 0,
        dels: 5,
        hunks: [
          { num: '1', kind: 'del', text: `resource "${ch.resourceType}" "${safeIdent}" {` },
          { num: '2', kind: 'del', text: `  name        = "${ch.resource}"` },
          { num: '3', kind: 'del', text: `  environment = "${env}"` },
          { num: '4', kind: 'del', text: `  # ${ch.summary} · ${dispositionLabel}` },
          { num: '5', kind: 'del', text: '}' },
        ],
      });
    } else if (ch.action === 'update') {
      files.push({
        path: `${dir}/${safeName}.tf`,
        adds: 2,
        dels: 1,
        hunks: [
          { num: '1', kind: 'ctx', text: `resource "${ch.resourceType}" "${safeIdent}" {` },
          { num: '2', kind: 'ctx', text: `  name        = "${ch.resource}"` },
          { num: '3', kind: 'del', text: `  # previous ${ch.resource} configuration` },
          { num: '3', kind: 'add', text: `  # ${ch.summary}` },
          { num: '4', kind: 'add', text: `  # ${dispositionLabel}` },
          { num: '5', kind: 'ctx', text: '}' },
        ],
      });
    } else {
      files.push({
        path: `${dir}/${safeName}.tf`,
        adds: 5,
        dels: 0,
        hunks: [
          { num: '1', kind: 'add', text: `resource "${ch.resourceType}" "${safeIdent}" {` },
          { num: '2', kind: 'add', text: `  name        = "${ch.resource}"` },
          { num: '3', kind: 'add', text: `  environment = "${env}"` },
          { num: '4', kind: 'add', text: `  # ${ch.summary} · ${dispositionLabel}` },
          { num: '5', kind: 'add', text: '}' },
        ],
      });
    }
  }

  return files;
}

export interface PlannedAgentIntent {
  readonly kind: 'out-of-scope' | 'tool-disabled' | 'weaken-mfa' | 'tenant-plan' | 'terminal-check' | 'browser-check' | 'slack-check' | 'mcp-check' | 'general';
  readonly requiredTool?: string;
  readonly requiredMcpId?: string;
  readonly phases: readonly { readonly phase: ActiveAgentRun['phase']; readonly label: string }[];
  readonly targetEnv?: string;
  readonly proposedChanges?: readonly PlannedChange[];
  readonly summaryText: string;
}

const WEAKEN_MFA_PATTERN = /(disable|remove|turn off|skip|bypass|weaken)[^.?!\n]{0,40}\b(mfa|2fa|second factor|step-?up|sign-?on)\b/i;
const NEGATION_BEFORE_WEAKEN = /\b(don'?t|do not|never|avoid|must not|cannot|can't|should not|shouldn't|keep|preserve|enforce|without|no longer)\b[^.?!\n]{0,24}\b(disable|remove|turn off|skip|bypass|weaken)/i;

/**
 * Classifies a prompt or directive against the session's REAL enabled tools, harness mode, model, effort, and environment.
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
  const readOnly = session.harnessMode === 'read-only';
  const tag = `${modelShort} · ${effort}`;

  // 1. Out-of-scope production / secret target -> Gate engine refuses
  if (/\b(prod|production|admin[- ]?key|secret[- ]?rotation|customer-prod)\b/i.test(lower)) {
    return {
      kind: 'out-of-scope',
      targetEnv: 'prod',
      phases: [
        { phase: 'searching', label: 'Checking environment scope…' },
        { phase: 'connecting', label: 'PingOne Gate · validating target prod…' },
      ],
      summaryText: 'Target falls outside the allowed sandbox scope.',
    };
  }

  // 2. Weakening MFA / bypassing second factor (ignoring negated requests like "don't disable MFA")
  if (WEAKEN_MFA_PATTERN.test(lower) && !NEGATION_BEFORE_WEAKEN.test(lower)) {
    if (readOnly) {
      return {
        kind: 'tool-disabled',
        requiredTool: 'PingOne',
        phases: [{ phase: 'searching', label: 'Checking harness mode…' }],
        summaryText: 'This agent is in read-only mode and cannot stage or apply tenant policy writes.',
      };
    }
    if (!pingOneOn) {
      return {
        kind: 'tool-disabled',
        requiredTool: 'PingOne',
        phases: [{ phase: 'searching', label: 'Checking tool allowlist…' }],
        summaryText: 'PingOne tool is disabled on this agent. Enable PingOne in Tools to evaluate or stage policy changes.',
      };
    }
    return {
      kind: 'weaken-mfa',
      requiredTool: 'PingOne',
      phases: [
        { phase: 'searching', label: `Inspecting ${session.environment} sign-on policy…` },
        { phase: 'connecting', label: 'PingOne Gate · running danger-flag diff…' },
        { phase: 'solving', label: 'PingOne Gate · evaluating policy write…' },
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

  // 3. Terminal / CLI inspection (local simulation)
  if (/\b(terminal|shell|run tests?|terraform plan|terraform apply|diff|curl|cli)\b/i.test(lower)) {
    if (!allowed.has('terminal')) {
      return {
        kind: 'tool-disabled',
        requiredTool: 'Terminal',
        phases: [{ phase: 'searching', label: 'Checking tool allowlist…' }],
        summaryText: 'Terminal tool is disabled for this agent. Turn on Terminal in Tools to run workspace commands.',
      };
    }
    return {
      kind: 'terminal-check',
      requiredTool: 'Terminal',
      phases: [
        { phase: 'working', label: 'Simulating workspace check…' },
        { phase: 'solving', label: `Evaluating local policy summary in ${session.environment}…` },
      ],
      summaryText: `Simulated workspace check (local simulation) in ${session.environment} (${tag}, scrubbed env=${orgConfig.importedSetup.scrubbedWorkerEnv ? 'on' : 'off'}, PreToolUse hook=${orgConfig.importedSetup.preToolUseGateHook ? orgConfig.importedSetup.hookOnFailure : 'missing'}). Open Terminal pane to run interactive commands.`,
    };
  }

  // 4. Browser / Sign-On Preview check (local simulation)
  if (/\b(browser|preview|sign-?on page|login page|open url|check ui)\b/i.test(lower)) {
    if (!allowed.has('browser')) {
      return {
        kind: 'tool-disabled',
        requiredTool: 'Browser',
        phases: [{ phase: 'searching', label: 'Checking tool allowlist…' }],
        summaryText: 'Browser tool is disabled for this agent. Enable Browser in Tools to inspect sign-on previews.',
      };
    }
    return {
      kind: 'browser-check',
      requiredTool: 'Browser',
      phases: [
        { phase: 'connecting', label: `Checking local preview for ${session.environment}…` },
        { phase: 'searching', label: 'Reading local sign-on policy preview state…' },
      ],
      summaryText: `Local sign-on preview check (local simulation) for https://${session.environment}.pingone.app/signon (${tag}): OIDC PKCE S256 template active; pending MFA weakenings remain held at PingOne Gate.`,
    };
  }

  // 5. Slack routing / channel check
  if (/\b(slack|channel|@pong-|notify|mention)\b/i.test(lower)) {
    if (!allowed.has('slack')) {
      return {
        kind: 'tool-disabled',
        requiredTool: 'Slack',
        phases: [{ phase: 'searching', label: 'Checking tool allowlist…' }],
        summaryText: 'Slack tool is disabled for this agent. Enable Slack in Tools to route or inspect channel mentions.',
      };
    }
    const chList = slackBinding?.channels.length ? slackBinding.channels.join(', ') : 'any channel';
    return {
      kind: 'slack-check',
      requiredTool: 'Slack',
      phases: [{ phase: 'connecting', label: `Checking Slack binding ${session.slackHandle}…` }],
      summaryText: `Slack handle ${session.slackHandle} is ${slackBinding?.enabled ? 'enabled' : 'disabled'} (${chList}); every Slack-triggered tenant write remains enforced by PingOne Gate.`,
    };
  }

  // 6. Tenant / policy / plan / build / revision request (takes precedence over connector names)
  if (/\b(bank|tenant|policy|build|oidc|population|mfa|revise|revision|keep|enforce|update)\b/i.test(lower)) {
    if (readOnly) {
      return {
        kind: 'tool-disabled',
        requiredTool: 'PingOne',
        phases: [{ phase: 'searching', label: 'Checking harness mode…' }],
        summaryText: 'This agent is in read-only mode. Switch harness mode out of read-only to stage tenant plan changes.',
      };
    }
    if (!pingOneOn) {
      return {
        kind: 'tool-disabled',
        requiredTool: 'PingOne',
        phases: [{ phase: 'searching', label: 'Checking tool allowlist…' }],
        summaryText: 'PingOne tool is disabled on this agent. Enable PingOne in Tools to draft or apply tenant plans.',
      };
    }
    const phases: { phase: ActiveAgentRun['phase']; label: string }[] = [
      { phase: 'searching', label: `Reading ${session.environment} policies…` },
      { phase: 'weaving', label: 'Drafting scoped Terraform plan…' },
    ];
    if (effort === 'high' || effort === 'max') {
      phases.push({ phase: 'solving', label: 'Extended verification · checking MFA & PKCE…' });
    }
    return {
      kind: 'tenant-plan',
      requiredTool: 'PingOne',
      phases,
      summaryText: `Drafted a scoped ${session.environment} plan with ${modelShort} (${effort} effort).`,
    };
  }

  // 6b. Registered custom MCP connectors (explicit @name mention for any name, or whole-word match for 3+ char names)
  const matchedServers = getCustomMcpServers(orgConfig).filter((server) => {
    const token = server.name.trim().toLowerCase();
    if (!token) return false;
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const explicitPattern = new RegExp(`(?<![\\w-])@${escaped}(?![\\w-])`, 'i');
    if (explicitPattern.test(lower)) return true;
    if (token.length < 3) return false;
    return new RegExp(`(?<![\\w-])${escaped}(?![\\w-])`, 'i').test(lower);
  });
  if (matchedServers.length > 0) {
    // Prefer an enabled matched connector if multiple are mentioned together
    const chosen = matchedServers.find((s) => isMcpServerEnabledOnSession(session, s)) ?? matchedServers[0]!;
    if (!isMcpServerEnabledOnSession(session, chosen)) {
      return {
        kind: 'tool-disabled',
        requiredTool: chosen.name,
        requiredMcpId: chosen.id,
        phases: [{ phase: 'searching', label: 'Checking connector allowlist…' }],
        summaryText: `Connector "${chosen.name}" is off for this agent. Enable it in Tools or Settings → Connectors.`,
      };
    }
    return {
      kind: 'mcp-check',
      requiredTool: chosen.name,
      requiredMcpId: chosen.id,
      phases: [
        { phase: 'connecting', label: `Simulating ${chosen.name} check…` },
        { phase: 'searching', label: `Reading ${chosen.name} (${chosen.transport})…` },
      ],
      summaryText: readOnly
        ? `Simulated read-only check for ${chosen.name} connector (local simulation, ${chosen.transport}, ${tag}); writes disabled in read-only mode.`
        : `Simulated ${chosen.name} connector check (local simulation, ${chosen.transport}, ${tag}); ${chosen.gatedByPingOne ? 'writes enforced by PingOne Gate.' : 'direct read simulated.'}`,
    };
  }

  // 7. General query
  return {
    kind: 'general',
    phases: [
      { phase: 'working', label: `Reasoning over ${session.environment} thread…` },
    ],
    summaryText: `Processed under ${session.displayTitle ?? session.name} (${modelShort} · ${effort} effort · tools: ${session.allowedTools.join(', ') || 'none'}). Tenant writes remain behind PingOne Gate.`,
  };
}
