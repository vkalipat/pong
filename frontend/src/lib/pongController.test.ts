import { describe, expect, it, vi } from 'vitest';
import { PongController, readUiPrefsFromStorage } from './pongController';
import { DEFAULT_LOCAL_VOICE_MODEL_ID } from './localSttClient';
import type { BootstrapPayload, DaemonClient, DaemonEvent, SubscribeCallbacks } from './daemonClient';

function makeStubClient(boot: BootstrapPayload) {
  let listener: ((ev: DaemonEvent) => void) | null = null;
  let cbs: SubscribeCallbacks | undefined;
  const client = {
    bootstrap: vi.fn(async () => boot),
    subscribe: vi.fn((cb: (ev: DaemonEvent) => void, callbacks?: SubscribeCallbacks) => {
      listener = cb;
      cbs = callbacks;
      return () => {
        listener = null;
      };
    }),
    sendPrompt: vi.fn(async () => ({ started: true })),
    updateSession: vi.fn(async () => ({ session: boot.state.sessions[0] })),
  } as unknown as DaemonClient;
  return {
    client,
    emit: (ev: DaemonEvent) => listener?.(ev),
    triggerReconnect: () => cbs?.onOpen?.(true),
  };
}

function makeSession(id: string, name: string) {
  return {
    id,
    projectId: `p-${id}`,
    projectName: name,
    name,
    provider: 'claude' as const,
    model: 'claude-sonnet-4-6',
    cwd: `/tmp/${name}`,
    branch: 'main',
    permissionMode: 'acceptEdits' as const,
    thinkingEffort: 'medium' as const,
    backgroundIndex: 3,
    status: 'ready' as const,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    tokenUsage: { input: 0, cached: 0, output: 0, reasoning: 0, contextMax: 200000 },
    costUsd: 0,
    messages: [],
    toolEvents: [],
  };
}

function makeBoot(sessions: ReturnType<typeof makeSession>[]): BootstrapPayload {
  return {
    state: {
      version: 2,
      profile: {
        userName: 'Alice Dev',
        userEmail: 'alice@example.com',
        onboardingCompleted: sessions.length > 0,
        defaultProvider: 'claude',
        defaultModel: 'claude-sonnet-4-6',
        defaultPermissionMode: 'acceptEdits',
        providerPaths: {},
      },
      projects: [],
      sessions,
      approvals: [],
      auditTrail: [],
      customMcpServers: [],
      disabledMcpIds: [],
    },
    discovery: {
      providers: [],
      discoveredProjects: [],
      discoveredMcpServers: [],
      resumableSessions: [],
      hasNativePty: true,
      homeDir: '/Users/alice',
    },
    auditVerification: { valid: true, checkedCount: 0 },
    runningSessionIds: [],
  };
}

