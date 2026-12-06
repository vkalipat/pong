import { describe, expect, it, vi } from 'vitest';
import { PongController } from './pongController';
import type { BootstrapPayload, DaemonClient, DaemonEvent } from './daemonClient';

function makeStubClient(boot: BootstrapPayload) {
  let listener: ((ev: DaemonEvent) => void) | null = null;
  const client = {
    bootstrap: vi.fn(async () => boot),
    subscribe: vi.fn((cb: (ev: DaemonEvent) => void) => {
      listener = cb;
      return () => {
        listener = null;
      };
    }),
  } as unknown as DaemonClient;
  return {
    client,
    emit: (ev: DaemonEvent) => listener?.(ev),
  };
}

describe('PongController', () => {
  it('hydrates with zero fake agents on first launch and processes streaming SSE events', async () => {
    const boot: BootstrapPayload = {
      state: {
        version: 2,
        profile: {
          userName: 'Alice Dev',
          userEmail: 'alice@example.com',
          onboardingCompleted: true,
          defaultProvider: 'claude',
          defaultModel: 'claude-sonnet-4-6',
          defaultPermissionMode: 'acceptEdits',
          providerPaths: {},
        },
        projects: [],
        sessions: [
          {
            id: 's-1',
            projectId: 'p-1',
            projectName: 'api-server',
            name: 'api-server',
            provider: 'claude',
            model: 'claude-sonnet-4-6',
            cwd: '/tmp/api-server',
            branch: 'main',
            permissionMode: 'acceptEdits',
            thinkingEffort: 'medium',
            backgroundIndex: 3,
            status: 'ready',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
            tokenUsage: { input: 0, cached: 0, output: 0, reasoning: 0, contextMax: 200000 },
            costUsd: 0,
            messages: [],
            toolEvents: [],
          },
        ],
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

    const { client, emit } = makeStubClient(boot);
    const ctrl = new PongController(client);
    await ctrl.init();

    expect(ctrl.getSnapshot().hydrated).toBe(true);
    expect(ctrl.getSnapshot().activeSession?.id).toBe('s-1');

    // Stream deltas concatenate into a single streaming assistant message
    emit({ type: 'delta', sessionId: 's-1', text: 'Hello ' });
    emit({ type: 'delta', sessionId: 's-1', text: 'world!' });
    const msgs = ctrl.getSnapshot().activeSession?.messages ?? [];
    expect(msgs).toHaveLength(1);
    expect(msgs[0]?.text).toBe('Hello world!');
    expect(msgs[0]?.streaming).toBe(true);

    // Tool events track live start/end
    emit({ type: 'tool_start', sessionId: 's-1', toolId: 't-1', toolName: 'Bash', summary: 'npm test' });
    expect(ctrl.getSnapshot().activeSession?.toolEvents).toHaveLength(1);
    expect(ctrl.getSnapshot().activeSession?.toolEvents[0]?.status).toBe('running');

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
        cwd: '/tmp/api-server',
        actionSha256: 'abc1234567890000',
        risks: [{ kind: 'destructive', label: 'Destructive file removal' }],
        status: 'pending',
        createdAt: '2026-01-01T00:00:01.000Z',
      },
    });
    expect(ctrl.getSnapshot().pendingApprovalsCount).toBe(1);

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

  it('starts cleanly with zero sessions when onboarding has not run', async () => {
    const emptyBoot: BootstrapPayload = {
      state: {
        version: 2,
        profile: {
          userName: 'New User',
          userEmail: '',
          onboardingCompleted: false,
          defaultProvider: 'claude',
          defaultModel: 'claude-sonnet-4-6',
          defaultPermissionMode: 'acceptEdits',
          providerPaths: {},
        },
        projects: [],
        sessions: [],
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
        homeDir: '/Users/new',
      },
      auditVerification: { valid: true, checkedCount: 0 },
      runningSessionIds: [],
    };
    const { client } = makeStubClient(emptyBoot);
    const ctrl = new PongController(client);
    await ctrl.init();
    const vm = ctrl.getSnapshot();
    expect(vm.hydrated).toBe(true);
    expect(vm.state.sessions).toEqual([]);
    expect(vm.activeSession).toBeUndefined();
    expect(vm.state.profile.onboardingCompleted).toBe(false);
    ctrl.dispose();
  });
});
