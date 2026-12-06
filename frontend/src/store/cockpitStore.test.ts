import { describe, expect, it, vi } from 'vitest';
import type { AskCard, SlackMentionEvent, StepUpCard } from '../types/cockpit';
import {
  COCKPIT_STORAGE_KEY,
  CockpitStore,
  getActiveBackground,
  getActiveSession,
  getPendingCardsCount,
  getSessionSlackBinding,
  slugifyAgentName,
  type PersistStorage,
} from './cockpitStore';

function memoryStorage(initial: Record<string, string> = {}): PersistStorage & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: (key) => data[key] ?? null,
    setItem: (key, value) => {
      data[key] = value;
    },
  };
}

function makeStore(storage?: PersistStorage) {
  let n = 0;
  return new CockpitStore({}, { storage, now: () => '2026-12-04T12:00:00.000Z', createId: () => `s${++n}` });
}

const askCard = (id: string, status: AskCard['status'] = 'pending'): AskCard => ({
  id,
  kind: 'ask',
  sessionId: 's1',
  crewId: 'crew',
  crewName: 'Demo Tenant Builder',
  title: 'Build plan',
  prompt: 'Approve the plan?',
  options: [{ id: 'yes', label: 'Approve build plan' }],
  status,
  createdAt: '2026-12-04T12:00:00.000Z',
});

const stepUpCard = (id: string): StepUpCard => ({
  id,
  kind: 'step-up',
  sessionId: 's1',
  crewId: 'crew',
  crewName: 'Demo Tenant Builder',
  ownerEmail: 'owner@example.com',
  environment: 'bank-demo',
  planSha256: 'abc',
  bindingCode: '7K4M9P2X',
  changes: [],
  dangerFlags: [],
  status: 'pending',
  createdAt: '2026-12-04T12:00:00.000Z',
  expiresAt: '2026-12-04T12:05:00.000Z',
  cibaRequestId: 'req-1',
});

describe('slugifyAgentName', () => {
  it('makes Slack-safe slugs', () => {
    expect(slugifyAgentName('Demo Tenant Builder')).toBe('demo-tenant-builder');
    expect(slugifyAgentName('  CI Medic!! ')).toBe('ci-medic');
    expect(slugifyAgentName('***')).toBe('agent');
    expect(slugifyAgentName('a'.repeat(40)).length).toBe(32);
  });
});