describe('PongController', () => {
  it('processes streaming SSE events, deduplicates tool_start by toolId, and isolates drafts per session', async () => {
    const boot = makeBoot([makeSession('s-1', 'alpha'), makeSession('s-2', 'beta')]);
    const { client, emit, triggerReconnect } = makeStubClient(boot);
    const ctrl = new PongController(client);
    await ctrl.init();

    expect(ctrl.getSnapshot().hydrated).toBe(true);
    expect(ctrl.getSnapshot().activeSession?.id).toBe('s-1');

    // Drafts stay isolated per session
    ctrl.updateComposer({ draft: 'Draft for alpha' });
    ctrl.selectSession('s-2');
    expect(ctrl.getSnapshot().composer.draft).toBe('');
    ctrl.updateComposer({ draft: 'Draft for beta' });
    ctrl.selectSession('s-1');
    expect(ctrl.getSnapshot().composer.draft).toBe('Draft for alpha');

    // Stream deltas concatenate into a single streaming assistant message
    emit({ type: 'delta', sessionId: 's-1', text: 'Hello ' });
    emit({ type: 'delta', sessionId: 's-1', text: 'world!' });
    const msgs = ctrl.getSnapshot().activeSession?.messages ?? [];
    expect(msgs).toHaveLength(1);
    expect(msgs[0]?.text).toBe('Hello world!');
    expect(msgs[0]?.streaming).toBe(true);

    // Duplicate tool_start for same toolId updates in place rather than duplicating
    emit({ type: 'tool_start', sessionId: 's-1', toolId: 't-1', toolName: 'Bash', summary: 'Bash' });
    emit({ type: 'tool_start', sessionId: 's-1', toolId: 't-1', toolName: 'Bash', summary: 'npm test' });
    expect(ctrl.getSnapshot().activeSession?.toolEvents).toHaveLength(1);
    expect(ctrl.getSnapshot().activeSession?.toolEvents[0]?.summary).toBe('npm test');

    // Approval request increments pendingApprovalsCount
    emit({
      type: 'approval_request',
      sessionId: 's-1',
      approval: {
        id: 'apr-1',
        sessionId: 's-1',
        provider: 'claude',
        toolName: 'Bash',
        summary: 'Run rm -rf dist',
        command: 'rm -rf dist',
        cwd: '/tmp/alpha',
        actionSha256: 'abc1234567890000',
        risks: [{ kind: 'destructive', label: 'Destructive file removal' }],
        status: 'pending',
        createdAt: '2026-01-01T00:00:01.000Z',
      },
    });
    expect(ctrl.getSnapshot().pendingApprovalsCount).toBe(1);

    // Reconnect triggers a resync from daemon
    const callsBefore = (client.bootstrap as ReturnType<typeof vi.fn>).mock.calls.length;
    triggerReconnect();
    expect((client.bootstrap as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(callsBefore);

    // Terminal events forward to subscribed listeners
    const termEvents: string[] = [];
    const unsub = ctrl.subscribeTerminal((ev) => {
      if (ev.type === 'data') termEvents.push(ev.data);
    });
    emit({ type: 'terminal_data', terminalId: 'term-1', data: 'zsh> ' });
    expect(termEvents).toEqual(['zsh> ']);
    unsub();
    ctrl.dispose();
  });

  it('restores draft on sendPrompt failure and rolls back updateSession on PATCH error', async () => {
    const boot = makeBoot([makeSession('s-1', 'alpha')]);
    const { client } = makeStubClient(boot);
    (client.sendPrompt as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('CLI missing'));
    (client.updateSession as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('Unsupported mode'));

    const ctrl = new PongController(client);
    await ctrl.init();

    ctrl.updateComposer({ draft: 'Keep this prompt' });
    const ok = await ctrl.sendPrompt('Keep this prompt');
    expect(ok).toBe(false);
    expect(ctrl.getSnapshot().composer.draft).toBe('Keep this prompt');

    await expect(ctrl.updateSession('s-1', { permissionMode: 'plan' })).rejects.toThrow(/Unsupported mode/);
    expect(ctrl.getSnapshot().activeSession?.permissionMode).toBe('acceptEdits');
    ctrl.dispose();
  });

  it('starts cleanly with zero sessions when onboarding has not run', async () => {
    const { client } = makeStubClient(makeBoot([]));
    const ctrl = new PongController(client);
    await ctrl.init();
    const vm = ctrl.getSnapshot();
    expect(vm.hydrated).toBe(true);
    expect(vm.state.sessions).toEqual([]);
    expect(vm.activeSession).toBeUndefined();
    expect(vm.state.profile.onboardingCompleted).toBe(false);
    ctrl.dispose();
  });

  it('migrates legacy v2 voice default to Cohere while preserving explicit v2 user choices and v3 priority', () => {
    const makeStore = (entries: Record<string, string>) => ({
      getItem: (k: string) => entries[k] ?? null,
    });

    // Legacy v2 default upgrades to Cohere Transcribe 2.0 Nano and preserves activeSessionId
    expect(
      readUiPrefsFromStorage(
        makeStore({
          'pong.ui.v2': JSON.stringify({
            activeSessionId: 's-9',
            voiceModelId: 'Workmind/moonshine-streaming-small-ONNX',
          }),
        }),
      ),
    ).toEqual({
      activeSessionId: 's-9',
      voiceModelId: DEFAULT_LOCAL_VOICE_MODEL_ID,
    });

    // Explicit non-default v2 choice (e.g. Whisper Tiny) is preserved
    expect(
      readUiPrefsFromStorage(
        makeStore({
          'pong.ui.v2': JSON.stringify({
            activeSessionId: 's-4',
            voiceModelId: 'onnx-community/whisper-tiny.en',
          }),
        }),
      ),
    ).toEqual({
      activeSessionId: 's-4',
      voiceModelId: 'onnx-community/whisper-tiny.en',
    });

    // Corrupt v2 JSON falls back cleanly
    expect(readUiPrefsFromStorage(makeStore({ 'pong.ui.v2': '{bad json' }))).toEqual({
      activeSessionId: null,
      voiceModelId: DEFAULT_LOCAL_VOICE_MODEL_ID,
    });

    // v3 takes priority over v2 (including explicit choice of Moonshine v2 Small)
    expect(
      readUiPrefsFromStorage(
        makeStore({
          'pong.ui.v2': JSON.stringify({ activeSessionId: 's-old', voiceModelId: 'onnx-community/whisper-tiny.en' }),
          'pong.ui.v3': JSON.stringify({
            activeSessionId: 's-new',
            voiceModelId: 'Workmind/moonshine-streaming-small-ONNX',
          }),
        }),
      ),
    ).toEqual({
      activeSessionId: 's-new',
      voiceModelId: 'Workmind/moonshine-streaming-small-ONNX',
    });
  });
});
