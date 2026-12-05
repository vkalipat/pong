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
  readonly checkBaseCount: number;
  readonly checkStartT: number;
  readonly checkEndT: number;
  readonly checkDurationSec: number;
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
    checkBaseCount: 20,
    checkStartT: 0.04,
    checkEndT: 0.56,
    checkDurationSec: 3.4,
  },
  {
    id: 'terminal',
    label: 'Terminal',
    summary: 'Sandboxed CLI',
    schemaTokens: 5_200,
    checkFileName: 'terminal-sandbox.sh',
    checkBaseCount: 15,
    checkStartT: 0.22,
    checkEndT: 0.74,
    checkDurationSec: 1.9,
  },
  {
    id: 'browser',
    label: 'Browser',
    summary: 'Sign-on preview',
    schemaTokens: 8_400,
    checkFileName: 'signon-preview.spec',
    checkBaseCount: 14,
    checkStartT: 0.3,
    checkEndT: 0.82,
    checkDurationSec: 2.4,
  },
  {
    id: 'slack',
    label: 'Slack',
    summary: 'Channel routing',
    schemaTokens: 5_800,
    checkFileName: 'slack-allowlist.ts',
    checkBaseCount: 12,
    checkStartT: 0.36,
    checkEndT: 0.86,
    checkDurationSec: 1.6,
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
const SECRET_ARG_PATTERN = /(?:^|\s)(?:--?(?:api[-_]?key|token|secret|password|auth)\s*=\s*\S+|bearer\s+\S+|\b(?:sk-[a-z0-9_-]{8,}|ghp_[a-z0-9]{12,}|xox[baprs]-[a-z0-9-]{8,})\b)/i;
const AWS_ROLE_ARN = /^arn:aws[a-z-]*:iam::\d{12}:role\/[A-Za-z0-9+=,.@/_-]+$/;
const AWS_REGION = /^[a-z]{2}(?:-gov)?-[a-z]+-\d+$/;
const GCP_REGION = /^[a-z]+-[a-z]+\d+$/;

const RESERVED_MCP_IDS = new Set(['mcp-pong-gate', 'mcp-pingone']);
const RESERVED_MCP_NAMES = new Set(['pong-gate', 'pingone', 'mcp-pong-gate', 'mcp-pingone']);

export function isCoreMcpServer(serverId: string): boolean {
  return RESERVED_MCP_IDS.has(serverId);
}

export function getCustomMcpServers(orgConfig: AnthropicOrgConfig): readonly ImportedMcpServer[] {
  return orgConfig.importedSetup.mcpServers.filter(
    (s) => !isCoreMcpServer(s.id) && !RESERVED_MCP_NAMES.has(s.name.trim().toLowerCase()),
  );
}

/** Matches strictly by canonical server ID so a connector's display name can never alias another ID. */
export function isMcpServerEnabledOnSession(
  session: Pick<AgentSession, 'enabledMcpServers'>,
  server: Pick<ImportedMcpServer, 'id'>,
): boolean {
  return session.enabledMcpServers.includes(server.id);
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
    .slice(0, 32)
    .replace(/-+$/, '');
}

export function validateMcpEndpointOrCommand(
  transport: 'http' | 'stdio',
  endpointOrCommand: string,
): { readonly ok: true; readonly cleaned: string } | { readonly ok: false; readonly error: string } {
  const cleaned = endpointOrCommand.trim();
  if (!cleaned) {
    return { ok: false, error: transport === 'http' ? 'Endpoint URL is required.' : 'Command is required.' };
  }
  if (transport === 'http') {
    let parsed: URL;
    try {
      parsed = new URL(cleaned);
    } catch {
      return { ok: false, error: 'Enter a valid http:// or https:// URL.' };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, error: 'Only http:// and https:// URLs are allowed.' };
    }
    if (!parsed.hostname) {
      return { ok: false, error: 'Endpoint URL must include a host.' };
    }
    if (parsed.username || parsed.password) {
      return { ok: false, error: 'Do not put credentials in the URL; supply tokens on the host.' };
    }
    return { ok: true, cleaned };
  }
  if (SHELL_METACHARS.test(cleaned)) {
    return { ok: false, error: 'Command cannot include shell operators (;, |, &, `, $).' };
  }
  if (SECRET_ARG_PATTERN.test(cleaned)) {
    return { ok: false, error: 'Remove inline tokens or secrets from the stdio command.' };
  }
  return { ok: true, cleaned };
}

