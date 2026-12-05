// Dependency-free reactive store for the cockpit. `subscribe` and `getState` plug straight into
// React 19's `useSyncExternalStore`; an optional Storage adapter persists background assignments.
import {
  assignBackgroundForSession,
  deserializeAssignments,
  getHalftoneByIndex,
} from '../lib/halftoneAllocator';
import { DEFAULT_LOCAL_VOICE_MODEL_ID } from '../lib/localSttClient';
import { generateUniqueSlackHandle } from '../lib/slackIntegration';
import type {
  AgentHarnessMode,
  AgentSession,
  AnthropicOrgConfig,
  ClaudeModelId,
  CockpitView,
  ComposerAttachment,
  ComposerState,
  CrewTemplateId,
  DecisionCard,
  HalftoneBackground,
  SessionMessage,
  SlackAgentBinding,
  SlackMentionEvent,
  SlackWorkspaceConfig,
  ThinkingEffort,
  TrailEntry,
} from '../types/cockpit';

export interface CockpitState {
  readonly activeView: CockpitView;
  readonly sessions: readonly AgentSession[];
  readonly activeSessionId: string;
  readonly cards: readonly DecisionCard[];
  readonly trail: readonly TrailEntry[];
  readonly orgConfig: AnthropicOrgConfig;
  readonly slackWorkspace: SlackWorkspaceConfig;
  readonly slackBindings: readonly SlackAgentBinding[];
  readonly slackMentions: readonly SlackMentionEvent[];
  readonly composer: ComposerState;
  /** Session id -> halftone index. Persisted, so indices stay "used" across reloads. */
  readonly backgroundAssignments: Readonly<Record<string, number>>;
}

export interface CreateAgentSessionInput {
  readonly name: string;
  readonly displayTitle?: string;
  readonly id?: string;
  readonly role?: AgentSession['role'];
  readonly status?: AgentSession['status'];
  readonly crewTemplate?: CrewTemplateId;
  readonly crewId?: string;
  readonly crewName?: string;
  readonly environment?: string;
  readonly model?: ClaudeModelId;
  readonly thinkingEffort?: ThinkingEffort;
  readonly harnessMode?: AgentHarnessMode;
  readonly enabledMcpServers?: readonly string[];
  readonly allowedTools?: readonly string[];
  readonly parentSessionId?: string;
  readonly slackChannels?: readonly string[];
  readonly contextMax?: number;
}

export type SlackBindingPatch = Partial<Omit<SlackAgentBinding, 'agentId' | 'handle' | 'slug' | 'requirePingOneGate'>>;

export type PersistStorage = Pick<Storage, 'getItem' | 'setItem'>;

export interface CockpitStoreOptions {
  readonly storage?: PersistStorage;
  readonly storageKey?: string;
  readonly now?: () => string;
  readonly createId?: () => string;
  /** Rotates where background allocation starts scanning, e.g. a per-install random offset. */
  readonly backgroundSeedOffset?: number;
}

export const COCKPIT_STORAGE_KEY = 'pong.cockpit.v1';
const DEFAULT_CONTEXT_MAX = 200_000;

interface PersistedSlice {
  readonly activeView?: CockpitView;
  readonly backgroundAssignments?: Record<string, number>;
  readonly sessionTitles?: Record<string, string>;
  readonly orgConfig?: AnthropicOrgConfig;
  readonly slackWorkspace?: SlackWorkspaceConfig;
}

