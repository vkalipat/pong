// Ping-free engineering presets, permission modes, reasoning efforts, and safe .mcp.json import parser.
import type { McpServerInfo, PermissionMode, ThinkingEffort } from '../types/pong';

export interface EffortSpec {
  readonly id: ThinkingEffort;
  readonly label: string;
}

export const THINKING_EFFORTS: readonly EffortSpec[] = [
  { id: 'off', label: 'Off' },
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
  { id: 'max', label: 'Max' },
];

export interface PermissionModeSpec {
  readonly id: PermissionMode;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
}

export const PERMISSION_MODES: readonly PermissionModeSpec[] = [
  { id: 'ask', label: 'Ask every tool', shortLabel: 'Ask', description: 'Prompt in Pong before commands and edits.' },
  { id: 'acceptEdits', label: 'Accept edits', shortLabel: 'Accept edits', description: 'Auto-approve file edits; ask before risky shell commands.' },
  { id: 'plan', label: 'Plan (read-only)', shortLabel: 'Plan', description: 'Explore and propose a plan without modifying files.' },
  { id: 'auto', label: 'Auto', shortLabel: 'Auto', description: 'Run tools autonomously inside the workspace.' },
  { id: 'bypass', label: 'Full access', shortLabel: 'Bypass', description: 'Skip permission prompts completely.' },
];

export interface WorkflowPreset {
  readonly id: string;
  readonly name: string;
  readonly effort: ThinkingEffort;
  readonly permissionMode: PermissionMode;
  readonly starterPrompt: string;
}

export const WORKFLOW_PRESETS: readonly WorkflowPreset[] = [
  {
    id: 'code-review',
    name: 'Code Review',
    effort: 'high',
    permissionMode: 'plan',
    starterPrompt: 'Review the current uncommitted changes and recent commits for bugs, edge cases, and missing tests.',
  },
  {
    id: 'bug-hunt',
    name: 'Bug Hunt',
    effort: 'high',
    permissionMode: 'acceptEdits',
    starterPrompt: 'Inspect the failing behavior or tests in this repository, trace the root cause, and propose a minimal fix.',
  },
  {
    id: 'refactor',
    name: 'Refactor',
    effort: 'medium',
    permissionMode: 'acceptEdits',
    starterPrompt: 'Identify the highest-leverage simplification in this workspace and refactor it cleanly while keeping all tests green.',
  },
  {
    id: 'test-writer',
    name: 'Test Writer',
    effort: 'medium',
    permissionMode: 'acceptEdits',
    starterPrompt: 'Find untested critical paths in this repository and add concise, reliable tests covering them.',
  },
  {
    id: 'research',
    name: 'Codebase Map',
    effort: 'medium',
    permissionMode: 'plan',
    starterPrompt: 'Map the architecture, key entry points, data flow, and build/test commands for this repository.',
  },
  {
    id: 'ship-check',
    name: 'Release Check',
    effort: 'high',
    permissionMode: 'ask',
    starterPrompt: 'Run the test suite, typecheck, and build for this repository and summarize any blockers before shipping.',
  },
];

export interface McpPreset {
  readonly id: string;
  readonly name: string;
  readonly transport: 'stdio' | 'http';
  readonly endpointOrCommand: string;
}

export const MCP_PRESETS: readonly McpPreset[] = [
  { id: 'preset-github', name: 'GitHub', transport: 'http', endpointOrCommand: 'https://api.githubcopilot.com/mcp/' },
  { id: 'preset-linear', name: 'Linear', transport: 'http', endpointOrCommand: 'https://mcp.linear.app/mcp' },
  { id: 'preset-playwright', name: 'Playwright', transport: 'stdio', endpointOrCommand: 'npx -y @playwright/mcp@latest' },
  { id: 'preset-filesystem', name: 'Filesystem', transport: 'stdio', endpointOrCommand: 'npx -y @modelcontextprotocol/server-filesystem .' },
];

export interface ParsedMcpImport {
  readonly servers: readonly Pick<McpServerInfo, 'name' | 'transport' | 'endpointOrCommand'>[];
  readonly errors: readonly string[];
}

/** Parses pasted `.mcp.json` or `~/.claude.json` while discarding env/header credentials. */
export function parseImportedMcpJson(raw: string): ParsedMcpImport {
  const trimmed = raw.trim();
  if (!trimmed) return { servers: [], errors: ['Paste a JSON object with an "mcpServers" key.'] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { servers: [], errors: ['Invalid JSON syntax.'] };
  }
  if (!parsed || typeof parsed !== 'object') {
    return { servers: [], errors: ['Expected a JSON object.'] };
  }
  const obj = parsed as Record<string, unknown>;
  const root = (obj.mcpServers && typeof obj.mcpServers === 'object' ? obj.mcpServers : obj) as Record<string, unknown>;
  const servers: Pick<McpServerInfo, 'name' | 'transport' | 'endpointOrCommand'>[] = [];
  const errors: string[] = [];

  for (const [name, entry] of Object.entries(root)) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const url = typeof rec.url === 'string' ? rec.url.trim() : '';
    const cmd = typeof rec.command === 'string' ? rec.command.trim() : '';
    const args = Array.isArray(rec.args) ? rec.args.filter((a): a is string => typeof a === 'string') : [];
    if (url) {
      let cleanUrl = url;
      try {
        const u = new URL(url);
        u.username = '';
        u.password = '';
        u.search = '';
        cleanUrl = u.toString();
      } catch {
        // Validate below
      }
      if (!/^https?:\/\//i.test(cleanUrl)) {
        errors.push(`${name}: URL must start with http:// or https://`);
        continue;
      }
      servers.push({ name, transport: 'http', endpointOrCommand: cleanUrl });
    } else if (cmd) {
      servers.push({ name, transport: 'stdio', endpointOrCommand: [cmd, ...args].join(' ').trim() });
    }
  }

  if (servers.length === 0 && errors.length === 0) {
    errors.push('No valid MCP server entries found.');
  }
  return { servers, errors };
}

export function shortModelLabel(label: string): string {
  return label.replace(/^Claude\s+/i, '').replace(/\s+\((High|Medium|Low|XHigh)\)$/i, ' $1');
}
