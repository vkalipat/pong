import { describe, expect, it } from 'vitest';
import {
  MAX_HANDLE_NAME_LENGTH,
  createDefaultSlackWorkspaceConfig,
  createSlackBinding,
  generateSlackAppManifest,
  generateUniqueSlackHandle,
  parseAndRouteSlackMention,
} from './slackIntegration';

const NOW = Date.parse('2026-12-10T17:00:00.123Z');

describe('generateUniqueSlackHandle', () => {
  it('slugifies names into @pong-<slug>', () => {
    expect(generateUniqueSlackHandle('Demo Builder', [])).toBe('@pong-demo-builder');
    expect(generateUniqueSlackHandle('  Case Reader!! (v2) ', [])).toBe('@pong-case-reader-v2');
    expect(generateUniqueSlackHandle('Pong Helpdesk', [])).toBe('@pong-helpdesk');
    expect(generateUniqueSlackHandle('🙂', [])).toBe('@pong-agent');
  });

  it('deduplicates with -2, -3, case-insensitively', () => {
    expect(generateUniqueSlackHandle('Demo Builder', ['@pong-demo-builder'])).toBe('@pong-demo-builder-2');
    expect(generateUniqueSlackHandle('Demo Builder', ['@Pong-Demo-Builder', '@pong-demo-builder-2'])).toBe('@pong-demo-builder-3');
  });

  it('caps length at 32 characters after "@", suffix included', () => {
    const name = 'A very long agent name that keeps going and going';
    const first = generateUniqueSlackHandle(name, []);
    const second = generateUniqueSlackHandle(name, [first]);
    for (const handle of [first, second]) {
      expect(handle.length - 1).toBeLessThanOrEqual(MAX_HANDLE_NAME_LENGTH);
      expect(handle).toMatch(/^@pong-[a-z0-9]+(-[a-z0-9]+)*$/);
    }
    expect(second.endsWith('-2')).toBe(true);
  });
});

describe('createSlackBinding', () => {
  it('always requires the PingOne gate', () => {
    expect(createSlackBinding('session-1', 'Case Reader', [], ['#support'])).toEqual({
      agentId: 'session-1',
      handle: '@pong-case-reader',
      slug: 'case-reader',
      enabled: true,
      channels: ['#support'],
      replyInThread: true,
      requirePingOneGate: true,
      mentionCount: 0,
    });
  });
});

describe('generateSlackAppManifest', () => {
  const workspace = createDefaultSlackWorkspaceConfig();
  const bindings = [
    createSlackBinding('s1', 'Demo Builder', []),
    { ...createSlackBinding('s2', 'Helpdesk', []), enabled: false },
  ];

  it('builds a socket-mode manifest with the required scopes and events', () => {
    const { manifest, yaml, registeredHandles } = generateSlackAppManifest(workspace, bindings);
    expect(workspace.enforcePingOneGateForSlack).toBe(true);
    expect(manifest.display_information.name).toBe('Pong');
    expect(manifest.features.bot_user.display_name).toBe('pong');
    expect(manifest.oauth_config.scopes.bot).toEqual(['app_mentions:read', 'chat:write', 'channels:history', 'im:history']);
    expect(manifest.settings.event_subscriptions.bot_events).toContain('app_mention');
    expect(manifest.settings.socket_mode_enabled).toBe(true);
    expect(manifest.settings.event_subscriptions.request_url).toBeUndefined();
    expect(registeredHandles).toEqual(['@pong-demo-builder', '@pong-helpdesk (disabled)']);
    expect(yaml).toContain('#   @pong-demo-builder\n');
    expect(yaml).toContain('display_information:\n  name: "Pong"');
    expect(yaml).toContain('oauth_config:\n  scopes:\n    bot:\n      - "app_mentions:read"\n      - "chat:write"');
    expect(yaml).toContain('    bot_events:\n      - "app_mention"');
    expect(yaml).toContain('  socket_mode_enabled: true');
  });

  it('sets a request URL for the Events API', () => {
    const { manifest, yaml } = generateSlackAppManifest(
      { ...workspace, transportMode: 'events-api', eventsEndpointUrl: 'https://pong.example.com/slack/events' },
      [],
    );
    expect(manifest.settings.socket_mode_enabled).toBe(false);
    expect(manifest.settings.event_subscriptions.request_url).toBe('https://pong.example.com/slack/events');
    expect(yaml).toContain('#   (none)');
  });
});

describe('parseAndRouteSlackMention', () => {
  const bindings = [
    createSlackBinding('session-demo', 'Demo Builder', []),
    createSlackBinding('session-case', 'Case Reader', [], ['#support']),
    { ...createSlackBinding('session-help', 'Helpdesk', []), enabled: false },
  ];
  const route = (text: string, channel = '#pong-demo') =>
    parseAndRouteSlackMention(text, channel, 'Sam', 'U123', bindings, NOW);

  it('routes a mention to its agent and strips the handle from the prompt', () => {
    const event = route('@pong-demo-builder: build a retail bank tenant');
    expect(event).toMatchObject({
      handle: '@pong-demo-builder',
      channel: '#pong-demo',
      senderName: 'Sam',
      senderSlackId: 'U123',
      text: 'build a retail bank tenant',
      status: 'routed',
      routedSessionId: 'session-demo',
      timestamp: '2026-12-10T17:00:00.123Z',
      threadTs: `${Math.floor(NOW / 1000)}.123000`,
    });
    expect(event.id).toMatch(/^slack-/);
  });

  it('handles a Slack bot mention prefix and mixed-case handles mid-sentence', () => {
    const event = route('<@U0BOT> hey @Pong-Demo-Builder, add a test user');
    expect(event).toMatchObject({ handle: '@pong-demo-builder', text: 'hey add a test user', status: 'routed' });
  });

  it('reports disabled agents and agents outside their channels without routing', () => {
    expect(route('@pong-helpdesk reset my password')).toMatchObject({ status: 'disabled', handle: '@pong-helpdesk' });
    expect(route('@pong-helpdesk reset my password').routedSessionId).toBeUndefined();
    expect(route('@pong-case-reader read case 42').status).toBe('disabled');
    expect(route('@pong-case-reader read case 42', '#support').status).toBe('routed');
  });

  it('reports unknown handles and messages with no handle as unmatched', () => {
    expect(route('@pong-nobody hello')).toMatchObject({ status: 'unmatched', handle: '@pong-nobody' });
    expect(route('just chatting')).toMatchObject({ status: 'unmatched', handle: '', text: 'just chatting' });
  });
});
