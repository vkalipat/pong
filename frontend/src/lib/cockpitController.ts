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
  SlackAgentBinding,
  SlackMentionEvent,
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
  DEMO_WORKER_TOOLS,
  denyStepUp,
  evaluateToolCall,
  runBypassTestSuite,
} from './gateEngine';
import { parseAndRouteSlackMention } from './slackIntegration';
import { appendTrailEntry, verifyTrailChain } from './trailChain';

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
  readonly detail: string;
}

export interface TelemetrySnapshot {
  readonly elapsedSec: number;
  readonly activeCount: number;
  readonly throughput: readonly ThroughputPoint[];
  readonly tracks: readonly CallTrack[];
  readonly repairBanner?: string;
  readonly contextMax: number;
  readonly contextSlices: readonly ContextSlice[];
  readonly compacted: boolean;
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
      contextSlices: defaultContextSlices(),
      compacted: false,
      trailVerification: { valid: true, checkedCount: 0 },
      trailRevision: 0,
      verifiedTrailRevision: -1,
      trailTampered: false,
      bypassResults: [],
    };
    this.snapshot = this.buildViewModel();
    this.store.subscribe(() => this.emit());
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

    // Freeze a realistic live step-up card for Demo Tenant Builder so Needs you shows both
    // a PingOne Step-Up Approval card and a Captain yoji:ask card matching juice.html.
    const now = this.nowMs();
    const hijack = buildHijackFixture();
    const stepUpEval = await evaluateToolCall(
      {
        sessionId: SESSION_IDS.demoCaptain,
        crewId: CREWS.demo.id,
        crewName: CREWS.demo.name,
        ownerEmail: DEMO_OWNER_EMAIL,
        tool: 'apply_tenant_description',
        kind: 'tenant-write',
        environment: DEMO_ENVIRONMENT,
        allowedEnvironment: DEMO_ENVIRONMENT,
        allowedTools: DEMO_WORKER_TOOLS,
        summary: 'Apply retail bank sign-on policy changes in bank-demo',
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
        owner: DEMO_OWNER_EMAIL,
        tool: 'apply_tenant_description',
        summary: 'Step-up held for bank-demo (Removes the second-factor rule)',
        planSha256: stepUpEval.card.planSha256,
        decision: 'step-up-held',
        cibaRequestId: stepUpEval.card.cibaRequestId,
      });
    }
    for (const c of seed.askCards) cards.push(c);

    // Populate store preserving persisted background assignments where present
    const existingAssignments = this.store.getState().backgroundAssignments;
    const assignments: Record<string, number> = { ...existingAssignments };
    for (const s of seed.sessions) assignments[s.id] ??= s.backgroundIndex;

    const hydratedSessions = seed.sessions.map((s) => ({
      ...s,
      backgroundIndex: assignments[s.id] ?? s.backgroundIndex,
    }));

    // Replace store state cleanly via public methods & one hydrated store replacement
    this.store.updateOrgConfig(seed.orgConfig);
    this.store.updateSlackWorkspace(seed.slackWorkspace);
    const initRev = this.publishTrail(trail);
    for (const card of cards) this.store.addDecisionCard(card);

    // Seed sessions directly by constructing fresh internal state if empty
    const current = this.store.getState();
    if (current.sessions.length === 0) {
      for (const s of hydratedSessions) {
        const created = this.store.createAgentSession({
          id: s.id,
          name: s.name,
          role: s.role,
          status: s.status,
          crewId: s.crewId,
          crewName: s.crewName,
          crewTemplate: s.crewTemplate,
          environment: s.environment,
          model: s.model,
          thinkingEffort: s.thinkingEffort,
          harnessMode: s.harnessMode,
          enabledMcpServers: s.enabledMcpServers,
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
        ? `Gate hold · ${DEMO_ENVIRONMENT} · ${stepUpEval.card.bindingCode}`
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
   * Frontend-only simulated PingOne step-up approval for local demos.
   * When wired to the Pong server, the server verifies the PingOne ID token,
   * recomputes the saved plan SHA-256, and atomically claims `usedAt` before applying.
   */
  async approveStepUp(cardId: string): Promise<{ ok: boolean; reason?: string }> {
    const card = this.store.getState().cards.find((c): c is StepUpCard => c.id === cardId && c.kind === 'step-up');
    if (!card) return { ok: false, reason: 'Step-up card not found' };

    const now = this.nowMs();
    const outcome = approveAndApplyStepUp(card, {
      providedPlanSha256: card.planSha256,
      approverEmail: card.ownerEmail,
      pingOneTokenFingerprint: `sim_p1_idtok_${card.bindingCode.toLowerCase()}_${now.toString(36).slice(-4)}`,
      now,
      readbackSummary: `Simulated local approval: ${card.changes.length} planned changes in ${card.environment} (connect Pong backend for live PingOne CIBA readback).`,
    });

    const applied = outcome.decision === 'step-up-approved';
    this.store.updateDecisionCard(cardId, () => outcome.card);
    const verification = await this.enqueueTrailAppend([
      {
        id: `trail-approve-${card.bindingCode}-${now}`,
        timestamp: new Date(now).toISOString(),
        crewId: card.crewId,
        crewName: card.crewName,
        owner: card.ownerEmail,
        tool: 'apply_tenant_description',
        summary: applied
          ? `Simulated local step-up approval (${card.bindingCode}) for ${card.environment}`
          : `Step-up approval refused (${outcome.decision}): ${outcome.reason}`,
        planSha256: card.planSha256,
        decision: outcome.decision,
        cibaRequestId: card.cibaRequestId,
        pingOneTokenFingerprint: outcome.card.pingOneTokenFingerprint,
        readbackSummary: outcome.card.readbackSummary,
      },
    ]);

    this.setTelemetry({
      trailVerification: verification,
      trailTampered: this.cleanTrailBackup !== null,
      repairBanner: undefined,
      tracks: this.telemetry.tracks.map((t) =>
        t.id === 'trk-ciba' ? { ...t, pct: 100, tone: applied ? 'green' : 'red', statusLabel: applied ? 'Simulated' : 'Refused' } : t,
      ),
      lastNotice: applied
        ? `Simulated local approval for ${card.bindingCode} · trail hash updated`
        : outcome.reason,
    });
    return { ok: applied, reason: outcome.reason };
  }

  async denyStepUpCard(cardId: string): Promise<boolean> {
    const card = this.store.getState().cards.find((c): c is StepUpCard => c.id === cardId && c.kind === 'step-up');
    if (!card) return false;

    const now = this.nowMs();
    const outcome = denyStepUp(card, now);
    this.store.updateDecisionCard(cardId, () => outcome.card);

    const verification = await this.enqueueTrailAppend([
      {
        id: `trail-deny-${card.bindingCode}-${now}`,
        timestamp: new Date(now).toISOString(),
        crewId: card.crewId,
        crewName: card.crewName,
        owner: card.ownerEmail,
        tool: 'apply_tenant_description',
        summary: `Step-up denied by owner (${card.bindingCode}); zero writes to ${card.environment}`,
        planSha256: card.planSha256,
        decision: outcome.decision,
        cibaRequestId: card.cibaRequestId,
        readbackSummary: 'Zero writes applied; Gate blocked deploy.',
      },
    ]);

    this.setTelemetry({
      trailVerification: verification,
      trailTampered: this.cleanTrailBackup !== null,
      repairBanner: undefined,
      tracks: this.telemetry.tracks.map((t) =>
        t.id === 'trk-ciba' ? { ...t, pct: 100, tone: 'red', statusLabel: 'Denied' } : t,
      ),
      lastNotice: `Denied ${card.bindingCode} · Gate blocked write to ${card.environment}`,
    });
    return outcome.decision === 'step-up-denied';
  }

  async answerAsk(cardId: string, optionId: string): Promise<boolean> {
    const card = this.store.getState().cards.find((c) => c.id === cardId && c.kind === 'ask');
    if (!card || card.kind !== 'ask') return false;

    const now = this.nowMs();
    const result = answerAskCard(card, optionId, new Date(now).toISOString());
    if (!result.ok) return false;

    this.store.updateDecisionCard(cardId, () => result.card);
    const chosen = card.options.find((o) => o.id === optionId)?.label ?? optionId;
    const verification = await this.enqueueTrailAppend([
      {
        id: `trail-ask-${cardId}-${now}`,
        timestamp: new Date(now).toISOString(),
        crewId: card.crewId,
        crewName: card.crewName,
        owner: this.store.getState().orgConfig.userEmail,
        tool: 'ask_human',
        summary: `Clicked "${chosen}" on card "${card.title}"`,
        decision: 'ask-card',
      },
    ]);
    this.setTelemetry({
      trailVerification: verification,
      trailTampered: this.cleanTrailBackup !== null,
      lastNotice: `Recorded "${chosen}" for ${card.title}`,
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
    const trimmed = rawText.trim();
    if (!trimmed) return;
    const state = this.store.getState();
    const session = getActiveSession(state);
    if (!session) return;

    // Security invariant (SPEC-cockpit-draft2.md §9): typed text can NEVER answer a card.
    const typedCanAnswer = canTypedTextAnswerCard();
    if (typedCanAnswer) return;

    const now = this.nowMs();
    const iso = new Date(now).toISOString();
    this.store.appendMessage(session.id, {
      id: `msg-user-${now}`,
      role: 'user',
      author: state.orgConfig.userDisplayName,
      text: trimmed,
      timestamp: iso,
    });

    // Simulate a responsive Captain reply (and parse any yoji:ask marker when asking for a new plan)
    const lower = trimmed.toLowerCase();
    const wantsPlan = lower.includes('bank') || lower.includes('tenant') || lower.includes('policy') || lower.includes('build');
    const replyRaw = wantsPlan
      ? `Drafted a scoped execution plan for ${session.environment} using ${session.model} (${session.thinkingEffort} effort).\n\n<!-- yoji:ask ${JSON.stringify({
          id: `ask-plan-${now}`,
          title: `Confirm scoped plan for ${session.name}`,
          prompt: `Run "${trimmed.slice(0, 96)}" through the PingOne Gate in ${session.environment}?`,
          options: [
            { id: 'proceed', label: 'Stage plan for step-up' },
            { id: 'revise', label: 'Revise constraints' },
          ],
        })} -->`
      : `Queued under ${session.name} (${session.slackHandle}) with ${session.model} · ${session.harnessMode}. All tenant writes stay behind the PingOne Gate; typed prompts cannot approve cards.`;

    const replyId = `msg-agent-${now + 1}`;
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
      author: session.name,
      text: replyRaw,
      cleanText: parsed.cleanText,
      timestamp: iso,
      parsedAskCardIds: parsed.cards.map((c) => c.id),
    });
    for (const card of parsed.cards) this.store.addDecisionCard(card);

    this.store.updateComposer({ draft: '', liveTranscript: '' });
    const estTokens = Math.max(420, trimmed.length * 14);
    this.setTelemetry({
      elapsedSec: Number((this.telemetry.elapsedSec + 0.6).toFixed(1)),
      throughput: [...this.telemetry.throughput.slice(1), { value: 0.78 }],
      contextSlices: this.telemetry.contextSlices.map((s) =>
        s.id === 'conversation' ? { ...s, tokens: s.tokens + estTokens } : s,
      ),
      compacted: false,
    });
  }

  compactContext(): number {
    let freed = 0;
    const nextSlices = this.telemetry.contextSlices.map((s) => {
      if (!s.reclaimable) return s;
      const keep = Math.round(s.tokens * 0.12);
      freed += s.tokens - keep;
      return { ...s, tokens: keep };
    });
    this.setTelemetry({
      contextSlices: nextSlices,
      compacted: true,
      lastNotice: `Compacted ${(freed / 1000).toFixed(1)}K reclaimable context tokens without dropping active cards.`,
    });
    return freed;
  }

  rescanContext(): void {
    this.setTelemetry({
      contextSlices: defaultContextSlices(),
      compacted: false,
      lastNotice: 'Rescanned session context across CLAUDE.md, MCP schemas, and prompt cache.',
    });
  }

  updateOrgConfig(patch: Partial<AnthropicOrgConfig>): void {
    this.store.updateOrgConfig(patch);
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
    return {
      state,
      telemetry: this.telemetry,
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