describe('CockpitStore sessions', () => {
  it('gives every new session a new background, a unique @pong- handle, and a gated Slack binding', () => {
    const store = makeStore();
    const indices = new Set<number>();
    const handles = new Set<string>();
    for (let i = 0; i < 80; i += 1) {
      const session = store.createAgentSession({ name: 'Help Desk' });
      indices.add(session.backgroundIndex);
      handles.add(session.slackHandle);
    }
    expect(indices.size).toBe(80);
    expect(handles.size).toBe(80);
    const state = store.getState();
    expect(state.sessions[0]!.slackHandle).toBe('@pong-help-desk');
    expect(state.sessions[1]!.slackHandle).toBe('@pong-help-desk-2');
    expect(state.slackBindings).toHaveLength(80);
    expect(state.slackBindings.every((b) => b.requirePingOneGate && b.handle.startsWith('@pong-'))).toBe(true);
    expect(Object.keys(state.backgroundAssignments)).toHaveLength(80);

    const eightyFirst = store.createAgentSession({ name: 'Overflow' });
    expect(eightyFirst.backgroundIndex).toBeGreaterThanOrEqual(1);
    expect(eightyFirst.backgroundIndex).toBeLessThanOrEqual(80);
  });

  it('selects the new session and applies defaults from the org config', () => {
    const store = makeStore();
    store.updateOrgConfig({
      defaultModel: 'claude-sonnet-5-5',
      importedSetup: {
        ...store.getState().orgConfig.importedSetup,
        mcpServers: [
          { id: 'pingone', name: 'PingOne', transport: 'stdio', endpointOrCommand: 'pingone-mcp', enabled: true, gatedByPingOne: true, source: 'org-policy' },
          { id: 'off', name: 'Off', transport: 'http', endpointOrCommand: 'https://x', enabled: false, gatedByPingOne: true, source: 'claude-json' },
        ],
      },
    });
    const session = store.createAgentSession({ name: 'Demo Tenant Builder', role: 'captain', crewTemplate: 'demo-tenant-builder' });
    const state = store.getState();
    expect(state.activeSessionId).toBe(session.id);
    expect(getActiveSession(state)).toBe(session);
    expect(session.model).toBe('claude-sonnet-5-5');
    expect(session.harnessMode).toBe('captain');
    expect(session.environment).toBe('bank-demo');
    expect(session.enabledMcpServers).toEqual(['pingone']);
    expect(getActiveBackground(state).index).toBe(session.backgroundIndex);
    expect(getSessionSlackBinding(state, session.id)?.handle).toBe('@pong-demo-tenant-builder');
  });

  it('treats seeded sessions as using their backgrounds and handles', () => {
    const seed = makeStore().createAgentSession({ name: 'Case Reader', id: 'seed' });
    const store = new CockpitStore(
      { sessions: [{ ...seed, backgroundIndex: 1 }] },
      { createId: () => 'fresh' },
    );
    expect(store.getState().activeSessionId).toBe('seed');
    expect(store.getState().backgroundAssignments).toEqual({ seed: 1 });
    const fresh = store.createAgentSession({ name: 'Case Reader' });
    expect(fresh.backgroundIndex).toBe(2);
    expect(fresh.slackHandle).toBe('@pong-case-reader-2');
  });

  it('rejects a duplicate session id', () => {
    const store = makeStore();
    store.createAgentSession({ name: 'A', id: 'x' });
    expect(() => store.createAgentSession({ name: 'B', id: 'x' })).toThrow('already exists');
  });

  it('updates session settings and toggles MCP servers', () => {
    const store = makeStore();
    const { id } = store.createAgentSession({ name: 'Worker' });
    store.updateSessionModel(id, 'claude-haiku-5-5');
    store.updateSessionThinking(id, 'max');
    store.updateSessionHarnessMode(id, 'read-only');
    store.toggleSessionMcpServer(id, 'pingone');
    let session = getActiveSession(store.getState())!;
    expect(session).toMatchObject({ model: 'claude-haiku-5-5', thinkingEffort: 'max', harnessMode: 'read-only' });
    expect(session.enabledMcpServers).toEqual(['pingone']);
    store.toggleSessionMcpServer(id, 'pingone');
    session = getActiveSession(store.getState())!;
    expect(session.enabledMcpServers).toEqual([]);
  });

  it('sets a session background, wrapping out-of-range indices', () => {
    const store = makeStore();
    const { id } = store.createAgentSession({ name: 'Worker' });
    const listener = vi.fn();
    store.subscribe(listener);
    store.setSessionHalftoneBackground(id, 42);
    expect(listener).toHaveBeenCalledOnce();
    expect(getActiveBackground(store.getState()).index).toBe(42);
    expect(store.getState().backgroundAssignments[id]).toBe(42);
    store.setSessionHalftoneBackground(id, 81);
    expect(getActiveSession(store.getState())!.backgroundIndex).toBe(1);
    store.setSessionHalftoneBackground('missing', 5);
    expect(store.getState().backgroundAssignments.missing).toBeUndefined();
  });

  it('appends messages and ignores unknown sessions', () => {
    const store = makeStore();
    const { id } = store.createAgentSession({ name: 'Worker' });
    const message = { id: 'm1', role: 'user' as const, author: 'me', text: 'hi', timestamp: 't' };
    store.appendMessage(id, message);
    store.appendMessage('missing', message);
    expect(getActiveSession(store.getState())!.messages).toEqual([message]);
  });

  it('selects only existing sessions and valid views', () => {
    const store = makeStore();
    const a = store.createAgentSession({ name: 'A' });
    store.createAgentSession({ name: 'B' });
    store.selectSession(a.id);
    expect(store.getState().activeSessionId).toBe(a.id);
    store.selectSession('missing');
    expect(store.getState().activeSessionId).toBe(a.id);
    store.setActiveView('trail');
    expect(store.getState().activeView).toBe('trail');
  });
});

