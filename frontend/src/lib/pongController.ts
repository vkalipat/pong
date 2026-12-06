// Reactive client state controller synchronizing with the local pongd daemon over HTTP + SSE.
import { createContext, useContext, useSyncExternalStore } from 'react';
import { DEFAULT_LOCAL_VOICE_MODEL_ID } from './localSttClient';
import { allocateNextHalftoneIndex, getHalftoneByIndex } from './halftoneAllocator';
import { DaemonClient, resolveDaemonBridge, type CreateSessionInput, type DaemonEvent } from './daemonClient';
import type {
  AgentSession,
  ApprovalCard,
  AuditVerification,
  ComposerAttachment,
  ComposerState,
  HalftoneBackground,
  McpServerInfo,
  PongDiscovery,
  PongProfile,
  PongState,
  ProjectInfo,
  ResumableCliSession,
  ThroughputPoint,
} from '../types/pong';

const UI_PREF_KEY = 'pong.ui.v2';

export interface ActiveRunMeta {
  readonly startedAt: number;
  readonly label: string;
}

export interface PongViewModel {
  readonly hydrated: boolean;
  readonly daemonError?: string;
  readonly state: PongState;
  readonly discovery: PongDiscovery;
  readonly auditVerification: AuditVerification;
  readonly activeSessionId: string | null;
  readonly activeSession: AgentSession | undefined;
  readonly activeBackground: HalftoneBackground;
  readonly composer: ComposerState;
  readonly activeRuns: Readonly<Record<string, ActiveRunMeta>>;
  readonly throughput: readonly ThroughputPoint[];
  readonly pendingApprovalsCount: number;
  readonly allMcpServers: readonly McpServerInfo[];
  readonly lastNotice?: string;
}

const EMPTY_STATE: PongState = {
  version: 2,
  profile: {
    userName: 'User',
    userEmail: '',
    onboardingCompleted: false,
    defaultProvider: 'claude',
    defaultModel: 'claude-opus-5-5',
    defaultPermissionMode: 'acceptEdits',
    providerPaths: {},
  },
  projects: [],
  sessions: [],
  approvals: [],
  auditTrail: [],
  customMcpServers: [],
  disabledMcpIds: [],
};

const EMPTY_DISCOVERY: PongDiscovery = {
  providers: [],
  discoveredProjects: [],
  discoveredMcpServers: [],
  resumableSessions: [],
  hasNativePty: false,
  homeDir: '',
};

type TerminalListener = (ev: { type: 'data'; terminalId: string; data: string } | { type: 'exit'; terminalId: string; code: number }) => void;

