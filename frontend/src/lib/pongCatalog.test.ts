import { describe, expect, it } from 'vitest';
import {
  MCP_PRESETS,
  PERMISSION_MODES,
  WORKFLOW_PRESETS,
  parseImportedMcpJson,
  permissionModesForProvider,
  shortModelLabel,
} from './pongCatalog';

describe('pongCatalog', () => {
  it('strips URL credentials/fragments and stdio secret arguments when importing MCP JSON', () => {
    const raw = JSON.stringify({
      mcpServers: {
        linear: {
          url: 'https://user:secret_pass@mcp.linear.app/mcp?api_key=sk-123#tok',
          headers: { Authorization: 'Bearer super-secret' },
        },
        playwright: {
          command: 'npx',
          args: ['-y', '@playwright/mcp@latest', '--api-key', `sk-${'0'.repeat(18)}`, 'DB_PASSWORD=example_only'],
          env: { SECRET_TOKEN: 'do-not-keep' },
        },
      },
    });
    const res = parseImportedMcpJson(raw);
    expect(res.errors).toEqual([]);
    expect(res.servers).toEqual([
      { name: 'linear', transport: 'http', endpointOrCommand: 'https://mcp.linear.app/mcp' },
      { name: 'playwright', transport: 'stdio', endpointOrCommand: 'npx -y @playwright/mcp@latest --api-key [redacted] DB_PASSWORD=[redacted]' },
    ]);
  });

  it('rejects malformed JSON and non-HTTP or unparseable URLs cleanly', () => {
    expect(parseImportedMcpJson('').errors.length).toBeGreaterThan(0);
    expect(parseImportedMcpJson('{bad').errors[0]).toMatch(/Invalid JSON/i);

    const badUrl = parseImportedMcpJson(JSON.stringify({ bad: { url: 'file:///etc/passwd' } }));
    expect(badUrl.servers).toEqual([]);
    expect(badUrl.errors[0]).toMatch(/http/i);

    const brokenHttp = parseImportedMcpJson(JSON.stringify({ bad: { url: 'http://[::1:bad' } }));
    expect(brokenHttp.servers).toEqual([]);
    expect(brokenHttp.errors.length).toBe(1);
  });

  it('filters unsupported permission modes per provider and exposes engineering presets', () => {
    expect(PERMISSION_MODES.map((m) => m.id)).toEqual(['ask', 'acceptEdits', 'plan', 'auto', 'bypass']);
    expect(permissionModesForProvider('claude').map((m) => m.id)).toContain('ask');
    expect(permissionModesForProvider('agy').map((m) => m.id)).not.toContain('ask');
    expect(WORKFLOW_PRESETS.length).toBeGreaterThanOrEqual(4);
    expect(MCP_PRESETS.length).toBeGreaterThanOrEqual(3);
    expect(shortModelLabel('Claude Opus 4.6 (High)')).toBe('Opus 4.6 High');
  });
});