describe('CockpitStore cards, composer, Slack', () => {
  it('upserts and updates decision cards and counts pending ones', () => {
    const store = makeStore();
    store.addDecisionCard(askCard('a1'));
    store.addDecisionCard(stepUpCard('u1'));
    store.addDecisionCard(askCard('a1'));
    expect(store.getState().cards).toHaveLength(2);
    expect(getPendingCardsCount(store.getState())).toBe(2);
    store.updateDecisionCard('a1', (c) => ({ ...c, status: 'answered' }) as AskCard);
    expect(getPendingCardsCount(store.getState())).toBe(1);
  });

  it('manages composer state and attachments', () => {
    const store = makeStore();
    store.updateComposer({ draft: 'build a bank tenant', voiceStatus: 'listening' });
    const attachment = { id: 'f1', name: 'capture.har', kind: 'har' as const, sizeLabel: '2 MB' };
    store.addAttachment(attachment);
    store.addAttachment(attachment);
    const { composer } = store.getState();
    expect(composer).toMatchObject({ draft: 'build a bank tenant', voiceStatus: 'listening', voiceModelId: 'Workmind/moonshine-streaming-small-ONNX' });
    expect(composer.attachments).toEqual([attachment]);
    store.removeAttachment('f1');
    expect(store.getState().composer.attachments).toEqual([]);
  });

  it('patches Slack bindings without touching the handle or the PingOne gate', () => {
    const store = makeStore();
    const { id } = store.createAgentSession({ name: 'Help Desk' });
    store.updateSlackBinding(id, { enabled: false, channels: ['#it-help'] });
    store.updateSlackBinding(id, { handle: '@evil', requirePingOneGate: false } as never);
    expect(getSessionSlackBinding(store.getState(), id)).toMatchObject({
      enabled: false,
      channels: ['#it-help'],
      handle: '@pong-help-desk',
      requirePingOneGate: true,
    });
  });

  it('records each Slack mention once and bumps the matching binding', () => {
    const store = makeStore();
    const { id } = store.createAgentSession({ name: 'Help Desk' });
    const event: SlackMentionEvent = {
      id: 'e1',
      handle: '@pong-help-desk',
      channel: '#it-help',
      senderName: 'Sam',
      senderSlackId: 'U1',
      text: '@pong-help-desk reset my MFA',
      threadTs: '1.0',
      timestamp: '2026-12-04T12:01:00.000Z',
      routedSessionId: id,
      status: 'routed',
    };
    store.recordSlackMention(event);
    store.recordSlackMention(event);
    const state = store.getState();
    expect(state.slackMentions).toEqual([event]);
    expect(getSessionSlackBinding(state, id)).toMatchObject({ mentionCount: 1, lastMentionAt: event.timestamp });
  });

  it('stores trail entries and org config patches', () => {
    const store = makeStore();
    store.setTrail([]);
    store.updateOrgConfig({ connected: true, orgName: 'Ping Identity', route: 'bedrock' });
    expect(store.getState().orgConfig).toMatchObject({ connected: true, orgName: 'Ping Identity', route: 'bedrock', pingOneHomeEnv: 'pong-home' });
  });
});

describe('CockpitStore subscription and persistence', () => {
  it('notifies subscribers with a new state object and stops after unsubscribe', () => {
    const store = makeStore();
    const listener = vi.fn();
    const before = store.getState();
    const unsubscribe = store.subscribe(listener);
    store.setActiveView('crews');
    expect(listener).toHaveBeenCalledOnce();
    expect(store.getState()).not.toBe(before);
    const stable = store.getState();
    expect(store.getState()).toBe(stable);
    store.setActiveView('crews');
    expect(listener).toHaveBeenCalledOnce();
    unsubscribe();
    store.setActiveView('trail');
    expect(listener).toHaveBeenCalledOnce();
  });

  it('persists assignments so a reloaded store never reuses a background', () => {
    const storage = memoryStorage();
    const first = makeStore(storage);
    first.createAgentSession({ name: 'A' });
    first.createAgentSession({ name: 'B' });
    first.setActiveView('trail');
    expect(JSON.parse(storage.data[COCKPIT_STORAGE_KEY]!)).toEqual({
      activeView: 'trail',
      backgroundAssignments: { s1: 1, s2: 2 },
    });

    let n = 100;
    const reloaded = new CockpitStore({}, { storage, createId: () => `s${++n}` });
    expect(reloaded.getState().activeView).toBe('trail');
    expect(reloaded.createAgentSession({ name: 'C' }).backgroundIndex).toBe(3);
  });

  it('survives corrupt or failing storage', () => {
    const corrupt = memoryStorage({ [COCKPIT_STORAGE_KEY]: '{not json' });
    expect(makeStore(corrupt).getState().backgroundAssignments).toEqual({});
    const badValues = memoryStorage({
      [COCKPIT_STORAGE_KEY]: JSON.stringify({ activeView: 'nope', backgroundAssignments: { a: 99, b: 4 } }),
    });
    const state = makeStore(badValues).getState();
    expect(state.activeView).toBe('needs-you');
    expect(state.backgroundAssignments).toEqual({ b: 4 });

    const throwing: PersistStorage = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota');
      },
    };
    const store = makeStore(throwing);
    expect(() => store.createAgentSession({ name: 'A' })).not.toThrow();
  });
});
