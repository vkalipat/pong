import { describe, expect, it } from 'vitest';
import { createDefaultPingOrgConfig } from './orgConfig';
import {
  BUILTIN_TOOLS,
  createCustomMcpServer,
  createMcpServerFromPreset,
  getCustomMcpSchemaTokens,
  getToolSchemaTokens,
  MCP_CONNECTOR_PRESETS,
  testMcpConnector,
  testModelRouteConnector,
  testPingOneConnector,
  testSlackConnector,
} from './toolRegistry';

describe('toolRegistry', () => {
  it('exposes built-in tools and curated MCP connector presets', () => {
    expect(BUILTIN_TOOLS.map((t) => t.id)).toEqual(['pingone', 'terminal', 'browser', 'slack']);
    expect(MCP_CONNECTOR_PRESETS.map((p) => p.name)).toEqual(['github', 'linear', 'pagerduty', 'jira']);
    expect(getToolSchemaTokens('pingone')).toBe(16_400);
    const gh = createMcpServerFromPreset('github');
    expect(gh).toMatchObject({ id: 'mcp-github', name: 'github', transport: 'http', enabled: true, gatedByPingOne: true });
    expect(getCustomMcpSchemaTokens(gh!)).toBe(7_600);
  });

  it('validates custom HTTP and stdio MCP connectors safely', () => {
    const okHttp = createCustomMcpServer({ name: 'Datadog', transport: 'http', endpointOrCommand: 'https://mcp.datadoghq.com/mcp' });
    expect(okHttp.ok).toBe(true);
    if (okHttp.ok) expect(okHttp.server.id).toBe('mcp-datadog');

    const okStdio = createCustomMcpServer({ name: 'SQLite', transport: 'stdio', endpointOrCommand: 'npx -y @modelcontextprotocol/server-sqlite' });
    expect(okStdio.ok).toBe(true);

    expect(createCustomMcpServer({ name: 'pong-gate', transport: 'http', endpointOrCommand: 'https://example.com' }).ok).toBe(false);
    expect(createCustomMcpServer({ name: 'BadUrl', transport: 'http', endpointOrCommand: 'javascript:alert(1)' }).ok).toBe(false);
    expect(createCustomMcpServer({ name: 'Creds', transport: 'http', endpointOrCommand: 'https://user:pass@example.com/mcp' }).ok).toBe(false);
    expect(createCustomMcpServer({ name: 'Shell', transport: 'stdio', endpointOrCommand: 'mcp-run; rm -rf /' }).ok).toBe(false);
  });

  it('probes HTTP and stdio connectors accurately without false positives on Vite HTML', async () => {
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
  });

  it('validates PingOne, Model Route, and Slack connectors', async () => {
    const org = createDefaultPingOrgConfig();
    const okFetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    expect((await testPingOneConnector(org, okFetch)).status).toBe('ok');
    expect((await testPingOneConnector({ ...org, pingOneSandboxEnv: '' }, okFetch)).status).toBe('err');

    expect(testModelRouteConnector(org).status).toBe('ok');
    expect(testModelRouteConnector({ ...org, route: 'bedrock', bedrockRoleArn: 'bad-arn' }).status).toBe('warn');

    const slackOk = testSlackConnector(
      {
        connected: true,
        workspaceName: 'Ping',
        workspaceDomain: 'ping.slack.com',
        teamId: 'T1',
        appName: 'Pong',
        transportMode: 'socket-mode',
        eventsEndpointUrl: '',
        defaultChannels: ['#pong-demo'],
        enforcePingOneGateForSlack: true,
      },
      [
        {
          agentId: 's1',
          handle: '@pong-demo',
          slug: 'demo',
          enabled: true,
          channels: ['#pong-demo'],
          replyInThread: true,
          requirePingOneGate: true,
          mentionCount: 0,
        },
      ],
    );
    expect(slackOk.status).toBe('ok');

    const slackBadEvents = testSlackConnector(
      {
        connected: true,
        workspaceName: 'Ping',
        workspaceDomain: 'ping.slack.com',
        teamId: 'T1',
        appName: 'Pong',
        transportMode: 'events-api',
        eventsEndpointUrl: 'http://insecure.local/events',
        defaultChannels: ['#pong-demo'],
        enforcePingOneGateForSlack: true,
      },
      [],
    );
    expect(slackBadEvents.status).toBe('err');
  });
});