export function createInitialCockpitState(overrides: Partial<CockpitState> = {}): CockpitState {
  return {
    activeView: 'needs-you',
    sessions: [],
    activeSessionId: '',
    cards: [],
    trail: [],
    orgConfig: {
      connected: false,
      orgId: '',
      orgName: '',
      workspaceId: '',
      workspaceName: '',
      route: 'anthropic-org',
      pingOneSsoEnabled: false,
      pingOneHomeEnv: 'pong-home',
      pingOneSandboxEnv: 'bank-demo',
      userEmail: '',
      userDisplayName: '',
      defaultModel: 'claude-opus-5-5',
      importedSetup: {
        preToolUseGateHook: true,
        hookOnFailure: 'block',
        settingSourcesPolicy: 'isolated-empty',
        scrubbedWorkerEnv: true,
        mcpServers: [],
        skillsDetected: [],
      },
    },
    slackWorkspace: {
      connected: false,
      workspaceName: '',
      workspaceDomain: '',
      teamId: '',
      appName: 'Pong',
      transportMode: 'socket-mode',
      eventsEndpointUrl: '',
      defaultChannels: [],
      enforcePingOneGateForSlack: true,
    },
    slackBindings: [],
    slackMentions: [],
    composer: {
      draft: '',
      voiceStatus: 'idle',
      liveTranscript: '',
      voiceModelId: DEFAULT_LOCAL_VOICE_MODEL_ID,
      voiceModelStatus: 'not-installed',
      voiceModelProgress: 0,
      attachments: [],
    },
    backgroundAssignments: {},
    ...overrides,
  };
}

/** Lowercase, dash-separated, at most 32 characters; `agent` when nothing usable remains. */
export function slugifyAgentName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
    .replace(/-+$/, '');
  return slug || 'agent';
}

const VIEWS: readonly CockpitView[] = ['needs-you', 'crews', 'trail'];

export class CockpitStore {
  private state: CockpitState;
  private readonly listeners = new Set<() => void>();
  private readonly storage?: PersistStorage;
  private readonly storageKey: string;
  private readonly now: () => string;
  private readonly createId: () => string;
  private readonly seedOffset: number;
  private persistedTitles: Record<string, string>;
  readonly hasPersistedWorkspace: boolean;

  constructor(initial: Partial<CockpitState> = {}, options: CockpitStoreOptions = {}) {
    this.storage = options.storage;
    this.storageKey = options.storageKey ?? COCKPIT_STORAGE_KEY;
    this.now = options.now ?? (() => new Date().toISOString());
    this.createId = options.createId ?? (() => globalThis.crypto.randomUUID());
    this.seedOffset = options.backgroundSeedOffset ?? 0;

    const base = createInitialCockpitState(initial);
    const persisted = this.readPersisted();
    this.hasPersistedWorkspace = Boolean(persisted.orgConfig);
    // Seed sessions passed in (e.g. demo fixtures) count as used, so new sessions never reuse their scenes.
    const assignments: Record<string, number> = { ...persisted.backgroundAssignments, ...base.backgroundAssignments };
    this.persistedTitles = { ...(persisted.sessionTitles ?? {}) };
    const sessions = base.sessions.map((session) => {
      assignments[session.id] ??= session.backgroundIndex;
      const custom = this.persistedTitles[session.id];
      return custom && !session.displayTitle ? { ...session, displayTitle: custom } : session;
    });
    this.state = {
      ...base,
      sessions,
      orgConfig: persisted.orgConfig ?? base.orgConfig,
      slackWorkspace: persisted.slackWorkspace ?? base.slackWorkspace,
      activeView: persisted.activeView ?? base.activeView,
      activeSessionId: base.activeSessionId || base.sessions[0]?.id || '',
      backgroundAssignments: assignments,
    };
  }

  getState = (): CockpitState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  // --- sessions -------------------------------------------------------------

