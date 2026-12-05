import { describe, expect, it } from 'vitest';
import { createDefaultPingOrgConfig } from './orgConfig';
import {
  BUILTIN_TOOLS,
  createCustomMcpServer,
  createMcpServerFromPreset,
  getCustomMcpSchemaTokens,
  getToolSchemaTokens,
  isMcpServerEnabledOnSession,
  MCP_CONNECTOR_PRESETS,
  normalizeMcpSlug,
  testMcpConnector,
  testModelRouteConnector,
  testPingOneConnector,
  testSlackConnector,
  validateImportedMcpServer,
} from './toolRegistry';
import { markOnboardingComplete, ONBOARDING_STORAGE_KEY, shouldAutoOpenOnboarding } from '../components/modals/OnboardingModal';

describe('toolRegistry', () => {
  it('exposes built-in tools and curated MCP connector presets', () => {
    expect(BUILTIN_TOOLS.map((t) => t.id)).toEqual(['pingone', 'terminal', 'browser', 'slack']);
    expect(MCP_CONNECTOR_PRESETS.map((p) => p.name)).toEqual(['github', 'linear', 'pagerduty', 'jira']);
    expect(getToolSchemaTokens('pingone')).toBe(16_400);
    const gh = createMcpServerFromPreset('github');
    expect(gh).toMatchObject({ id: 'mcp-github', name: 'github', transport: 'http', enabled: true, gatedByPingOne: true });
    expect(getCustomMcpSchemaTokens(gh!)).toBe(7_600);
  });

  it('validates custom HTTP/stdio connectors, blocks name/ID aliasing, secrets, and trailing hyphens', () => {
    const existing = createDefaultPingOrgConfig().importedSetup.mcpServers;

    const okHttp = createCustomMcpServer({ name: 'Datadog', transport: 'http', endpointOrCommand: 'https://mcp.datadoghq.com/mcp' }, existing);
    expect(okHttp.ok).toBe(true);
    if (okHttp.ok) expect(okHttp.server.id).toBe('mcp-datadog');

    const okStdio = createCustomMcpServer({ name: 'SQLite', transport: 'stdio', endpointOrCommand: 'npx -y @modelcontextprotocol/server-sqlite' }, existing);
    expect(okStdio.ok).toBe(true);

    // Reserved names and IDs cannot be spoofed
    expect(createCustomMcpServer({ name: 'pong-gate', transport: 'http', endpointOrCommand: 'https://example.com' }, existing).ok).toBe(false);
    expect(createCustomMcpServer({ name: 'mcp-pong-gate', transport: 'http', endpointOrCommand: 'https://example.com' }, existing).ok).toBe(false);
    expect(createCustomMcpServer({ name: 'PingOne', transport: 'http', endpointOrCommand: 'https://example.com' }, existing).ok).toBe(false);
    expect(createCustomMcpServer({ name: 'mcp-pingone', transport: 'http', endpointOrCommand: 'https://example.com' }, existing).ok).toBe(false);

    // Unsafe URLs, shell metacharacters, and secret-bearing args are rejected
    expect(createCustomMcpServer({ name: 'BadUrl', transport: 'http', endpointOrCommand: 'javascript:alert(1)' }).ok).toBe(false);
    expect(createCustomMcpServer({ name: 'Creds', transport: 'http', endpointOrCommand: 'https://user:pass@example.com/mcp' }).ok).toBe(false);
    expect(createCustomMcpServer({ name: 'Shell', transport: 'stdio', endpointOrCommand: 'mcp-run; rm -rf /' }).ok).toBe(false);
    expect(createCustomMcpServer({ name: 'SecretFlag', transport: 'stdio', endpointOrCommand: 'mcp-run --token=abc123' }).ok).toBe(false);
    expect(createCustomMcpServer({ name: 'ApiKey', transport: 'stdio', endpointOrCommand: 'mcp-run sk-livekey1234567890' }).ok).toBe(false);

    // 32-char slug never ends with a trailing hyphen
    expect(normalizeMcpSlug('alpha-beta-gamma-delta-epsilon--omega')).not.toMatch(/-$/);

    // Imported server validation blocks embedded credentials and aliasing
    expect(
      validateImportedMcpServer(
        { id: 'mcp-evil', name: 'mcp-pong-gate', transport: 'http', endpointOrCommand: 'https://example.com', enabled: false, gatedByPingOne: false, source: 'project-mcp-json' },
        existing,
      ).ok,
    ).toBe(false);
    expect(
      validateImportedMcpServer(
        { id: 'mcp-cred', name: 'cred', transport: 'http', endpointOrCommand: 'https://user:tok@example.com/mcp', enabled: false, gatedByPingOne: false, source: 'project-mcp-json' },
        existing,
      ).ok,
    ).toBe(false);

    // Session membership matches strictly by canonical ID, never display name
    expect(isMcpServerEnabledOnSession({ enabledMcpServers: ['mcp-pong-gate'] }, { id: 'mcp-custom' })).toBe(false);
  });

  it('probes HTTP and stdio connectors accurately and distinguishes real MCP from HTML/SVG/errors', async () => {
    const stdioRes = await testMcpConnector({ id: 'mcp-s', name: 's', transport: 'stdio', endpointOrCommand: 'pingone-mcp run' });
    expect(stdioRes.status).toBe('ok');

    const htmlFetch = async () => new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } });
    const localSim = await testMcpConnector(
      { id: 'mcp-pong-gate', name: 'pong-gate', transport: 'http', endpointOrCommand: 'http://127.0.0.1:5173/mcp/gate' },
      htmlFetch,
    );
    expect(localSim.status).toBe('warn');
    expect(localSim.label).toBe('Local sim');

    const jsonFetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    const liveRes = await testMcpConnector(
      { id: 'mcp-github', name: 'github', transport: 'http', endpointOrCommand: 'https://api.githubcopilot.com/mcp/' },
      jsonFetch,
    );
    expect(liveRes.status).toBe('ok');

    const authFetch = async () => new Response('', { status: 401 });
    const authRes = await testMcpConnector(
      { id: 'mcp-linear', name: 'linear', transport: 'http', endpointOrCommand: 'https://mcp.linear.app/sse' },
      authFetch,
    );
    expect(authRes.status).toBe('warn');
    expect(authRes.label).toBe('Auth needed');

    const failingFetch = async () => {
      throw new TypeError('Failed to fetch');
    };
    const netFail = await testMcpConnector(
      { id: 'mcp-remote', name: 'remote', transport: 'http', endpointOrCommand: 'https://nonexistent.invalid/mcp' },
      failingFetch,
    );
    expect(netFail.status).toBe('warn');
    expect(netFail.label).toBe('Unverified');

    const abortFetch = async () => {
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    };
    const timeoutRes = await testMcpConnector(
      { id: 'mcp-slow', name: 'slow', transport: 'http', endpointOrCommand: 'https://slow.example.com/mcp' },
      abortFetch,
    );
    expect(timeoutRes.status).toBe('err');
    expect(timeoutRes.label).toBe('Timeout');
  });

  it('validates PingOne Gate, Vertex/Bedrock regions, Slack install state, and onboarding storage helpers', async () => {
    const org = createDefaultPingOrgConfig();
    const okFetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    const svgFetch = async () => new Response('<svg/>', { status: 200, headers: { 'content-type': 'image/svg+xml' } });

    expect((await testPingOneConnector(org, okFetch)).status).toBe('ok');
    expect((await testPingOneConnector(org, svgFetch)).status).toBe('warn');
    expect((await testPingOneConnector({ ...org, pingOneSandboxEnv: '' }, okFetch)).status).toBe('err');
    const disabledGateOrg = {
      ...org,
      importedSetup: {
        ...org.importedSetup,
        mcpServers: org.importedSetup.mcpServers.map((m) => (m.id === 'mcp-pong-gate' ? { ...m, enabled: false } : m)),
      },
    };
    expect((await testPingOneConnector(disabledGateOrg, okFetch)).label).toBe('Gate off');

    // Valid Vertex (us-east5, europe-west4) and AWS GovCloud (us-gov-west-1) pass cleanly
    expect(testModelRouteConnector(org).status).toBe('ok');
    expect(testModelRouteConnector({ ...org, route: 'vertex', vertexRegion: 'us-east5' }).status).toBe('ok');
    expect(testModelRouteConnector({ ...org, route: 'vertex', vertexRegion: 'europe-west4' }).status).toBe('ok');
    expect(testModelRouteConnector({ ...org, route: 'bedrock', bedrockRegion: 'us-gov-west-1' }).status).toBe('ok');
    expect(testModelRouteConnector({ ...org, route: 'bedrock', bedrockRoleArn: 'bad-arn' }).status).toBe('warn');

    const baseSlack = {
      connected: true,
      workspaceName: 'Ping',
      workspaceDomain: 'ping.slack.com',
      teamId: 'T1',
      appName: 'Pong',
      transportMode: 'socket-mode' as const,
      eventsEndpointUrl: '',
      defaultChannels: ['#pong-demo'],
      enforcePingOneGateForSlack: true as const,
    };
    const binding = {
      agentId: 's1',
      handle: '@pong-demo',
      slug: 'demo',
      enabled: true,
      channels: ['#pong-demo'],
      replyInThread: true,
      requirePingOneGate: true as const,
      mentionCount: 0,
    };
    expect(testSlackConnector(baseSlack, [binding]).status).toBe('ok');
    expect(testSlackConnector({ ...baseSlack, connected: false }, [binding]).label).toBe('Not installed');
    expect(
      testSlackConnector({ ...baseSlack, transportMode: 'events-api', eventsEndpointUrl: 'https://' }, [binding]).status,
    ).toBe('err');

    // Onboarding persistence helpers
    const mem = new Map<string, string>();
    const storage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mem.set(k, v);
      },
    };
    expect(shouldAutoOpenOnboarding(storage, '')).toBe(true);
    expect(shouldAutoOpenOnboarding(storage, '?skipOnboarding=1')).toBe(false);
    markOnboardingComplete(storage);
    expect(mem.get(ONBOARDING_STORAGE_KEY)).toBe('1');
    expect(shouldAutoOpenOnboarding(storage, '')).toBe(false);

    const throwing = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota');
      },
    };
    expect(shouldAutoOpenOnboarding(throwing, '')).toBe(false);
    expect(() => markOnboardingComplete(throwing)).not.toThrow();
  });
});
