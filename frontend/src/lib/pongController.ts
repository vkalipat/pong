// Reactive client state controller synchronizing with the local pongd daemon over HTTP + SSE.
import { createContext, useContext, useSyncExternalStore } from 'react';
import { DEFAULT_LOCAL_VOICE_MODEL_ID, LOCAL_VOICE_MODELS } from './localSttClient';
import { allocateNextHalftoneIndex, getHalftoneByIndex } from './halftoneAllocator';
import { DaemonClient, resolveDaemonBridge, type CreateSessionInput, type DaemonEvent } from './daemonClient';
import type {
  AgentSession,
  ApprovalCard,
  AuditVerification,
  ComposerAttachment,
  ComposerState,
  DeviceFoldRequest,
  DeviceFoldResult,
  DeviceScanPayload,
  HalftoneBackground,
  LocalVoiceModelId,
  McpServerInfo,
  PongAnalyticsPayload,
  PongDiscovery,
  PongProfile,
  PongState,
  ProjectInfo,
  ResumableCliSession,
  ThroughputPoint,
} from '../types/pong';

const UI_PREF_KEY = 'pong.ui.v3';
const LEGACY_UI_PREF_KEY = 'pong.ui.v2';
const LEGACY_DEFAULT_VOICE_MODEL_ID: LocalVoiceModelId = 'Workmind/moonshine-streaming-small-ONNX';
const DEFAULT_THROUGHPUT: readonly ThroughputPoint[] = Array.from({ length: 32 }, () => ({ value: 0.08 }));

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
  readonly diffEpochBySession: Readonly<Record<string, number>>;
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

interface UiPrefs {
  activeSessionId: string | null;
  voiceModelId: LocalVoiceModelId;
}

export function readUiPrefsFromStorage(storage: Pick<Storage, 'getItem'> | null | undefined): UiPrefs {
  if (!storage) return { activeSessionId: null, voiceModelId: DEFAULT_LOCAL_VOICE_MODEL_ID };
  try {
    const raw = storage.getItem(UI_PREF_KEY);
    if (!raw) {
      // Preserve activeSessionId and any explicit non-default voice choice from v2 while
      // upgrading the legacy Moonshine v2 Small default to Cohere Transcribe 2.0 Nano.
      const legacyRaw = storage.getItem(LEGACY_UI_PREF_KEY);
      if (legacyRaw) {
        const legacy = JSON.parse(legacyRaw) as { activeSessionId?: unknown; voiceModelId?: unknown };
        const activeSessionId = typeof legacy.activeSessionId === 'string' ? legacy.activeSessionId : null;
        const legacyVoice = LOCAL_VOICE_MODELS.some((m) => m.id === legacy.voiceModelId)
          ? (legacy.voiceModelId as LocalVoiceModelId)
          : null;
        const voiceModelId =
          legacyVoice && legacyVoice !== LEGACY_DEFAULT_VOICE_MODEL_ID
            ? legacyVoice
            : DEFAULT_LOCAL_VOICE_MODEL_ID;
        return { activeSessionId, voiceModelId };
      }
      return { activeSessionId: null, voiceModelId: DEFAULT_LOCAL_VOICE_MODEL_ID };
    }
    const parsed = JSON.parse(raw) as { activeSessionId?: unknown; voiceModelId?: unknown };
    const activeSessionId = typeof parsed.activeSessionId === 'string' ? parsed.activeSessionId : null;
    const validVoice = LOCAL_VOICE_MODELS.some((m) => m.id === parsed.voiceModelId)
      ? (parsed.voiceModelId as LocalVoiceModelId)
      : DEFAULT_LOCAL_VOICE_MODEL_ID;
    return { activeSessionId, voiceModelId: validVoice };
  } catch {
    return { activeSessionId: null, voiceModelId: DEFAULT_LOCAL_VOICE_MODEL_ID };
  }
}

function readUiPrefs(): UiPrefs {
  return readUiPrefsFromStorage(typeof window !== 'undefined' ? window.localStorage : null);
}