  /** Creates a session with a fresh halftone background and a unique `@pong-` Slack handle, and selects it. */
  createAgentSession(input: CreateAgentSessionInput): AgentSession {
    const s = this.state;
    const id = input.id ?? this.createId();
    if (s.sessions.some((session) => session.id === id)) throw new Error(`Session ${id} already exists`);

    const { assignments, index } = assignBackgroundForSession(s.backgroundAssignments, id, this.seedOffset);
    const takenHandles = [...s.sessions.map((x) => x.slackHandle), ...s.slackBindings.map((b) => b.handle)];
    const handle = generateUniqueSlackHandle(input.name, takenHandles);
    const slug = handle.slice('@pong-'.length);

    const timestamp = this.now();
    const role = input.role ?? 'worker';
    const harnessMode = input.harnessMode ?? (role === 'captain' ? 'captain' : 'gate-enforced');
    const rawMcp =
      input.enabledMcpServers ?? s.orgConfig.importedSetup.mcpServers.filter((m) => m.enabled).map((m) => m.id);
    const enabledMcpServers = this.filterMcpForMode(rawMcp, harnessMode, s.orgConfig);
    const resolvedDisplayTitle = input.displayTitle?.trim() || this.persistedTitles[id];
    const session: AgentSession = {
      id,
      name: input.name,
      ...(resolvedDisplayTitle ? { displayTitle: resolvedDisplayTitle } : {}),
      role,
      crewId: input.crewId ?? id,
      crewName: input.crewName ?? input.name,
      crewTemplate: input.crewTemplate ?? 'custom',
      status: input.status ?? 'idle',
      environment: input.environment ?? s.orgConfig.pingOneSandboxEnv,
      backgroundIndex: index,
      slackHandle: handle,
      model: input.model ?? s.orgConfig.defaultModel,
      thinkingEffort: input.thinkingEffort ?? 'high',
      harnessMode,
      enabledMcpServers,
      allowedTools: input.allowedTools ?? [],
      ...(input.parentSessionId !== undefined && { parentSessionId: input.parentSessionId }),
      messages: [],
      createdAt: timestamp,
      updatedAt: timestamp,
      tokenUsage: { input: 0, output: 0, contextMax: input.contextMax ?? DEFAULT_CONTEXT_MAX },
    };
    const binding: SlackAgentBinding = {
      agentId: id,
      handle,
      slug,
      enabled: true,
      channels: input.slackChannels ?? s.slackWorkspace.defaultChannels,
      replyInThread: true,
      requirePingOneGate: true,
      mentionCount: 0,
    };
    this.setState({
      sessions: [...s.sessions, session],
      activeSessionId: id,
      slackBindings: [...s.slackBindings, binding],
      backgroundAssignments: assignments,
    });
    return session;
  }

  selectSession(sessionId: string): void {
    if (sessionId === this.state.activeSessionId) return;
    if (!this.state.sessions.some((s) => s.id === sessionId)) return;
    this.setState({ activeSessionId: sessionId });
  }

  setActiveView(view: CockpitView): void {
    if (view === this.state.activeView || !VIEWS.includes(view)) return;
    this.setState({ activeView: view });
  }

  renameSession(sessionId: string, title: string): void {
    if (!this.state.sessions.some((s) => s.id === sessionId)) return;
    const trimmed = title.trim();
    if (trimmed) this.persistedTitles[sessionId] = trimmed;
    else delete this.persistedTitles[sessionId];
    this.patchSession(sessionId, { displayTitle: trimmed || undefined });
    this.writePersisted();
  }

  toggleSessionTool(sessionId: string, toolId: string): void {
    const session = this.state.sessions.find((s) => s.id === sessionId);
    if (!session) return;
    const has = session.allowedTools.includes(toolId);
    const allowedTools = has
      ? session.allowedTools.filter((t) => t !== toolId)
      : [...session.allowedTools, toolId];
    this.patchSession(sessionId, { allowedTools });
  }

  setSessionAllowedTools(sessionId: string, allowedTools: readonly string[]): void {
    this.patchSession(sessionId, { allowedTools: Array.from(new Set(allowedTools)) });
  }

  updateSessionEnvironment(sessionId: string, environment: string): void {
    const clean = environment.trim();
    if (!clean) return;
    this.patchSession(sessionId, { environment: clean });
  }

  pruneRemovedMcpServer(serverId: string): void {
    const nextSessions = this.state.sessions.map((s) => {
      const next = s.enabledMcpServers.filter((id) => id !== serverId);
      return next.length === s.enabledMcpServers.length ? s : { ...s, enabledMcpServers: next };
    });
    this.setState({ sessions: nextSessions });
  }

