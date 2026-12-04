// Anthropic Organization, model catalog, crew templates and imported Claude Code
// setup (SPEC-cockpit-draft2.md §6, §8). All IDs and endpoints below are demo
// defaults that the user's own org setup replaces.
import type {
  AgentHarnessMode,
  AnthropicOrgConfig,
  AnthropicRouteKind,
  ClaudeModelId,
  ClaudeModelSpec,
  CrewTemplateId,
  ImportedMcpServer,
  ThinkingEffort,
} from '../types/cockpit';

const ONE_MILLION = 1_000_000;

export const CLAUDE_MODELS: readonly ClaudeModelSpec[] = [
  {
    id: 'claude-opus-5-5',
    label: 'Claude Opus 5.5',
    shortLabel: 'Opus',
    description: 'Most capable model for long, multi-step agent work.',
    contextWindowTokens: ONE_MILLION,
    supportsThinking: true,
    defaultThinking: 'high',
    speedTier: 'deep',
  },
  {
    id: 'claude-fable-5-2',
    label: 'Claude Fable 5.2',
    shortLabel: 'Fable',
    description: 'Planning and review: suited to captains that split and check work.',
    contextWindowTokens: ONE_MILLION,
    supportsThinking: true,
    defaultThinking: 'high',
    speedTier: 'deep',
  },
  {
    id: 'claude-sonnet-5-5',
    label: 'Claude Sonnet 5.5',
    shortLabel: 'Sonnet',
    description: 'Balance of speed and capability for most workers.',
    contextWindowTokens: ONE_MILLION,
    supportsThinking: true,
    defaultThinking: 'medium',
    speedTier: 'balanced',
  },
  {
    id: 'claude-haiku-5-5',
    label: 'Claude Haiku 5.5',
    shortLabel: 'Haiku',
    description: 'Fastest model for short reads and triage.',
    contextWindowTokens: ONE_MILLION,
    supportsThinking: true,
    defaultThinking: 'low',
    speedTier: 'fast',
  },
];

export const THINKING_EFFORTS: readonly { readonly id: ThinkingEffort; readonly label: string }[] = [
  { id: 'off', label: 'Off' },
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
  { id: 'max', label: 'Max' },
];

export const AGENT_HARNESS_MODES: readonly {
  readonly id: AgentHarnessMode;
  readonly label: string;
  readonly description: string;
}[] = [
  { id: 'captain', label: 'Captain', description: 'Splits a job into worker threads and raises only what needs a person.' },
  { id: 'worker', label: 'Worker', description: 'Fixed tool list, no shell or web tools, scrubbed environment.' },
  { id: 'gate-enforced', label: 'Gate enforced', description: 'Every tenant write waits for step-up approval through PingOne.' },
  { id: 'read-only', label: 'Read only', description: 'Reads and questions only; every write is denied.' },
];

export interface CrewTemplate {
  readonly id: CrewTemplateId;
  readonly name: string;
  readonly team: string;
  readonly startsWhen: string;
  readonly humanApproves: string;
  readonly defaultModel: ClaudeModelId;
  readonly defaultThinking: ThinkingEffort;
}

/** §6: crews inferred from Ping's public postings; the team's own knowledge overrides this table. */
export const CREW_TEMPLATES: readonly CrewTemplate[] = [
  {
    id: 'demo-tenant-builder',
    name: 'Demo Tenant Builder',
    team: 'Sales engineering',
    startsWhen: "Someone describes a prospect's use case in a sentence",
    humanApproves: 'The build plan, then the change to the tenant',
    defaultModel: 'claude-opus-5-5',
    defaultThinking: 'high',
  },
  {
    id: 'case-reader',
    name: 'Case Reader',
    team: 'Support',
    startsWhen: 'A case arrives with a network capture of a failed sign-on',
    humanApproves: 'The reply to the customer',
    defaultModel: 'claude-sonnet-5-5',
    defaultThinking: 'medium',
  },
  {
    id: 'help-desk',
    name: 'Help Desk',
    team: 'IT help desk',
    startsWhen: 'An employee asks for a password reset or the removal of an MFA device',
    humanApproves: "The account's owner, or their manager when the device is the thing being removed",
    defaultModel: 'claude-sonnet-5-5',
    defaultThinking: 'medium',
  },
  {
    id: 'ci-medic',
    name: 'CI Medic',
    team: 'Engineering',
    startsWhen: 'A pipeline fails',
    humanApproves: 'The merge request that fixes the test',
    defaultModel: 'claude-opus-5-5',
    defaultThinking: 'high',
  },
  {
    id: 'page-prep',
    name: 'Page Prep',
    team: 'Site reliability',
    startsWhen: 'A PagerDuty incident opens',
    humanApproves: 'The incident summary',
    defaultModel: 'claude-haiku-5-5',
    defaultThinking: 'low',
  },
  {
    id: 'release-notes-docs',
    name: 'Release Note to Docs',
    team: 'Documentation',
    startsWhen: 'A change merges with a changelog entry',
    humanApproves: 'The documentation pull request',
    defaultModel: 'claude-sonnet-5-5',
    defaultThinking: 'medium',
  },
  {
    id: 'migration-triage',
    name: 'Migration Triage',
    team: 'Customer success',
    startsWhen: 'A customer supplies a ForgeRock configuration export',
    humanApproves: 'The classification of each item',
    defaultModel: 'claude-opus-5-5',
    defaultThinking: 'high',
  },
  {
    id: 'custom',
    name: 'Custom',
    team: 'Any team',
    startsWhen: 'You describe the job',
    humanApproves: 'Whatever the crew raises as a card or step-up',
    defaultModel: 'claude-sonnet-5-5',
    defaultThinking: 'medium',
  },
];

