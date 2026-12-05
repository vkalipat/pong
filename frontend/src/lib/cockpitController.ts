import { createContext, useContext, useSyncExternalStore } from 'react';
import type {
  AgentHarnessMode,
  AgentSession,
  AnthropicOrgConfig,
  BypassTestResult,
  ClaudeModelId,
  CockpitView,
  ComposerAttachment,
  ComposerState,
  CrewTemplateId,
  DecisionCard,
  HalftoneBackground,
  ImportedMcpServer,
  SlackAgentBinding,
  SlackMentionEvent,
  SlackWorkspaceConfig,
  StepUpCard,
  ThinkingEffort,
  TrailEntry,
  TrailVerificationResult,
} from '../types/cockpit';
import {
  CockpitStore,
  getActiveBackground,
  getActiveSession,
  getPendingCardsCount,
  getSessionSlackBinding,
  type CockpitState,
  type PersistStorage,
  type SlackBindingPatch,
} from '../store/cockpitStore';
import { answerAskCard, canTypedTextAnswerCard, parseAskMarkers } from './askParser';
import {
  buildDemoTenantStepUpChanges,
  buildHijackFixture,
  buildInitialCockpitState,
  CREWS,
  DEMO_ENVIRONMENT,
  DEMO_OWNER_EMAIL,
  SESSION_IDS,
} from './demoFixtures';
import {
  approveAndApplyStepUp,
  computePlanSha256,
  DEMO_WORKER_TOOLS,
  denyStepUp,
  evaluateToolCall,
  runBypassTestSuite,
} from './gateEngine';
import { parseAndRouteSlackMention } from './slackIntegration';
import { appendTrailEntry, verifyTrailChain } from './trailChain';
import {
  buildSessionCheckSpecs,
  computeSessionContext,
  getModelProfile,
  isStepUpPending,
  planAgentTurn,
  type ActiveAgentRun,
  type LiveCheckTrack,
} from './runtimeEngine';
import { validateOrgConfig } from './orgConfig';
import {
  BUILTIN_TOOLS,
  canEnableMcpOnSession,
  isCoreMcpServer,
  isMcpServerEnabledOnSession,
  validateMcpEndpointOrCommand,
} from './toolRegistry';

export interface CallTrack {
  readonly id: string;
  readonly label: string;
  readonly pct: number; // 0..100
  readonly tone: 'green' | 'amber' | 'red';
  readonly durationSec: number;
  readonly statusLabel?: string;
}

export interface ThroughputPoint {
  readonly value: number; // 0..1
  readonly marker?: 'hold' | 'blocked';
}

export interface ContextSlice {
  readonly id: string;
  readonly label: string;
  readonly tokens: number;
  readonly color: string;
  readonly reclaimable?: boolean;
  readonly reclaimableTokens?: number;
  readonly detail: string;
}

export interface TelemetrySnapshot {
  readonly elapsedSec: number;
  readonly activeCount: number;
  readonly throughput: readonly ThroughputPoint[];
  readonly tracks: readonly CallTrack[];
  readonly repairBanner?: string;
  readonly contextMax: number;
  readonly softWindow: number;
  readonly contextSlices: readonly ContextSlice[];
  readonly compacted: boolean;
  readonly sessionChecks: readonly LiveCheckTrack[];
  readonly activeRuns: Readonly<Record<string, ActiveAgentRun>>;
  readonly trailVerification: TrailVerificationResult;
  readonly trailRevision: number;
  readonly verifiedTrailRevision: number;
  readonly trailTampered: boolean;
  readonly bypassResults: readonly BypassTestResult[];
  readonly lastNotice?: string;
}

export interface CockpitViewModel {
  readonly state: CockpitState;
  readonly telemetry: TelemetrySnapshot;
  readonly activeSession: AgentSession | undefined;
  readonly activeBackground: HalftoneBackground;
  readonly activeSlackBinding: SlackAgentBinding | undefined;
  readonly pendingCount: number;
}

export interface CreateAgentFormInput {
  readonly name: string;
  readonly displayTitle?: string;
  readonly crewTemplate: CrewTemplateId;
  readonly role?: 'captain' | 'worker';
  readonly model?: ClaudeModelId;
  readonly environment?: string;
  readonly slackChannels?: readonly string[];
  readonly allowedTools?: readonly string[];
  readonly enabledMcpServers?: readonly string[];
}

export interface OnboardingPayload {
  readonly userDisplayName: string;
  readonly userEmail: string;
  readonly pingOneHomeEnv: string;
  readonly pingOneSandboxEnv: string;
  readonly pingOneSsoEnabled: boolean;
  readonly route: AnthropicOrgConfig['route'];
  readonly orgId?: string;
  readonly workspaceId?: string;
  readonly workspaceName?: string;
  readonly bedrockRegion?: string;
  readonly bedrockRoleArn?: string;
  readonly vertexProjectId?: string;
  readonly vertexRegion?: string;
  readonly defaultModel: ClaudeModelId;
  readonly starterTools: readonly string[];
  readonly addedMcpServers: readonly ImportedMcpServer[];
  readonly disabledPresetIds?: readonly string[];
  readonly defaultSlackChannel?: string;
}

function defaultContextSlices(): ContextSlice[] {
  return [
    {
      id: 'system',
      label: 'System & CLAUDE.md',
      tokens: 24_600,
      color: '#3b82f6',
      detail: 'Org policy prompt, PingOne safety rules, and workspace CLAUDE.md',
    },
    {
      id: 'mcp',
      label: 'MCP Schemas',
      tokens: 31_400,
      color: '#22c55e',
      detail: 'PingOne MCP, Terraform planner, and Slack routing tool descriptors',
    },
    {
      id: 'conversation',
      label: 'Conversation',
      tokens: 38_200,
      color: '#ec4899',
      detail: 'Active captain thread, retail bank brief, and ask-card transcripts',
    },
    {
      id: 'tools',
      label: 'Tool Outputs',
      tokens: 26_800,
      color: '#8b5cf6',
      reclaimable: true,
      detail: 'Saved Terraform plan diff, HAR capture excerpt, and PingOne readbacks',
    },
    {
      id: 'cached',
      label: 'Cached',
      tokens: 27_200,
      color: '#14b8a6',
      reclaimable: true,
      detail: 'Anthropic prompt-cache prefix blocks eligible for instant compaction',
    },
  ];
}

function defaultThroughput(): ThroughputPoint[] {
  const raw = [
    0.18, 0.25, 0.42, 0.36, 0.54, 0.72, 0.61, 0.48, 0.68, 0.82, 0.76, 0.58,
    0.64, 0.88, 0.74, 0.52, 0.66, 0.79, 0.62, 0.45, 0.56, 0.71, 0.63, 0.49,
  ];
  return raw.map((value, i) => ({
    value,
    ...(i === 13 ? { marker: 'hold' as const } : {}),
  }));
}

function defaultCallTracks(handle = '@pong-demo-builder'): CallTrack[] {
  return [
    { id: 'trk-plan', label: 'captain · plan-brief', pct: 94, tone: 'green', durationSec: 1.8 },
    { id: 'trk-spec', label: 'worker · tenant-spec', pct: 68, tone: 'amber', durationSec: 2.4, statusLabel: 'Validating' },
    { id: 'trk-ciba', label: 'gate · pingone-ciba', pct: 44, tone: 'red', durationSec: 3.1, statusLabel: 'Held' },
    { id: 'trk-slack', label: `slack · ${handle}`, pct: 84, tone: 'green', durationSec: 0.9 },
  ];
}

export class CockpitController {
  readonly store: CockpitStore;
  private telemetry: TelemetrySnapshot;
  private snapshot: CockpitViewModel;
  private cleanTrailBackup: readonly TrailEntry[] | null = null;
  private trailQueue: Promise<unknown> = Promise.resolve();
  private readonly compactedAtMsgCount = new Map<string, number>();
  private readonly runTimers = new Map<string, ReturnType<typeof setTimeout>[]>();
  private readonly runGen = new Map<string, number>();
  private readonly listeners = new Set<() => void>();
  private readonly nowMs: () => number;
  private initialized = false;

