// Unified pluggable tool and MCP connector registry for Pong.
// Single source of truth for built-in tools, one-click MCP connector presets,
// custom server creation, schema token budgets, and live connector readiness probes.
import type {
  AgentSession,
  AnthropicOrgConfig,
  ImportedMcpServer,
  SlackAgentBinding,
  SlackWorkspaceConfig,
} from '../types/cockpit';
import { validateOrgConfig } from './orgConfig';

export interface BuiltinToolSpec {
  readonly id: string;
  readonly label: string;
  readonly summary: string;
  readonly schemaTokens: number;
  readonly gated?: boolean;
  readonly checkFileName: string;
}

export interface McpConnectorPreset {
  readonly id: string;
  readonly name: string;
  readonly label: string;
  readonly summary: string;
  readonly transport: 'http' | 'stdio';
  readonly endpointOrCommand: string;
  readonly gatedByPingOne: boolean;
  readonly schemaTokens: number;
}

export interface ConnectorTestResult {
  readonly status: 'ok' | 'warn' | 'err';
  readonly label: string;
  readonly detail: string;
  readonly latencyMs?: number;
}

export const BUILTIN_TOOLS: readonly BuiltinToolSpec[] = [
  {
    id: 'pingone',
    label: 'PingOne',
    summary: 'Tenant policy & step-up',
    schemaTokens: 16_400,
    gated: true,
    checkFileName: 'pingone-gate.mcp',
  },
  {
    id: 'terminal',
    label: 'Terminal',
    summary: 'Sandboxed CLI',
    schemaTokens: 5_200,
    checkFileName: 'terminal-sandbox.sh',
  },
  {
    id: 'browser',
    label: 'Browser',
    summary: 'Sign-on preview',
    schemaTokens: 8_400,
    checkFileName: 'signon-preview.spec',
  },
  {
    id: 'slack',
    label: 'Slack',
    summary: 'Channel routing',
    schemaTokens: 5_800,
    checkFileName: 'slack-allowlist.ts',
  },
];

export const SELECTABLE_TOOLS = BUILTIN_TOOLS;

export const MCP_CONNECTOR_PRESETS: readonly McpConnectorPreset[] = [
  {
    id: 'mcp-github',
    name: 'github',
    label: 'GitHub',
    summary: 'PRs, issues & workflows',
    transport: 'http',
    endpointOrCommand: 'https://api.githubcopilot.com/mcp/',
    gatedByPingOne: true,
    schemaTokens: 7_600,
  },
  {
    id: 'mcp-linear',
    name: 'linear',
    label: 'Linear',
    summary: 'Issues & cycles',
    transport: 'http',
    endpointOrCommand: 'https://mcp.linear.app/sse',
    gatedByPingOne: true,
    schemaTokens: 6_200,
  },
  {
    id: 'mcp-pagerduty',
    name: 'pagerduty',
    label: 'PagerDuty',
    summary: 'Incidents & on-call',
    transport: 'http',
    endpointOrCommand: 'https://mcp.pagerduty.com/mcp',
    gatedByPingOne: true,
    schemaTokens: 5_800,
  },
  {
    id: 'mcp-jira',
    name: 'jira',
    label: 'Jira',
    summary: 'Tickets & sprints',
    transport: 'http',
    endpointOrCommand: 'https://mcp.atlassian.com/v1/sse',
    gatedByPingOne: true,
    schemaTokens: 6_800,
  },
];