function saveUiPrefs(patch: Partial<UiPrefs>): void {
  try {
    const curr = readUiPrefs();
    window.localStorage.setItem(UI_PREF_KEY, JSON.stringify({ ...curr, ...patch }));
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
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  // Monotonic sync ordering & coalescing guards
  private syncSeq = 0;
  private lastAppliedSeq = 0;
  private syncInFlight: Promise<void> | null = null;
  private syncPendingAgain = false;

  private hydrated = false;
  private daemonError: string | undefined;
  private state: PongState = EMPTY_STATE;
  private discovery: PongDiscovery = EMPTY_DISCOVERY;
  private auditVerification: AuditVerification = { valid: true, checkedCount: 0, verified: false };
  private activeSessionId: string | null;
  private activeRuns: Record<string, ActiveRunMeta> = {};
  private throughputBySession: Record<string, readonly ThroughputPoint[]> = {};
  private diffEpochBySession: Record<string, number> = {};
  private lastNotice: string | undefined;

  // Per-session draft & attachment isolation
  private draftsBySession: Record<string, string> = {};
  private attachmentsBySession: Record<string, readonly ComposerAttachment[]> = {};
  private composerBase: Omit<ComposerState, 'draft' | 'attachments'>;
  private snapshotCache: PongViewModel;

  constructor(client?: DaemonClient | null) {
    const prefs = typeof window !== 'undefined' ? readUiPrefs() : { activeSessionId: null, voiceModelId: DEFAULT_LOCAL_VOICE_MODEL_ID };
    this.activeSessionId = prefs.activeSessionId;
    this.composerBase = {
      voiceStatus: 'idle',
      liveTranscript: '',
      voiceModelId: prefs.voiceModelId,
      voiceModelStatus: 'not-installed',
      voiceModelProgress: 0,
    };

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

  private resolveActiveId(): string | null {
    const sessions = this.state.sessions;
    return this.activeSessionId && sessions.some((s) => s.id === this.activeSessionId)
      ? this.activeSessionId
      : (sessions[0]?.id ?? null);
  }

  private buildSnapshot(): PongViewModel {
    const resolvedActiveId = this.resolveActiveId();
    const activeSession = resolvedActiveId ? this.state.sessions.find((s) => s.id === resolvedActiveId) : undefined;
    const activeBackground = getHalftoneByIndex(activeSession?.backgroundIndex ?? 1);
    const disabledSet = new Set(this.state.disabledMcpIds);
    const allMcpServers: McpServerInfo[] = [
      ...this.discovery.discoveredMcpServers.map((s) => ({ ...s, enabled: !disabledSet.has(s.id) && s.enabled })),
      ...this.state.customMcpServers,
    ];
    const pendingApprovalsCount = this.state.approvals.filter((a) => a.status === 'pending').length;
    const key = resolvedActiveId ?? '__none__';
    const composer: ComposerState = {
      ...this.composerBase,
      draft: this.draftsBySession[key] ?? '',
      attachments: this.attachmentsBySession[key] ?? [],
    };
    const throughput = (resolvedActiveId && this.throughputBySession[resolvedActiveId]) || DEFAULT_THROUGHPUT;

    return {
      hydrated: this.hydrated,
      daemonError: this.daemonError,
      state: this.state,
      discovery: this.discovery,
      auditVerification: this.auditVerification,
      activeSessionId: resolvedActiveId,
      activeSession,
      activeBackground,
      composer,
      activeRuns: this.activeRuns,
      throughput,
      diffEpochBySession: this.diffEpochBySession,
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

  private pushThroughput(sessionId: string, value: number, marker?: 'hold' | 'blocked'): void {
    const prev = this.throughputBySession[sessionId] ?? DEFAULT_THROUGHPUT;
    this.throughputBySession = {
      ...this.throughputBySession,
      [sessionId]: [...prev.slice(-39), { value: Math.max(0.05, Math.min(1, value)), marker }],
    };
  }

  private bumpDiffEpoch(sessionId: string): void {
    this.diffEpochBySession = {
      ...this.diffEpochBySession,
      [sessionId]: (this.diffEpochBySession[sessionId] ?? 0) + 1,
    };
  }

  async init(): Promise<void> {
    if (!this.client) {
      this.hydrated = true;
      this.daemonError = 'Local Pong daemon unavailable. Launch via `npm run dev` or Pong.app.';
      this.emit();
      return;
    }

    const connectSse = () => {
      if (this.disposed || !this.client) return;
      this.unsubSse?.();
      this.unsubSse = this.client.subscribe((ev) => this.handleDaemonEvent(ev), {
        onOpen: (isReconnect) => {
          if (this.disposed) return;
          if (this.daemonError) {
            this.daemonError = undefined;
            this.emit();
          }
          // Always resync on reconnect (and on initial open to close bootstrap-to-SSE window)
          if (isReconnect || this.hydrated) {
            void this.syncFromDaemon().catch(() => {});
          }
        },
        onError: (closed) => {
          if (this.disposed) return;
          if (closed) {
            this.daemonError = 'Lost connection to local Pong daemon. Retrying…';
            this.emit();
            this.scheduleReconnect();
          }
        },
      });
    };

    try {
      connectSse();
      await this.syncFromDaemon();
      if (this.disposed) {
        this.unsubSse?.();
        this.unsubSse = null;
        return;
      }
      this.hydrated = true;
      this.daemonError = undefined;
      this.emit();
    } catch (err) {
      if (this.disposed) return;
      this.hydrated = true;
      this.daemonError = err instanceof Error ? err.message : 'Failed to connect to local Pong daemon.';
      this.emit();
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.disposed) return;
      void this.init();
    }, 3000);
  }

  dispose(): void {
    this.disposed = true;
    this.unsubSse?.();
    this.unsubSse = null;
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
  }

  private syncFromDaemon(): Promise<void> {
    if (!this.client || this.disposed) return Promise.resolve();
    if (this.syncInFlight) {
      this.syncPendingAgain = true;
      return this.syncInFlight;
    }

    const runOne = async (): Promise<void> => {
      if (!this.client || this.disposed) return;
      const mySeq = ++this.syncSeq;
      const boot = await this.client.bootstrap();
      if (this.disposed || mySeq < this.lastAppliedSeq) return;
      this.lastAppliedSeq = mySeq;

      this.state = boot.state;
      this.discovery = boot.discovery;
      this.auditVerification = { ...boot.auditVerification, verified: true };
      if (boot.corruptBackupPath) {
        this.flashNotice(`Recovered from corrupt state file (backup saved to ${boot.corruptBackupPath}).`);
      }

      const nextRuns: Record<string, ActiveRunMeta> = {};
      for (const id of boot.runningSessionIds) {
        nextRuns[id] = this.activeRuns[id] ?? { startedAt: Date.now(), label: 'Working…' };
      }
      // Preserve in-flight "Starting…" indicator only for a brief window while prompt POST is in flight
      for (const [id, meta] of Object.entries(this.activeRuns)) {
        if (!nextRuns[id] && meta.label === 'Starting…' && Date.now() - meta.startedAt < 4000) {
          nextRuns[id] = meta;
        }
      }
      this.activeRuns = nextRuns;

      if (this.activeSessionId && !this.state.sessions.some((s) => s.id === this.activeSessionId)) {
        this.activeSessionId = this.state.sessions[0]?.id ?? null;
      } else if (!this.activeSessionId && this.state.sessions[0]) {
        this.activeSessionId = this.state.sessions[0].id;
      }
      this.emit();
    };

    this.syncInFlight = runOne()
      .catch((err) => {
        if (!this.disposed) {
          this.daemonError = err instanceof Error ? err.message : 'Failed to sync with local daemon.';
          this.emit();
        }
      })
      .finally(() => {
        this.syncInFlight = null;
        if (this.syncPendingAgain && !this.disposed) {
          this.syncPendingAgain = false;
          void this.syncFromDaemon();
        }
      });

    return this.syncInFlight;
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
      this.pushThroughput(ev.sessionId, 0.72);
      this.activeRuns = {
        ...this.activeRuns,
        [ev.sessionId]: {
          startedAt: this.activeRuns[ev.sessionId]?.startedAt ?? Date.now(),
          label: `Running ${ev.toolName}…`,
        },
      };
      this.state = {
        ...this.state,
        sessions: this.state.sessions.map((s) => {
          if (s.id !== ev.sessionId) return s;
          const existingIdx = s.toolEvents.findIndex((t) => t.id === ev.toolId);
          if (existingIdx !== -1) {
            const nextEvents = [...s.toolEvents];
            nextEvents[existingIdx] = {
              ...nextEvents[existingIdx]!,
              toolName: ev.toolName || nextEvents[existingIdx]!.toolName,
              summary: ev.summary || nextEvents[existingIdx]!.summary,
            };
            return { ...s, toolEvents: nextEvents };
          }
          return {
            ...s,
            toolEvents: [
              ...s.toolEvents.slice(-39),
              { id: ev.toolId, toolName: ev.toolName, summary: ev.summary, status: 'running', startedAt: new Date().toISOString() },
            ],
          };
        }),
      };
      this.emit();
      return;
    }

    if (ev.type === 'tool_end') {
      this.pushThroughput(ev.sessionId, ev.ok ? 0.54 : 0.88, ev.ok ? undefined : 'blocked');
      this.bumpDiffEpoch(ev.sessionId);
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
      this.pushThroughput(ev.sessionId, 0.92, 'hold');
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

    if (ev.type === 'approval_resolved') {
      void this.syncFromDaemon();
      return;
    }

    if (ev.type === 'usage') {
      this.state = {
        ...this.state,
        sessions: this.state.sessions.map((s) => {
          if (s.id !== ev.sessionId) return s;
          const prev = s.tokenUsage;
          const u = ev.usage;
          const nextInput = u.inputTokens !== undefined ? Math.max(0, u.inputTokens) : prev.input;
          const nextCached = u.cachedInputTokens !== undefined ? Math.max(0, u.cachedInputTokens) : prev.cached;
          let nextOutput = prev.output;
          let nextReasoning = prev.reasoning;
          if (u.isTotalSnapshot) {
            nextOutput = Math.max(0, u.outputTokens ?? 0);
            nextReasoning = Math.max(0, u.reasoningTokens ?? 0);
          } else if (!u.contextOnly) {
            nextOutput += Math.max(0, u.outputTokens ?? 0);
            nextReasoning += Math.max(0, u.reasoningTokens ?? 0);
          }
          return {
            ...s,
            tokenUsage: {
              input: u.compacted ? Math.min(nextInput, Math.round(prev.input * 0.45)) : nextInput,
              cached: u.compacted ? Math.min(nextCached, Math.round(prev.cached * 0.45)) : nextCached,
              output: nextOutput,
              reasoning: nextReasoning,
              contextMax: u.contextWindow ?? prev.contextMax,
            },
            ...(typeof u.costUsd === 'number' ? { costUsd: u.costUsd } : {}),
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
      this.pushThroughput(ev.sessionId, 0.16);
      this.bumpDiffEpoch(ev.sessionId);
      void this.syncFromDaemon();
    }
  }

  // ---- UI selection & per-session composer ----

  selectSession(sessionId: string): void {
    this.activeSessionId = sessionId;
    saveUiPrefs({ activeSessionId: sessionId });
    this.emit();
  }

  updateComposer(patch: Partial<ComposerState>): void {
    const key = this.resolveActiveId() ?? '__none__';
    if (patch.draft !== undefined) {
      this.draftsBySession = { ...this.draftsBySession, [key]: patch.draft };
    }
    if (patch.attachments !== undefined) {
      this.attachmentsBySession = { ...this.attachmentsBySession, [key]: patch.attachments };
    }
    const { draft: _d, attachments: _a, ...rest } = patch;
    if (Object.keys(rest).length > 0) {
      this.composerBase = { ...this.composerBase, ...rest };
      if (rest.voiceModelId) {
        saveUiPrefs({ voiceModelId: rest.voiceModelId });
      }
    }
    this.emit();
  }

  addAttachment(att: ComposerAttachment): void {
    const key = this.resolveActiveId() ?? '__none__';
    const current = this.attachmentsBySession[key] ?? [];
    if (current.some((a) => a.id === att.id)) return;
    this.attachmentsBySession = { ...this.attachmentsBySession, [key]: [...current, att] };
    this.emit();
  }

  removeAttachment(id: string): void {
    const key = this.resolveActiveId() ?? '__none__';
    const current = this.attachmentsBySession[key] ?? [];
    this.attachmentsBySession = { ...this.attachmentsBySession, [key]: current.filter((a) => a.id !== id) };
    this.emit();
  }

  // ---- Daemon-backed real operations ----

  async createSession(input: CreateSessionInput): Promise<AgentSession | null> {
    if (!this.client) return null;
    const usedIndices = this.state.sessions.map((s) => s.backgroundIndex);
    const backgroundIndex = input.backgroundIndex ?? allocateNextHalftoneIndex(usedIndices);
    const res = await this.client.createSession({ ...input, backgroundIndex });
    this.activeSessionId = res.session.id;
    saveUiPrefs({ activeSessionId: res.session.id });
    if (res.existing) {
      this.flashNotice('Switched to already open session for this CLI thread.');
    }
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

  async loadResumableCliSessions(): Promise<readonly ResumableCliSession[]> {
    if (!this.client) return [];
    const res = await this.client.listCliSessions();
    this.discovery = { ...this.discovery, resumableSessions: res.sessions };
    this.emit();
    return res.sessions;
  }

  async updateSession(
    sessionId: string,
    patch: Partial<Pick<AgentSession, 'displayTitle' | 'name' | 'model' | 'thinkingEffort' | 'permissionMode' | 'backgroundIndex'>>,
  ): Promise<void> {
    if (!this.client) return;
    const prevSession = this.state.sessions.find((s) => s.id === sessionId);
    this.state = {
      ...this.state,
      sessions: this.state.sessions.map((s) => (s.id === sessionId ? { ...s, ...patch } : s)),
    };
    this.emit();
    try {
      await this.client.updateSession(sessionId, patch);
    } catch (err) {
      if (prevSession) {
        this.state = {
          ...this.state,
          sessions: this.state.sessions.map((s) => (s.id === sessionId ? prevSession : s)),
        };
      }
      this.flashNotice(err instanceof Error ? err.message : 'Failed to update session settings.');
      throw err;
    }
  }

  async deleteSession(sessionId: string, opts?: { force?: boolean }): Promise<void> {
    if (!this.client) return;
    await this.client.deleteSession(sessionId, opts);
    delete this.draftsBySession[sessionId];
    delete this.attachmentsBySession[sessionId];
    delete this.throughputBySession[sessionId];
    if (this.activeSessionId === sessionId) {
      this.activeSessionId = this.state.sessions.find((s) => s.id !== sessionId)?.id ?? null;
      saveUiPrefs({ activeSessionId: this.activeSessionId });
    }
    await this.syncFromDaemon();
  }

  async sendPrompt(text: string, targetSessionId?: string): Promise<boolean> {
    if (!this.client) return false;
    const sessionId = targetSessionId ?? this.snapshotCache.activeSessionId;
    if (!sessionId) return false;
    const clean = text.trim();
    if (!clean) return false;

    const prevDraft = !targetSessionId ? (this.draftsBySession[sessionId] ?? '') : '';
    const prevAttachments = !targetSessionId ? (this.attachmentsBySession[sessionId] ?? []) : [];

    if (!targetSessionId) {
      this.draftsBySession = { ...this.draftsBySession, [sessionId]: '' };
      this.attachmentsBySession = { ...this.attachmentsBySession, [sessionId]: [] };
    }
    this.activeRuns = { ...this.activeRuns, [sessionId]: { startedAt: Date.now(), label: 'Starting…' } };
    this.emit();
    try {
      await this.client.sendPrompt(sessionId, clean);
      return true;
    } catch (err) {
      const nextRuns = { ...this.activeRuns };
      delete nextRuns[sessionId];
      this.activeRuns = nextRuns;
      if (!targetSessionId) {
        this.draftsBySession = { ...this.draftsBySession, [sessionId]: prevDraft };
        this.attachmentsBySession = { ...this.attachmentsBySession, [sessionId]: prevAttachments };
      }
      this.flashNotice(err instanceof Error ? err.message : 'Failed to send prompt.');
      return false;
    }
  }

  async cancelSession(sessionId?: string): Promise<void> {
    if (!this.client) return;
    const target = sessionId ?? this.snapshotCache.activeSessionId;
    if (!target) return;
    try {
      const res = await this.client.cancelSession(target);
      if (res.cancelled) {
        const nextRuns = { ...this.activeRuns };
        delete nextRuns[target];
        this.activeRuns = nextRuns;
        this.flashNotice('Stopped current run.');
      } else {
        this.flashNotice('No active CLI process to stop.');
        void this.syncFromDaemon();
      }
    } catch (err) {
      this.flashNotice(err instanceof Error ? err.message : 'Failed to stop current run.');
    }
  }

  async compactSession(sessionId?: string): Promise<void> {
    if (!this.client) return;
    const target = sessionId ?? this.snapshotCache.activeSessionId;
    if (!target) return;
    this.activeRuns = { ...this.activeRuns, [target]: { startedAt: Date.now(), label: 'Compacting context…' } };
    this.emit();
    try {
      await this.client.compactSession(target);
      this.flashNotice('Context compaction started.');
    } catch (err) {
      const nextRuns = { ...this.activeRuns };
      delete nextRuns[target];
      this.activeRuns = nextRuns;
      this.flashNotice(err instanceof Error ? err.message : 'Compact failed.');
    }
  }

  async respondApproval(approvalId: string, decision: 'allow' | 'allow-session' | 'deny', note?: string): Promise<ApprovalCard | null> {
    if (!this.client) return null;
    try {
      const res = await this.client.respondApproval(approvalId, decision, note);
      await this.syncFromDaemon();
      return res.approval;
    } catch (err) {
      this.flashNotice(err instanceof Error ? err.message : 'Approval response failed.');
      await this.syncFromDaemon();
      return null;
    }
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

  async getAnalytics(refresh = false): Promise<PongAnalyticsPayload | null> {
    if (!this.client) return null;
    return this.client.getAnalytics(refresh);
  }

  async scanDevice(): Promise<DeviceScanPayload | null> {
    if (!this.client) return null;
    return this.client.scanDevice();
  }

  async foldDevice(input: DeviceFoldRequest): Promise<DeviceFoldResult | null> {
    if (!this.client) return null;
    const res = await this.client.foldDevice(input);
    if (res.firstSessionId && !this.activeSessionId) {
      this.activeSessionId = res.firstSessionId;
      saveUiPrefs({ activeSessionId: res.firstSessionId });
    }
    await this.syncFromDaemon();
    if (res.foldedRepos > 0 || res.foldedSessions > 0) {
      this.flashNotice(`Folded ${res.foldedRepos} repos and ${res.foldedSessions} sessions into Pong.`);
    }
    return res;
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
    if (!this.client) return { valid: false, checkedCount: 0, verified: false, reason: 'Daemon offline' };
    const res = await this.client.verifyAudit();
    if (Array.isArray(res.auditTrail)) {
      this.state = { ...this.state, auditTrail: res.auditTrail };
    }
    this.auditVerification = {
      valid: res.valid,
      checkedCount: res.checkedCount,
      brokenAtSeq: res.brokenAtSeq,
      reason: res.reason,
      verified: true,
    };
    this.emit();
    return this.auditVerification;
  }
}

export const PongContext = createContext<PongController | null>(null);

export function usePong(): { controller: PongController; vm: PongViewModel } {
  const controller = useContext(PongContext);
  if (!controller) throw new Error('usePong must be used within PongContext.Provider');
  const vm = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  return { controller, vm };
}