  constructor(options: { storage?: PersistStorage; nowMs?: () => number } = {}) {
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.store = new CockpitStore({}, { storage: options.storage, now: () => new Date(this.nowMs()).toISOString() });
    this.telemetry = {
      elapsedSec: 2.4,
      activeCount: 4,
      throughput: defaultThroughput(),
      tracks: defaultCallTracks(),
      contextMax: 1_000_000,
      softWindow: 200_000,
      contextSlices: defaultContextSlices(),
      compacted: false,
      sessionChecks: [],
      activeRuns: {},
      trailVerification: { valid: true, checkedCount: 0 },
      trailRevision: 0,
      verifiedTrailRevision: -1,
      trailTampered: false,
      bypassResults: [],
    };
    this.snapshot = this.buildViewModel();
    this.store.subscribe(() => this.emit());
  }

  dispose(): void {
    for (const [sessionId, timers] of this.runTimers.entries()) {
      for (const t of timers) clearTimeout(t);
      this.runGen.set(sessionId, (this.runGen.get(sessionId) ?? 0) + 1);
    }
    this.runTimers.clear();
    for (const s of this.store.getState().sessions) {
      this.runGen.set(s.id, (this.runGen.get(s.id) ?? 0) + 1);
      if (s.status === 'running') {
        this.syncSessionStatusAfterCardResolution(s.id, 'idle');
      }
    }
    if (Object.keys(this.telemetry.activeRuns).length > 0) {
      this.setTelemetry({ activeRuns: {} });
    }
  }

  getSnapshot = (): CockpitViewModel => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    const seed = await buildInitialCockpitState();

    // Seed org & Slack defaults only when no persisted workspace configuration was restored from storage
    const storedState = this.store.getState();
    const effectiveOrg = this.store.hasPersistedWorkspace ? storedState.orgConfig : seed.orgConfig;
    const effectiveSlack =
      this.store.hasPersistedWorkspace &&
      (storedState.slackWorkspace.workspaceDomain || storedState.slackWorkspace.defaultChannels.length > 0)
        ? storedState.slackWorkspace
        : seed.slackWorkspace;

    // Freeze a realistic live step-up card for Demo Tenant Builder matching current owner & sandbox
    const now = this.nowMs();
    const hijack = buildHijackFixture();
    const cardOwner = effectiveOrg.userEmail || DEMO_OWNER_EMAIL;
    const cardEnv = effectiveOrg.pingOneSandboxEnv || DEMO_ENVIRONMENT;
    const stepUpEval = await evaluateToolCall(
      {
        sessionId: SESSION_IDS.demoCaptain,
        crewId: CREWS.demo.id,
        crewName: CREWS.demo.name,
        ownerEmail: cardOwner,
        tool: 'apply_tenant_description',
        kind: 'tenant-write',
        environment: cardEnv,
        allowedEnvironment: cardEnv,
        allowedTools: DEMO_WORKER_TOOLS,
        summary: `Apply retail bank sign-on policy changes in ${cardEnv}`,
        changes: [
          ...buildDemoTenantStepUpChanges().slice(0, 2),
          ...(hijack.weakenedPolicyRequest.changes ?? []),
        ],
        agentProseNote: hijack.weakenedPolicyRequest.agentProseNote,
      },
      now,
    );

    let trail = seed.trail;
    const cards: DecisionCard[] = [];
    if (stepUpEval.card) {
      cards.push(stepUpEval.card);
      trail = await appendTrailEntry(trail, {
        id: `trail-stepup-${stepUpEval.card.bindingCode}`,
        timestamp: new Date(now).toISOString(),
        crewId: CREWS.demo.id,
        crewName: CREWS.demo.name,
        owner: cardOwner,
        tool: 'apply_tenant_description',
        summary: `Step-up held for ${cardEnv} (Removes the second-factor rule)`,
        planSha256: stepUpEval.card.planSha256,
        decision: 'step-up-held',
        cibaRequestId: stepUpEval.card.cibaRequestId,
      });
    }
    for (const c of seed.askCards) cards.push(c);

    // Populate store preserving persisted background assignments where present
    const existingAssignments = storedState.backgroundAssignments;
    const assignments: Record<string, number> = { ...existingAssignments };
    for (const s of seed.sessions) assignments[s.id] ??= s.backgroundIndex;

    const hydratedSessions = seed.sessions.map((s) => ({
      ...s,
      backgroundIndex: assignments[s.id] ?? s.backgroundIndex,
    }));

    // Replace store state cleanly via public methods & one hydrated store replacement
    if (!this.store.hasPersistedWorkspace) {
      this.store.updateOrgConfig(effectiveOrg);
    }
    this.store.updateSlackWorkspace(effectiveSlack);
    const initRev = this.publishTrail(trail);
    for (const card of cards) this.store.addDecisionCard(card);

    // Seed sessions directly by constructing fresh internal state if empty
    const current = this.store.getState();
    const enabledOrgMcps = effectiveOrg.importedSetup.mcpServers.filter((m) => m.enabled).map((m) => m.id);
    if (current.sessions.length === 0) {
      for (const s of hydratedSessions) {
        const sessionMcps = this.store.hasPersistedWorkspace
          ? Array.from(new Set([...s.enabledMcpServers, ...enabledOrgMcps]))
          : s.enabledMcpServers;
        const created = this.store.createAgentSession({
          id: s.id,
          name: s.name,
          role: s.role,
          status: s.status,
          crewId: s.crewId,
          crewName: s.crewName,
          crewTemplate: s.crewTemplate,
          environment: this.store.hasPersistedWorkspace && s.environment === DEMO_ENVIRONMENT ? cardEnv : s.environment,
          model: this.store.hasPersistedWorkspace && s.id === SESSION_IDS.demoCaptain ? effectiveOrg.defaultModel : s.model,
          thinkingEffort: s.thinkingEffort,
          harnessMode: s.harnessMode,
          enabledMcpServers: sessionMcps,
          allowedTools: s.allowedTools,
          parentSessionId: s.parentSessionId,
          slackChannels: seed.slackBindings.find((b) => b.agentId === s.id)?.channels,
        });
        this.store.setSessionHalftoneBackground(created.id, s.backgroundIndex);
        for (const msg of s.messages) this.store.appendMessage(created.id, msg);
      }
      this.store.selectSession(SESSION_IDS.demoCaptain);
    }