  setSessionHalftoneBackground(sessionId: string, index: number): void {
    const backgroundIndex = getHalftoneByIndex(index).index;
    this.patchSession(sessionId, { backgroundIndex }, {
      backgroundAssignments: { ...this.state.backgroundAssignments, [sessionId]: backgroundIndex },
    });
  }

  updateSessionModel(sessionId: string, model: ClaudeModelId): void {
    this.patchSession(sessionId, { model });
  }

  updateSessionThinking(sessionId: string, thinkingEffort: ThinkingEffort): void {
    this.patchSession(sessionId, { thinkingEffort });
  }

  updateSessionStatus(sessionId: string, status: AgentSession['status']): void {
    this.patchSession(sessionId, { status });
  }

  updateSessionHarnessMode(sessionId: string, harnessMode: AgentHarnessMode): void {
    const session = this.state.sessions.find((s) => s.id === sessionId);
    if (!session) return;
    const enabledMcpServers = this.filterMcpForMode(session.enabledMcpServers, harnessMode, this.state.orgConfig);
    this.patchSession(sessionId, { harnessMode, enabledMcpServers });
  }

  toggleSessionMcpServer(sessionId: string, serverId: string): void {
    const session = this.state.sessions.find((s) => s.id === sessionId);
    if (!session) return;
    const isEnabling = !session.enabledMcpServers.includes(serverId);
    const registered = this.state.orgConfig.importedSetup.mcpServers;
    if (isEnabling && (session.harnessMode === 'gate-enforced' || session.harnessMode === 'worker')) {
      if (registered.length > 0) {
        const server = registered.find((m) => m.id === serverId);
        if (!server || !server.gatedByPingOne) return;
      }
    }
    const enabled = isEnabling
      ? [...session.enabledMcpServers, serverId]
      : session.enabledMcpServers.filter((id) => id !== serverId);
    this.patchSession(sessionId, { enabledMcpServers: enabled });
  }

  appendMessage(sessionId: string, message: SessionMessage): void {
    const session = this.state.sessions.find((s) => s.id === sessionId);
    if (!session) return;
    this.patchSession(sessionId, { messages: [...session.messages, message] });
  }

  // --- cards and trail ------------------------------------------------------

  /** Adds a card. Never allows overwriting a gate step-up card or reopening a resolved card. */
  addDecisionCard(card: DecisionCard): void {
    const cards = this.state.cards;
    const i = cards.findIndex((c) => c.id === card.id);
    if (i !== -1) {
      const existing = cards[i]!;
      if (existing.kind === 'step-up' || existing.status !== 'pending' || existing.kind !== card.kind) return;
      // Duplicate delivery of an already-pending card is idempotent.
      return;
    }
    this.setState({ cards: [...cards, card] });
  }

  updateDecisionCard(cardId: string, updater: (card: DecisionCard) => DecisionCard): void {
    if (!this.state.cards.some((c) => c.id === cardId)) return;
    this.setState({ cards: this.state.cards.map((c) => (c.id === cardId ? updater(c) : c)) });
  }

  setTrail(entries: readonly TrailEntry[]): void {
    this.setState({ trail: entries });
  }

  // --- composer -------------------------------------------------------------

  updateComposer(patch: Partial<ComposerState>): void {
    this.setState({ composer: { ...this.state.composer, ...patch } });
  }

  addAttachment(attachment: ComposerAttachment): void {
    const { attachments } = this.state.composer;
    if (attachments.some((a) => a.id === attachment.id)) return;
    this.updateComposer({ attachments: [...attachments, attachment] });
  }

  removeAttachment(id: string): void {
    const { attachments } = this.state.composer;
    if (!attachments.some((a) => a.id === id)) return;
    this.updateComposer({ attachments: attachments.filter((a) => a.id !== id) });
  }

  // --- org and Slack --------------------------------------------------------

