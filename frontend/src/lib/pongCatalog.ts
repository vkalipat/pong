// Engineering presets, permission modes, reasoning efforts, and safe .mcp.json import parser.
import type { McpServerInfo, PermissionMode, ProviderId, ThinkingEffort } from '../types/pong';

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

/** Returns only the permission modes genuinely supported by the given CLI provider. */
export function permissionModesForProvider(provider: ProviderId | undefined): readonly PermissionModeSpec[] {
  if (provider === 'agy') {
    return PERMISSION_MODES.filter((m) => m.id !== 'ask');
  }
  return PERMISSION_MODES;
}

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
    permissionMode: 'acceptEdits',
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

const SECRET_FLAG_RE = /^--?(?:api[-_]?key|token|access[-_]?token|auth[-_]?token|secret|password|passwd|bearer|credential|key)$/i;
const SECRET_KV_RE = /^(--?[a-z0-9_-]*(?:key|token|secret|pass(?:word)?|auth)[a-z0-9_-]*|[A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|AUTH)[A-Z0-9_]*)=(.+)$/i;
const SECRET_VALUE_RE = /^(?:sk-[a-zA-Z0-9_-]{12,}|gh[pousr]_[a-zA-Z0-9]{12,}|xox[baprs]-[a-zA-Z0-9-]+|eyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+|AIza[0-9A-Za-z_-]{20,})$/;

function sanitizeUrlStrict(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    u.username = '';
    u.password = '';
    u.search = '';
    u.hash = '';
    u.pathname = u.pathname
      .split('/')
      .map((seg) => (SECRET_VALUE_RE.test(seg) || /^[a-f0-9]{32,}$/i.test(seg) ? '[redacted]' : seg))
      .join('/');
    return u.toString();
  } catch {
    return null;
  }
}

function redactStdioCommand(cmd: string, args: readonly string[]): string {
  const out: string[] = [cmd];
  let redactNext = false;
  for (const arg of args) {
    if (redactNext) {
      out.push('[redacted]');
      redactNext = false;
      continue;
    }
    if (SECRET_FLAG_RE.test(arg)) {
      out.push(arg);
      redactNext = true;
      continue;
    }
    const kv = SECRET_KV_RE.exec(arg);
    if (kv) {
      out.push(`${kv[1]}=[redacted]`);
      continue;
    }
    if (SECRET_VALUE_RE.test(arg)) {
      out.push('[redacted]');
      continue;
    }
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(arg)) {
      try {
        const u = new URL(arg);
        u.username = '';
        u.password = '';
        u.search = '';
        u.hash = '';
        out.push(u.toString());
        continue;
      } catch {
        out.push(arg.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^@/\s]+@/i, '$1').split(/[?#]/)[0] || arg);
        continue;
      }
    }
    out.push(arg);
  }
  return out.filter(Boolean).join(' ').trim();
}

/** Parses pasted `.mcp.json` or `~/.claude.json` while discarding env/header/arg/URL credentials. */
export function parseImportedMcpJson(raw: string): ParsedMcpImport {
  const trimmed = raw.trim();
  if (!trimmed) return { servers: [], errors: ['Paste a JSON object with an "mcpServers" key.'] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { servers: [], errors: ['Invalid JSON syntax.'] };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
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
      const cleanUrl = sanitizeUrlStrict(url);
      if (!cleanUrl) {
        errors.push(`${name}: URL must be a valid http:// or https:// address`);
        continue;
      }
      servers.push({ name, transport: 'http', endpointOrCommand: cleanUrl });
    } else if (cmd) {
      servers.push({ name, transport: 'stdio', endpointOrCommand: redactStdioCommand(cmd, args) });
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