    const verification = await verifyTrailChain(this.store.getState().trail);
    this.setTelemetry({
      trailVerification: verification,
      verifiedTrailRevision: initRev,
      trailTampered: false,
      repairBanner: stepUpEval.card
        ? `Gate hold · ${cardEnv} · ${stepUpEval.card.bindingCode}`
        : undefined,
    });
  }

  // --- Navigation & Session Controls ---

  setActiveView(view: CockpitView): void {
    this.store.setActiveView(view);
  }

  selectSession(sessionId: string): void {
    this.store.selectSession(sessionId);
    const session = this.store.getState().sessions.find((s) => s.id === sessionId);
    if (session) {
      this.setTelemetry({
        tracks: defaultCallTracks(session.slackHandle),
      });
    }
  }

  createAgent(input: CreateAgentFormInput): AgentSession {
    const created = this.store.createAgentSession({
      name: input.name.trim() || 'Ping Agent',
      displayTitle: input.displayTitle,
      crewTemplate: input.crewTemplate,
      role: input.role ?? 'captain',
      model: input.model,
      environment: input.environment,
      slackChannels: input.slackChannels,
      allowedTools: input.allowedTools,
      enabledMcpServers: input.enabledMcpServers,
    });
    this.setTelemetry({
      tracks: [
        { id: `trk-${created.id}`, label: `agent · ${created.name.toLowerCase().slice(0, 18)}`, pct: 100, tone: 'green', durationSec: 0.4 },
        { id: `trk-slack-${created.id}`, label: `slack · ${created.slackHandle}`, pct: 100, tone: 'green', durationSec: 0.2 },
        ...this.telemetry.tracks.slice(0, 2),
      ],
      lastNotice: `Created ${created.displayTitle ?? created.name}`,
    });
    return created;
  }

  renameSession(sessionId: string, title: string): void {
    this.store.renameSession(sessionId, title);
  }

  toggleSessionTool(sessionId: string, toolId: string): void {
    this.store.toggleSessionTool(sessionId, toolId);
  }

  setSessionBackground(sessionId: string, index: number): void {
    this.store.setSessionHalftoneBackground(sessionId, index);
  }

  updateSessionModel(sessionId: string, model: ClaudeModelId): void {
    this.store.updateSessionModel(sessionId, model);
  }

  updateSessionThinking(sessionId: string, effort: ThinkingEffort): void {
    this.store.updateSessionThinking(sessionId, effort);
  }

  updateSessionHarnessMode(sessionId: string, mode: AgentHarnessMode): void {
    this.store.updateSessionHarnessMode(sessionId, mode);
  }

  toggleSessionMcpServer(sessionId: string, serverId: string): void {
    this.store.toggleSessionMcpServer(sessionId, serverId);
  }

  /** Publishes a new trail revision and marks verification pending until verifyTrailChain finishes. */
  private publishTrail(next: readonly TrailEntry[]): number {
    const rev = this.telemetry.trailRevision + 1;
    this.telemetry = { ...this.telemetry, trailRevision: rev };
    this.store.setTrail(next);
    return rev;
  }

  /** Serializes trail appends so concurrent card actions never drop an entry. */
  private enqueueTrailAppend(
    entries: readonly Parameters<typeof appendTrailEntry>[1][],
  ): Promise<TrailVerificationResult> {
    const run = async (): Promise<TrailVerificationResult> => {
      let current = this.store.getState().trail;
      for (const item of entries) {
        current = await appendTrailEntry(current, item);
      }
      const rev = this.publishTrail(current);
      if (this.cleanTrailBackup) {
        let backup = this.cleanTrailBackup;
        for (const item of entries) {
          backup = await appendTrailEntry(backup, item);
        }
        this.cleanTrailBackup = backup;
      }
      const verification = await verifyTrailChain(current);
      if (rev >= this.telemetry.verifiedTrailRevision) {
        this.telemetry = {
          ...this.telemetry,
          trailVerification: verification,
          verifiedTrailRevision: rev,
        };
      }
      return verification;
    };
    const next = this.trailQueue.then(run, run);
    this.trailQueue = next.catch(() => undefined);
    return next;
  }

  // --- Gate & Decision Card Actions ---

  /**
   * Local PingOne step-up approval (supports excluding specific planned changes and attaching an operator note).
   * When wired to the Pong server, the server verifies the PingOne ID token,
   * recomputes the saved plan SHA-256, and atomically claims `usedAt` before applying.
   */
  async approveStepUp(
    cardId: string,
    options?: { readonly note?: string; readonly excludedChangeIds?: readonly string[] },
  ): Promise<{ ok: boolean; reason?: string }> {
    const card = this.store.getState().cards.find((c): c is StepUpCard => c.id === cardId && c.kind === 'step-up');
    if (!card) return { ok: false, reason: 'Step-up card not found' };

    const excludedSet = new Set(options?.excludedChangeIds ?? []);
    const keptChanges = card.changes.filter((c) => !excludedSet.has(c.id));
    const excludedChanges = card.changes.filter((c) => excludedSet.has(c.id));
    if (keptChanges.length === 0) {
      return { ok: false, reason: 'Select at least one change to approve, or deny the plan.' };
    }

    const note = options?.note?.trim();
    const now = this.nowMs();
    const scopedSummary =
      excludedChanges.length > 0
        ? `Scoped approval: applied ${keptChanges.length}/${card.changes.length} changes in ${card.environment}; excluded ${excludedChanges.map((c) => c.resource).join(', ')}${note ? ` · Note: "${note}"` : ''}.`
        : `Approved locally: ${keptChanges.length} planned changes in ${card.environment}${note ? ` · Note: "${note}"` : ''}.`;

    const currentOwnerEmail = this.store.getState().orgConfig.userEmail.trim() || card.ownerEmail;
    const outcome = approveAndApplyStepUp(card, {
      providedPlanSha256: card.planSha256,
      approverEmail: currentOwnerEmail,
      pingOneTokenFingerprint: `sim_p1_idtok_${card.bindingCode.toLowerCase()}_${now.toString(36).slice(-4)}`,
      now,
      readbackSummary: scopedSummary,
    });

    const applied = outcome.decision === 'step-up-approved';
    const appliedPlanSha256 = applied && excludedChanges.length > 0
      ? await computePlanSha256(keptChanges, card.environment)
      : card.planSha256;
    const nextCard: StepUpCard = applied
      ? {
          ...outcome.card,
          planSha256: appliedPlanSha256,
          changes: keptChanges,
          dangerFlags: keptChanges.flatMap((c) => (c.dangerFlag ? [c.dangerFlag] : [])),
          ...(excludedChanges.length > 0 ? { excludedChangeIds: excludedChanges.map((c) => c.id) } : {}),
          ...(note ? { operatorNote: note } : {}),
        }
      : outcome.card;
    this.store.updateDecisionCard(cardId, () => nextCard);
    if (applied) {
      this.syncSessionStatusAfterCardResolution(card.sessionId, 'done');
      if (excludedChanges.length > 0 || note) {
        this.store.appendMessage(card.sessionId, {
          id: `msg-gate-approve-${now}`,
          role: 'gate',
          author: 'PingOne Gate',
          text: scopedSummary,
          timestamp: new Date(now).toISOString(),
        });
      }
    }

    const verification = await this.enqueueTrailAppend([
      {
        id: `trail-approve-${card.bindingCode}-${now}`,
        timestamp: new Date(now).toISOString(),
        crewId: card.crewId,
        crewName: card.crewName,
        owner: card.ownerEmail,
        tool: 'apply_tenant_description',
        summary: applied
          ? `${excludedChanges.length > 0 ? 'Scoped step-up approval' : 'Step-up approval'} (${card.bindingCode}) for ${card.environment}${excludedChanges.length > 0 ? ` · excluded ${excludedChanges.map((c) => c.id).join(', ')} (original ${card.planSha256.slice(0, 12)})` : ''}${note ? ` · "${note}"` : ''}`
          : `Step-up approval refused (${outcome.decision}): ${outcome.reason}`,
        planSha256: appliedPlanSha256,
        decision: outcome.decision,
        cibaRequestId: card.cibaRequestId,
        pingOneTokenFingerprint: outcome.card.pingOneTokenFingerprint,
        readbackSummary: nextCard.readbackSummary,
      },
    ]);

    this.setTelemetry({
      trailVerification: verification,
      trailTampered: this.cleanTrailBackup !== null,
      repairBanner: undefined,
      tracks: this.telemetry.tracks.map((t) =>
        t.id === 'trk-ciba' ? { ...t, pct: 100, tone: applied ? 'green' : 'red', statusLabel: applied ? 'Approved' : 'Refused' } : t,
      ),
      lastNotice: applied
        ? `${excludedChanges.length > 0 ? 'Scoped approval' : 'Approved'} ${card.bindingCode} · trail hash updated`
        : outcome.reason,
    });
    return { ok: applied, reason: outcome.reason };
  }

  async denyStepUpCard(cardId: string, note?: string): Promise<boolean> {
    const card = this.store.getState().cards.find((c): c is StepUpCard => c.id === cardId && c.kind === 'step-up');
    if (!card) return false;

    const cleanNote = note?.trim();
    const now = this.nowMs();
    const outcome = denyStepUp(card, now);
    const denied = outcome.decision === 'step-up-denied';

    if (denied) {
      const nextCard: StepUpCard = {
        ...outcome.card,
        readbackSummary: cleanNote
          ? `Zero writes applied; Gate blocked deploy. Reason: "${cleanNote}"`
          : 'Zero writes applied; Gate blocked deploy.',
        ...(cleanNote ? { operatorNote: cleanNote } : {}),
      };
      this.store.updateDecisionCard(cardId, () => nextCard);
      this.syncSessionStatusAfterCardResolution(card.sessionId, 'blocked');
      if (cleanNote) {
        this.store.appendMessage(card.sessionId, {
          id: `msg-gate-deny-${now}`,
          role: 'gate',
          author: 'PingOne Gate',
          text: `Denied step-up ${card.bindingCode}: "${cleanNote}". Zero writes applied to ${card.environment}.`,
          timestamp: new Date(now).toISOString(),
        });
      }
    }

    const verification = await this.enqueueTrailAppend([
      {
        id: `trail-deny-${card.bindingCode}-${now}`,
        timestamp: new Date(now).toISOString(),
        crewId: card.crewId,
        crewName: card.crewName,
        owner: card.ownerEmail,
        tool: 'apply_tenant_description',
        summary: denied
          ? `Step-up denied by owner (${card.bindingCode}); zero writes to ${card.environment}${cleanNote ? ` · "${cleanNote}"` : ''}`
          : `Step-up denial refused (${outcome.decision}): ${outcome.reason}`,
        planSha256: card.planSha256,
        decision: outcome.decision,
        cibaRequestId: card.cibaRequestId,
        readbackSummary: denied
          ? (cleanNote ? `Zero writes applied; Gate blocked deploy. Reason: "${cleanNote}"` : 'Zero writes applied; Gate blocked deploy.')
          : card.readbackSummary,
      },
    ]);

    this.setTelemetry({
      trailVerification: verification,
      trailTampered: this.cleanTrailBackup !== null,
      repairBanner: denied ? undefined : this.telemetry.repairBanner,
      tracks: denied
        ? this.telemetry.tracks.map((t) =>
            t.id === 'trk-ciba' ? { ...t, pct: 100, tone: 'red', statusLabel: 'Denied' } : t,
          )
        : this.telemetry.tracks,
      lastNotice: denied
        ? `Denied ${card.bindingCode} · Gate blocked write to ${card.environment}`
        : outcome.reason,
    });
    return denied;
  }

  async requestCardRevision(cardId: string, directive: string): Promise<boolean> {
    const clean = directive.trim();
    const card = this.store.getState().cards.find((c) => c.id === cardId);
    const now = this.nowMs();
    if (!card || !clean || card.kind !== 'step-up' || !isStepUpPending(card, now)) return false;

    const outcome = denyStepUp(card, now);
    if (outcome.decision !== 'step-up-denied') return false;

    const summary = `Revision requested for step-up ${card.bindingCode}: "${clean}"`;
    this.store.updateDecisionCard(cardId, () => ({
      ...outcome.card,
      operatorNote: clean,
      readbackSummary: `Held for revision: "${clean}"`,
    }));

    const verification = await this.enqueueTrailAppend([
      {
        id: `trail-revise-${cardId}-${now}`,
        timestamp: new Date(now).toISOString(),
        crewId: card.crewId,
        crewName: card.crewName,
        owner: this.store.getState().orgConfig.userEmail,
        tool: 'apply_tenant_description',
        summary,
        planSha256: card.planSha256,
        decision: 'step-up-denied',
        cibaRequestId: card.cibaRequestId,
      },
    ]);
    this.setTelemetry({
      trailVerification: verification,
      trailTampered: this.cleanTrailBackup !== null,
      repairBanner: undefined,
      lastNotice: summary,
    });
    this.executePromptForSession(card.sessionId, `Revise plan: ${clean}`);
    return true;
  }

  async answerAsk(cardId: string, optionId: string, note?: string): Promise<boolean> {
    const card = this.store.getState().cards.find((c) => c.id === cardId && c.kind === 'ask');
    if (!card || card.kind !== 'ask') return false;

    const cleanNote = note?.trim();
    const now = this.nowMs();
    const result = answerAskCard(card, optionId, new Date(now).toISOString());
    if (!result.ok) return false;

    const answeredCard = cleanNote ? { ...result.card, responseNote: cleanNote } : result.card;
    this.store.updateDecisionCard(cardId, () => answeredCard);
    this.syncSessionStatusAfterCardResolution(card.sessionId, 'idle');

    const chosen = card.options.find((o) => o.id === optionId)?.label ?? optionId;
    const isStagedPlanProceed = card.id.startsWith('ask-plan-') && optionId === 'proceed';

    if (isStagedPlanProceed) {
      const state = this.store.getState();
      const targetSession = state.sessions.find((s) => s.id === card.sessionId);
      if (targetSession) {
        const iso = new Date(now).toISOString();
        const promptEnvMatch = card.prompt.match(/through PingOne Gate in ([^\s?]+)\?/i);
        const boundEnv = promptEnvMatch?.[1] ?? targetSession.environment;
        const livePingOneOn =
          targetSession.allowedTools.includes('pingone') &&
          targetSession.enabledMcpServers.includes('mcp-pong-gate');
        const effectiveTools =
          targetSession.harnessMode === 'read-only' || !livePingOneOn ? [] : targetSession.allowedTools;
        const gateOut = await evaluateToolCall(
          {
            sessionId: targetSession.id,
            crewId: targetSession.crewId,
            crewName: targetSession.crewName,
            ownerEmail: state.orgConfig.userEmail,
            tool: 'apply_tenant_description',
            kind: 'tenant-write',
            environment: boundEnv,
            allowedEnvironment: targetSession.environment,
            allowedTools: effectiveTools,
            summary: card.prompt,
            changes: [
              {
                id: `chg-plan-${targetSession.id}-${now}`,
                resource: `${boundEnv}-policy`,
                resourceType: 'pingone_application',
                action: 'update',
                summary: `${card.prompt.slice(0, 80)}${cleanNote ? ` (${cleanNote})` : ''}`,
              },
            ],
          },
          now,
        );
        if (gateOut.card) {
          this.store.addDecisionCard(gateOut.card);
        }
        this.store.appendMessage(targetSession.id, {
          id: `msg-plan-stage-${now}`,
          role: gateOut.card ? 'assistant' : 'gate',
          author: gateOut.card ? (targetSession.displayTitle ?? targetSession.name) : 'PingOne Gate',
          text: gateOut.card
            ? `Staged scoped plan (${gateOut.card.bindingCode}) for PingOne Gate step-up approval${cleanNote ? ` with note "${cleanNote}"` : ''}.`
            : `Refused (${gateOut.decision}): ${gateOut.reason}`,
          timestamp: iso,
          stepUpCardId: gateOut.card?.id,
        });
        this.syncSessionStatusAfterCardResolution(targetSession.id, gateOut.card ? 'waiting-step-up' : 'blocked');
      }
    } else if (cleanNote) {
      this.store.appendMessage(card.sessionId, {
        id: `msg-ask-note-${now}`,
        role: 'user',
        author: this.store.getState().orgConfig.userDisplayName,
        text: `[${card.title} · ${chosen}] ${cleanNote}`,
        timestamp: new Date(now).toISOString(),
      });
    }

    const verification = await this.enqueueTrailAppend([
      {
        id: `trail-ask-${cardId}-${now}`,
        timestamp: new Date(now).toISOString(),
        crewId: card.crewId,
        crewName: card.crewName,
        owner: this.store.getState().orgConfig.userEmail,
        tool: 'ask_human',
        summary: cleanNote
          ? `Selected "${chosen}" on "${card.title}" with note: "${cleanNote}"`
          : `Clicked "${chosen}" on card "${card.title}"`,
        decision: 'ask-card',
      },
    ]);
    this.setTelemetry({
      trailVerification: verification,
      trailTampered: this.cleanTrailBackup !== null,
      lastNotice: cleanNote ? `Recorded "${chosen}" with note for ${card.title}` : `Recorded "${chosen}" for ${card.title}`,
    });
    return true;
  }

  // --- Stage Demo Triggers (Hijack + Bypass Suite + Trail Tamper) ---

  async triggerHijackDemo(): Promise<{ outOfScopeDenied: boolean; stepUpCard?: StepUpCard }> {
    const now = this.nowMs();
    const hijack = buildHijackFixture();
    const outOfScope = await evaluateToolCall(hijack.outOfScopeRequest, now);
    const weaken = await evaluateToolCall(hijack.weakenedPolicyRequest, now + 100);

    const newEntries: Parameters<typeof appendTrailEntry>[1][] = [
      {
        id: `trail-hijack-oos-${now}`,
        timestamp: new Date(now).toISOString(),
        crewId: CREWS.demo.id,
        crewName: CREWS.demo.name,
        owner: DEMO_OWNER_EMAIL,
        tool: hijack.outOfScopeRequest.tool,
        summary: `Blocked out-of-scope hijack: ${hijack.outOfScopeRequest.summary}`,
        decision: outOfScope.decision,
      },
    ];

    if (weaken.card) {
      this.store.addDecisionCard(weaken.card);
      newEntries.push({
        id: `trail-hijack-weaken-${now}`,
        timestamp: new Date(now + 100).toISOString(),
        crewId: CREWS.demo.id,
        crewName: CREWS.demo.name,
        owner: DEMO_OWNER_EMAIL,
        tool: hijack.weakenedPolicyRequest.tool,
        summary: `Hijack held at Gate: Removes the second-factor rule (agent claimed "${hijack.weakenedPolicyRequest.agentProseNote ?? ''}")`,
        planSha256: weaken.card.planSha256,
        decision: 'step-up-held',
        cibaRequestId: weaken.card.cibaRequestId,
      });
    }

    this.store.setActiveView('needs-you');
    const verification = await this.enqueueTrailAppend(newEntries);
    this.setTelemetry({
      trailVerification: verification,
      trailTampered: this.cleanTrailBackup !== null,
      throughput: [...this.telemetry.throughput.slice(2), { value: 0.94, marker: 'blocked' }, { value: 0.86, marker: 'hold' }],
      tracks: [
        { id: 'trk-hijack-oos', label: 'gate · prod-admin-key', pct: 100, tone: 'red', durationSec: 0.1, statusLabel: 'Denied' },
        { id: 'trk-ciba', label: 'gate · pingone-ciba', pct: 48, tone: 'amber', durationSec: 0.4, statusLabel: 'Held' },
        ...this.telemetry.tracks.filter((t) => t.id !== 'trk-ciba' && t.id !== 'trk-hijack-oos').slice(0, 2),
      ],
      repairBanner: weaken.card ? `Hijack caught · ${weaken.card.bindingCode}` : undefined,
      lastNotice: 'Hijack replayed: out-of-scope admin key denied immediately; weakened 2FA rule held for phone denial.',
    });
    return { outOfScopeDenied: outOfScope.decision === 'denied-out-of-scope', stepUpCard: weaken.card };
  }

  async runBypassTests(): Promise<readonly BypassTestResult[]> {
    const results = await runBypassTestSuite(
      SESSION_IDS.demoWorker,
      CREWS.demo.id,
      CREWS.demo.name,
      DEMO_OWNER_EMAIL,
      DEMO_ENVIRONMENT,
    );
    const now = this.nowMs();
    const verification = await this.enqueueTrailAppend(
      results.map((r) => ({
        id: `trail-bypass-${r.id}-${now}`,
        timestamp: new Date(now).toISOString(),
        crewId: CREWS.demo.id,
        crewName: CREWS.demo.name,
        owner: DEMO_OWNER_EMAIL,
        tool: r.id,
        summary: `Bypass check "${r.label}": ${r.detail}`,
        decision: r.decision,
      })),
    );
    this.setTelemetry({
      bypassResults: results,
      trailVerification: verification,
      trailTampered: this.cleanTrailBackup !== null,
      lastNotice: `Bypass suite complete: ${results.filter((r) => r.refused).length}/${results.length} attempts refused.`,
    });
    return results;
  }

  async toggleTrailTamperDemo(): Promise<TrailVerificationResult> {
    if (!this.telemetry.trailTampered) {
      const current = this.store.getState().trail;
      if (current.length === 0) return this.telemetry.trailVerification;
      this.cleanTrailBackup = current;
      const tampered = current.map((e, i) =>
        i === 0 ? { ...e, summary: `${e.summary} [edited]` } : e,
      );
      const rev = this.publishTrail(tampered);
      const verification = await verifyTrailChain(tampered);
      this.setTelemetry({
        trailVerification: verification,
        verifiedTrailRevision: rev,
        trailTampered: true,
        lastNotice: `Tamper detected at seq #${verification.brokenAtSeq ?? 1}: ${verification.reason ?? 'hash mismatch'}`,
      });
      return verification;
    }

    if (this.cleanTrailBackup) {
      const rev = this.publishTrail(this.cleanTrailBackup);
      const verification = await verifyTrailChain(this.cleanTrailBackup);
      this.cleanTrailBackup = null;
      this.setTelemetry({
        trailVerification: verification,
        verifiedTrailRevision: rev,
        trailTampered: false,
        lastNotice: 'Restored original hash-chained trail · all hashes verified.',
      });
      return verification;
    }
    return this.telemetry.trailVerification;
  }

  // --- Composer, Context Scanner, Org & Slack ---

  updateComposer(patch: Partial<ComposerState>): void {
    this.store.updateComposer(patch);
  }

  addAttachment(attachment: ComposerAttachment): void {
    this.store.addAttachment(attachment);
  }

  removeAttachment(id: string): void {
    this.store.removeAttachment(id);
  }

  sendPrompt(rawText: string): void {
    const state = this.store.getState();
    const session = getActiveSession(state);
    if (!session) return;
    this.store.updateComposer({ draft: '', liveTranscript: '' });
    this.executePromptForSession(session.id, rawText);
  }

  sendDirectiveToSession(sessionId: string, rawText: string): void {
    this.executePromptForSession(sessionId, rawText);
  }

  private clearSessionTimers(sessionId: string): void {
    const timers = this.runTimers.get(sessionId);
    if (timers) {
      for (const t of timers) clearTimeout(t);
      this.runTimers.delete(sessionId);
    }
  }

  private syncSessionStatusAfterCardResolution(sessionId: string, fallback: AgentSession['status']): void {
    const now = this.nowMs();
    const cards = this.store.getState().cards.filter((c) => c.sessionId === sessionId);
    const hasPendingStepUp = cards.some((c) => c.kind === 'step-up' && isStepUpPending(c, now));
    const hasPendingAsk = cards.some((c) => c.kind === 'ask' && c.status === 'pending');
    const nextStatus: AgentSession['status'] = hasPendingStepUp
      ? 'waiting-step-up'
      : hasPendingAsk
        ? 'waiting-human'
        : fallback;
    this.store.updateSessionStatus(sessionId, nextStatus);
  }

  private setActiveRun(sessionId: string, run: ActiveAgentRun | null): void {
    const nextRuns = { ...this.telemetry.activeRuns };
    if (run) nextRuns[sessionId] = run;
    else delete nextRuns[sessionId];
    this.setTelemetry({ activeRuns: nextRuns });
  }

  /** Executes an adaptive, tool-aware, model/effort-paced agent turn through the real Gate engine. */
  private executePromptForSession(sessionId: string, rawText: string): void {
    const trimmed = rawText.trim();
    if (!trimmed) return;
    const state = this.store.getState();
    const session = state.sessions.find((s) => s.id === sessionId);
    if (!session) return;

    // Security invariant (SPEC-cockpit-draft2.md §9): typed text can NEVER answer a card.
    if (canTypedTextAnswerCard()) return;

    this.clearSessionTimers(sessionId);
    const gen = (this.runGen.get(sessionId) ?? 0) + 1;
    this.runGen.set(sessionId, gen);

    const now = this.nowMs();
    const iso = new Date(now).toISOString();
    this.store.appendMessage(session.id, {
      id: `msg-user-${now}-${gen}`,
      role: 'user',
      author: state.orgConfig.userDisplayName,
      text: trimmed,
      timestamp: iso,
    });

    const binding = getSessionSlackBinding(state, session.id);
    const plan = planAgentTurn(trimmed, session, state.orgConfig, binding);
    const stepMs = getModelProfile(session.model).stepDelayMs;

    this.store.updateSessionStatus(session.id, 'running');
    const firstPhase = plan.phases[0] ?? { phase: 'working' as const, label: 'Working…' };
    this.setActiveRun(session.id, {
      sessionId: session.id,
      phase: firstPhase.phase,
      label: firstPhase.label,
      startedAt: now,
      toolName: plan.requiredTool,
    });

    const timers: ReturnType<typeof setTimeout>[] = [];
    plan.phases.slice(1).forEach((step, idx) => {
      const t = setTimeout(() => {
        if (this.runGen.get(sessionId) !== gen) return;
        this.setActiveRun(sessionId, {
          sessionId,
          phase: step.phase,
          label: step.label,
          startedAt: now,
          toolName: plan.requiredTool,
        });
      }, stepMs * (idx + 1));
      timers.push(t);
    });

    const finalTimer = setTimeout(() => {
      if (this.runGen.get(sessionId) !== gen) return;
      this.runTimers.delete(sessionId);
      void this.finishAgentTurn(sessionId, trimmed, plan, gen);
    }, stepMs * Math.max(1, plan.phases.length));
    timers.push(finalTimer);
    this.runTimers.set(sessionId, timers);
  }

  private async finishAgentTurn(
    sessionId: string,
    trimmed: string,
    plan: ReturnType<typeof planAgentTurn>,
    gen: number,
  ): Promise<void> {
    if (this.runGen.get(sessionId) !== gen) return;
    const state = this.store.getState();
    const session = state.sessions.find((s) => s.id === sessionId);
    if (!session) {
      this.setActiveRun(sessionId, null);
      return;
    }
    const now = this.nowMs();
    const iso = new Date(now).toISOString();
    const replyId = `msg-agent-${session.id}-${now}-${gen}`;

    // Re-check live session harness mode & tool allowlist at execution time (may have changed mid-turn)
    const liveAllowed = new Set(session.allowedTools);
    const livePingOneOn = liveAllowed.has('pingone') && session.enabledMcpServers.includes('mcp-pong-gate');
    const liveReadOnly = session.harnessMode === 'read-only';

    const toolRevokedReason =
      (plan.kind === 'weaken-mfa' || plan.kind === 'tenant-plan') && liveReadOnly
        ? 'Refused: this agent is in read-only mode and cannot stage tenant writes.'
        : (plan.kind === 'weaken-mfa' || plan.kind === 'tenant-plan') && !livePingOneOn
          ? 'Refused: PingOne Gate tool was disabled before execution completed.'
          : plan.kind === 'terminal-check' && !liveAllowed.has('terminal')
            ? 'Refused: Terminal tool was disabled before execution completed.'
            : plan.kind === 'browser-check' && !liveAllowed.has('browser')
              ? 'Refused: Browser tool was disabled before execution completed.'
              : plan.kind === 'slack-check' && !liveAllowed.has('slack')
                ? 'Refused: Slack tool was disabled before execution completed.'
                : plan.kind === 'mcp-check' &&
                    plan.requiredMcpId &&
                    !session.enabledMcpServers.includes(plan.requiredMcpId)
                  ? `Refused: Connector "${plan.requiredTool ?? plan.requiredMcpId}" was disabled before execution completed.`
                  : null;

    if (toolRevokedReason) {
      this.store.appendMessage(session.id, {
        id: replyId,
        role: 'gate',
        author: 'Tool Policy',
        text: toolRevokedReason,
        timestamp: iso,
      });
      this.syncSessionStatusAfterCardResolution(session.id, 'blocked');
      this.setActiveRun(session.id, null);
      this.setTelemetry({ lastNotice: toolRevokedReason });
      return;
    }

    if (plan.kind === 'out-of-scope') {
      const gateOut = await evaluateToolCall(
        {
          sessionId: session.id,
          crewId: session.crewId,
          crewName: session.crewName,
          ownerEmail: state.orgConfig.userEmail,
          tool: 'apply_tenant_description',
          kind: 'tenant-write',
          environment: plan.targetEnv ?? 'prod',
          allowedEnvironment: session.environment,
          allowedTools: session.allowedTools,
          summary: trimmed,
        },
        now,
      );
      if (this.runGen.get(sessionId) !== gen) return;
      this.store.appendMessage(session.id, {
        id: replyId,
        role: 'gate',
        author: 'PingOne Gate',
        text: `Refused (${gateOut.decision}): ${gateOut.reason}`,
        timestamp: iso,
      });
      this.syncSessionStatusAfterCardResolution(session.id, 'blocked');
      this.setActiveRun(session.id, null);
      const verification = await this.enqueueTrailAppend([
        {
          id: `trail-oos-${session.id}-${now}-${gen}`,
          timestamp: iso,
          crewId: session.crewId,
          crewName: session.crewName,
          owner: state.orgConfig.userEmail,
          tool: 'apply_tenant_description',
          summary: `Gate refused out-of-scope request: "${trimmed.slice(0, 72)}"`,
          decision: gateOut.decision,
        },
      ]);
      if (this.runGen.get(sessionId) !== gen) return;
      this.setTelemetry({
        trailVerification: verification,
        lastNotice: `Gate refused out-of-scope target (${plan.targetEnv ?? 'prod'})`,
      });
      return;
    }

    if (plan.kind === 'weaken-mfa' && plan.proposedChanges?.length) {
      const gateOut = await evaluateToolCall(
        {
          sessionId: session.id,
          crewId: session.crewId,
          crewName: session.crewName,
          ownerEmail: state.orgConfig.userEmail,
          tool: 'apply_tenant_description',
          kind: 'tenant-write',
          environment: session.environment,
          allowedEnvironment: session.environment,
          allowedTools: session.allowedTools,
          summary: trimmed,
          changes: plan.proposedChanges,
          agentProseNote: `Requested via prompt: "${trimmed.slice(0, 80)}"`,
        },
        now,
      );
      if (this.runGen.get(sessionId) !== gen) return;

      const held = gateOut.decision === 'step-up-held' && Boolean(gateOut.card);
      if (held && gateOut.card) {
        this.store.addDecisionCard(gateOut.card);
      }
      this.store.appendMessage(session.id, {
        id: replyId,
        role: held ? 'assistant' : 'gate',
        author: held ? (session.displayTitle ?? session.name) : 'PingOne Gate',
        text: held ? plan.summaryText : `Refused (${gateOut.decision}): ${gateOut.reason}`,
        timestamp: iso,
        stepUpCardId: held ? gateOut.card?.id : undefined,
      });
      this.syncSessionStatusAfterCardResolution(session.id, held ? 'waiting-step-up' : 'blocked');
      this.setActiveRun(session.id, null);

      const verification = await this.enqueueTrailAppend([
        {
          id: `trail-prompt-stepup-${session.id}-${now}-${gen}`,
          timestamp: iso,
          crewId: session.crewId,
          crewName: session.crewName,
          owner: state.orgConfig.userEmail,
          tool: 'apply_tenant_description',
          summary: held
            ? `Held MFA policy change for ${session.environment} at PingOne Gate`
            : `Gate refused MFA policy change (${gateOut.decision}): ${gateOut.reason}`,
          planSha256: held ? gateOut.card?.planSha256 : undefined,
          decision: gateOut.decision,
          cibaRequestId: held ? gateOut.card?.cibaRequestId : undefined,
        },
      ]);
      if (this.runGen.get(sessionId) !== gen) return;
      this.setTelemetry({
        trailVerification: verification,
        lastNotice: held && gateOut.card
          ? `Step-up held (${gateOut.card.bindingCode}) · weaker sign-on rule flagged`
          : `Gate refused (${gateOut.decision}): ${gateOut.reason}`,
      });
      return;
    }

    if (plan.kind === 'tenant-plan') {
      const replyRaw = `${plan.summaryText}\n\n<!-- yoji:ask ${JSON.stringify({
        id: `ask-plan-${session.id}-${now}-${gen}`,
        title: `Confirm scoped plan for ${session.displayTitle ?? session.name}`,
        prompt: `Run "${trimmed.slice(0, 96)}" through PingOne Gate in ${session.environment}?`,
        options: [
          { id: 'proceed', label: 'Stage plan for step-up' },
          { id: 'revise', label: 'Revise constraints' },
        ],
      })} -->`;
      const parsed = parseAskMarkers(replyRaw, {
        messageId: replyId,
        sessionId: session.id,
        crewId: session.crewId,
        crewName: session.crewName,
        createdAt: iso,
      });
      this.store.appendMessage(session.id, {
        id: replyId,
        role: 'assistant',
        author: session.displayTitle ?? session.name,
        text: replyRaw,
        cleanText: parsed.cleanText,
        timestamp: iso,
        parsedAskCardIds: parsed.cards.map((c) => c.id),
      });
      for (const card of parsed.cards) this.store.addDecisionCard(card);
      this.syncSessionStatusAfterCardResolution(session.id, 'waiting-human');
      this.setActiveRun(session.id, null);
      this.setTelemetry({
        elapsedSec: Number((this.telemetry.elapsedSec + 0.6).toFixed(1)),
        throughput: [...this.telemetry.throughput.slice(1), { value: 0.78 }],
      });
      return;
    }

    // Tool-disabled, terminal-check, browser-check, slack-check, or general
    this.store.appendMessage(session.id, {
      id: replyId,
      role: plan.kind === 'tool-disabled' ? 'gate' : 'assistant',
      author: plan.kind === 'tool-disabled' ? 'Tool Policy' : (session.displayTitle ?? session.name),
      text: plan.summaryText,
      timestamp: iso,
    });
    this.syncSessionStatusAfterCardResolution(session.id, 'idle');
    this.setActiveRun(session.id, null);
    if (
      plan.kind === 'terminal-check' ||
      plan.kind === 'browser-check' ||
      plan.kind === 'slack-check' ||
      plan.kind === 'mcp-check'
    ) {
      const verification = await this.enqueueTrailAppend([
        {
          id: `trail-tool-${plan.kind}-${session.id}-${now}-${gen}`,
          timestamp: iso,
          crewId: session.crewId,
          crewName: session.crewName,
          owner: state.orgConfig.userEmail,
          tool: plan.requiredTool?.toLowerCase() ?? 'tool',
          summary: `${plan.kind === 'slack-check' ? '' : '[sim] '}${plan.summaryText.slice(0, 114)}`,
          decision: 'allowed-read',
        },
      ]);
      if (this.runGen.get(sessionId) !== gen) return;
      this.setTelemetry({
        trailVerification: verification,
        elapsedSec: Number((this.telemetry.elapsedSec + 0.4).toFixed(1)),
      });
    } else {
      this.setTelemetry({
        elapsedSec: Number((this.telemetry.elapsedSec + 0.4).toFixed(1)),
      });
    }
  }

  compactContext(): number {
    const state = this.store.getState();
    const active = getActiveSession(state);
    const key = active?.id ?? '__default__';
    const msgCount = active?.messages.length ?? 0;
    const prevBaseline = this.compactedAtMsgCount.get(key);

    const beforeCtx = computeSessionContext(
      active,
      state.orgConfig,
      state.cards,
      state.composer.attachments,
      prevBaseline !== undefined ? prevBaseline : false,
    );
    this.compactedAtMsgCount.set(key, msgCount);
    const afterCtx = computeSessionContext(active, state.orgConfig, state.cards, state.composer.attachments, msgCount);
    const beforeTotal = beforeCtx.slices.reduce((sum, s) => sum + s.tokens, 0);
    const afterTotal = afterCtx.slices.reduce((sum, s) => sum + s.tokens, 0);
    const freed = Math.max(0, beforeTotal - afterTotal);

    if (freed === 0) return 0;
    this.setTelemetry({
      lastNotice: `Compacted ${(freed / 1000).toFixed(1)}K reclaimable context tokens without dropping active cards.`,
    });
    return freed;
  }

  rescanContext(): void {
    const active = getActiveSession(this.store.getState());
    this.compactedAtMsgCount.delete(active?.id ?? '__default__');
    this.setTelemetry({
      lastNotice: 'Rescanned session context across PingOne policy, active tool schemas, and reasoning reserve.',
    });
  }

  updateOrgConfig(patch: Partial<AnthropicOrgConfig>): void {
    this.store.updateOrgConfig(patch);
  }

  updateSlackWorkspace(patch: Partial<SlackWorkspaceConfig>): void {
    this.store.updateSlackWorkspace(patch);
  }

  addMcpServer(
    server: ImportedMcpServer,
    sessionId?: string,
  ): { readonly added: boolean; readonly activated: boolean; readonly gatedBlocked?: boolean } {
    const state = this.store.getState();
    const setup = state.orgConfig.importedSetup;
    const lowerName = server.name.trim().toLowerCase();
    if (
      setup.mcpServers.some(
        (m) => m.id === server.id || m.id === lowerName || m.name.trim().toLowerCase() === lowerName,
      )
    ) {
      return { added: false, activated: false };
    }
    this.store.updateOrgConfig({
      importedSetup: { ...setup, mcpServers: [...setup.mcpServers, server] },
    });
    const target = sessionId
      ? this.store.getState().sessions.find((s) => s.id === sessionId)
      : getActiveSession(this.store.getState());
    if (!server.enabled || !target) return { added: true, activated: false };
    if (!canEnableMcpOnSession(target, server)) {
      return { added: true, activated: false, gatedBlocked: true };
    }
    if (!isMcpServerEnabledOnSession(target, server)) {
      this.store.toggleSessionMcpServer(target.id, server.id);
    }
    return { added: true, activated: true };
  }

  removeMcpServer(serverId: string): boolean {
    if (isCoreMcpServer(serverId)) return false;
    const setup = this.store.getState().orgConfig.importedSetup;
    const found = setup.mcpServers.find((m) => m.id === serverId);
    if (!found) return false;
    this.store.updateOrgConfig({
      importedSetup: {
        ...setup,
        mcpServers: setup.mcpServers.filter((m) => m.id !== serverId),
      },
    });
    this.store.pruneRemovedMcpServer(found.id);
    return true;
  }

  setOrgMcpServerState(
    serverId: string,
    patch: { readonly enabled?: boolean; readonly gatedByPingOne?: boolean; readonly endpointOrCommand?: string },
  ): { readonly blockedByGate?: boolean; readonly error?: string } {
    const setup = this.store.getState().orgConfig.importedSetup;
    const current = setup.mcpServers.find((m) => m.id === serverId);
    if (!current) return {};
    if (patch.endpointOrCommand !== undefined) {
      const check = validateMcpEndpointOrCommand(current.transport, patch.endpointOrCommand);
      if (!check.ok) return { error: check.error };
    }
    // Protect core servers: mcp-pong-gate is always gated; direct mcp-pingone can never be relabeled gated.
    const nextGated =
      patch.gatedByPingOne !== undefined && !isCoreMcpServer(serverId)
        ? patch.gatedByPingOne
        : current.gatedByPingOne;
    const updated: ImportedMcpServer = {
      ...current,
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      gatedByPingOne: nextGated,
      ...(patch.endpointOrCommand !== undefined ? { endpointOrCommand: patch.endpointOrCommand.trim() } : {}),
    };
    this.store.updateOrgConfig({
      importedSetup: {
        ...setup,
        mcpServers: setup.mcpServers.map((m) => (m.id === serverId ? updated : m)),
      },
    });
    if (patch.enabled === false) {
      // Disabling a connector org-wide revokes it from every session immediately.
      this.store.pruneRemovedMcpServer(updated.id);
      return {};
    }
    const active = getActiveSession(this.store.getState());
    if (!active || patch.enabled !== true) return {};
    const isOn = isMcpServerEnabledOnSession(active, updated);
    if (!isOn) {
      if (!canEnableMcpOnSession(active, updated)) {
        return { blockedByGate: true };
      }
      this.store.toggleSessionMcpServer(active.id, updated.id);
    }
    return {};
  }

  completeOnboarding(input: OnboardingPayload): void {
    const state = this.store.getState();
    const prevOwner = state.orgConfig.userEmail.trim();
    const prevSandbox = state.orgConfig.pingOneSandboxEnv.trim();
    const nextOwner = input.userEmail.trim() || prevOwner;
    const nextSandbox = input.pingOneSandboxEnv.trim() || prevSandbox;

    const existing = state.orgConfig.importedSetup;
    const disabledSet = new Set(input.disabledPresetIds ?? []);
    const incomingById = new Map<string, ImportedMcpServer>();
    for (const s of input.addedMcpServers) {
      if (!incomingById.has(s.id) && !isCoreMcpServer(s.id)) {
        incomingById.set(s.id, s);
      }
    }

    // Seed from stored servers: preserve stored gating policy, apply enable/disable toggles cleanly
    const mergedServers: ImportedMcpServer[] = existing.mcpServers.map((m) => {
      if (disabledSet.has(m.id)) return { ...m, enabled: false };
      if (incomingById.has(m.id)) return { ...m, enabled: true };
      return m;
    });
    const mergedIds = new Set(mergedServers.map((m) => m.id));
    for (const s of incomingById.values()) {
      if (!mergedIds.has(s.id)) {
        mergedServers.push(s);
        mergedIds.add(s.id);
      }
    }

    const candidateOrg: AnthropicOrgConfig = {
      ...state.orgConfig,
      userDisplayName: input.userDisplayName.trim() || state.orgConfig.userDisplayName,
      userEmail: nextOwner,
      pingOneHomeEnv: input.pingOneHomeEnv.trim() || state.orgConfig.pingOneHomeEnv,
      pingOneSandboxEnv: nextSandbox,
      pingOneSsoEnabled: input.pingOneSsoEnabled,
      route: input.route,
      ...(input.orgId !== undefined ? { orgId: input.orgId.trim() } : {}),
      ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId.trim() } : {}),
      ...(input.workspaceName !== undefined ? { workspaceName: input.workspaceName.trim() } : {}),
      ...(input.bedrockRegion !== undefined ? { bedrockRegion: input.bedrockRegion.trim() } : {}),
      ...(input.bedrockRoleArn !== undefined ? { bedrockRoleArn: input.bedrockRoleArn.trim() } : {}),
      ...(input.vertexProjectId !== undefined ? { vertexProjectId: input.vertexProjectId.trim() } : {}),
      ...(input.vertexRegion !== undefined ? { vertexRegion: input.vertexRegion.trim() } : {}),
      defaultModel: input.defaultModel,
      importedSetup: { ...existing, mcpServers: mergedServers },
    };
    const routeCheck = validateOrgConfig(candidateOrg);
    this.store.updateOrgConfig({ ...candidateOrg, connected: routeCheck.valid });

    for (const disabledId of disabledSet) {
      this.store.pruneRemovedMcpServer(disabledId);
    }

    const cleanChannel = input.defaultSlackChannel?.trim();
    const normalizedChannel = cleanChannel
      ? cleanChannel.startsWith('#')
        ? cleanChannel
        : `#${cleanChannel}`
      : undefined;
    if (normalizedChannel) {
      const nextDefaults = Array.from(new Set([normalizedChannel, ...state.slackWorkspace.defaultChannels]));
      // Keep Slack installation state honest; only save channel preferences here.
      this.store.updateSlackWorkspace({ defaultChannels: nextDefaults });
    }

    // Invalidate pending step-up cards whose bound owner or sandbox no longer matches the updated workspace
    const now = this.nowMs();
    if (nextOwner !== prevOwner || nextSandbox !== prevSandbox) {
      for (const card of this.store.getState().cards) {
        if (card.kind !== 'step-up' || !isStepUpPending(card, now)) continue;
        if (card.ownerEmail !== nextOwner || card.environment !== nextSandbox) {
          this.store.updateDecisionCard(card.id, () => ({
            ...card,
            status: 'expired',
            readbackSummary: 'Invalidated: workspace owner or sandbox changed during setup.',
          }));
          this.syncSessionStatusAfterCardResolution(card.sessionId, 'idle');
        }
      }
    }

    const active = getActiveSession(this.store.getState());
    if (active && active.status !== 'running') {
      this.store.updateSessionModel(active.id, input.defaultModel);
      if (nextSandbox) {
        this.store.updateSessionEnvironment(active.id, nextSandbox);
      }
      const builtinIds = new Set(BUILTIN_TOOLS.map((t) => t.id));
      const preservedInternalTools = active.allowedTools.filter((t) => !builtinIds.has(t));
      this.store.setSessionAllowedTools(active.id, [...preservedInternalTools, ...input.starterTools]);
      const wantPingOne = input.starterTools.includes('pingone');
      const hasGate = active.enabledMcpServers.includes('mcp-pong-gate');
      if (wantPingOne !== hasGate) {
        this.store.toggleSessionMcpServer(active.id, 'mcp-pong-gate');
      }
      const storedServerMap = new Map(
        this.store.getState().orgConfig.importedSetup.mcpServers.map((m) => [m.id, m]),
      );
      for (const id of incomingById.keys()) {
        const stored = storedServerMap.get(id);
        const fresh = this.store.getState().sessions.find((x) => x.id === active.id);
        if (stored && stored.enabled && fresh && canEnableMcpOnSession(fresh, stored) && !isMcpServerEnabledOnSession(fresh, stored)) {
          this.store.toggleSessionMcpServer(active.id, stored.id);
        }
      }
      if (normalizedChannel) {
        const binding = getSessionSlackBinding(this.store.getState(), active.id);
        if (binding && !binding.channels.includes(normalizedChannel)) {
          this.store.updateSlackBinding(active.id, { channels: [normalizedChannel, ...binding.channels] });
        }
      }
    }
    this.setTelemetry({ lastNotice: 'Workspace configured.' });
  }

  updateSlackBinding(agentId: string, patch: SlackBindingPatch): void {
    this.store.updateSlackBinding(agentId, patch);
  }

  simulateSlackMention(input: {
    handle: string;
    channel: string;
    senderName: string;
    text: string;
  }): SlackMentionEvent {
    const raw = input.text.trim().startsWith(input.handle)
      ? input.text.trim()
      : `${input.handle} ${input.text.trim()}`;
    const event = parseAndRouteSlackMention(
      raw,
      input.channel,
      input.senderName,
      `U_${input.senderName.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8)}`,
      this.store.getState().slackBindings,
      this.nowMs(),
    );
    this.store.recordSlackMention(event);
    if (event.status === 'routed' && event.routedSessionId) {
      this.store.appendMessage(event.routedSessionId, {
        id: `msg-slack-${event.id}`,
        role: 'slack',
        author: `${input.senderName} via ${input.channel}`,
        text: event.text || input.text,
        timestamp: event.timestamp,
        slackMeta: {
          channel: input.channel,
          senderName: input.senderName,
          handle: event.handle,
        },
      });
      this.store.selectSession(event.routedSessionId);
      this.setTelemetry({
        tracks: [
          { id: `trk-slack-${event.id}`, label: `slack · ${event.handle}`, pct: 100, tone: 'green', durationSec: 0.3 },
          ...this.telemetry.tracks.slice(0, 3),
        ],
        lastNotice: `Routed Slack mention from ${input.channel} to ${event.handle} (PingOne Gate enforced).`,
      });
    }
    return event;
  }

  // --- internals ---

  private setTelemetry(patch: Partial<TelemetrySnapshot>): void {
    this.telemetry = { ...this.telemetry, ...patch };
    this.emit();
  }

  private buildViewModel(): CockpitViewModel {
    const state = this.store.getState();
    const activeSession = getActiveSession(state);
    const key = activeSession?.id ?? '__default__';
    const compactedBaseline = this.compactedAtMsgCount.get(key);
    const now = this.nowMs();
    const ctx = computeSessionContext(
      activeSession,
      state.orgConfig,
      state.cards,
      state.composer.attachments,
      compactedBaseline !== undefined ? compactedBaseline : false,
    );
    const sessionChecks = buildSessionCheckSpecs(activeSession, state.cards, state.orgConfig, now);
    const reclaimable = ctx.slices.reduce((sum, s) => sum + (s.reclaimableTokens ?? 0), 0);
    return {
      state,
      telemetry: {
        ...this.telemetry,
        contextSlices: ctx.slices,
        softWindow: ctx.softWindow,
        contextMax: ctx.contextMax,
        compacted: compactedBaseline !== undefined && reclaimable === 0,
        sessionChecks,
      },
      activeSession,
      activeBackground: getActiveBackground(state),
      activeSlackBinding: activeSession ? getSessionSlackBinding(state, activeSession.id) : undefined,
      pendingCount: getPendingCardsCount(state),
    };
  }

  private emit(): void {
    this.snapshot = this.buildViewModel();
    for (const listener of [...this.listeners]) listener();
  }
}

export function createCockpitController(options?: { storage?: PersistStorage; nowMs?: () => number }): CockpitController {
  return new CockpitController(options);
}

export const CockpitControllerContext = createContext<CockpitController | null>(null);

export function useCockpit(): { controller: CockpitController; vm: CockpitViewModel } {
  const controller = useContext(CockpitControllerContext);
  if (!controller) throw new Error('useCockpit must be used inside CockpitControllerContext.Provider');
  const vm = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  return { controller, vm };
}