export function createDefaultPingOrgConfig(): AnthropicOrgConfig {
  return {
    connected: true,
    orgId: 'org-ping-identity-demo',
    orgName: 'Ping Identity',
    workspaceId: 'wrkspc-pong-cockpit',
    workspaceName: 'Pong cockpit',
    route: 'anthropic-org',
    bedrockRegion: 'us-west-2',
    bedrockRoleArn: 'arn:aws:iam::123456789012:role/pong-bedrock-invoke',
    vertexProjectId: 'ping-pong-cockpit',
    vertexRegion: 'us-east5',
    pingOneSsoEnabled: true,
    pingOneHomeEnv: 'pong-home',
    pingOneSandboxEnv: 'bank-demo',
    userEmail: 'demo.owner@pingidentity.com',
    userDisplayName: 'Demo Owner',
    defaultModel: 'claude-opus-5-5',
    importedSetup: {
      claudeMdPath: './CLAUDE.md',
      claudeMdSummary: 'Team conventions for PingOne demo tenants: Terraform from tested modules, no free-form HCL.',
      preToolUseGateHook: true,
      hookOnFailure: 'block',
      settingSourcesPolicy: 'isolated-empty',
      scrubbedWorkerEnv: true,
      mcpServers: [
        {
          id: 'mcp-pong-gate',
          name: 'pong-gate',
          transport: 'http',
          endpointOrCommand: 'http://127.0.0.1:5173/mcp/gate',
          enabled: true,
          gatedByPingOne: true,
          source: 'org-policy',
        },
        {
          id: 'mcp-pingone',
          name: 'pingone',
          transport: 'stdio',
          endpointOrCommand: 'pingone-mcp-server run',
          enabled: false, // workers reach PingOne only through the gate
          gatedByPingOne: false,
          source: 'claude-json',
        },
      ],
      skillsDetected: [],
    },
  };
}

export interface OrgConfigValidation {
  readonly valid: boolean;
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
}

const ROUTE_FIELDS: Readonly<Record<AnthropicRouteKind, readonly (keyof AnthropicOrgConfig)[]>> = {
  'anthropic-org': ['orgId', 'workspaceId'],
  bedrock: ['bedrockRegion', 'bedrockRoleArn'],
  vertex: ['vertexProjectId', 'vertexRegion'],
};

export function validateOrgConfig(config: AnthropicOrgConfig): OrgConfigValidation {
  const errors = ROUTE_FIELDS[config.route]
    .filter((field) => {
      const value = config[field];
      return typeof value !== 'string' || value.trim() === '';
    })
    .map((field) => `Route "${config.route}" needs ${field}.`);
  const setup = config.importedSetup;
  const warnings: string[] = [];
  if (!setup.preToolUseGateHook) warnings.push('No PreToolUse gate hook: tool calls are not checked.');
  if (setup.hookOnFailure !== 'block') warnings.push('A crashing gate hook lets the call through; set onFailure to "block".');
  if (!setup.scrubbedWorkerEnv) warnings.push('Workers inherit the full environment and could read credentials.');
  return { valid: errors.length === 0, errors, warnings };
}

export interface McpImportResult {
  readonly servers: readonly ImportedMcpServer[];
  readonly errors: readonly string[];
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Imports the `mcpServers` block from a pasted `.mcp.json` or `~/.claude.json`.
 * Only the name, transport and command or URL are kept: `env` and `headers`
 * (where tokens live) are never imported, and every server arrives disabled
 * until the user turns it on.
 */
export function parseImportedMcpJson(rawJson: string): McpImportResult {
  let data: unknown;
  try {
    data = JSON.parse(rawJson);
  } catch {
    return { servers: [], errors: ['Not valid JSON.'] };
  }
  if (!isRecord(data)) return { servers: [], errors: ['Expected a JSON object.'] };

  const source: ImportedMcpServer['source'] = 'projects' in data ? 'claude-json' : 'project-mcp-json';
  const blocks: unknown[] = [data.mcpServers];
  if (isRecord(data.projects)) {
    for (const project of Object.values(data.projects)) if (isRecord(project)) blocks.push(project.mcpServers);
  }

  const servers: ImportedMcpServer[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const block of blocks) {
    if (!isRecord(block)) continue;
    for (const [name, entry] of Object.entries(block)) {
      if (seen.has(name)) continue;
      if (!isRecord(entry)) {
        errors.push(`Server "${name}" is not an object.`);
        continue;
      }
      const url = typeof entry.url === 'string' ? entry.url : undefined;
      const command = typeof entry.command === 'string' ? entry.command : undefined;
      const args = Array.isArray(entry.args) ? entry.args.filter((a): a is string => typeof a === 'string') : [];
      if (!url && !command) {
        errors.push(`Server "${name}" has neither a command nor a url.`);
        continue;
      }
      seen.add(name);
      servers.push({
        id: `mcp-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'server'}`,
        name,
        transport: url ? 'http' : 'stdio',
        endpointOrCommand: url ?? [command, ...args].join(' '),
        enabled: false,
        gatedByPingOne: false,
        source,
      });
    }
  }
  if (servers.length === 0 && errors.length === 0) errors.push('No mcpServers block found.');
  return { servers, errors };
}