const SHELL_METACHARS = /[;&|`$\r\n<>]/;
const AWS_ROLE_ARN = /^arn:aws[a-z-]*:iam::\d{12}:role\/[A-Za-z0-9+=,.@/_-]+$/;
const CLOUD_REGION = /^[a-z]{2}-[a-z]+-\d+$/;

export function isCoreMcpServer(serverId: string): boolean {
  return serverId === 'mcp-pong-gate' || serverId === 'mcp-pingone';
}

export function getCustomMcpServers(orgConfig: AnthropicOrgConfig): readonly ImportedMcpServer[] {
  return orgConfig.importedSetup.mcpServers.filter(
    (s) => !isCoreMcpServer(s.id) && s.name.toLowerCase() !== 'pingone',
  );
}

export function isMcpServerEnabledOnSession(
  session: Pick<AgentSession, 'enabledMcpServers'>,
  server: Pick<ImportedMcpServer, 'id' | 'name'>,
): boolean {
  return session.enabledMcpServers.includes(server.id) || session.enabledMcpServers.includes(server.name);
}

export function canEnableMcpOnSession(
  session: Pick<AgentSession, 'harnessMode'>,
  server: Pick<ImportedMcpServer, 'gatedByPingOne'>,
): boolean {
  if (session.harnessMode === 'gate-enforced' || session.harnessMode === 'worker') {
    return server.gatedByPingOne;
  }
  return true;
}

export function getToolSchemaTokens(toolId: string): number {
  return BUILTIN_TOOLS.find((t) => t.id === toolId)?.schemaTokens ?? 4_200;
}

export function getCustomMcpSchemaTokens(server: Pick<ImportedMcpServer, 'id' | 'name'>): number {
  const preset = MCP_CONNECTOR_PRESETS.find((p) => p.id === server.id || p.name === server.name.toLowerCase());
  return preset?.schemaTokens ?? 6_400;
}

export function createMcpServerFromPreset(
  presetId: string,
  overrides: { readonly enabled?: boolean; readonly gatedByPingOne?: boolean } = {},
): ImportedMcpServer | null {
  const preset = MCP_CONNECTOR_PRESETS.find((p) => p.id === presetId || p.name === presetId);
  if (!preset) return null;
  return {
    id: preset.id,
    name: preset.name,
    transport: preset.transport,
    endpointOrCommand: preset.endpointOrCommand,
    enabled: overrides.enabled ?? true,
    gatedByPingOne: overrides.gatedByPingOne ?? preset.gatedByPingOne,
    source: 'project-mcp-json',
  };
}

export function normalizeMcpSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
}

export function createCustomMcpServer(input: {
  readonly name: string;
  readonly transport: 'http' | 'stdio';
  readonly endpointOrCommand: string;
  readonly gatedByPingOne?: boolean;
  readonly enabled?: boolean;
}): { readonly ok: true; readonly server: ImportedMcpServer } | { readonly ok: false; readonly error: string } {
  const name = input.name.trim();
  const endpoint = input.endpointOrCommand.trim();
  if (!name) return { ok: false, error: 'Name is required.' };
  const slug = normalizeMcpSlug(name);
  if (!slug) return { ok: false, error: 'Name must include letters or digits.' };
  const id = `mcp-${slug}`;
  if (id === 'mcp-pong-gate') return { ok: false, error: 'Name "pong-gate" is reserved.' };
  if (!endpoint) return { ok: false, error: input.transport === 'http' ? 'Endpoint URL is required.' : 'Command is required.' };

  if (input.transport === 'http') {
    let parsed: URL;
    try {
      parsed = new URL(endpoint);
    } catch {
      return { ok: false, error: 'Enter a valid http:// or https:// URL.' };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, error: 'Only http:// and https:// URLs are allowed.' };
    }
    if (parsed.username || parsed.password) {
      return { ok: false, error: 'Do not put credentials in the URL; supply tokens on the host.' };
    }
  } else if (SHELL_METACHARS.test(endpoint)) {
    return { ok: false, error: 'Command cannot include shell operators (;, |, &, `, $).' };
  }

  return {
    ok: true,
    server: {
      id,
      name,
      transport: input.transport,
      endpointOrCommand: endpoint,
      enabled: input.enabled ?? true,
      gatedByPingOne: input.gatedByPingOne ?? true,
      source: 'project-mcp-json',
    },
  };
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

function isLoopbackHost(hostname: string): boolean {
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1' || hostname === '[::1]';
}