  updateOrgConfig(patch: Partial<AnthropicOrgConfig>): void {
    const mergedOrg = { ...this.state.orgConfig, ...patch };
    // Enforce core MCP policy invariants: mcp-pong-gate is always gated; direct mcp-pingone is never marked gated.
    const safeServers = mergedOrg.importedSetup.mcpServers.map((m) =>
      m.id === 'mcp-pong-gate'
        ? { ...m, gatedByPingOne: true }
        : m.id === 'mcp-pingone'
          ? { ...m, gatedByPingOne: false }
          : m,
    );
    const nextOrg: AnthropicOrgConfig = {
      ...mergedOrg,
      importedSetup: { ...mergedOrg.importedSetup, mcpServers: safeServers },
    };
    const nextSessions = this.state.sessions.map((s) => {
      const filtered = this.filterMcpForMode(s.enabledMcpServers, s.harnessMode, nextOrg);
      return filtered.length === s.enabledMcpServers.length ? s : { ...s, enabledMcpServers: filtered };
    });
    this.setState({ orgConfig: nextOrg, sessions: nextSessions });
  }

  updateSlackWorkspace(patch: Partial<SlackWorkspaceConfig>): void {
    this.setState({ slackWorkspace: { ...this.state.slackWorkspace, ...patch } });
  }

  /** Handle, slug and the PingOne gate requirement are fixed at creation and cannot be patched. */
  updateSlackBinding(agentId: string, patch: SlackBindingPatch): void {
    const bindings = this.state.slackBindings;
    if (!bindings.some((b) => b.agentId === agentId)) return;
    const { agentId: _a, handle: _h, slug: _s, requirePingOneGate: _g, ...safe } = patch as Partial<SlackAgentBinding>;
    this.setState({ slackBindings: bindings.map((b) => (b.agentId === agentId ? { ...b, ...safe } : b)) });
  }

  /** Records a mention and bumps the matching binding's counters. Routing is decided by the caller. */
  recordSlackMention(event: SlackMentionEvent): void {
    const s = this.state;
    if (s.slackMentions.some((m) => m.id === event.id)) return;
    this.setState({
      slackMentions: [...s.slackMentions, event],
      slackBindings: s.slackBindings.map((b) =>
        b.handle === event.handle ? { ...b, mentionCount: b.mentionCount + 1, lastMentionAt: event.timestamp } : b,
      ),
    });
  }

  // --- internals ------------------------------------------------------------

  private filterMcpForMode(
    serverIds: readonly string[],
    mode: AgentHarnessMode,
    orgConfig: AnthropicOrgConfig,
  ): readonly string[] {
    if (mode !== 'gate-enforced' && mode !== 'worker') return serverIds;
    const registered = orgConfig.importedSetup.mcpServers;
    if (registered.length === 0) return serverIds;
    return serverIds.filter((id) => {
      const server = registered.find((m) => m.id === id);
      return Boolean(server?.gatedByPingOne);
    });
  }

  private patchSession(sessionId: string, patch: Partial<AgentSession>, extra: Partial<CockpitState> = {}): void {
    if (!this.state.sessions.some((s) => s.id === sessionId)) return;
    const updatedAt = this.now();
    this.setState({
      ...extra,
      sessions: this.state.sessions.map((s) => (s.id === sessionId ? { ...s, ...patch, updatedAt } : s)),
    });
  }

  private setState(patch: Partial<CockpitState>): void {
    const prev = this.state;
    this.state = { ...prev, ...patch };
    if (
      prev.activeView !== this.state.activeView ||
      prev.backgroundAssignments !== this.state.backgroundAssignments ||
      prev.orgConfig !== this.state.orgConfig ||
      prev.slackWorkspace !== this.state.slackWorkspace
    ) {
      this.writePersisted();
    }
    for (const listener of [...this.listeners]) listener();
  }