function readSavedActiveSession(): string | null {
  try {
    const raw = window.localStorage.getItem(UI_PREF_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { activeSessionId?: unknown };
    return typeof parsed.activeSessionId === 'string' ? parsed.activeSessionId : null;
  } catch {
    return null;
  }
}

function saveActiveSession(id: string | null): void {
  try {
    window.localStorage.setItem(UI_PREF_KEY, JSON.stringify({ activeSessionId: id }));
  } catch {
    // Ignore storage errors
  }
}

export class PongController {
  private readonly client: DaemonClient | null;
  private readonly listeners = new Set<() => void>();
  private readonly termListeners = new Set<TerminalListener>();
  private unsubSse: (() => void) | null = null;
  private noticeTimer: ReturnType<typeof setTimeout> | null = null;

  private hydrated = false;
  private daemonError: string | undefined;
  private state: PongState = EMPTY_STATE;
  private discovery: PongDiscovery = EMPTY_DISCOVERY;
  private auditVerification: AuditVerification = { valid: true, checkedCount: 0 };
  private activeSessionId: string | null = typeof window !== 'undefined' ? readSavedActiveSession() : null;
  private activeRuns: Record<string, ActiveRunMeta> = {};
  private throughput: ThroughputPoint[] = Array.from({ length: 32 }, () => ({ value: 0.08 }));
  private lastNotice: string | undefined;
  private composer: ComposerState = {
    draft: '',
    attachments: [],
    voiceStatus: 'idle',
    liveTranscript: '',
    voiceModelId: DEFAULT_LOCAL_VOICE_MODEL_ID,
    voiceModelStatus: 'ready',
    voiceModelProgress: 100,
  };
  private snapshotCache: PongViewModel;

  constructor(client?: DaemonClient | null) {
    if (client !== undefined) {
      this.client = client;
    } else {
      const bridge = resolveDaemonBridge();
      this.client = bridge ? new DaemonClient(bridge) : null;
    }
    this.snapshotCache = this.buildSnapshot();
  }

  getClient(): DaemonClient | null {
    return this.client;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  subscribeTerminal(listener: TerminalListener): () => void {
    this.termListeners.add(listener);
    return () => this.termListeners.delete(listener);
  }

  getSnapshot = (): PongViewModel => this.snapshotCache;

  private emit(): void {
    this.snapshotCache = this.buildSnapshot();
    for (const l of this.listeners) l();
  }

  private buildSnapshot(): PongViewModel {
    const sessions = this.state.sessions;
    const resolvedActiveId =
      this.activeSessionId && sessions.some((s) => s.id === this.activeSessionId)
        ? this.activeSessionId
        : (sessions[0]?.id ?? null);
    const activeSession = resolvedActiveId ? sessions.find((s) => s.id === resolvedActiveId) : undefined;
    const activeBackground = getHalftoneByIndex(activeSession?.backgroundIndex ?? 0);
    const disabledSet = new Set(this.state.disabledMcpIds);
    const allMcpServers: McpServerInfo[] = [
      ...this.discovery.discoveredMcpServers.map((s) => ({ ...s, enabled: !disabledSet.has(s.id) && s.enabled })),
      ...this.state.customMcpServers,
    ];
    const pendingApprovalsCount = this.state.approvals.filter((a) => a.status === 'pending').length;

    return {
      hydrated: this.hydrated,
      daemonError: this.daemonError,
      state: this.state,
      discovery: this.discovery,
      auditVerification: this.auditVerification,
      activeSessionId: resolvedActiveId,
      activeSession,
      activeBackground,
      composer: this.composer,
      activeRuns: this.activeRuns,
      throughput: this.throughput,
      pendingApprovalsCount,
      allMcpServers,
      lastNotice: this.lastNotice,
    };
  }

  private flashNotice(text: string): void {
    this.lastNotice = text;
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => {
      this.lastNotice = undefined;
      this.emit();
    }, 4500);
    this.emit();
  }

  private pushThroughput(value: number, marker?: 'hold' | 'blocked'): void {
    this.throughput = [...this.throughput.slice(-39), { value: Math.max(0.05, Math.min(1, value)), marker }];
  }

  async init(): Promise<void> {
    if (!this.client) {
      this.hydrated = true;
      this.daemonError = 'Local Pong daemon unavailable. Launch via `npm run dev` or Pong.app.';
      this.emit();
      return;
    }
    try {
      await this.syncFromDaemon();
      this.hydrated = true;
      this.daemonError = undefined;
      this.emit();
      this.unsubSse?.();
      this.unsubSse = this.client.subscribe((ev) => this.handleDaemonEvent(ev));
    } catch (err) {
      this.hydrated = true;
      this.daemonError = err instanceof Error ? err.message : 'Failed to connect to local Pong daemon.';
      this.emit();
    }
  }

  dispose(): void {
    this.unsubSse?.();
    this.unsubSse = null;
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
  }

  private async syncFromDaemon(): Promise<void> {
    if (!this.client) return;
    const boot = await this.client.bootstrap();
    this.state = boot.state;
    this.discovery = boot.discovery;
    this.auditVerification = boot.auditVerification;
    const nextRuns: Record<string, ActiveRunMeta> = {};
    for (const id of boot.runningSessionIds) {
      nextRuns[id] = this.activeRuns[id] ?? { startedAt: Date.now(), label: 'Working…' };
    }
    this.activeRuns = nextRuns;
    if (this.activeSessionId && !this.state.sessions.some((s) => s.id === this.activeSessionId)) {
      this.activeSessionId = this.state.sessions[0]?.id ?? null;
    } else if (!this.activeSessionId && this.state.sessions[0]) {
      this.activeSessionId = this.state.sessions[0].id;
    }
    this.emit();
  }

  private handleDaemonEvent(ev: DaemonEvent): void {
    if (ev.type === 'terminal_data') {
      for (const l of this.termListeners) l({ type: 'data', terminalId: ev.terminalId, data: ev.data });
      return;
    }
    if (ev.type === 'terminal_exit') {
      for (const l of this.termListeners) l({ type: 'exit', terminalId: ev.terminalId, code: ev.code });
      return;
    }
    if (ev.type === 'state_sync') {
      void this.syncFromDaemon();
      return;
    }

    if (ev.type === 'delta') {
      this.state = {
        ...this.state,
        sessions: this.state.sessions.map((s) => {
          if (s.id !== ev.sessionId) return s;
          const msgs = [...s.messages];
          const last = msgs[msgs.length - 1];
          if (last && last.role === 'assistant' && last.streaming) {
            msgs[msgs.length - 1] = { ...last, text: last.text + ev.text };
          } else {
            msgs.push({
              id: `msg-stream-${Date.now().toString(36)}`,
              role: 'assistant',
              author: s.provider === 'codex' ? 'Codex' : s.provider === 'agy' ? 'Antigravity' : 'Claude',
              text: ev.text,
              streaming: true,
              timestamp: new Date().toISOString(),
            });
          }
          return { ...s, messages: msgs, updatedAt: new Date().toISOString() };
        }),
      };
      this.activeRuns = {
        ...this.activeRuns,
        [ev.sessionId]: { startedAt: this.activeRuns[ev.sessionId]?.startedAt ?? Date.now(), label: 'Streaming…' },
      };
      this.emit();
      return;
    }

    if (ev.type === 'reasoning') {
      this.activeRuns = {
        ...this.activeRuns,
        [ev.sessionId]: { startedAt: this.activeRuns[ev.sessionId]?.startedAt ?? Date.now(), label: 'Reasoning…' },
      };
      this.emit();
      return;
    }

    if (ev.type === 'tool_start') {
      this.pushThroughput(0.72);
      this.activeRuns = {
        ...this.activeRuns,
        [ev.sessionId]: {
          startedAt: this.activeRuns[ev.sessionId]?.startedAt ?? Date.now(),
          label: `Running ${ev.toolName}…`,
        },
      };
      this.state = {
        ...this.state,
        sessions: this.state.sessions.map((s) =>
          s.id === ev.sessionId
            ? {
                ...s,
                toolEvents: [
                  ...s.toolEvents.slice(-39),
                  { id: ev.toolId, toolName: ev.toolName, summary: ev.summary, status: 'running', startedAt: new Date().toISOString() },
                ],
              }
            : s,
        ),
      };
      this.emit();
      return;
    }

    if (ev.type === 'tool_end') {
      this.pushThroughput(ev.ok ? 0.54 : 0.88, ev.ok ? undefined : 'blocked');
      this.state = {
        ...this.state,
        sessions: this.state.sessions.map((s) =>
          s.id === ev.sessionId
            ? {
                ...s,
                toolEvents: s.toolEvents.map((t) =>
                  t.id === ev.toolId ? { ...t, status: ev.ok ? 'done' : 'error', durationMs: ev.durationMs } : t,
                ),
              }
            : s,
        ),
      };
      this.emit();
      return;
    }

    if (ev.type === 'approval_request') {
      this.pushThroughput(0.92, 'hold');
      this.activeRuns = {
        ...this.activeRuns,
        [ev.sessionId]: { startedAt: this.activeRuns[ev.sessionId]?.startedAt ?? Date.now(), label: 'Waiting for approval…' },
      };
      this.state = {
        ...this.state,
        approvals: [ev.approval, ...this.state.approvals.filter((a) => a.id !== ev.approval.id)],
        sessions: this.state.sessions.map((s) => (s.id === ev.sessionId ? { ...s, status: 'needs-approval' } : s)),
      };
      this.emit();
      return;
    }

    if (ev.type === 'usage') {
      this.state = {
        ...this.state,
        sessions: this.state.sessions.map((s) => {
          if (s.id !== ev.sessionId) return s;
          const prev = s.tokenUsage;
          return {
            ...s,
            tokenUsage: {
              input: Math.max(prev.input, ev.usage.inputTokens ?? 0),
              cached: Math.max(prev.cached, ev.usage.cachedInputTokens ?? 0),
              output: prev.output + (ev.usage.outputTokens ?? 0),
              reasoning: prev.reasoning + (ev.usage.reasoningTokens ?? 0),
              contextMax: ev.usage.contextWindow ?? prev.contextMax,
            },
            ...(typeof ev.usage.costUsd === 'number' ? { costUsd: ev.usage.costUsd } : {}),
          };
        }),
      };
      this.emit();
      return;
    }

    if (ev.type === 'turn_done' || ev.type === 'error') {
      const nextRuns = { ...this.activeRuns };
      delete nextRuns[ev.sessionId];
      this.activeRuns = nextRuns;
      this.pushThroughput(0.16);
      void this.syncFromDaemon();
    }
  }

  // ---- UI selection & composer ----

  selectSession(sessionId: string): void {
    this.activeSessionId = sessionId;
    saveActiveSession(sessionId);
    this.emit();
  }

  updateComposer(patch: Partial<ComposerState>): void {
    this.composer = { ...this.composer, ...patch };
    this.emit();
  }

  addAttachment(att: ComposerAttachment): void {
    if (this.composer.attachments.some((a) => a.id === att.id)) return;
    this.composer = { ...this.composer, attachments: [...this.composer.attachments, att] };
    this.emit();
  }

  removeAttachment(id: string): void {
    this.composer = { ...this.composer, attachments: this.composer.attachments.filter((a) => a.id !== id) };
    this.emit();
  }

  // ---- Daemon-backed real operations ----

  async createSession(input: CreateSessionInput): Promise<AgentSession | null> {
    if (!this.client) return null;
    const usedIndices = this.state.sessions.map((s) => s.backgroundIndex);
    const backgroundIndex = input.backgroundIndex ?? allocateNextHalftoneIndex(usedIndices);
    const res = await this.client.createSession({ ...input, backgroundIndex });
    this.activeSessionId = res.session.id;
    saveActiveSession(res.session.id);
    await this.syncFromDaemon();
    return res.session;
  }

  async importCliSession(cli: ResumableCliSession): Promise<AgentSession | null> {
    return this.createSession({
      cwd: cli.cwd,
      name: cli.title,
      displayTitle: cli.title,
      provider: cli.provider,
      cliSessionId: cli.cliSessionId,
      initialPreview: cli.preview,
    });
  }

  async updateSession(
    sessionId: string,
    patch: Partial<Pick<AgentSession, 'displayTitle' | 'name' | 'model' | 'thinkingEffort' | 'permissionMode' | 'backgroundIndex'>>,
  ): Promise<void> {
    if (!this.client) return;
    // Optimistic local update for crisp slider/picker response
    this.state = {
      ...this.state,
      sessions: this.state.sessions.map((s) => (s.id === sessionId ? { ...s, ...patch } : s)),
    };
    this.emit();
    await this.client.updateSession(sessionId, patch);
  }

  async deleteSession(sessionId: string): Promise<void> {
    if (!this.client) return;
    await this.client.deleteSession(sessionId);
    if (this.activeSessionId === sessionId) {
      this.activeSessionId = this.state.sessions.find((s) => s.id !== sessionId)?.id ?? null;
      saveActiveSession(this.activeSessionId);
    }
    await this.syncFromDaemon();
  }

  async sendPrompt(text: string, targetSessionId?: string): Promise<void> {
    if (!this.client) return;
    const sessionId = targetSessionId ?? this.snapshotCache.activeSessionId;
    if (!sessionId) return;
    const clean = text.trim();
    if (!clean) return;
    if (!targetSessionId) {
      this.composer = { ...this.composer, draft: '' };
    }
    this.activeRuns = { ...this.activeRuns, [sessionId]: { startedAt: Date.now(), label: 'Starting…' } };
    this.emit();
    try {
      await this.client.sendPrompt(sessionId, clean);
    } catch (err) {
      const nextRuns = { ...this.activeRuns };
      delete nextRuns[sessionId];
      this.activeRuns = nextRuns;
      this.flashNotice(err instanceof Error ? err.message : 'Failed to send prompt.');
    }
  }

  async cancelSession(sessionId?: string): Promise<void> {
    if (!this.client) return;
    const target = sessionId ?? this.snapshotCache.activeSessionId;
    if (!target) return;
    await this.client.cancelSession(target);
    const nextRuns = { ...this.activeRuns };
    delete nextRuns[target];
    this.activeRuns = nextRuns;
    this.flashNotice('Stopped current run.');
  }

  async compactSession(sessionId?: string): Promise<void> {
    if (!this.client) return;
    const target = sessionId ?? this.snapshotCache.activeSessionId;
    if (!target) return;
    try {
      this.activeRuns = { ...this.activeRuns, [target]: { startedAt: Date.now(), label: 'Compacting context…' } };
      this.emit();
      await this.client.compactSession(target);
      this.flashNotice('Context compaction started.');
    } catch (err) {
      this.flashNotice(err instanceof Error ? err.message : 'Compact failed.');
    }
  }

  async respondApproval(approvalId: string, decision: 'allow' | 'allow-session' | 'deny', note?: string): Promise<ApprovalCard | null> {
    if (!this.client) return null;
    const res = await this.client.respondApproval(approvalId, decision, note);
    await this.syncFromDaemon();
    return res.approval;
  }

  async updateProfile(patch: Partial<PongProfile>): Promise<void> {
    if (!this.client) return;
    const res = await this.client.updateProfile(patch);
    this.state = { ...this.state, profile: res.profile };
    this.discovery = res.discovery;
    this.emit();
  }

  async rescanDiscovery(): Promise<void> {
    if (!this.client) return;
    const res = await this.client.discover();
    this.discovery = res.discovery;
    this.emit();
  }

  async addProject(projectPath: string, name?: string): Promise<ProjectInfo | null> {
    if (!this.client) return null;
    const res = await this.client.addProject(projectPath, name);
    await this.syncFromDaemon();
    return res.project;
  }

  async pickProjectFolder(): Promise<ProjectInfo | null> {
    if (!this.client) return null;
    const res = await this.client.pickProjectFolder();
    if (res.project) await this.syncFromDaemon();
    return res.project ?? null;
  }

  async removeProject(projectId: string): Promise<void> {
    if (!this.client) return;
    await this.client.removeProject(projectId);
    await this.syncFromDaemon();
  }

  async addMcp(input: { name: string; transport: 'stdio' | 'http'; endpointOrCommand: string }): Promise<McpServerInfo | null> {
    if (!this.client) return null;
    const res = await this.client.addMcp(input);
    await this.syncFromDaemon();
    return res.server;
  }

  async toggleMcp(id: string, enabled: boolean): Promise<void> {
    if (!this.client) return;
    await this.client.toggleMcp(id, enabled);
    await this.syncFromDaemon();
  }

  async removeMcp(id: string): Promise<void> {
    if (!this.client) return;
    await this.client.removeMcp(id);
    await this.syncFromDaemon();
  }

  async testMcp(server: Pick<McpServerInfo, 'transport' | 'endpointOrCommand'>) {
    if (!this.client) return { status: 'err' as const, label: 'Offline', detail: 'Daemon not connected.' };
    return this.client.testMcp(server);
  }

  async verifyAudit(): Promise<AuditVerification> {
    if (!this.client) return { valid: true, checkedCount: 0 };
    const res = await this.client.verifyAudit();
    this.auditVerification = res;
    this.emit();
    return res;
  }
}

export const PongContext = createContext<PongController | null>(null);

export function usePong(): { controller: PongController; vm: PongViewModel } {
  const controller = useContext(PongContext);
  if (!controller) throw new Error('usePong must be used within PongContext.Provider');
  const vm = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  return { controller, vm };
}
