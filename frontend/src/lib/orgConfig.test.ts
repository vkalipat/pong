import { describe, expect, it } from 'vitest';
import type { AnthropicOrgConfig } from '../types/cockpit';
import {
  AGENT_HARNESS_MODES,
  CLAUDE_MODELS,
  CREW_TEMPLATES,
  THINKING_EFFORTS,
  createDefaultPingOrgConfig,
  parseImportedMcpJson,
  validateOrgConfig,
} from './orgConfig';

describe('catalogs', () => {
  it('lists exactly the four Claude models with 1M context and thinking', () => {
    expect(CLAUDE_MODELS.map((m) => m.id)).toEqual([
      'claude-opus-5-5',
      'claude-fable-5-2',
      'claude-sonnet-5-5',
      'claude-haiku-5-5',
    ]);
    for (const m of CLAUDE_MODELS) {
      expect(m.contextWindowTokens).toBe(1_000_000);
      expect(m.supportsThinking).toBe(true);
    }
    expect(new Set(CLAUDE_MODELS.map((m) => m.speedTier))).toEqual(new Set(['fast', 'balanced', 'deep']));
  });

  it('covers every thinking effort, harness mode and crew template', () => {
    expect(THINKING_EFFORTS.map((t) => t.id)).toEqual(['off', 'low', 'medium', 'high', 'max']);
    expect(AGENT_HARNESS_MODES.map((m) => m.id)).toEqual(['captain', 'worker', 'gate-enforced', 'read-only']);
    expect(CREW_TEMPLATES.map((t) => t.name)).toEqual([
      'Demo Tenant Builder',
      'Case Reader',
      'Help Desk',
      'CI Medic',
      'Page Prep',
      'Release Note to Docs',
      'Migration Triage',
      'Custom',
    ]);
  });
});

describe('createDefaultPingOrgConfig / validateOrgConfig', () => {
  it('returns a valid, secure default with both PingOne environments', () => {
    const config = createDefaultPingOrgConfig();
    expect(config).toMatchObject({ route: 'anthropic-org', pingOneHomeEnv: 'pong-home', pingOneSandboxEnv: 'bank-demo' });
    expect(config.importedSetup).toMatchObject({
      preToolUseGateHook: true,
      hookOnFailure: 'block',
      settingSourcesPolicy: 'isolated-empty',
      scrubbedWorkerEnv: true,
    });
    expect(validateOrgConfig(config)).toEqual({ valid: true, errors: [], warnings: [] });
  });

  it('validates the fields each route needs', () => {
    const base = createDefaultPingOrgConfig();
    const without = (over: Partial<AnthropicOrgConfig>) => validateOrgConfig({ ...base, ...over });
    expect(without({ route: 'bedrock' }).valid).toBe(true);
    expect(without({ route: 'vertex' }).valid).toBe(true);
    expect(without({ orgId: '' }).errors).toEqual(['Route "anthropic-org" needs orgId.']);
    expect(without({ route: 'bedrock', bedrockRoleArn: undefined, bedrockRegion: ' ' }).errors).toHaveLength(2);
    expect(without({ route: 'vertex', vertexRegion: undefined }).errors).toEqual(['Route "vertex" needs vertexRegion.']);
    expect(without({ route: 'bedrock', orgId: '' }).valid).toBe(true);
  });

  it('warns when the hook fails open or the worker environment is not scrubbed', () => {
    const base = createDefaultPingOrgConfig();
    const result = validateOrgConfig({
      ...base,
      importedSetup: { ...base.importedSetup, hookOnFailure: 'allow', scrubbedWorkerEnv: false },
    });
    expect(result.valid).toBe(true);
    expect(result.warnings).toHaveLength(2);
    expect(result.warnings.join(' ')).toMatch(/block/);
  });
});

describe('parseImportedMcpJson', () => {
  it('imports a project .mcp.json without env or headers, disabled by default', () => {
    const raw = JSON.stringify({
      mcpServers: {
        PingOne: { command: 'pingone-mcp-server', args: ['run'], env: { PINGONE_CLIENT_SECRET: 'shh' } },
        docs: { type: 'http', url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer shh' } },
      },
    });
    const { servers, errors } = parseImportedMcpJson(raw);
    expect(errors).toEqual([]);
    expect(servers).toEqual([
      { id: 'mcp-pingone', name: 'PingOne', transport: 'stdio', endpointOrCommand: 'pingone-mcp-server run', enabled: false, gatedByPingOne: false, source: 'project-mcp-json' },
      { id: 'mcp-docs', name: 'docs', transport: 'http', endpointOrCommand: 'https://mcp.example.com/mcp', enabled: false, gatedByPingOne: false, source: 'project-mcp-json' },
    ]);
    expect(JSON.stringify(servers)).not.toContain('shh');
  });

  it('imports user and per-project servers from ~/.claude.json', () => {
    const raw = JSON.stringify({
      numStartups: 4,
      mcpServers: { a: { command: 'a' } },
      projects: { '/repo': { mcpServers: { b: { command: 'b' }, a: { command: 'dup' } } } },
    });
    const { servers } = parseImportedMcpJson(raw);
    expect(servers.map((s) => [s.name, s.endpointOrCommand, s.source])).toEqual([
      ['a', 'a', 'claude-json'],
      ['b', 'b', 'claude-json'],
    ]);
  });

  it('reports bad input without throwing', () => {
    expect(parseImportedMcpJson('{nope').errors).toEqual(['Not valid JSON.']);
    expect(parseImportedMcpJson('[]').errors).toEqual(['Expected a JSON object.']);
    expect(parseImportedMcpJson('{}').errors).toEqual(['No mcpServers block found.']);
    const partial = parseImportedMcpJson(JSON.stringify({ mcpServers: { bad: 1, empty: {}, ok: { command: 'x' } } }));
    expect(partial.servers.map((s) => s.name)).toEqual(['ok']);
    expect(partial.errors).toHaveLength(2);
  });
});