  private readPersisted(): PersistedSlice {
    try {
      const raw = this.storage?.getItem(this.storageKey);
      if (!raw) return {};
      const parsed = JSON.parse(raw) as {
        activeView?: unknown;
        backgroundAssignments?: unknown;
        sessionTitles?: unknown;
        orgConfig?: unknown;
        slackWorkspace?: unknown;
      };
      const sessionTitles: Record<string, string> = {};
      if (parsed.sessionTitles && typeof parsed.sessionTitles === 'object' && !Array.isArray(parsed.sessionTitles)) {
        for (const [k, v] of Object.entries(parsed.sessionTitles as Record<string, unknown>)) {
          if (typeof v === 'string' && v.trim()) sessionTitles[k] = v.trim();
        }
      }
      const persistedOrg =
        parsed.orgConfig &&
        typeof parsed.orgConfig === 'object' &&
        !Array.isArray(parsed.orgConfig) &&
        typeof (parsed.orgConfig as AnthropicOrgConfig).route === 'string' &&
        typeof (parsed.orgConfig as AnthropicOrgConfig).importedSetup === 'object' &&
        Array.isArray((parsed.orgConfig as AnthropicOrgConfig).importedSetup?.mcpServers)
          ? (parsed.orgConfig as AnthropicOrgConfig)
          : undefined;
      const persistedSlack =
        parsed.slackWorkspace &&
        typeof parsed.slackWorkspace === 'object' &&
        !Array.isArray(parsed.slackWorkspace) &&
        Array.isArray((parsed.slackWorkspace as SlackWorkspaceConfig).defaultChannels)
          ? ({ ...(parsed.slackWorkspace as SlackWorkspaceConfig), enforcePingOneGateForSlack: true as const })
          : undefined;
      return {
        activeView: VIEWS.find((v) => v === parsed.activeView),
        backgroundAssignments: deserializeAssignments(JSON.stringify(parsed.backgroundAssignments ?? {})),
        sessionTitles,
        ...(persistedOrg ? { orgConfig: persistedOrg } : {}),
        ...(persistedSlack ? { slackWorkspace: persistedSlack } : {}),
      };
    } catch {
      return {};
    }
  }

  private writePersisted(): void {
    if (!this.storage) return;
    const sessionTitles: Record<string, string> = { ...this.persistedTitles };
    for (const s of this.state.sessions) {
      if (s.displayTitle?.trim()) sessionTitles[s.id] = s.displayTitle.trim();
      else delete sessionTitles[s.id];
    }
    const slice: PersistedSlice = {
      activeView: this.state.activeView,
      backgroundAssignments: { ...this.state.backgroundAssignments },
      ...(Object.keys(sessionTitles).length > 0 ? { sessionTitles } : {}),
      ...(this.state.orgConfig.orgId || this.state.orgConfig.userEmail || this.state.orgConfig.importedSetup.mcpServers.length > 0
        ? { orgConfig: this.state.orgConfig }
        : {}),
      ...(this.state.slackWorkspace.workspaceDomain || this.state.slackWorkspace.defaultChannels.length > 0
        ? { slackWorkspace: this.state.slackWorkspace }
        : {}),
    };
    try {
      this.storage.setItem(this.storageKey, JSON.stringify(slice));
    } catch {
      // Quota or private-mode errors must not break the cockpit; persistence is best effort.
    }
  }
}

// --- selectors ----------------------------------------------------------------

export function getPendingCardsCount(state: CockpitState): number {
  return state.cards.filter((c) => c.status === 'pending').length;
}

export function getActiveSession(state: CockpitState): AgentSession | undefined {
  return state.sessions.find((s) => s.id === state.activeSessionId);
}

/** The active session's background, or scene 1 when no session is active. */
export function getActiveBackground(state: CockpitState): HalftoneBackground {
  return getHalftoneByIndex(getActiveSession(state)?.backgroundIndex ?? 1);
}

export function getSessionSlackBinding(state: CockpitState, sessionId: string): SlackAgentBinding | undefined {
  return state.slackBindings.find((b) => b.agentId === sessionId);
}