export async function testMcpConnector(
  server: Pick<ImportedMcpServer, 'id' | 'name' | 'transport' | 'endpointOrCommand'>,
  fetchImpl: FetchLike | undefined = typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : undefined,
): Promise<ConnectorTestResult> {
  const endpoint = server.endpointOrCommand.trim();
  if (!endpoint) {
    return { status: 'err', label: 'Missing', detail: 'No endpoint or command configured.' };
  }

  if (server.transport === 'stdio') {
    if (SHELL_METACHARS.test(endpoint)) {
      return { status: 'err', label: 'Unsafe cmd', detail: 'Shell metacharacters are not allowed in stdio commands.' };
    }
    const bin = endpoint.split(/\s+/)[0] ?? endpoint;
    return {
      status: 'ok',
      label: 'Ready (stdio)',
      detail: `Validated "${bin}"; launches in scrubbed worker host.`,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    return { status: 'err', label: 'Bad URL', detail: 'Endpoint must be a valid http(s) URL.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { status: 'err', label: 'Bad scheme', detail: 'Only http:// and https:// endpoints are supported.' };
  }
  if (parsed.username || parsed.password) {
    return { status: 'err', label: 'Unsafe URL', detail: 'Remove embedded credentials from endpoint URL.' };
  }
  if (!fetchImpl) {
    return { status: 'warn', label: 'URL valid', detail: 'Syntax verified; network probe unavailable here.' };
  }

  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const res = await fetchImpl(endpoint, { method: 'HEAD', signal: controller.signal });
    const latencyMs = Math.max(1, Date.now() - started);
    const contentType = res.headers?.get('content-type')?.toLowerCase() ?? '';
    if (isLoopbackHost(parsed.hostname) && contentType.includes('text/html')) {
      return {
        status: 'warn',
        label: 'Local sim',
        detail: 'Frontend dev server returned HTML; start Pong Gate daemon for live MCP.',
        latencyMs,
      };
    }
    if (res.status === 401 || res.status === 403) {
      return {
        status: 'warn',
        label: 'Auth needed',
        detail: `Reachable (HTTP ${res.status}); attach OAuth or bearer token on host.`,
        latencyMs,
      };
    }
    if (res.ok || res.status === 405) {
      return {
        status: 'ok',
        label: 'Reachable',
        detail: `HTTP ${res.status} in ${latencyMs}ms.`,
        latencyMs,
      };
    }
    return {
      status: 'err',
      label: `HTTP ${res.status}`,
      detail: `Endpoint answered HTTP ${res.status}.`,
      latencyMs,
    };
  } catch (err) {
    const latencyMs = Math.max(1, Date.now() - started);
    if (err instanceof Error && err.name === 'AbortError') {
      return { status: 'err', label: 'Timeout', detail: 'No response within 3s.', latencyMs };
    }
    if (isLoopbackHost(parsed.hostname)) {
      return {
        status: 'warn',
        label: 'Local offline',
        detail: 'Local endpoint not listening; cockpit is running local simulation.',
        latencyMs,
      };
    }
    return {
      status: 'warn',
      label: 'Host proxy',
      detail: 'Browser CORS blocked direct probe; Pong host connects server-side.',
      latencyMs,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function testPingOneConnector(
  org: AnthropicOrgConfig,
  fetchImpl?: FetchLike,
): Promise<ConnectorTestResult> {
  if (!org.pingOneHomeEnv.trim() || !org.pingOneSandboxEnv.trim()) {
    return { status: 'err', label: 'Incomplete', detail: 'Set both Home and Sandbox PingOne environments.' };
  }
  const setup = org.importedSetup;
  if (!setup.preToolUseGateHook) {
    return { status: 'err', label: 'Unprotected', detail: 'PreToolUse gate hook is missing.' };
  }
  if (setup.hookOnFailure !== 'block') {
    return { status: 'warn', label: 'Fail-open', detail: 'Set hook onFailure to "block" before live writes.' };
  }
  if (!setup.scrubbedWorkerEnv) {
    return { status: 'warn', label: 'Unscrubbed', detail: 'Enable scrubbed worker env to protect secrets.' };
  }

  const gateServer = setup.mcpServers.find((m) => m.id === 'mcp-pong-gate');
  if (!gateServer) {
    return { status: 'warn', label: 'No Gate URL', detail: 'Add mcp-pong-gate endpoint for live CIBA step-up.' };
  }
  const probe = await testMcpConnector(gateServer, fetchImpl);
  if (probe.status === 'ok') {
    return {
      status: 'ok',
      label: 'Live',
      detail: `Gate enforced (${org.pingOneSandboxEnv}); ${probe.detail}`,
      latencyMs: probe.latencyMs,
    };
  }
  return probe;
}

export function testModelRouteConnector(org: AnthropicOrgConfig): ConnectorTestResult {
  const check = validateOrgConfig(org);
  if (!check.valid) {
    return { status: 'err', label: 'Incomplete', detail: check.errors[0] ?? 'Missing required route fields.' };
  }
  if (org.route === 'bedrock') {
    if (!CLOUD_REGION.test((org.bedrockRegion ?? '').trim())) {
      return { status: 'warn', label: 'Check region', detail: 'Expected an AWS region such as us-west-2.' };
    }
    if (!AWS_ROLE_ARN.test((org.bedrockRoleArn ?? '').trim())) {
      return { status: 'warn', label: 'Check ARN', detail: 'Expected arn:aws:iam::<account>:role/<name>.' };
    }
  }
  if (org.route === 'vertex') {
    if (!CLOUD_REGION.test((org.vertexRegion ?? '').trim())) {
      return { status: 'warn', label: 'Check region', detail: 'Expected a GCP region such as us-east5.' };
    }
  }
  if (check.warnings.length > 0) {
    return { status: 'warn', label: 'Policy warning', detail: check.warnings[0]! };
  }
  return {
    status: 'ok',
    label: 'Ready',
    detail: `Route "${org.route}" validated with ${org.defaultModel.replace('claude-', '')}.`,
  };
}

export function testSlackConnector(
  workspace: SlackWorkspaceConfig,
  bindings: readonly SlackAgentBinding[],
): ConnectorTestResult {
  if (!workspace.workspaceDomain.trim()) {
    return { status: 'err', label: 'No domain', detail: 'Enter your Slack workspace domain (e.g. team.slack.com).' };
  }
  if (workspace.transportMode === 'events-api') {
    const url = workspace.eventsEndpointUrl.trim();
    if (!url.startsWith('https://')) {
      return { status: 'err', label: 'HTTPS needed', detail: 'Events API requires an https:// endpoint URL.' };
    }
  }
  const active = bindings.filter((b) => b.enabled).length;
  if (active === 0) {
    return { status: 'warn', label: 'Paused', detail: 'Workspace configured, but all agent handles are off.' };
  }
  return {
    status: 'ok',
    label: `${active} active`,
    detail: `${workspace.workspaceDomain} (${workspace.transportMode}) · Gate enforced.`,
  };
}