export function validateImportedMcpServer(
  server: ImportedMcpServer,
  existingServers: readonly ImportedMcpServer[] = [],
): { readonly ok: true } | { readonly ok: false; readonly error: string } {
  const nameLower = server.name.trim().toLowerCase();
  if (!nameLower) return { ok: false, error: 'Connector name is required.' };
  if (RESERVED_MCP_IDS.has(server.id) || RESERVED_MCP_NAMES.has(nameLower)) {
    return { ok: false, error: `Name "${server.name}" is reserved.` };
  }
  if (existingServers.some((m) => m.id === server.id || m.name.trim().toLowerCase() === nameLower || m.id === nameLower)) {
    return { ok: false, error: `Connector "${server.name}" conflicts with an existing connector.` };
  }
  const ep = validateMcpEndpointOrCommand(server.transport, server.endpointOrCommand);
  if (!ep.ok) return { ok: false, error: `"${server.name}": ${ep.error}` };
  return { ok: true };
}

export function createCustomMcpServer(
  input: {
    readonly name: string;
    readonly transport: 'http' | 'stdio';
    readonly endpointOrCommand: string;
    readonly gatedByPingOne?: boolean;
    readonly enabled?: boolean;
  },
  existingServers: readonly ImportedMcpServer[] = [],
): { readonly ok: true; readonly server: ImportedMcpServer } | { readonly ok: false; readonly error: string } {
  const name = input.name.trim();
  if (!name) return { ok: false, error: 'Name is required.' };
  const nameLower = name.toLowerCase();
  const slug = normalizeMcpSlug(name);
  if (!slug) return { ok: false, error: 'Name must include letters or digits.' };
  const id = `mcp-${slug}`;
  if (RESERVED_MCP_IDS.has(id) || RESERVED_MCP_NAMES.has(nameLower)) {
    return { ok: false, error: `Name "${name}" is reserved.` };
  }
  if (
    existingServers.some(
      (m) => m.id === id || m.id === nameLower || m.name.trim().toLowerCase() === nameLower,
    )
  ) {
    return { ok: false, error: `"${name}" conflicts with an existing connector.` };
  }

  const ep = validateMcpEndpointOrCommand(input.transport, input.endpointOrCommand);
  if (!ep.ok) return ep;

  return {
    ok: true,
    server: {
      id,
      name,
      transport: input.transport,
      endpointOrCommand: ep.cleaned,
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
  const ep = validateMcpEndpointOrCommand(server.transport, server.endpointOrCommand);
  if (!ep.ok) {
    return { status: 'err', label: 'Invalid', detail: ep.error };
  }
  const endpoint = ep.cleaned;

  if (server.transport === 'stdio') {
    const bin = endpoint.split(/\s+/)[0] ?? endpoint;
    return {
      status: 'ok',
      label: 'Ready (stdio)',
      detail: `Validated "${bin}"; launches in scrubbed worker host.`,
    };
  }

  const parsed = new URL(endpoint);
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
      label: 'Unverified',
      detail: 'Could not verify from browser (CORS or network error).',
      latencyMs,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function testPingOneConnector(
  org: AnthropicOrgConfig,
  fetchImpl: FetchLike | undefined = typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : undefined,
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
  if (!gateServer.enabled) {
    return { status: 'warn', label: 'Gate off', detail: 'Enable pong-gate in Connectors to enforce live step-up.' };
  }
  const ep = validateMcpEndpointOrCommand(gateServer.transport, gateServer.endpointOrCommand);
  if (!ep.ok) {
    return { status: 'err', label: 'Invalid URL', detail: ep.error };
  }
  if (!fetchImpl) {
    return { status: 'warn', label: 'URL valid', detail: 'Syntax verified; network probe unavailable here.' };
  }

  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const parsed = new URL(ep.cleaned);
    const res = await fetchImpl(ep.cleaned, { method: 'HEAD', signal: controller.signal });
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
    const isMcpLike =
      contentType.includes('application/json') ||
      contentType.includes('text/event-stream') ||
      res.headers?.has('x-pong-gate') === true;
    if ((res.ok || res.status === 405) && isMcpLike) {
      return {
        status: 'ok',
        label: 'Live',
        detail: `Gate reachable (${org.pingOneSandboxEnv}) in ${latencyMs}ms.`,
        latencyMs,
      };
    }
    if (res.ok || res.status === 405) {
      return {
        status: 'warn',
        label: 'Unverified',
        detail: `Endpoint answered HTTP ${res.status} without an MCP JSON/SSE header.`,
        latencyMs,
      };
    }
    if (res.status === 401 || res.status === 403) {
      return {
        status: 'warn',
        label: 'Auth needed',
        detail: `Gate reachable (HTTP ${res.status}); complete PingOne sign-in.`,
        latencyMs,
      };
    }
    return { status: 'err', label: `HTTP ${res.status}`, detail: `Gate returned HTTP ${res.status}.`, latencyMs };
  } catch (err) {
    const latencyMs = Math.max(1, Date.now() - started);
    if (err instanceof Error && err.name === 'AbortError') {
      return { status: 'err', label: 'Timeout', detail: 'Gate did not respond within 3s.', latencyMs };
    }
    const parsed = new URL(ep.cleaned);
    if (isLoopbackHost(parsed.hostname)) {
      return {
        status: 'warn',
        label: 'Local offline',
        detail: 'Local Gate daemon not listening; cockpit is running local simulation.',
        latencyMs,
      };
    }
    return {
      status: 'warn',
      label: 'Unverified',
      detail: 'Could not verify Gate from browser (CORS or network error).',
      latencyMs,
    };
  } finally {
    clearTimeout(timer);
  }
}

export function testModelRouteConnector(org: AnthropicOrgConfig): ConnectorTestResult {
  const check = validateOrgConfig(org);
  if (!check.valid) {
    return { status: 'err', label: 'Incomplete', detail: check.errors[0] ?? 'Missing required route fields.' };
  }
  if (org.route === 'bedrock') {
    if (!AWS_REGION.test((org.bedrockRegion ?? '').trim())) {
      return { status: 'warn', label: 'Check region', detail: 'Expected an AWS region such as us-west-2 or us-gov-west-1.' };
    }
    if (!AWS_ROLE_ARN.test((org.bedrockRoleArn ?? '').trim())) {
      return { status: 'warn', label: 'Check ARN', detail: 'Expected arn:aws:iam::<account>:role/<name>.' };
    }
  }
  if (org.route === 'vertex') {
    if (!GCP_REGION.test((org.vertexRegion ?? '').trim())) {
      return { status: 'warn', label: 'Check region', detail: 'Expected a GCP region such as us-east5 or europe-west4.' };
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
    const raw = workspace.eventsEndpointUrl.trim();
    let parsed: URL | null = null;
    try {
      parsed = new URL(raw);
    } catch {
      parsed = null;
    }
    if (!parsed || parsed.protocol !== 'https:' || !parsed.hostname) {
      return { status: 'err', label: 'HTTPS needed', detail: 'Events API requires a valid https:// host URL.' };
    }
  }
  if (!workspace.connected) {
    return {
      status: 'warn',
      label: 'Not installed',
      detail: 'Install the Slack app manifest to connect this workspace.',
    };
  }
  const active = bindings.filter((b) => b.enabled).length;
  if (active === 0) {
    return { status: 'warn', label: 'Paused', detail: 'Workspace connected, but all agent handles are off.' };
  }
  return {
    status: 'ok',
    label: `${active} active`,
    detail: `${workspace.workspaceDomain} (${workspace.transportMode}) · Gate enforced.`,
  };
}
